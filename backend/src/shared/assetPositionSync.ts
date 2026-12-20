import { isDrivingFix } from "./lastTrip";
import type { StoredTraccarPosition } from "./traccarTrips";

/**
 * Puts positions forwarded by Traccar on the vehicle records, so Last Position and Last Trip are right
 * even when nobody has the app open. Positions are collected and written together every few seconds:
 * the work grows with the number of vehicles reporting, not with the number of positions.
 */

const KNOTS_TO_KPH = 1.852;
const ASSET_MAP_TTL_MS = 60_000;
/** Records written per run; the rest wait for the next one, so other requests are never held up. */
const MAX_PER_FLUSH = 500;

type Pending = { last: StoredTraccarPosition; lastDriveMs: number };
type Row = { id: string; tenant_id: string; device: unknown };

const isDriving = (p: StoredTraccarPosition) => isDrivingFix({ speed: p.speed * KNOTS_TO_KPH, ignition: p.ignition });
const ms = (value: unknown) => Date.parse(String(value ?? "")) || 0;

export function createAssetPositionSync(db: any, now: () => number = Date.now) {
  const pending = new Map<number, Pending>();
  let assetsByDevice = new Map<number, Array<{ id: string; tenantId: string }>>();
  let mapReadAt = 0;

  const readAssets = () => {
    const next = new Map<number, Array<{ id: string; tenantId: string }>>();
    // Streamax units and standalone cameras have their own position source.
    const rows = db
      .prepare(
        `SELECT id, tenant_id, json_extract(data, '$.traccarDeviceId') AS device FROM assets
         WHERE json_valid(data) AND json_extract(data, '$.traccarDeviceId') IS NOT NULL
           AND IFNULL(json_extract(data, '$.devicePlatform'), '') <> 'streamax'
           AND LOWER(IFNULL(json_extract(data, '$.standaloneMode'), '')) NOT IN ('yes', 'true', '1')`
      )
      .all() as Row[];
    for (const row of rows) {
      const device = Math.trunc(Number(row.device));
      if (!(device > 0)) continue;
      next.set(device, [...(next.get(device) ?? []), { id: row.id, tenantId: row.tenant_id }]);
    }
    assetsByDevice = next;
    mapReadAt = now();
  };

  const write = (batch: Array<[number, Pending]>) => {
    const read = db.prepare(
      "SELECT json_extract(data, '$.lastSeen') AS seen, json_extract(data, '$.lastPosition') AS position, json_extract(data, '$.lastTrip') AS trip FROM assets WHERE id = ? AND tenant_id = ?"
    );
    // json_patch changes only these fields, so an edit saved by a user at the same moment is kept.
    const update = db.prepare("UPDATE assets SET data = json_patch(data, ?), updated_at = ? WHERE id = ? AND tenant_id = ?");
    let written = 0;
    for (const [device, { last, lastDriveMs }] of batch) {
      for (const asset of assetsByDevice.get(device) ?? []) {
        const stored = read.get(asset.id, asset.tenantId) as { seen: unknown; position: unknown; trip: unknown } | undefined;
        if (!stored) continue;
        const patch: Record<string, unknown> = {};
        if (last.fixMs > Math.max(ms(stored.seen), ms(stored.position))) {
          const at = new Date(last.fixMs).toISOString();
          const speed = Math.round(last.speed * KNOTS_TO_KPH * 10) / 10;
          Object.assign(patch, {
            lastSeen: at,
            lastPosition: at,
            lat: last.lat,
            lng: last.lon,
            lon: last.lon,
            gps: `${last.lat.toFixed(6)}, ${last.lon.toFixed(6)}`,
            speed,
            movement: speed > 5 ? "moving" : "stationary",
            ...(typeof last.ignition === "boolean" ? { ignition: last.ignition } : {}),
            ...(last.address ? { lastLocation: last.address, location: last.address, locationName: last.address } : {})
          });
        }
        if (lastDriveMs > ms(stored.trip)) patch.lastTrip = new Date(lastDriveMs).toISOString();
        if (!Object.keys(patch).length) continue;
        written += update.run(JSON.stringify(patch), new Date(now()).toISOString(), asset.id, asset.tenantId).changes;
      }
    }
    return written;
  };

  return {
    add(positions: StoredTraccarPosition[]) {
      for (const position of positions) {
        // A tracker with a wrong clock must not block every later position.
        if (position.fixMs > now() + 10 * 60_000) continue;
        const current = pending.get(position.deviceId);
        const driveMs = isDriving(position) ? position.fixMs : 0;
        if (!current) {
          pending.set(position.deviceId, { last: position, lastDriveMs: driveMs });
          continue;
        }
        if (position.fixMs > current.last.fixMs) current.last = position;
        current.lastDriveMs = Math.max(current.lastDriveMs, driveMs);
      }
    },
    /** Write what has been collected; returns how many records changed. */
    flush(): number {
      if (!pending.size) return 0;
      if (now() - mapReadAt > ASSET_MAP_TTL_MS) readAssets();
      const batch = [...pending].slice(0, MAX_PER_FLUSH);
      const run = typeof db.transaction === "function" ? db.transaction(write) : write;
      const written = run(batch) as number;
      // Only after a good write: a busy database leaves them for the next run.
      for (const [device, item] of batch) if (pending.get(device) === item) pending.delete(device);
      return written;
    }
  };
}
