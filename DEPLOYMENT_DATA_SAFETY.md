# Deployment data safety

User settings (libraries, bindings, configuration groups, RBAC, assets, hierarchy, report favorites, and related data) are **intentional production state**. Routine deploys must **never** delete, reset, or overwrite them.

Every npm deployment entry point runs `scripts/Test-DeploymentDataSafety.ps1` first. The deployment is blocked if the D1 credential binding drifts, a Cloudflare KV binding is reintroduced, destructive data commands are added to deploy hooks, or VPS data-preservation safeguards are removed.

## What deploy scripts do (safe by design)

| Command | Changes | Does **not** touch |
|--------|---------|-------------------|
| `npm run deploy` / `deploy:cloudflare` | Worker code, static frontend (`dist`) | Cloudflare **D1** contents and **R2** |
| `npm run deploy:worker` | Worker bundle only | D1 contents |
| `npm run deploy:frontend` | Pages static files only | Server data |
| `npm run deploy:vps` | VPS app code (`build/`, `node_modules`) | Remote **`data/`** SQLite, `.env.vps`, `teltonika/` |

VPS rollout uses `deploy-vps-backend-safe.ps1`: copies live `data/` and `.env.vps` into the new stage, smoke-tests, swaps binaries, rolls back on failure. The deploy tarball **excludes** local `backend/data` and `backend/.env.vps`.

Frontend deploy only removes and rebuilds **`dist/`** (compiled JS/CSS). That is not user configuration.

## Staged deploy (one module at a time)

`npm run deploy:staged` prints the plan and uploads nothing. `npm run deploy:staged -- --execute` runs it:

1. **vps-api**: data-safety check, backend typecheck and tests, `build:vps`, then `deploy-vps-backend-safe.ps1 -SkipLocalBuild`. Checks `/health`, `/health/ready` and `/health/maintenance` on the VPS.
2. **telemetry-ingest**: nothing to upload, because the TCP listeners run inside the VPS process. Checks `/health/tcp` and `/health/jt808`.
3. **worker-api**: typecheck, a `wrangler deploy --dry-run`, then `npm run deploy`. Checks Worker `/health` and `/health/maintenance`, checks that the deliver and rbac routes answer, and checks `/health` on every regional host.
4. **frontend**: typecheck, tests and build (which runs the Pages bundle check), then the Pages deploy. On every regional host, checks that every asset the live page references loads.

The run stops at the first failed gate, upload or check. Modules after that one stay on the previous version, and a log is written to `deploy/logs/`. Resume with `--from <module>` or run a single module with `--only <module>`.

**Software-update notice**: with `VIVI_VPS_API_KEY` set, the run turns on one global flag (VPS `kv_store` row `system:maintenance:v1`, tenant `__system__`) before the first module and clears it only after the last module passes its checks. If a run fails, the notice stays on until `--clear-notice` is run or it expires on its own (3 hours by default, 12 at most). The login page shows a light-blue box and the header shows a red pill. Both read the public `GET /health/maintenance`, which never blocks sign-in: when the flag store is down, the endpoint reports the notice as off, or as the last known value.

## Where settings live

- **Cloudflare Worker**: D1 (`VIVI_D1`) is reserved for authentication and access-control tables (users, roles, permissions, and assignments). Worker operational SQL and KV-compatible calls are routed to the VPS API; there is no Cloudflare KV binding. Legacy operational rows and KV keys are intentionally left untouched and are not read as fallback data.
- **VPS**: SQLite under `DB_PATH` (production: `/opt/Vivitel/backend/data`) is authoritative for operational SQL, Worker key-value data, telemetry, and report archive metadata. Worker storage endpoints require the configured API key and an internal-forwarding header. Optional Valkey is a cache, not the source of truth. Generated report snapshots stay on VPS for 90 days, are copied and read-back verified in the `Vivi-Reports` B2 bucket, and remain on VPS after archival.
- **Realtime migration status**: the Worker forwards `/ws`, `/stream/ws`, and `/realtime/ws` upgrades to the VPS WebSocket hub through `vps-api.vivitelematics.ca` (production since 2026-10-22). The Worker var `REALTIME_WS_VPS_REGIONS` picks the hub per region (`"*"`, a list such as `"za,uk"`, or `"none"`), and a failed VPS upgrade falls back to the `ViviRealtimeHub` Durable Object; see `docs/realtime-vps-rollout.md`. Scheduled Worker jobs and their D1-backed job queues have not yet been migrated. Keep existing Worker Durable Object/cron bindings and migrations until scheduled replacements and production cutover checks are complete.
- **Browser**: `localStorage` caches (bindings, assets, org ribbon). Deploy may ship new UI code; the app **must not** treat empty API responses as “delete my settings” (see `api.ts` binding guard).

## Rules for anyone deploying

1. **Never** run destructive Wrangler/D1/R2 commands against production unless doing a documented disaster recovery with backups:
   - `wrangler d1 delete`, `d1 execute` with `DROP`/`DELETE` without a `WHERE` tenant scope
   - Replacing `database_id` in `wrangler.toml` with a new empty database
2. **Never** bundle or overwrite production `backend/data` from a developer machine.
3. On VPS, keep **`REQUIRE_PERSISTENT_DB=true`** so the server refuses to start in in-memory mode (which would lose data on restart).
4. Keep **`ALLOW_ADMIN_BOOTSTRAP=false`** in production (`wrangler.toml` / env) unless actively recovering admin access.
5. Do **not** run one-off seed scripts (`backend/scripts/seed_assets_for_imeis.ps1`, etc.) against production without explicit approval.
6. Schema changes must be **additive only**: `CREATE TABLE IF NOT EXISTS`, `ALTER TABLE` with try/catch for existing columns — no table drops on startup.

## Application behaviour after deploy

- Startup migrations add tables/columns; they do not truncate user tables.
- Loading Libraries/Reports must not auto-save “cleanup” to VPS SQLite/localStorage except for **known legacy demo** rows only; keep empty-server → cached-bindings guard.
- **Never** write bundled/default library seeds into VPS storage because a VPS GET failed or returned empty after deploy — that overwrites real user settings.
- Binding reads keep the last good cache when the server returns an empty list (cold start / transient errors).
- Binding **purge** APIs (`purge=1`) are explicit user/admin actions — not part of deploy.

## Deploy pipeline guarantees

| Layer | Guarantee |
|-------|-----------|
| `Test-DeploymentDataSafety.ps1` | Blocks deploy scripts that delete D1/Pages/R2 or drop tables; verifies matching D1 IDs and no KV bindings; requires VPS `data/` copy |
| Pages (`deploy-pages.ps1`) | Deletes only local `dist/` before rebuild — not Cloudflare project settings |
| Worker (`wrangler deploy`) | Uploads Worker code only — does not migrate/wipe D1 |
| VPS (`deploy-vps-backend-safe.ps1`) | Copies live `data/` + `.env.vps` into the new stage; never ships local `backend/data` |

## If settings seem missing after deploy

1. Confirm the same **tenant** and **site** are selected in the org ribbon.
2. Check API health and tenant header (`x-tenant-id`).
3. For VPS, verify `/health` reports `storage.mode = "sqlite"` and the correct `DB_PATH`.
4. Do not run purge or bootstrap endpoints to “fix” the UI — that can make things worse.
5. Soft-refresh the app; do **not** clear site data / localStorage as a first step.

## Related docs

- `backend/README.deploy.md` — VPS env and persistence
- `AGENTS.md` — scope isolation (per-site settings)
