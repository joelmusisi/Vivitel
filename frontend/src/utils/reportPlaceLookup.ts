/** Report place-name lookups wired to the API: batched route first, single route as fallback. */
import { buildApiUrl, getApiKey } from "./api";
import {
  createReportPlaceResolver,
  loadPlaceCache,
  placeKey,
  savePlaceCache,
  type GeoPoint
} from "./reportLocations";

const reverseGeocodeCache = new Map<string, string>();
const reverseGeocodePending = new Map<string, Promise<string>>();
let reverseGeocodeActive = 0;
const REVERSE_GEOCODE_TIMEOUT_MS = 8_000;
const REVERSE_GEOCODE_BATCH_TIMEOUT_MS = 25_000;
const reverseGeocodeWaiters: Array<() => void> = [];

const acquireReverseGeocodeSlot = () => new Promise<void>((resolve) => {
  if (reverseGeocodeActive < 6) {
    reverseGeocodeActive += 1;
    resolve();
    return;
  }
  reverseGeocodeWaiters.push(() => {
    reverseGeocodeActive += 1;
    resolve();
  });
});

const releaseReverseGeocodeSlot = () => {
  reverseGeocodeActive = Math.max(0, reverseGeocodeActive - 1);
  const next = reverseGeocodeWaiters.shift();
  if (next) next();
};

const buildReverseGeocodeKey = (lat: number, lng: number) => `${lat.toFixed(5)},${lng.toFixed(5)}`;

const fetchReverseGeocodeLabel = async (lat: unknown, lng: unknown): Promise<string> => {
  const parsedLat = Number(lat);
  const parsedLng = Number(lng);
  if (!Number.isFinite(parsedLat) || !Number.isFinite(parsedLng)) return "";
  if (parsedLat < -90 || parsedLat > 90 || parsedLng < -180 || parsedLng > 180) return "";

  const key = buildReverseGeocodeKey(parsedLat, parsedLng);
  const cached = String(reverseGeocodeCache.get(key) ?? "").trim();
  if (cached) return cached;

  const existing = reverseGeocodePending.get(key);
  if (existing) return existing;

  const request = (async () => {
    await acquireReverseGeocodeSlot();
    try {
      const headers: Record<string, string> = { Accept: "application/json" };
      const apiKey = getApiKey();
      if (apiKey) headers["x-api-key"] = apiKey;

      // A stalled lookup must not hold a slot forever — every queued address (and the report) waits on it.
      const response = await fetch(
        buildApiUrl(`/api/reverse-geocode?lat=${encodeURIComponent(String(parsedLat))}&lon=${encodeURIComponent(String(parsedLng))}`),
        { headers, signal: AbortSignal.timeout(REVERSE_GEOCODE_TIMEOUT_MS) }
      );
      if (!response.ok) return "";

      const body = (await response.json()) as { display_name?: string; name?: string; address?: Record<string, string> };
      const resolved = String(
        body?.display_name
          ?? body?.name
          ?? body?.address?.road
          ?? body?.address?.suburb
          ?? body?.address?.hamlet
          ?? body?.address?.neighbourhood
          ?? body?.address?.locality
          ?? body?.address?.city
          ?? body?.address?.town
          ?? body?.address?.village
          ?? body?.address?.county
          ?? body?.address?.municipality
          ?? body?.address?.state_district
          ?? ""
      ).trim();

      if (resolved) reverseGeocodeCache.set(key, resolved);
      return resolved;
    } catch {
      return "";
    } finally {
      releaseReverseGeocodeSlot();
      reverseGeocodePending.delete(key);
    }
  })();

  reverseGeocodePending.set(key, request);
  return request;
};

/** Many points per request via the worker's batch route; throws so the resolver can fall back to single lookups. */
const fetchReverseGeocodeBatch = async (points: GeoPoint[]): Promise<Map<string, string>> => {
  const headers: Record<string, string> = { Accept: "application/json", "Content-Type": "application/json" };
  const apiKey = getApiKey();
  if (apiKey) headers["x-api-key"] = apiKey;
  const response = await fetch(buildApiUrl("/api/reverse-geocode/batch"), {
    method: "POST",
    headers,
    body: JSON.stringify({ points: points.map((point) => ({ lat: point.lat, lon: point.lng })) }),
    signal: AbortSignal.timeout(REVERSE_GEOCODE_BATCH_TIMEOUT_MS)
  });
  if (!response.ok) throw new Error(`Batch reverse geocode failed (${response.status})`);
  const body = (await response.json()) as { results?: Array<{ lat?: number; lon?: number; name?: string }> };
  const names = new Map<string, string>();
  for (const row of body?.results ?? []) {
    const lat = Number(row?.lat);
    const lng = Number(row?.lon);
    const name = String(row?.name ?? "").trim();
    if (Number.isFinite(lat) && Number.isFinite(lng) && name) names.set(placeKey(lat, lng), name);
  }
  return names;
};

const safeLocalStorage = () => {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
};

/** Place names survive across runs (and reloads) so repeat reports skip the geocoder. */
const reportPlaceCache = loadPlaceCache(safeLocalStorage());

/** One resolver per report run: batched, de-duplicated, never bare "lat, lon". */
export const createReportPlaces = () => createReportPlaceResolver({
  lookups: { batch: fetchReverseGeocodeBatch, single: fetchReverseGeocodeLabel },
  cache: reportPlaceCache,
  onResolved: (cache) => savePlaceCache(safeLocalStorage(), cache)
});
