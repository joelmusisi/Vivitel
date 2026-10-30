#!/usr/bin/env bash
# Undo setup-lb-on-vps.sh: Caddy back to the single primary, secondary stopped and disabled.
set -uo pipefail
CADDYFILE=/etc/caddy/Caddyfile
CADDY_BACKUP=/opt/Vivitel/lb/Caddyfile.pre-lb

if [ -f "$CADDY_BACKUP" ]; then
  cp -a "$CADDY_BACKUP" "$CADDYFILE"
  caddy validate --config "$CADDYFILE" --adapter caddyfile >/dev/null && systemctl reload caddy
fi
systemctl disable --now vivi-telematic-secondary.service 2>/dev/null || true
curl -s -o /dev/null -w "public /health/ready -> %{http_code}\n" --max-time 15 https://vps-api.vivitelematics.ca/health/ready
