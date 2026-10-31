#!/usr/bin/env bash
# Return traffic to the systemd API. Safe to run at any point of a cutover.
# Run ON the VPS as root:  bash rollback-on-vps.sh
set -uo pipefail

NS="${VIVITEL_NS:-vivitel}"
CADDYFILE=/etc/caddy/Caddyfile
BACKUP=/opt/Vivitel-k8s/Caddyfile.pre-k8s
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml

echo "==> Stop app pods (releases SQLite and device TCP hostPorts)"
if command -v kubectl >/dev/null 2>&1 && kubectl get ns "$NS" >/dev/null 2>&1; then
  kubectl -n "$NS" delete hpa --all --ignore-not-found
  kubectl -n "$NS" scale deploy -l app.kubernetes.io/managed-by=Helm --replicas=0
  kubectl -n "$NS" wait --for=delete pod -l vivitel.io/service --timeout=120s || true
fi

echo "==> Restore Caddy -> 127.0.0.1:8787"
if [ -f "$BACKUP" ]; then
  cp -a "$BACKUP" "$CADDYFILE"
  caddy validate --config "$CADDYFILE" --adapter caddyfile && systemctl reload caddy
fi

echo "==> Start systemd API"
systemctl enable --now vivi-telematic
for i in $(seq 1 30); do
  curl -fsS -o /dev/null http://127.0.0.1:8787/health/ready && break
  sleep 2
done
curl -fsS -o /dev/null -w "local /health/ready -> %{http_code}\n" http://127.0.0.1:8787/health/ready || echo "local health FAILED"
curl -fsS -o /dev/null -w "public /health/ready -> %{http_code}\n" https://vps-api.vivitelematics.ca/health/ready || echo "public health FAILED"
ss -ltn | grep -E ":(5013|5015|5021|5027)\b" || echo "WARNING: device TCP ports not listening"
echo "Rollback done."
