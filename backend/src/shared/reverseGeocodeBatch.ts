/** Batch reverse-geocode for reports: one request resolves many points instead of one round trip each. */

export const REVERSE_GEOCODE_BATCH_MAX_POINTS = 50;
const DEFAULT_CONCURRENCY = 8;

export type GeoPoint = { lat: number; lon: number };
export type ResolvedGeoPoint = GeoPoint & { name: string };

/** Same 4-decimal (~11 m) key the worker's place-name cache uses. */
export const geocodePointKey = (lat: number, lon: number) =>
  `${Math.round(lat * 10_000) / 10_000},${Math.round(lon * 10_000) / 10_000}`;

const isValidPoint = (lat: number, lon: number) =>
  Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;

/** Valid, de-duplicated points from a request body, capped at `max`. */
export const normalizeGeocodePoints = (raw: unknown, max = REVERSE_GEOCODE_BATCH_MAX_POINTS): GeoPoint[] => {
  const list = Array.isArray((raw as { points?: unknown })?.points)
    ? (raw as { points: unknown[] }).points
    : Array.isArray(raw) ? raw : [];
  const seen = new Set<string>();
  const points: GeoPoint[] = [];
  for (const item of list) {
    const row = (item ?? {}) as Record<string, unknown>;
    const lat = Number(row.lat ?? row.latitude);
    const lon = Number(row.lon ?? row.lng ?? row.longitude);
    if (!isValidPoint(lat, lon)) continue;
    const key = geocodePointKey(lat, lon);
    if (seen.has(key)) continue;
    seen.add(key);
    points.push({ lat, lon });
    if (points.length >= max) break;
  }
  return points;
};

/** Resolve every point with at most `concurrency` lookups in flight; a failed lookup yields "". */
export const resolveGeocodePoints = async (
  points: GeoPoint[],
  resolve: (lat: number, lon: number) => Promise<string>,
  concurrency = DEFAULT_CONCURRENCY
): Promise<ResolvedGeoPoint[]> => {
  const results: ResolvedGeoPoint[] = points.map((point) => ({ ...point, name: "" }));
  let next = 0;
  const worker = async () => {
    while (next < points.length) {
      const index = next++;
      const { lat, lon } = points[index];
      try {
        results[index].name = String((await resolve(lat, lon)) ?? "").trim();
      } catch {
        results[index].name = "";
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, points.length)) }, worker));
  return results;
};
