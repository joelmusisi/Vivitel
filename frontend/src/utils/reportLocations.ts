/**
 * Place names for report Location columns. Reports must never show bare "lat, lon":
 * points are de-duplicated, resolved in batches, cached, and only when a lookup truly
 * fails do we fall back to "Near <closest known place>" or a labelled "Unknown place (…)".
 */

export type GeoPoint = { lat: number; lng: number };

export type PlaceLookups = {
  /** Resolve many points in one request; returns name by `placeKey`. Throws when unavailable. */
  batch?: (points: GeoPoint[]) => Promise<Map<string, string>>;
  /** One point at a time; "" when the geocoder has no answer. */
  single: (lat: number, lng: number) => Promise<string>;
};

export type ReportPlaceResolverOptions = {
  lookups: PlaceLookups;
  /** Shared across runs so repeat reports skip lookups. */
  cache?: Map<string, string>;
  batchSize?: number;
  /** Batch requests in flight at once. */
  concurrency?: number;
  /** Single lookups in flight at once when the batch endpoint is unavailable. */
  singleConcurrency?: number;
  /** After this long a run stops looking up and uses the readable fallback. */
  deadlineMs?: number;
  /** Max distance for a "Near <place>" fallback. */
  nearRadiusKm?: number;
  now?: () => number;
  onResolved?: (cache: Map<string, string>) => void;
};

const COORDINATE_TEXT = /^\(?\s*-?\d{1,3}(?:\.\d+)?\s*°?\s*[NS]?\s*[,\s]\s*-?\d{1,3}(?:\.\d+)?\s*°?\s*[EW]?\s*\)?$/i;

export const looksLikeCoordinates = (value: unknown) => {
  const text = String(value ?? "").trim();
  return Boolean(text) && COORDINATE_TEXT.test(text);
};

/** A usable place name from a source field, or "" when it is empty or just coordinates. */
export const pickPlaceName = (value: unknown) => {
  const text = String(value ?? "").trim();
  if (!text || text === "—" || text === "-" || looksLikeCoordinates(text)) return "";
  return text;
};

export const parseGeoPoint = (lat: unknown, lng: unknown): GeoPoint | null => {
  if (lat === null || lat === undefined || lat === "" || lng === null || lng === undefined || lng === "") return null;
  const parsedLat = Number(lat);
  const parsedLng = Number(lng);
  if (!Number.isFinite(parsedLat) || !Number.isFinite(parsedLng)) return null;
  if (parsedLat < -90 || parsedLat > 90 || parsedLng < -180 || parsedLng > 180) return null;
  if (parsedLat === 0 && parsedLng === 0) return null;
  return { lat: parsedLat, lng: parsedLng };
};

/** ~11 m key — matches the worker's place-name cache. */
export const placeKey = (lat: number, lng: number) =>
  `${(Math.round(lat * 10_000) / 10_000).toFixed(4)},${(Math.round(lng * 10_000) / 10_000).toFixed(4)}`;

const distanceKm = (a: GeoPoint, b: GeoPoint) => {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
};

/** Labelled, human-readable stand-in for a point no geocoder could name. */
export const formatUnknownPlace = (point: GeoPoint) => {
  const lat = `${Math.abs(point.lat).toFixed(4)}°${point.lat < 0 ? "S" : "N"}`;
  const lng = `${Math.abs(point.lng).toFixed(4)}°${point.lng < 0 ? "W" : "E"}`;
  return `Unknown place (${lat}, ${lng})`;
};

/** "Near <name>" from the closest cached place within `radiusKm`, else the unknown-place label. */
export const fallbackPlaceLabel = (point: GeoPoint, cache: Map<string, string>, radiusKm = 3) => {
  let best = "";
  let bestKm = radiusKm;
  for (const [key, name] of cache) {
    if (!name) continue;
    const [lat, lng] = key.split(",").map(Number);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    const km = distanceKm(point, { lat, lng });
    if (km <= bestKm) {
      bestKm = km;
      best = name;
    }
  }
  return best ? `Near ${best}` : formatUnknownPlace(point);
};

