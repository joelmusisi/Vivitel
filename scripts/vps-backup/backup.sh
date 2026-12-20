#!/usr/bin/env bash
# Daily copy of the live SQLite databases: 14 days on this server, and every copy in private Backblaze storage.
# Nothing is ever deleted from Backblaze. Install with install.sh; restore steps are in docs/DATABASE_BACKUP.md.
set -euo pipefail
umask 077
DATA=/opt/Vivitel/backend/data
OUT=/var/backups/vivitel
KEEP_DAYS=14
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
WORK=$(mktemp -d "$OUT/.work.XXXXXX")
trap 'rm -rf "$WORK"' EXIT

for db in vivi traccar-positions support-tickets; do
  sqlite3 "$DATA/$db.db" ".timeout 30000" ".backup '$WORK/$db.db'"
  [ "$(sqlite3 "$WORK/$db.db" 'pragma integrity_check;')" = ok ] || { echo "$db copy is damaged" >&2; exit 1; }
done
[ "$(sqlite3 "$WORK/vivi.db" 'select count(*) from assets;')" -gt 0 ] || { echo "vivi copy has no assets" >&2; exit 1; }

FILE="$OUT/vivitel-$STAMP.tar.gz"
nice tar -C "$WORK" -czf "$FILE.part" vivi.db traccar-positions.db support-tickets.db
mv "$FILE.part" "$FILE"
nice node /opt/vivitel-backup/upload.cjs "$FILE"

# Only after a good new copy: drop local copies past their 14 days.
find "$OUT" -maxdepth 1 -type f -name 'vivitel-*.tar.gz' -mtime +"$KEEP_DAYS" -delete
echo "Backup $(basename "$FILE") $(stat -c %s "$FILE") bytes saved and uploaded"
