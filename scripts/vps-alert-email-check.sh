#!/usr/bin/env bash
# Read-only check of the VPS for the "users set notifications but get no emails" problem.
# Run on the VPS as root:   bash scripts/vps-alert-email-check.sh
# It changes nothing. It prints setting NAMES only, never their values.
set -u
APP=/opt/Vivitel/backend
ENV_FILE=$APP/.env.vps
DB=$APP/data/vivi.db

echo "== Server"
hostname; hostname -I 2>/dev/null | awk '{print "addresses:", $0}'
systemctl is-active vivi-telematic 2>/dev/null | sed 's/^/vivi-telematic: /'
systemctl is-active vivi-telematic-secondary 2>/dev/null | sed 's/^/vivi-telematic-secondary: /'
systemctl is-active traccar 2>/dev/null | sed 's/^/traccar: /'
systemctl is-active caddy 2>/dev/null | sed 's/^/caddy: /'
systemctl is-active valkey-server redis-server 2>/dev/null | head -1 | sed 's/^/valkey\/redis: /'

echo; echo "== Settings in $ENV_FILE (names only)"
if [ -f "$ENV_FILE" ]; then
  for key in TRACCAR_BASE_URL TRACCAR_USERNAME TRACCAR_PASSWORD TRACCAR_TOKEN TRACCAR_FORWARD_KEY \
             RESEND_API_KEY MAIL_FROM MAIL_FROM_NAME API_KEY WORKER_API_KEY VALKEY_URL DATABASE_URL \
             PG_MIRROR_DATABASE_URL VIVI_SINGLETON_JOBS APP_BASE_URL; do
    if grep -qE "^[[:space:]]*${key}=.+" "$ENV_FILE"; then echo "  set      $key"; else echo "  MISSING  $key"; fi
  done
  grep -oE "^B2_[A-Z_]+" "$ENV_FILE" | sort -u | sed 's/^/  set      /'
else
  echo "  $ENV_FILE does not exist: copy it from the old server (162.35.186.103)."
fi

echo; echo "== Health"
for p in /health/ready /health/tcp; do
  printf '%s ' "$p"; curl -s -m 10 "http://127.0.0.1:8787$p" | head -c 300; echo
done

echo; echo "== Traccar from this server"
curl -s -m 10 -o /dev/null -w "local :8082 /api/server -> HTTP %{http_code}\n" http://127.0.0.1:8082/api/server
curl -s -m 10 -o /dev/null -w "traccar.vivitelematics.ca -> HTTP %{http_code}\n" http://traccar.vivitelematics.ca/api/server
if [ -f /opt/traccar/conf/traccar.xml ]; then
  echo "traccar.xml forwarding entries:"
  grep -oE "key='(forward|event\.forward|notificator|mail)[^']*'" /opt/traccar/conf/traccar.xml | sort -u | sed 's/^/  /'
fi

echo; echo "== Database"
if command -v sqlite3 >/dev/null && [ -f "$DB" ]; then
  ls -la "$DB"
  echo "Traccar outbox by status:"
  sqlite3 "$DB" "SELECT status, job_type, COUNT(*) FROM traccar_outbox GROUP BY 1,2;" 2>&1 | sed 's/^/  /'
  echo "Latest outbox errors:"
  sqlite3 "$DB" "SELECT updated_at, job_type, substr(last_error,1,120) FROM traccar_outbox WHERE last_error IS NOT NULL AND last_error <> '' ORDER BY updated_at DESC LIMIT 5;" 2>&1 | sed 's/^/  /'
else
  echo "  sqlite3 or $DB missing"
fi

echo; echo "== Recent errors in the service log"
journalctl -u vivi-telematic --since "-6 hours" --no-pager 2>/dev/null | grep -iE "error|fail|not configured|alert|resend|mail" | tail -25
