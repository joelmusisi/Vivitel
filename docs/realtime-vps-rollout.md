# Live tracking WebSocket on the VPS: rollout and rollback

Phase 2 of the Cloudflare → VPS migration. It covers Live Tracking, Streams and the Support Centre (`/ws`, `/stream/ws`, `/realtime/ws`).

## How it works

```
browser ──wss──▶ api.vivitelematics.ca (Worker: checks the session token, sets tenant + user)
                   ├─ region on VPS ─▶ vps-api.vivitelematics.ca (Cloudflare proxy) ─▶ VpsRealtimeHub
                   │                     └─ upgrade fails (VPS down, 401, 5xx) ─▶ Durable Object
                   └─ region on DO ──▶ ViviRealtimeHub Durable Object (per tenant)
```

The browser always connects to the Worker host. The Worker checks the token and forwards the upgrade, so the VPS never needs the login database (that is phase 5).

Why the Worker forwards instead of the browser connecting to `vps-api` directly:

- **Messages take the same path either way.** Once the socket is open, frames go browser → Cloudflare edge → VPS whether or not a Worker started the connection. Cloudflare pipes a forwarded socket. The Worker does no work per message and is billed only for the opening request.
- **Only the handshake is slower.** The Worker checks the token on connect, which adds about 50–200 ms once per connection. Connecting directly would save that, but the VPS would have to verify session tokens itself, and those still live in D1.
- **The fallback needs the Worker.** Only the Worker can send a socket to the Durable Object when the VPS fails.

## The flag

`REALTIME_WS_VPS_REGIONS` in `backend/wrangler.toml` `[vars]`:

| Value | Effect |
|-------|--------|
| `"*"` (current) | Every region on the VPS hub |
| `"za"`, `"za,uk"` | Only those regions on the VPS hub; the others on the Durable Object |
| `"none"` (or `""`) | Every region on the Durable Object (full rollback) |
| var missing | Same as `"*"`, so a deploy never silently moves production |

Region ids are those in `backend/src/shared/regionServers.ts`. To check what a region uses:

```bash
curl -s https://api.vivitelematics.ca/realtime/ping
```

The reply includes `region` (taken from the request) and `wsHub` (`vps` or `do`).

The Worker has forwarded every region to the VPS since 2026-10-22, and the ping returned `"hub":true` on 2026-11-01. So "turning it on" is already done. This branch adds the switch back, the automatic fallback and the fixes below.

## What this branch changes

- **Worker:** adds the per-region flag. A failed VPS upgrade now falls back to the Durable Object; before, the user got a 502 and no live map.
- **Both hubs:** a verified user can no longer switch to another user id in `subscribe` or `support.heartbeat`. Before, a user could read another user's in-app alerts or mark another agent online.
- **VPS hub:** reads Traccar once per 5-second tick for all sockets. Before, it read once per socket, which is about 200 requests/s to Traccar at 500 users.
- **VPS hub:** sends `streams.events`, `support.snapshot` and `support.conversation` only when they change, like the Durable Object. Before, it sent all three to every socket every 5 s. Idle sockets still get `tick`.
- **Durable Object fallback:** now filters live positions, telemetry, stream events and alerts by tenant and site, the same as the VPS hub. Before, it sent every device on the shared Traccar server to every tenant. This had to be fixed before the fallback could be used.
- **Durable Object fallback:** reads chat from VPS realtime state, where the Worker writes it now, with KV as the older fallback.
- **Frontend (`realtimeWs.ts`):** reconnects use jitter, so a VPS restart doesn't bring every tab back in the same second. Backoff resets only after a socket stays open for 15 s, so a hub that accepts and then drops sockets isn't retried every second. If the socket is down, pages still fall back to REST polling as before.

## Rollout checklist

Deploy order: **VPS first** (`npm run deploy:vps`), then the **Worker** (`npm run deploy:worker`), then the **frontend** (`npm run deploy:frontend`). All three deploy code only, and none touches D1, KV or VPS `data/`. The Worker keeps `REALTIME_WS_VPS_REGIONS = "*"`, so nothing moves.

To move regions one at a time (for example after a rollback):

1. Set `REALTIME_WS_VPS_REGIONS = "za"` (one region), deploy the Worker, and check `/realtime/ping` from that region's site.
2. In that region, open Live Tracking. The map should update within about 5 s. DevTools → Network → WS should show `ready`, `subscribed`, then `live.positions` frames.
3. Check scope: a site user sees only their site's vehicles, and another tenant's devices never appear.
4. Open the Support Centre with two agents. Each shows as online, and a new chat message arrives without a refresh.
5. Open Streams and trigger an event (for example, ignition). It should appear within about 15 s.
6. Watch for 24 h, then add the next region (`"za,uk"`, and so on). Finish with `"*"`.

## What to watch

- **Worker logs** (`wrangler tail`, read-only): lines starting with `[realtime] VPS hub refused the upgrade` or `[realtime] VPS hub unreachable`. A few during a VPS restart are normal. Steady lines mean users are on the fallback.
- **VPS:** `journalctl -u vps` CPU and memory, and open sockets (`ss -tn state established '( sport = :8787 )' | wc -l`). Expect about one socket per open browser tab.
- **Traccar load:** with this branch, about one `/api/positions` request per 5 s in total. Many per second means the shared fetch is not working.
- **Users:** "map frozen" reports, or a status indicator stuck on reconnecting.

## Rollback

1. Set `REALTIME_WS_VPS_REGIONS = "none"` (or remove only the bad region from the list) and run `npm run deploy:worker`. This is a code-only deploy.
2. New sockets go to the Durable Object right away. Open tabs move over on their next reconnect, or the user can reload.
3. Nothing needs undoing on the VPS, and no data moves: both hubs read the same VPS data.

Keep the `REALTIME_HUB` Durable Object binding and its `[[migrations]]` in `wrangler.toml` until every region has run on the VPS hub for a few weeks. Removing them deletes the fallback.

## Known gaps (not blocking)

- The Support Centre agent list on the VPS hub comes from the VPS RBAC copy (`listSupportDeskAgents`). If the list is empty on the VPS hub but full on the Durable Object, the RBAC user copy has not reached the VPS (phase 5).
- Both hubs show the Support Centre agent list (VIVI's own desk) to every tenant. This is unchanged and is by design.
