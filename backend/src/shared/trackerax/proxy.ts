import type { TripRules } from "../traccarTrips";
import { specsForEvent } from "./alerts";
import type { TrackeraxCallOptions } from "./client";
import {
  ignitionEvents,
  isStreamaxHistoryId,
  isStreamaxRowId,
  loadStreamaxEvents,
  loadStreamaxPositions,
  MAX_HISTORY_MS,
  streamaxHistoryId,
  streamaxLatestId,
  streamaxStops,
  streamaxSummary,
  streamaxTrips,
  toTraccarEvent
} from "./history";
import type { TrackeraxConfig } from "./secrets";
import type { StreamaxSettingsState } from "./settings";

/**
 * Traccar requests of the app, answered for the Streamax vehicles in them. The pages keep asking one
 * interface; a Streamax vehicle is a device there with an id of its own.
 */
type Asset = Record<string, any>;

export type StreamaxProxyDeps = {
  config: TrackeraxConfig;
  /** Streamax assets of the caller's database and sites: the only ones that may be answered. */
  linkedAssets: () => Promise<Asset[]>;
  /** Whether the device on the platform is still this asset's: numbers there could pass to another customer. */
  stillLinked: (asset: Asset) => Promise<boolean>;
  tripRules: (asset: Asset) => Promise<TripRules>;
  settings: () => Promise<StreamaxSettingsState>;
  options?: TrackeraxCallOptions;
};

/** Either the whole answer, or rows to add to Traccar's answer to `path`. */
export type StreamaxProxyResult = { body: unknown; status?: number } | { path: string; rows: any[]; replaces: string[] };

const text = (value: unknown) => String(value ?? "").trim();
const platformId = (asset: Asset) => text(asset.platformDeviceId);
export const streamaxAssetName = (asset: Asset) => text(asset.registration ?? asset.assetDescription ?? asset.description ?? asset.name) || text(asset.imei);

const lastFix = (asset: Asset) => text(asset.lastPosition) || text(asset.lastSeen);
const ONLINE_MS = 10 * 60_000;

const deviceRow = (asset: Asset) => ({
  id: streamaxHistoryId(platformId(asset)),
  name: streamaxAssetName(asset),
  uniqueId: text(asset.imei),
  status: Date.now() - Date.parse(lastFix(asset)) < ONLINE_MS ? "online" : "offline",
  disabled: false,
  lastUpdate: lastFix(asset) || null,
  positionId: streamaxLatestId(platformId(asset)),
  groupId: 0,
  attributes: { source: "streamax" }
});

