import type { StoredTraccarPosition } from "./traccarTrips";

/**
 * Traccar positions forwarded (or backfilled) to the VPS, in their own SQLite file so
 * high-volume inserts never contend with vivi.db. Older days are archived to B2 (Track
 * bucket) and removed locally. Nothing here touches Cloudflare D1 or KV.
 */

export type TraccarPositionStore = {
  insert: (rows: StoredTraccarPosition[]) => number;
  readRange: (deviceId: number, fromMs: number, toMs: number) => StoredTraccarPosition[];
  /** The newest position, and the newest one at driving speed, since a time. At most two rows. */
  readLatest: (deviceId: number, sinceMs: number, drivingMinKnots: number) => StoredTraccarPosition[];
  coverage: (deviceIds: number[]) => Record<string, { firstMs: number | null; lastMs: number | null }>;
  stats: () => { devices: number; positions: number; lastFixMs: number | null };
  /** Archive whole UTC days older than keepDays to B2, then delete them. Returns archived day count. */
  archiveOlderThan: (
    keepDays: number,
    putObject: (key: string, body: Buffer) => Promise<boolean>,
    gzip: (input: Buffer) => Buffer,
    maxDays?: number
  ) => Promise<number>;
};

type Row = {
  device_id: number;
  fix_ms: number;
  lat: number;
  lon: number;
  speed: number;
  course: number | null;
  motion: number | null;
  ignition: number | null;
  total_distance: number | null;
  address: string | null;
};

const toBoolFlag = (value: boolean | null | undefined) => (typeof value === "boolean" ? (value ? 1 : 0) : null);
const fromBoolFlag = (value: number | null) => (value === null || value === undefined ? null : value === 1);

const rowToPosition = (r: Row): StoredTraccarPosition => ({
  deviceId: r.device_id,
  fixMs: r.fix_ms,
  lat: r.lat,
  lon: r.lon,
  speed: r.speed,
  course: r.course,
  motion: fromBoolFlag(r.motion),
  ignition: fromBoolFlag(r.ignition),
  totalDistance: r.total_distance,
  address: r.address
});

