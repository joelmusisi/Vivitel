/** Last Trip is the last time a vehicle was driving, never just the last time its tracker reported. */

export const DRIVING_MIN_KPH = 5;

const ms = (value: unknown) => {
  const parsed = Date.parse(String(value ?? "").trim());
  return Number.isFinite(parsed) ? parsed : 0;
};

export const isDrivingFix = (fix: { speed?: unknown; ignition?: unknown; movement?: unknown }) =>
  fix.ignition === true || fix.movement === "moving" || Number(fix.speed) > DRIVING_MIN_KPH;

/** Newest of the stored Last Trip, the last recorded drive, and the latest fix when that fix is a driving one. */
export function resolveLastTrip(
  stored: unknown,
  latestFix: { at: string; speed?: unknown; ignition?: unknown; movement?: unknown } | undefined,
  lastDriveAt?: string
): string {
  const candidates = [String(stored ?? "").trim(), lastDriveAt ?? "", latestFix && isDrivingFix(latestFix) ? latestFix.at : ""];
  return candidates.reduce((best, value) => (ms(value) > ms(best) ? value : best), "");
}

/** Vehicles looked up per run; the rest follow on later runs, once these are saved. */
export const LAST_DRIVE_MAX_ASSETS = 10;

/**
 * Last recorded drive of a few vehicles. Reads at most the newest 500 records of each, through the
 * (tenant, asset, time) index: reading a site's whole history blocks the database once it is large.
 */
export const lastDriveSql = (assetCount: number) => `SELECT a.id AS assetId, (
    SELECT MAX(r.created_at) FROM (
      SELECT created_at, data FROM telemetry_events
      WHERE tenant_id = a.tenant_id AND asset_id = a.id
      ORDER BY created_at DESC LIMIT 500
    ) r
    WHERE json_valid(r.data)
      AND (json_extract(r.data, '$.data.speed') > ${DRIVING_MIN_KPH}
        OR json_extract(r.data, '$.data.movement') = 'moving'
        OR json_extract(r.data, '$.data.ignition') = 1)
  ) AS at
  FROM assets a
  WHERE a.tenant_id = ? AND a.id IN (${Array(assetCount).fill("?").join(", ")})`;

/**
 * Newest telemetry record of every asset of one site. Steps from asset to asset in the index instead of
 * reading every record, so the time grows with the fleet, not with its history.
 */
export const LATEST_TELEMETRY_SQL = `WITH RECURSIVE ids(a) AS (
    SELECT MIN(asset_id) FROM telemetry_events WHERE tenant_id = ?1 AND asset_id > ''
    UNION ALL
    SELECT (SELECT MIN(asset_id) FROM telemetry_events WHERE tenant_id = ?1 AND asset_id > ids.a)
    FROM ids WHERE ids.a IS NOT NULL
  )
  SELECT e.asset_id, e.imei, e.created_at, e.data
  FROM ids JOIN telemetry_events e ON e.id = (
    SELECT x.id FROM telemetry_events x
    WHERE x.tenant_id = ?1 AND x.asset_id = ids.a
    ORDER BY x.created_at DESC LIMIT 1
  )
  WHERE ids.a IS NOT NULL AND e.tenant_id = ?1`;