function latestPosition(asset: Asset) {
  const at = lastFix(asset);
  const latitude = Number(asset.lat);
  const longitude = Number(asset.lng ?? asset.lon);
  if (!at || asset.lat == null || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return [];
  const speedKph = Number(asset.speed) || 0;
  return [{
    id: streamaxLatestId(platformId(asset)),
    deviceId: streamaxHistoryId(platformId(asset)),
    protocol: "streamax",
    deviceTime: at,
    fixTime: at,
    serverTime: at,
    valid: true,
    latitude,
    longitude,
    altitude: 0,
    speed: speedKph / 1.852,
    course: 0,
    address: text(asset.lastLocation) || null,
    accuracy: 0,
    network: {},
    geofenceIds: [],
    attributes: { motion: speedKph > 5 }
  }];
}

const range = (params: URLSearchParams) => {
  const fromMs = Date.parse(text(params.get("from")));
  const toMs = Date.parse(text(params.get("to")));
  return Number.isFinite(fromMs) && Number.isFinite(toMs) && toMs > fromMs && toMs - fromMs <= MAX_HISTORY_MS ? { fromMs, toMs } : null;
};

const positionsOf = (deps: StreamaxProxyDeps, asset: Asset, window: { fromMs: number; toMs: number }) =>
  loadStreamaxPositions(deps.config, platformId(asset), window.fromMs, window.toMs, deps.options);

const tripsOf = async (deps: StreamaxProxyDeps, asset: Asset, window: { fromMs: number; toMs: number }) => {
  const [points, rules] = await Promise.all([positionsOf(deps, asset, window), deps.tripRules(asset)]);
  return { points, trips: streamaxTrips(points, streamaxAssetName(asset), rules) };
};

async function eventsOf(deps: StreamaxProxyDeps, asset: Asset, window: { fromMs: number; toMs: number }, types: string[]) {
  const [events, points, settings] = await Promise.all([
    loadStreamaxEvents(deps.config, { platformDeviceId: platformId(asset), ...window }, deps.options),
    !types.length || types.some((type) => /^ignition|^allEvents$/.test(type)) ? positionsOf(deps, asset, window) : [],
    deps.settings()
  ]);
  const specs = settings.devices[platformId(asset)]?.specs ?? [];
  const ignition = ignitionEvents(points);
  return [
    ...ignition,
    ...events
      // The positions already show every ignition change; the platform's own would list it twice.
      .filter((event) => !ignition.length || !/^ignition_(on|off)$/.test(event.type))
      .map((event) => toTraccarEvent(event, specsForEvent(specs, event).flatMap((spec) => spec.names)))
  ]
    .filter((event) => !types.length || types.includes("allEvents") || types.includes(event.type))
    .sort((a, b) => Date.parse(a.eventTime) - Date.parse(b.eventTime));
}

/** Time inside each location, from entering to leaving. */
function visitsOf(events: Awaited<ReturnType<typeof eventsOf>>, asset: Asset, params: URLSearchParams) {
  const wanted = params.getAll("geofenceId");
  const open = new Map<number, string>();
  const visits: any[] = [];
  const add = (geofenceId: number, startTime: string, endTime: string) =>
    visits.push({ deviceId: streamaxHistoryId(platformId(asset)), deviceName: streamaxAssetName(asset), geofenceId, startTime, endTime });
  for (const event of events) {
    const id = event.geofenceId;
    if (!id || (wanted.length && !wanted.includes(String(id)))) continue;
    if (event.type === "geofenceEnter" && !open.has(id)) open.set(id, event.eventTime);
    if (event.type === "geofenceExit") {
      add(id, open.get(id) ?? new Date(text(params.get("from"))).toISOString(), event.eventTime);
      open.delete(id);
    }
  }
  for (const [id, start] of open) add(id, start, new Date(Math.min(Date.parse(text(params.get("to"))), Date.now())).toISOString());
  return visits;
}

async function reportRows(deps: StreamaxProxyDeps, kind: string, asset: Asset, params: URLSearchParams): Promise<any[]> {
  const window = range(params);
  if (!window || !(await deps.stillLinked(asset))) return [];
  const name = streamaxAssetName(asset);
  switch (kind) {
    case "route":
      return positionsOf(deps, asset, window);
    case "trips":
      return (await tripsOf(deps, asset, window)).trips;
    case "stops": {
      const { points, trips } = await tripsOf(deps, asset, window);
      return streamaxStops(points, trips, name);
    }
    case "summary": {
      const { trips } = await tripsOf(deps, asset, window);
      return [streamaxSummary(streamaxHistoryId(platformId(asset)), trips, name, text(params.get("from")), text(params.get("to")))];
    }
    case "events":
      return eventsOf(deps, asset, window, params.getAll("type").map(text).filter(Boolean));
    case "geofences":
      return visitsOf(await eventsOf(deps, asset, window, ["geofenceEnter", "geofenceExit"]), asset, params);
    default:
      return [];
  }
}

/** One vehicle after the other: the platform is shared by every customer. */
async function collect<T>(assets: Asset[], read: (asset: Asset) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (const asset of assets) for (const row of await read(asset)) out.push(row);
  return out;
}

const without = (params: URLSearchParams, key: string, drop: (value: string) => boolean) => {
  const kept = params.getAll(key).filter((value) => !drop(value));
  const next = new URLSearchParams(params);
  next.delete(key);
  kept.forEach((value) => next.append(key, value));
  return { next, kept };
};

/** Null when the request has nothing to do with Streamax: it goes to Traccar exactly as before. */
export async function answerStreamaxProxy(
  deps: StreamaxProxyDeps,
  request: { method: string; path: string; body?: string }
): Promise<StreamaxProxyResult | null> {
  const [pathname, query = ""] = request.path.split("?");
  const params = new URLSearchParams(query);

  if (request.method !== "GET") {
    const target = pathname.match(/^\/api\/devices\/(\d+)/)?.[1];
    let body: Record<string, unknown> | null = null;
    try {
      body = request.body ? JSON.parse(request.body) : null;
    } catch {
      body = null;
    }
    if (!isStreamaxHistoryId(target) && !isStreamaxHistoryId(body?.deviceId ?? params.get("deviceId"))) return null;
    if (/^\/api\/commands/.test(pathname)) return { status: 400, body: { error: "This command is not available for Streamax devices." } };
    // Links between devices, notifications and locations are made on the Streamax side by its own sync.
    return { body: target && body ? body : { ok: true } };
  }

  if (pathname === "/api/devices") {
    const uniqueId = text(params.get("uniqueId"));
    const ids = params.getAll("id");
    if (ids.length && !ids.some(isStreamaxHistoryId)) return null;
    const assets = await deps.linkedAssets();
    const rows = assets.map(deviceRow);
    if (uniqueId) {
      const match = rows.filter((row) => row.uniqueId.toLowerCase() === uniqueId.toLowerCase());
      return match.length ? { body: match } : null;
    }
    if (ids.length) {
      const { next, kept } = without(params, "id", isStreamaxHistoryId);
      const match = rows.filter((row) => ids.includes(String(row.id)));
      return kept.length ? { path: `${pathname}?${next}`, rows: match, replaces: [] } : { body: match };
    }
    if (!rows.length) return null;
    const keyword = text(params.get("keyword")).toLowerCase();
    const found = keyword ? rows.filter((row) => `${row.name} ${row.uniqueId}`.toLowerCase().includes(keyword)) : rows;
    return { path: request.path, rows: found, replaces: rows.map((row) => row.uniqueId) };
  }

  const deviceIds = params.getAll("deviceId");
  const report = pathname.match(/^\/api\/reports\/(\w+)$/)?.[1];

  if (pathname === "/api/positions" && !deviceIds.length) {
    const ids = params.getAll("id");
    if (ids.length) {
      if (!ids.some(isStreamaxRowId)) return null;
      const { next, kept } = without(params, "id", isStreamaxRowId);
      const rows = (await deps.linkedAssets()).flatMap(latestPosition).filter((row) => ids.includes(String(row.id)));
      return kept.length ? { path: `${pathname}?${next}`, rows, replaces: [] } : { body: rows };
    }
    const rows = (await deps.linkedAssets()).flatMap(latestPosition);
    return rows.length ? { path: request.path, rows, replaces: [] } : null;
  }

  if (!deviceIds.some(isStreamaxHistoryId)) return null;
  const { next, kept } = without(params, "deviceId", isStreamaxHistoryId);
  let rows: any[] = [];
  if (report || pathname === "/api/positions") {
    const assets = (await deps.linkedAssets()).filter((asset) => deviceIds.includes(String(streamaxHistoryId(platformId(asset)))));
    const latest = !report && !params.get("from");
    rows = await collect<any>(assets, async (asset) => (latest ? latestPosition(asset) : reportRows(deps, report ?? "route", asset, params)));
  }
  return kept.length || (report && params.get("groupId")) ? { path: `${pathname}?${next}`, rows, replaces: [] } : { body: rows };
}

/** Trips and routes of the stored-position interface (`/history/traccar/…`), with the window marked as complete. */
export async function answerStreamaxHistory(deps: StreamaxProxyDeps, kind: "trips" | "route", params: URLSearchParams) {
  const ids = params.getAll("deviceId").filter(isStreamaxHistoryId);
  const assets = (await deps.linkedAssets()).filter((asset) => ids.includes(String(streamaxHistoryId(platformId(asset)))));
  if (assets.length !== new Set(ids).size) return null;
  const window = range(params);
  const coverage = Object.fromEntries(ids.map((id) => [id, { firstMs: window?.fromMs ?? null, lastMs: window?.toMs ?? null }]));
  return { rows: await collect<any>(assets, (asset) => reportRows(deps, kind, asset, params)), coverage };
}