export function createTraccarPositionStore(Database: any, dbPath: string): TraccarPositionStore {
  const db = new Database(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA synchronous = NORMAL;");
  db.exec(`CREATE TABLE IF NOT EXISTS traccar_positions (
    device_id INTEGER NOT NULL,
    fix_ms INTEGER NOT NULL,
    lat REAL NOT NULL,
    lon REAL NOT NULL,
    speed REAL NOT NULL DEFAULT 0,
    course REAL,
    motion INTEGER,
    ignition INTEGER,
    total_distance REAL,
    address TEXT,
    PRIMARY KEY (device_id, fix_ms)
  ) WITHOUT ROWID;`);

  // Duplicate (device, fix time) from a forward retry or a backfill overlap is ignored.
  const insertStmt = db.prepare(`INSERT OR IGNORE INTO traccar_positions
    (device_id, fix_ms, lat, lon, speed, course, motion, ignition, total_distance, address)
    VALUES (@device_id, @fix_ms, @lat, @lon, @speed, @course, @motion, @ignition, @total_distance, @address)`);
  const insertMany = db.transaction((rows: Row[]) => {
    let added = 0;
    for (const row of rows) added += insertStmt.run(row).changes;
    return added;
  });
  const rangeStmt = db.prepare(
    "SELECT * FROM traccar_positions WHERE device_id = ? AND fix_ms >= ? AND fix_ms <= ? ORDER BY fix_ms"
  );
  const newestStmt = db.prepare("SELECT * FROM traccar_positions WHERE device_id = ? AND fix_ms >= ? ORDER BY fix_ms DESC LIMIT 1");
  const newestDriveStmt = db.prepare(
    "SELECT * FROM traccar_positions WHERE device_id = ? AND fix_ms >= ? AND (ignition = 1 OR speed > ?) ORDER BY fix_ms DESC LIMIT 1"
  );
  const firstStmt = db.prepare("SELECT MIN(fix_ms) AS first, MAX(fix_ms) AS last FROM traccar_positions WHERE device_id = ?");

  return {
    insert(rows) {
      const clean: Row[] = [];
      for (const p of rows) {
        if (!Number.isFinite(p.deviceId) || !Number.isFinite(p.fixMs) || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue;
        if (Math.abs(p.lat) > 90 || Math.abs(p.lon) > 180) continue;
        clean.push({
          device_id: Math.trunc(p.deviceId),
          // Traccar holds some fixes twice, 10 ms apart; whole seconds make the copy a duplicate.
          fix_ms: Math.floor(p.fixMs / 1000) * 1000,
          lat: p.lat,
          lon: p.lon,
          speed: Number.isFinite(Number(p.speed)) ? Number(p.speed) : 0,
          course: Number.isFinite(Number(p.course)) ? Number(p.course) : null,
          motion: toBoolFlag(p.motion),
          ignition: toBoolFlag(p.ignition),
          total_distance: Number.isFinite(Number(p.totalDistance)) ? Number(p.totalDistance) : null,
          address: p.address ? String(p.address).slice(0, 300) : null
        });
      }
      return clean.length ? insertMany(clean) : 0;
    },
    readRange(deviceId, fromMs, toMs) {
      return (rangeStmt.all(deviceId, fromMs, toMs) as Row[]).map(rowToPosition);
    },
    readLatest(deviceId, sinceMs, drivingMinKnots) {
      return [newestStmt.get(deviceId, sinceMs), newestDriveStmt.get(deviceId, sinceMs, drivingMinKnots)]
        .filter(Boolean)
        .map((row) => rowToPosition(row as Row));
    },
    coverage(deviceIds) {
      const out: Record<string, { firstMs: number | null; lastMs: number | null }> = {};
      for (const id of deviceIds) {
        const r = firstStmt.get(id) as { first: number | null; last: number | null };
        out[String(id)] = { firstMs: r?.first ?? null, lastMs: r?.last ?? null };
      }
      return out;
    },
    stats() {
      const r = db
        .prepare("SELECT COUNT(DISTINCT device_id) AS devices, COUNT(*) AS positions, MAX(fix_ms) AS last FROM traccar_positions")
        .get() as { devices: number; positions: number; last: number | null };
      return { devices: r.devices, positions: r.positions, lastFixMs: r.last };
    },
    async archiveOlderThan(keepDays, putObject, gzip, maxDays = 20) {
      const cutoffMs = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate()) - keepDays * 86_400_000;
      const days = db
        .prepare(
          `SELECT device_id, (fix_ms / 86400000) AS day FROM traccar_positions WHERE fix_ms < ?
           GROUP BY device_id, day ORDER BY day LIMIT ?`
        )
        .all(cutoffMs, maxDays) as Array<{ device_id: number; day: number }>;
      let archived = 0;
      for (const { device_id, day } of days) {
        const fromMs = day * 86_400_000;
        const toMs = fromMs + 86_400_000 - 1;
        const rows = rangeStmt.all(device_id, fromMs, toMs) as Row[];
        if (!rows.length) continue;
        const body = gzip(Buffer.from(rows.map((r) => JSON.stringify(rowToPosition(r))).join("\n")));
        const date = new Date(fromMs).toISOString().slice(0, 10);
        // Delete locally only after B2 confirms the upload.
        const ok = await putObject(`traccar-positions/${device_id}/${date}.jsonl.gz`, body);
        if (!ok) break;
        db.prepare("DELETE FROM traccar_positions WHERE device_id = ? AND fix_ms >= ? AND fix_ms <= ?").run(device_id, fromMs, toMs);
        archived += 1;
      }
      return archived;
    }
  };
}

/** Parse a Traccar URL-forwarder request (forward.type=url placeholders) into a stored position. */
export function parseForwardedTraccarPosition(query: Record<string, unknown>): StoredTraccarPosition | null {
  const text = (key: string) => String(query[key] ?? "").trim();
  // Number("") is 0, which would store a missing fix at 0,0.
  if (!text("lat") || !text("lon") || !text("fixTime")) return null;
  const deviceId = Number(text("deviceId"));
  const fixRaw = text("fixTime");
  // Traccar fills {fixTime} with epoch milliseconds; accept ISO too for backfill tools.
  const fixMs = /^\d{10,}$/.test(fixRaw) ? Number(fixRaw) : Date.parse(fixRaw);
  const lat = Number(text("lat"));
  const lon = Number(text("lon"));
  if (!Number.isFinite(deviceId) || deviceId <= 0 || !Number.isFinite(fixMs) || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (text("valid") === "false" && lat === 0 && lon === 0) return null;
  let attrs: Record<string, unknown> = {};
  try {
    const raw = text("attributes");
    if (raw) attrs = JSON.parse(raw);
  } catch {
    attrs = {};
  }
  const bool = (value: unknown) => (typeof value === "boolean" ? value : value === "true" ? true : value === "false" ? false : null);
  return {
    deviceId,
    fixMs,
    lat,
    lon,
    speed: Number(text("speed")) || 0,
    course: Number.isFinite(Number(text("course"))) ? Number(text("course")) : null,
    motion: bool(attrs.motion),
    ignition: bool(attrs.ignition),
    totalDistance: Number.isFinite(Number(attrs.totalDistance)) ? Number(attrs.totalDistance) : null,
    address: text("address") || null
  };
}
