#!/usr/bin/env bash
# Install Valkey (cache) and PostgreSQL (telemetry mirror) on the VPS and connect the app.
# Run on the VPS as root:   bash scripts/vps-install-valkey-postgres.sh
#
# - Both listen on 127.0.0.1 only; no firewall port is opened.
# - Passwords are generated here and written only to /opt/Vivitel/backend/.env.vps (mode 600).
# - Safe to run again: existing passwords and data are kept.
# - SQLite stays the source of truth; Postgres is a best-effort mirror, Valkey a cache.
set -euo pipefail

APP=/opt/Vivitel/backend
ENV_FILE=$APP/.env.vps
PG_DB=vivitel
PG_USER=vivitel

[ "$(id -u)" = 0 ] || { echo "Run as root."; exit 1; }
export DEBIAN_FRONTEND=noninteractive

echo "== Packages"
apt-get update -qq
if apt-cache show valkey-server >/dev/null 2>&1; then CACHE_PKG=valkey-server; else CACHE_PKG=redis-server; fi
apt-get install -y -qq "$CACHE_PKG" postgresql postgresql-contrib openssl >/dev/null
echo "installed: $CACHE_PKG, postgresql"

touch "$ENV_FILE"
cp -a "$ENV_FILE" "$ENV_FILE.bak.$(date +%Y%m%d%H%M%S)"
chmod 600 "$ENV_FILE"

get_env() { grep -E "^$1=" "$ENV_FILE" | tail -1 | cut -d= -f2- || true; }
set_env() {
  if grep -qE "^$1=" "$ENV_FILE"; then sed -i "s|^$1=.*|$1=$2|" "$ENV_FILE"; else echo "$1=$2" >> "$ENV_FILE"; fi
}
newpass() { openssl rand -hex 24; }   # hex: no characters that need URL-encoding

echo "== Valkey"
if [ "$CACHE_PKG" = valkey-server ]; then CONF=/etc/valkey/valkey.conf; SVC=valkey-server; else CONF=/etc/redis/redis.conf; SVC=redis-server; fi
VALKEY_PASS=$(get_env VALKEY_URL | sed -nE 's#^redis://:([^@]+)@.*#\1#p')
[ -n "$VALKEY_PASS" ] || VALKEY_PASS=$(newpass)
sed -i -E 's/^#?\s*bind .*/bind 127.0.0.1 -::1/' "$CONF"
sed -i -E 's/^#?\s*protected-mode .*/protected-mode yes/' "$CONF"
if grep -qE '^#?\s*requirepass ' "$CONF"; then
  sed -i -E "s/^#?\s*requirepass .*/requirepass $VALKEY_PASS/" "$CONF"
else
  echo "requirepass $VALKEY_PASS" >> "$CONF"
fi
grep -qE '^maxmemory ' "$CONF" || echo "maxmemory 256mb" >> "$CONF"
grep -qE '^maxmemory-policy ' "$CONF" || echo "maxmemory-policy allkeys-lru" >> "$CONF"
systemctl enable --now "$SVC" >/dev/null 2>&1
systemctl restart "$SVC"
CLI=$(command -v valkey-cli || command -v redis-cli)
REDISCLI_AUTH="$VALKEY_PASS" "$CLI" -h 127.0.0.1 ping
set_env VALKEY_URL "redis://:$VALKEY_PASS@127.0.0.1:6379"

echo "== PostgreSQL"
systemctl enable --now postgresql >/dev/null 2>&1
PG_PASS=$(get_env PG_MIRROR_DATABASE_URL | sed -nE 's#^postgresql://[^:]+:([^@]+)@.*#\1#p')
[ -n "$PG_PASS" ] || PG_PASS=$(newpass)
if sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='$PG_USER'" | grep -q 1; then
  sudo -u postgres psql -qc "ALTER ROLE $PG_USER WITH LOGIN PASSWORD '$PG_PASS'"
else
  sudo -u postgres psql -qc "CREATE ROLE $PG_USER WITH LOGIN PASSWORD '$PG_PASS'"
fi
sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='$PG_DB'" | grep -q 1 \
  || sudo -u postgres createdb -O "$PG_USER" "$PG_DB"
PGCONF=$(sudo -u postgres psql -tAc "SHOW config_file")
sed -i -E "s/^#?\s*listen_addresses\s*=.*/listen_addresses = 'localhost'/" "$PGCONF"
systemctl restart postgresql
PGPASSWORD="$PG_PASS" psql -h 127.0.0.1 -U "$PG_USER" -d "$PG_DB" -tAc "SELECT 'postgres ok'"
set_env PG_MIRROR_DATABASE_URL "postgresql://$PG_USER:$PG_PASS@127.0.0.1:5432/$PG_DB"

echo "== Restart the app"
chown node:node "$ENV_FILE" 2>/dev/null || true
systemctl restart vivi-telematic
systemctl is-active --quiet vivi-telematic-secondary 2>/dev/null && systemctl restart vivi-telematic-secondary || true
for _ in $(seq 1 30); do curl -sf -m 3 http://127.0.0.1:8787/health/ready >/dev/null && break; sleep 2; done

echo "== /health (cache and postgres)"
HEALTH=$(curl -s -m 10 http://127.0.0.1:8787/health || true)
[ -n "$HEALTH" ] || { echo "The app did not answer on :8787. Check: journalctl -u vivi-telematic -n 50"; exit 1; }
echo "$HEALTH" | python3 -c '
import sys, json
d = json.load(sys.stdin)
print("valkey connected:", d["cache"]["connected"], "| driver:", d["cache"]["driver"])
print("postgres enabled:", d["postgres"]["enabled"], "| reachable:", d["postgres"]["reachable"], "| events:", d["postgres"]["totalEvents"])
'
echo "Done. A backup of the previous settings file is next to $ENV_FILE (.bak.*)."
