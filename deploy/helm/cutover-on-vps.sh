#!/usr/bin/env bash
# Stage 2 — move live traffic from vivi-telematic.service to Kubernetes. Short outage
# (~1–3 min) while the single SQLite writer switches. Any failed check rolls back.
# Run ON the VPS as root:  bash cutover-on-vps.sh <chart-dir>
set -euo pipefail

CHART="${1:-/opt/Vivitel-k8s/helm/vivitel}"
HERE="$(cd "$(dirname "$0")" && pwd)"
NS="${VIVITEL_NS:-vivitel}"
RELEASE="${VIVITEL_RELEASE:-vivitel}"
ENV_FILE="${VIVITEL_ENV_FILE:-/opt/Vivitel/backend/.env.vps}"
DATA_DIR=/opt/Vivitel/backend/data
CADDYFILE=/etc/caddy/Caddyfile
CADDY_BACKUP=/opt/Vivitel-k8s/Caddyfile.pre-k8s
NODEPORT=30080
API_HOST=vps-api.vivitelematics.ca
DEVICE_PORTS="5013 5015 5021 5027"
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml

fail() {
  echo "!! $*" >&2
  echo "!! Rolling back to systemd..." >&2
  bash "$HERE/rollback-on-vps.sh" || true
  exit 1
}

echo "==> [0/7] Preflight (no changes yet)"
TAG="$(cat /opt/Vivitel-k8s/IMAGE_TAG 2>/dev/null || true)"
[ -n "$TAG" ] || { echo "ABORT: no image built (run build-image-on-vps.sh)" >&2; exit 1; }
k3s ctr images ls -q | grep -q "vivitel-vps:${TAG}" || { echo "ABORT: image vivitel-vps:${TAG} not in k3s" >&2; exit 1; }
kubectl -n ingress-nginx rollout status deploy/ingress-nginx-controller --timeout=60s
kubectl -n "$NS" get secret vivitel-env >/dev/null
avail_kb=$(df --output=avail -k "$DATA_DIR" | tail -1)
db_kb=$(du -sk "$DATA_DIR/vivi.db" | cut -f1)
[ "$avail_kb" -gt $((db_kb * 3)) ] || { echo "ABORT: not enough disk for a DB backup" >&2; exit 1; }
for port in $DEVICE_PORTS; do
  ss -ltnp | grep -q ":${port}\b.*node" || echo "    note: port $port not currently held by node"
done
# Refresh the Secret so pods get the current .env.vps.
kubectl -n "$NS" create secret generic vivitel-env --from-env-file="$ENV_FILE" --dry-run=client -o yaml | kubectl apply -f -

echo "==> [1/7] Stop systemd API (single SQLite writer must hand over)"
systemctl stop vivi-telematic
systemctl disable vivi-telematic >/dev/null 2>&1 || true

echo "==> [2/7] Back up database (consistent copy while nothing writes)"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
BACKUP_DIR="/opt/Vivitel/backups/pre-k8s-$STAMP"
mkdir -p "$BACKUP_DIR"
cp -a "$DATA_DIR"/vivi.db* "$BACKUP_DIR"/ || fail "DB backup failed"
echo "    $BACKUP_DIR"

echo "==> [3/7] Helm upgrade with cutover=true (image vivitel-vps:${TAG})"
helm upgrade --install "$RELEASE" "$CHART" --namespace "$NS" \
  --set cutover=true --set global.image.tag="$TAG" \
  --wait --timeout 6m || fail "helm upgrade did not become ready"
kubectl -n "$NS" get pods -o wide

echo "==> [4/7] Smoke test every module through the ingress (NodePort ${NODEPORT})"
check() {
  local path="$1" want="$2"
  local code
  code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 15 -H "Host: ${API_HOST}" "http://127.0.0.1:${NODEPORT}${path}")
  echo "    ${path} -> ${code}"
  [[ "$code" =~ $want ]] || fail "${path} returned ${code}"
}
check /health/ready '^200$'
check /health/live '^200$'
check /telemetry/history '^(200|400|401|403)$'   # analyse: route exists (auth may reject)
check /reports/archive '^(200|400|401|403)$'     # analyse
check /rbac/roles '^(200|400|401|403|404)$'      # control
check /d1/assets '^(200|400|401|403)$'           # track
code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 10 --http1.1 -H "Host: ${API_HOST}" \
  -H "Connection: Upgrade" -H "Upgrade: websocket" -H "Sec-WebSocket-Version: 13" \
  -H "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==" "http://127.0.0.1:${NODEPORT}/ws")
echo "    /ws upgrade -> ${code}"
[[ "$code" =~ ^(101|400|401)$ ]] || fail "/ws returned ${code}"

echo "==> [5/7] Device TCP ports on the host"
sleep 5
for port in $DEVICE_PORTS; do
  ss -ltn | grep -q ":${port}\b" || fail "device port ${port} not listening"
done
echo "    ${DEVICE_PORTS} listening"

echo "==> [6/7] Point Caddy at the ingress (TLS stays on Caddy)"
[ -f "$CADDY_BACKUP" ] || cp -a "$CADDYFILE" "$CADDY_BACKUP"
sed 's#reverse_proxy 127\.0\.0\.1:8787#reverse_proxy 127.0.0.1:'"${NODEPORT}"'#' "$CADDY_BACKUP" > "$CADDYFILE"
# Local compatibility listener: anything on this host that still calls :8787 reaches the cluster.
cat >> "$CADDYFILE" <<EOF

http://127.0.0.1:8787 {
    bind 127.0.0.1
    reverse_proxy 127.0.0.1:${NODEPORT} {
        header_up Host ${API_HOST}
    }
}
EOF
caddy validate --config "$CADDYFILE" --adapter caddyfile || fail "Caddyfile invalid"
systemctl reload caddy || fail "caddy reload failed"

echo "==> [7/7] Public checks"
sleep 3
code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 15 "https://${API_HOST}/health/ready")
echo "    https://${API_HOST}/health/ready -> ${code}"
[ "$code" = "200" ] || fail "public health returned ${code}"

echo
echo "Cutover complete. Kubernetes now serves ${API_HOST}."
echo "DB backup: ${BACKUP_DIR}   Rollback: bash ${HERE}/rollback-on-vps.sh"
