# Moving the VPS to the new Interserver server (December 2026)

| | Old | New |
|---|---|---|
| Address | 162.35.186.103 | 69.169.102.29 (vps3926220) |
| Login | `root`, key `~/.ssh/interserver_ed25519` | same |
| State | Unreachable since 10 December 2026 (no ping, SSH or web) | Prepared, service off |

## Prepared on the new server (10 December 2026)

- Ubuntu 26.04, Node 22.22, npm 9, Caddy 2.6 (off, no config yet), sqlite3, ufw.
- Firewall: only SSH (22) open.
- User `node`; app code of v2.56.35 in `/opt/Vivitel/backend`, built (`build/vps_server.js`).
- `vivi-telematic.service` installed from `backend/vps.service`, **disabled**.
- Test run on port 18787 with an empty temporary database: `/health` and `/health/ready` answered 200. The test data was deleted.

Nothing points at the new server yet: no DNS change, no device traffic.

## Only on the old server

The VPS SQLite database is the only master copy (assets, bindings, alerts, config, telemetry). No other copy was found. Also only there:

- `/opt/Vivitel/backend/data/` (database), `reports-archive/`, `telemetry-archive/`, `camera-recordings/`, `device-artifacts/`, `teltonika/`
- `/opt/Vivitel/backend/.env.vps` (the local copy holds only the B2 keys)
- The Caddy configuration (TLS for `vps-api.vivitelematics.ca`, upstreams 8787 and 8788)
- `vivi-telematic-secondary.service` (port 8788), if present
- The Traccar server (`traccar.vivitelematics.ca`, port 6574) with its own database and device ports
- Valkey, PostgreSQL mirror, if installed

## Switch-over, once the old server answers

1. On the old server, list what runs and listens: `systemctl list-units --type=service --state=running`, `ss -ltnup`, `cat /etc/caddy/Caddyfile`. Install the same extras on the new server.
2. First copy while the old one keeps running: `rsync -aH` of `/opt/Vivitel/backend/{data,reports-archive,telemetry-archive,camera-recordings,device-artifacts,teltonika,.env.vps}`, the secondary unit, the Caddyfile and Traccar's folder.
3. Stop `vivi-telematic` (and the secondary and Traccar) on the old server, then rsync again so the database is complete and consistent.
4. On the new server: `chown -R node:node /opt/Vivitel`, open the device ports and 80/443 in ufw, start the services, check `/health`, `/health/ready`, `/health/tcp`, `/health/jt808`.
5. Point the DNS-only A records `vps-api.vivitelematics.ca` and `traccar.vivitelematics.ca` at 69.169.102.29.
6. Trackers send to 162.35.186.103 by address (`DEVICE_SERVER_DOMAIN` in `backend/wrangler.toml`, default in `frontend/src/pages/manage/Bindings.tsx`). Either Interserver moves that address to the new server, or every tracker is reconfigured and those two values are changed and deployed.
7. Change `$Server` in `deploy-vps-backend-safe.ps1` and the staged deploy's notice host to the new address.
8. Keep the old server, untouched, until the new one has run correctly for some days.
