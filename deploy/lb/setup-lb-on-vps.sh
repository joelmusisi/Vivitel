#!/usr/bin/env bash
# Load balancing without Kubernetes (single small VPS):
#   primary   vivi-telematic.service            :8787  device TCP ports, WebSocket hub, timers
#   secondary vivi-telematic-secondary.service  :8788  same build/DB, VIVI_TCP_INGEST=false, VIVI_SINGLETON_JOBS=false
# Caddy pins stateful routes to the primary and spreads everything else over both
# with active health checks, so one instance can restart while the other serves.
# Run ON the VPS as root:  bash setup-lb-on-vps.sh      Undo: bash rollback-lb-on-vps.sh
set -euo pipefail

MAIN_UNIT=/etc/systemd/system/vivi-telematic.service
SECONDARY_UNIT=/etc/systemd/system/vivi-telematic-secondary.service
CADDYFILE=/etc/caddy/Caddyfile
BACKUP_DIR=/opt/Vivitel/lb
CADDY_BACKUP="$BACKUP_DIR/Caddyfile.pre-lb"
SECONDARY_PORT=8788

fail() { echo "!! $*" >&2; echo "!! Rolling back..." >&2; bash "$(dirname "$0")/rollback-lb-on-vps.sh" || true; exit 1; }

mkdir -p "$BACKUP_DIR"
[ -f "$CADDY_BACKUP" ] || cp -a "$CADDYFILE" "$CADDY_BACKUP"
grep -q "reverse_proxy 127.0.0.1:8787" "$CADDY_BACKUP" || { echo "ABORT: unexpected Caddyfile; not touching it" >&2; exit 1; }
curl -fsS -o /dev/null http://127.0.0.1:8787/health/ready || { echo "ABORT: primary is not healthy" >&2; exit 1; }

echo "==> [1/4] Secondary unit (cloned from the primary unit)"
# The primary unit was written on Windows (CRLF); normalise the copy before matching lines.
sed -e 's/\r$//' \
    -e 's/^Description=.*/Description=Vivi Telematics VPS API (secondary, load-balanced)/' \
    -e "s/^Environment=PORT=8787$/Environment=PORT=${SECONDARY_PORT}/" \
    "$MAIN_UNIT" > "$SECONDARY_UNIT"
grep -q "^Environment=PORT=${SECONDARY_PORT}$" "$SECONDARY_UNIT" || fail "could not set secondary PORT"
# Insert flags under [Service]; .env.vps does not set these keys.
sed -i "/^\[Service\]/a Environment=VIVI_TCP_INGEST=false\nEnvironment=VIVI_SINGLETON_JOBS=false\nMemoryMax=600M" "$SECONDARY_UNIT"
systemctl daemon-reload
systemctl enable --now vivi-telematic-secondary.service

echo "==> [2/4] Wait for secondary health"
for i in $(seq 1 45); do curl -fsS -o /dev/null "http://127.0.0.1:${SECONDARY_PORT}/health/ready" && break; sleep 2; done
curl -fsS -o /dev/null "http://127.0.0.1:${SECONDARY_PORT}/health/ready" || fail "secondary not healthy"
# Secondary must not have grabbed device ports.
pid=$(systemctl show vivi-telematic-secondary -p MainPID --value)
if ss -ltnp | grep -E ":(5013|5015|5021|5027)\b" | grep -q "pid=${pid},"; then fail "secondary bound device ports"; fi

echo "==> [3/4] Caddy: pin stateful routes to primary, balance the rest"
cat > "$CADDYFILE" <<'EOF'
vps-api.vivitelematics.ca {
    # Stateful on the primary: WebSocket hub + live notify, device sessions, live ingest, camera/intercom, support chat.
    @primary path /ws* /stream* /realtime* /operational/realtime* /ingest* /device* /intercom* /camera* /admin* /support* /downloads* /history/traccar/status
    handle @primary {
        reverse_proxy 127.0.0.1:8787
    }
    handle {
        reverse_proxy 127.0.0.1:8787 127.0.0.1:8788 {
            lb_policy least_conn
            lb_try_duration 10s
            lb_try_interval 250ms
            health_uri /health/ready
            health_interval 5s
            health_timeout 3s
            health_status 200
            fail_duration 30s
            max_fails 3
        }
    }
}
EOF
caddy validate --config "$CADDYFILE" --adapter caddyfile >/dev/null || fail "Caddyfile invalid"
systemctl reload caddy || fail "caddy reload failed"

echo "==> [4/4] Checks"
sleep 3
code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 15 https://vps-api.vivitelematics.ca/health/ready)
echo "    public /health/ready -> $code"
[ "$code" = "200" ] || fail "public health $code"
ss -ltn | grep -cE ":(5013|5015|5021|5027)\b" | xargs -I{} echo "    device ports listening: {}/4"
echo "Load balancer active. Undo: bash $(dirname "$0")/rollback-lb-on-vps.sh"
