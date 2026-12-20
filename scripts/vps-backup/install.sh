#!/usr/bin/env bash
# Run on the VPS as root, from a folder holding these files. Does not touch or restart the app.
set -euo pipefail
cd "$(dirname "$0")"
install -d -o root -g root -m 755 /opt/vivitel-backup
install -m 755 backup.sh /opt/vivitel-backup/backup.sh
install -m 644 upload.cjs /opt/vivitel-backup/upload.cjs
install -d -o node -g node -m 700 /var/backups/vivitel
install -m 644 vivitel-backup.service vivitel-backup.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now vivitel-backup.timer
