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

/** Last recorded drive per asset id, for one site. */
export const LAST_DRIVE_SQL = `SELECT asset_id AS assetId, MAX(created_at) AS at
  FROM telemetry_events
  WHERE tenant_id = ?1 AND IFNULL(asset_id, '') != '' AND json_valid(data)
    AND (json_extract(data, '$.data.speed') > ${DRIVING_MIN_KPH}
      OR json_extract(data, '$.data.movement') = 'moving'
      OR json_extract(data, '$.data.ignition') = 1)
  GROUP BY asset_id`;
