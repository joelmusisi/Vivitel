# Database backup

`vivitel-backup.timer` on the VPS runs daily at 01:30 UTC. Source: `scripts/vps-backup/`.

- Copies `vivi.db`, `traccar-positions.db` and `support-tickets.db` while the app runs, and checks each one.
- Keeps 14 days in `/var/backups/vivitel` and every copy in the private bucket `Vivi-Reports/database-backups/`.
- Not included: `.env.vps` (keys and passwords), the PostgreSQL mirror, and camera media.

Check it: `systemctl list-timers vivitel-backup.timer` and `journalctl -u vivitel-backup -n 20`.
Run it now: `systemctl start vivitel-backup`.

## Restore (replaces live data: agree it first)

1. Unpack the chosen copy into an empty folder and run `sqlite3 vivi.db 'pragma integrity_check;'`.
2. `systemctl stop vivi-telematic`
3. Move the current `data/*.db`, `*.db-wal` and `*.db-shm` files aside; do not delete them.
4. Copy the restored `.db` files into `/opt/Vivitel/backend/data`, then `chown node:node` them.
5. `systemctl start vivi-telematic` and check `/health`.