const mapWithConcurrency = async <T>(items: T[], limit: number, run: (item: T) => Promise<void>) => {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await run(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
};

export type ReportPlaceResolver = {
  /** Place name for a row: the source address when it is a real name, else a looked-up name. */
  resolve: (address: unknown, lat: unknown, lng: unknown) => Promise<string>;
};

export const createReportPlaceResolver = (options: ReportPlaceResolverOptions): ReportPlaceResolver => {
  const {
    lookups,
    cache = new Map<string, string>(),
    batchSize = 40,
    concurrency = 4,
    singleConcurrency = 6,
    deadlineMs = 120_000,
    nearRadiusKm = 3,
    now = () => Date.now(),
    onResolved
  } = options;
  const deadline = now() + deadlineMs;
  const pending = new Map<string, Promise<string>>();
  let queue: Array<{ key: string; point: GeoPoint; settle: (name: string) => void }> = [];
  let flushScheduled = false;
  let batchUnavailable = !lookups.batch;
  let chunksInFlight: Promise<void> = Promise.resolve();

  const lookupSingles = async (points: GeoPoint[]) => {
    const names = new Map<string, string>();
    await mapWithConcurrency(points, singleConcurrency, async (point) => {
      if (now() > deadline) return;
      const name = pickPlaceName(await lookups.single(point.lat, point.lng).catch(() => ""));
      if (name) names.set(placeKey(point.lat, point.lng), name);
    });
    return names;
  };

  const lookupChunk = async (points: GeoPoint[]) => {
    if (now() > deadline) return new Map<string, string>();
    if (!batchUnavailable && lookups.batch) {
      try {
        return await lookups.batch(points);
      } catch {
        // Older API without the batch route, or it failed — the per-point route still works.
        batchUnavailable = true;
      }
    }
    return lookupSingles(points);
  };

  const flush = () => {
    flushScheduled = false;
    if (queue.length === 0) return;
    const items = queue;
    queue = [];
    const chunks: (typeof items)[] = [];
    for (let i = 0; i < items.length; i += batchSize) chunks.push(items.slice(i, i + batchSize));
    const previous = chunksInFlight;
    chunksInFlight = (async () => {
      await mapWithConcurrency(chunks, concurrency, async (chunk) => {
        const names = await lookupChunk(chunk.map((item) => item.point)).catch(() => new Map<string, string>());
        for (const item of chunk) {
          const name = pickPlaceName(names.get(item.key));
          if (name) cache.set(item.key, name);
        }
        // Settle after the whole chunk is cached so "Near …" can use neighbours.
        for (const item of chunk) {
          item.settle(cache.get(item.key) || fallbackPlaceLabel(item.point, cache, nearRadiusKm));
        }
      });
      await previous;
      onResolved?.(cache);
    })();
  };

  const resolve = (address: unknown, lat: unknown, lng: unknown) => {
    const direct = pickPlaceName(address);
    if (direct) return Promise.resolve(direct);
    const point = parseGeoPoint(lat, lng);
    if (!point) return Promise.resolve("—");
    const key = placeKey(point.lat, point.lng);
    const cached = cache.get(key);
    if (cached) return Promise.resolve(cached);
    const inFlight = pending.get(key);
    if (inFlight) return inFlight;
    const promise = new Promise<string>((settle) => {
      queue.push({ key, point, settle });
    });
    pending.set(key, promise);
    if (queue.length >= batchSize * concurrency) {
      flush();
    } else if (!flushScheduled) {
      flushScheduled = true;
      setTimeout(flush, 0);
    }
    return promise;
  };

  return { resolve };
};

/** Bounded localStorage persistence so repeat report runs reuse names. */
export const PLACE_CACHE_STORAGE_KEY = "vivi.reports.placeNames.v1";
const PLACE_CACHE_MAX_ENTRIES = 5000;

export const loadPlaceCache = (storage: Pick<Storage, "getItem"> | null | undefined) => {
  const cache = new Map<string, string>();
  try {
    const raw = storage?.getItem(PLACE_CACHE_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (parsed && typeof parsed === "object") {
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        const name = pickPlaceName(value);
        if (name) cache.set(key, name);
      }
    }
  } catch {
    // unreadable cache — start fresh
  }
  return cache;
};

export const savePlaceCache = (storage: Pick<Storage, "setItem"> | null | undefined, cache: Map<string, string>) => {
  try {
    const entries = Array.from(cache.entries()).slice(-PLACE_CACHE_MAX_ENTRIES);
    storage?.setItem(PLACE_CACHE_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // storage full or blocked — names still live in memory
  }
};
