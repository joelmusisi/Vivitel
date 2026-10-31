#!/usr/bin/env bash
# Stage 1 — safe while the systemd API keeps serving. Installs k3s, Helm, Ingress-NGINX
# (fixed NodePorts, no host 80/443), a build tool, the env Secret and the chart with 0 app
# replicas. Nothing here touches the database, Caddy or the device TCP ports.
# Run ON the VPS as root:  bash prepare-on-vps.sh <chart-dir>
set -euo pipefail

CHART="${1:-/opt/Vivitel-k8s/helm/vivitel}"
NS="${VIVITEL_NS:-vivitel}"
RELEASE="${VIVITEL_RELEASE:-vivitel}"
ENV_FILE="${VIVITEL_ENV_FILE:-/opt/Vivitel/backend/.env.vps}"
HTTP_NODEPORT=30080
HTTPS_NODEPORT=30443
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml

echo "==> [0/6] Preflight"
cpus=$(nproc); mem_mb=$(free -m | awk '/^Mem:/{print $2}')
echo "    CPUs=$cpus RAM=${mem_mb}MB"
if [ "$cpus" -lt 4 ] || [ "$mem_mb" -lt 7000 ]; then
  echo "    ABORT: need >= 4 vCPU and ~8 GB RAM for k3s + 7 app pods." >&2
  exit 1
fi
test -f "$ENV_FILE" || { echo "    ABORT: $ENV_FILE missing" >&2; exit 1; }
test -d "$CHART" || { echo "    ABORT: chart dir $CHART missing" >&2; exit 1; }

echo "==> [1/6] k3s (Traefik and ServiceLB disabled so host :80/:443 stay with Caddy)"
if ! systemctl is-active --quiet k3s; then
  curl -sfL https://get.k3s.io | INSTALL_K3S_EXEC="--disable=traefik --disable=servicelb --write-kubeconfig-mode=600" sh -
fi
for i in $(seq 1 60); do kubectl get nodes >/dev/null 2>&1 && break; sleep 2; done
kubectl wait --for=condition=Ready node --all --timeout=180s
ln -sf /usr/local/bin/kubectl /usr/bin/kubectl 2>/dev/null || true

echo "==> [2/6] Helm"
command -v helm >/dev/null 2>&1 || curl -fsSL https://raw.githubusercontent.com/helm/helm/main/scripts/get-helm-3 | bash
helm version --short

echo "==> [3/6] Ingress-NGINX on NodePort ${HTTP_NODEPORT}/${HTTPS_NODEPORT}"
helm repo add ingress-nginx https://kubernetes.github.io/ingress-nginx >/dev/null 2>&1 || true
helm repo update ingress-nginx >/dev/null
helm upgrade --install ingress-nginx ingress-nginx/ingress-nginx \
  --namespace ingress-nginx --create-namespace \
  --set controller.service.type=NodePort \
  --set controller.service.nodePorts.http=${HTTP_NODEPORT} \
  --set controller.service.nodePorts.https=${HTTPS_NODEPORT} \
  --set controller.ingressClassResource.default=true \
  --set-string controller.config.use-forwarded-headers=true \
  --set-string controller.config.compute-full-forwarded-for=true \
  --set-string controller.config.proxy-read-timeout=3600 \
  --set-string controller.config.proxy-send-timeout=3600 \
  --wait --timeout 5m

echo "==> [4/6] Image build tool (Docker; k3s keeps its own containerd)"
command -v docker >/dev/null 2>&1 || { apt-get update -y && apt-get install -y docker.io; }
systemctl enable --now docker

echo "==> [5/6] Namespace + Secret from $ENV_FILE (values never leave the server)"
kubectl get ns "$NS" >/dev/null 2>&1 || kubectl create namespace "$NS"
kubectl -n "$NS" create secret generic vivitel-env --from-env-file="$ENV_FILE" \
  --dry-run=client -o yaml | kubectl apply -f -

echo "==> [6/6] Chart staged with 0 app replicas (cutover=false)"
helm upgrade --install "$RELEASE" "$CHART" --namespace "$NS" --set cutover=false --wait --timeout 5m
kubectl -n "$NS" get deploy,svc,ingress

echo
echo "Staged. Live traffic still served by vivi-telematic.service. Next: build the image, then cutover."
