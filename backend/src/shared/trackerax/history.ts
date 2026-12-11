import { computeTraccarTrips, type StoredTraccarPosition, type TraccarTripRow, type TripRules } from "../traccarTrips";
import { nativeTraccarTypeForLibraryRow } from "../serverAlertRules";
import { trackeraxGet, TrackeraxError, type TrackeraxCallOptions } from "./client";
import type { TrackeraxConfig } from "./secrets";

/**
 * History of a Streamax device in the shape of Traccar's reports, so every page that reads Traccar
 * history shows Streamax vehicles too. Positions stay on the platform; Vivi reads them when asked.
 */

const KNOTS_PER_KPH = 1 / 1.852;
const DAY_MS = 86_400_000;
const CHUNK_MS = 3 * DAY_MS;
const MIN_CHUNK_MS = 60 * 60_000;
export const MAX_HISTORY_MS = 62 * DAY_MS;
const HISTORY_TIMEOUT_MS = 20_000;

/** Streamax devices get their own number range, so they never meet a Traccar device or event. */
const DEVICE_ID_BASE = 1_900_000_000;
const ROW_ID_BASE = 1_000_000_000_000;

export const streamaxHistoryId = (platformDeviceId: unknown) => DEVICE_ID_BASE + Math.trunc(Number(platformDeviceId));
export const isStreamaxHistoryId = (id: unknown) => Number(id) > DEVICE_ID_BASE && Number(id) < DEVICE_ID_BASE + 200_000_000;
export const isStreamaxRowId = (id: unknown) => Number(id) >= ROW_ID_BASE;
export const streamaxLatestId = (platformDeviceId: unknown) => 2 * ROW_ID_BASE + Math.trunc(Number(platformDeviceId));

export type AccountSetup = {
  /** Minutes the account's clock is ahead of UTC. */
  offsetMinutes: number;
  kphPerUnit: number;
};

const unreadable = () => new TrackeraxError("The Streamax server sent an answer Vivi could not read.", 502);
const record = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<string, unknown>;

const KPH_PER_DISTANCE_UNIT: Record<string, number> = { km: 1, mi: 1.609344, nm: 1.852 };
const SETUP_TTL_MS = 10 * 60_000;
let setupCache: { key: string; at: number; value: Promise<AccountSetup> } | null = null;

/** The platform answers in the account's own clock and units; a guess would shift or scale every report. */
export function readAccountSetup(config: TrackeraxConfig, options?: TrackeraxCallOptions): Promise<AccountSetup> {
  const key = `${config.baseUrl}|${config.apiHash}`;
  if (setupCache?.key === key && Date.now() - setupCache.at < SETUP_TTL_MS) return setupCache.value;
  const value = trackeraxGet(config, "/edit_setup_data", {}, options).then((body) => {
    const item = record(body.item);
    const raw = item.utc_offset_minutes;
    const offsetMinutes = raw === null || raw === undefined || raw === "" ? NaN : Number(raw);
    const kphPerUnit = KPH_PER_DISTANCE_UNIT[String(item.unit_of_distance ?? "").trim().toLowerCase()];
    if (!Number.isFinite(offsetMinutes) || Math.abs(offsetMinutes) > 14 * 60 || !kphPerUnit) throw unreadable();
    return { offsetMinutes, kphPerUnit };
  });
  const entry = { key, at: Date.now(), value };
  setupCache = entry;
  value.catch(() => {
    if (setupCache === entry) setupCache = null;
  });
  return value;
}

export const resetStreamaxHistoryCaches = () => {
  setupCache = null;
  positionCache.clear();
};

/** "2026-12-09 14:30:00" in the account's clock. */
export const toAccountTime = (ms: number, setup: AccountSetup) =>
  new Date(ms + setup.offsetMinutes * 60_000).toISOString().slice(0, 19).replace("T", " ");

/** UTC milliseconds of a time the platform wrote, or NaN. */
export function fromAccountTime(value: unknown, setup: AccountSetup): number {
  const text = String(value ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:?\d{2})$/i.test(text)) return Date.parse(text);
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)/);
  // The account may show dates day first, as in the platform's own examples.
  const dayFirst = text.match(/^(\d{2})-(\d{2})-(\d{4}) (\d{2}:\d{2}(?::\d{2})?)$/);
  const normal = iso ? `${iso[1]}-${iso[2]}-${iso[3]}T${iso[4]}` : dayFirst ? `${dayFirst[3]}-${dayFirst[2]}-${dayFirst[1]}T${dayFirst[4]}` : "";
  return normal ? Date.parse(`${normal}Z`) - setup.offsetMinutes * 60_000 : NaN;
}

/** `sort` is the position's UTC time; the written time checks it, and an hour covers daylight saving. */
function positionMs(item: Record<string, unknown>, setup: AccountSetup): number {
  const written = [item.raw_time, item.time].map((value) => fromAccountTime(value, setup)).find(Number.isFinite) ?? NaN;
  const sort = Number(item.sort) * 1000;
  if (Number.isFinite(sort) && sort > 946_684_800_000 && (!Number.isFinite(written) || Math.abs(sort - written) <= 3_700_000)) return sort;
  return written;
}

/** "battery: 73.0" → battery 73, as Traccar writes its attributes. */
function readAttributes(value: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const entry of Array.isArray(value) ? value : []) {
    const match = String(entry ?? "").match(/^\s*([A-Za-z][\w .-]{0,40}?)\s*:\s*(.{1,120}?)\s*$/);
    if (!match) continue;
    const raw = match[2];
    out[match[1]] = /^(true|false)$/i.test(raw) ? raw.toLowerCase() === "true" : /^-?\d+(\.\d+)?$/.test(raw) ? Number(raw) : raw;
  }
  const ignition = Object.entries(out).find(([name]) => /^(ignition|acc|engine)$/i.test(name))?.[1];
  if (ignition !== undefined) {
    const on = ignition === true || ignition === 1 || /^(on|yes)$/i.test(String(ignition));
    const off = ignition === false || ignition === 0 || /^(off|no)$/i.test(String(ignition));
    if (on || off) out.ignition = on;
    else delete out.ignition;
  }
  return out;
}

export type StreamaxRoutePoint = {
  id: number;
  deviceId: number;
  protocol: string;
  deviceTime: string;
  fixTime: string;
  serverTime: string;
  valid: boolean;
  latitude: number;
  longitude: number;
  altitude: number;
  /** Knots, as Traccar reports it. */
  speed: number;
  course: number;
  address: string | null;
  accuracy: number;
  network: Record<string, unknown>;
  geofenceIds: number[];
  attributes: Record<string, unknown>;
};

const EVENT_GROUP = 5;

export function parseHistory(body: unknown, platformDeviceId: string, setup: AccountSetup): StreamaxRoutePoint[] {
  const groups = record(body).items;
  if (!Array.isArray(groups)) throw unreadable();
  const deviceId = streamaxHistoryId(platformDeviceId);
  // Positions carry the platform's internal number of the device, which the answer gives beside the public one.
  const device = record(record(body).device);
  const internalId = String(device.id ?? "") === platformDeviceId ? String(device.traccar_device_id ?? "") : "";
  const byTime = new Map<number, StreamaxRoutePoint>();
  for (const value of groups) {
    const group = record(value);
    if (Number(group.status) === EVENT_GROUP || !Array.isArray(group.items)) continue;
    for (const row of group.items) {
      const item = record(row);
      if (item.device_id != null && ![platformDeviceId, internalId].includes(String(item.device_id))) continue;
      const ms = positionMs(item, setup);
      const latitude = Number(item.latitude ?? item.lat);
      const longitude = Number(item.longitude ?? item.lng);
      const valid = Number.isFinite(latitude) && Number.isFinite(longitude) && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
      if (!Number.isFinite(ms) || !valid || (latitude === 0 && longitude === 0)) continue;
      const speed = (Number(item.speed) || 0) * setup.kphPerUnit * KNOTS_PER_KPH;
      const fixTime = new Date(ms).toISOString();
      // The same position is listed in the stop it ends and in the drive it starts.
      byTime.set(ms, {
        id: ROW_ID_BASE + (Number(item.id) || ms % ROW_ID_BASE),
        deviceId,
        protocol: "streamax",
        deviceTime: fixTime,
        fixTime,
        serverTime: fixTime,
        valid: item.valid !== 0 && item.valid !== false,
        latitude,
        longitude,
        altitude: Number(item.altitude) || 0,
        speed,
        course: Number(item.course) || 0,
        address: null,
        accuracy: 0,
        network: {},
        geofenceIds: [],
        attributes: { ...readAttributes(item.other_arr), motion: speed > 1.6 }
      });
    }
  }
  return [...byTime.entries()].sort((a, b) => a[0] - b[0]).map((entry) => entry[1]);
}

async function readWindow(
  config: TrackeraxConfig,
  platformDeviceId: string,
  fromMs: number,
  toMs: number,
  setup: AccountSetup,
  options: TrackeraxCallOptions
): Promise<StreamaxRoutePoint[]> {
  const [fromDate, fromTime] = toAccountTime(fromMs, setup).split(" ");
  const [toDate, toTime] = toAccountTime(toMs, setup).split(" ");
  try {
    const body = await trackeraxGet(
      config,
      "/get_history",
      { device_id: platformDeviceId, from_date: fromDate, from_time: fromTime.slice(0, 5), to_date: toDate, to_time: toTime.slice(0, 5), with_details: 1 },
      { timeoutMs: HISTORY_TIMEOUT_MS, ...options }
    );
    return parseHistory(body, platformDeviceId, setup);
  } catch (error) {
    // Too many positions for one answer: ask for each half.
    if (!(error instanceof TrackeraxError) || !error.refused || toMs - fromMs <= MIN_CHUNK_MS) throw error;
    const middle = fromMs + Math.floor((toMs - fromMs) / 2);
    const first = await readWindow(config, platformDeviceId, fromMs, middle, setup, options);
    return [...first, ...(await readWindow(config, platformDeviceId, middle, toMs, setup, options))];
  }
}

/** A page asks for route, trips, stops and events of one window at about the same time: read it once. */
const POSITION_TTL_MS = 30_000;
const MAX_CACHED_POINTS = 60_000;
const positionCache = new Map<string, { at: number; size: number; value: Promise<StreamaxRoutePoint[]> }>();

function trimPositionCache(now: number) {
  for (const [key, entry] of positionCache) if (now - entry.at > POSITION_TTL_MS) positionCache.delete(key);
  let total = [...positionCache.values()].reduce((sum, entry) => sum + entry.size, 0);
  for (const [key, entry] of positionCache) {
    if (total <= MAX_CACHED_POINTS) break;
    positionCache.delete(key);
    total -= entry.size;
  }
}

export function loadStreamaxPositions(
  config: TrackeraxConfig,
  platformDeviceId: string,
  fromMs: number,
  toMs: number,
  options: TrackeraxCallOptions = {}
): Promise<StreamaxRoutePoint[]> {
  const now = Date.now();
  trimPositionCache(now);
  const key = `${config.baseUrl}|${platformDeviceId}|${fromMs}|${toMs}`;
  const hit = positionCache.get(key);
  if (hit) return hit.value;
  const value = (async () => {
    const setup = await readAccountSetup(config, options);
    // The account's offset is today's: an hour either side covers a clock change inside the range.
    const start = fromMs - 3_600_000;
    const end = Math.min(toMs, now) + 3_600_000;
    const points = new Map<number, StreamaxRoutePoint>();
    for (let at = start; at < end; at += CHUNK_MS) {
      for (const point of await readWindow(config, platformDeviceId, at, Math.min(end, at + CHUNK_MS + 60_000), setup, options)) {
        const ms = Date.parse(point.fixTime);
        if (ms >= fromMs && ms <= toMs) points.set(ms, point);
      }
    }
    return [...points.values()];
  })();
  const entry = { at: now, size: 0, value };
  positionCache.set(key, entry);
  value.then(
    (points) => {
      entry.size = points.length;
      trimPositionCache(Date.now());
    },
    () => {
      if (positionCache.get(key) === entry) positionCache.delete(key);
    }
  );
  return value;
}

const toStored = (point: StreamaxRoutePoint): StoredTraccarPosition => ({
  deviceId: point.deviceId,
  fixMs: Date.parse(point.fixTime),
  lat: point.latitude,
  lon: point.longitude,
  speed: point.speed,
  course: point.course,
  ignition: typeof point.attributes.ignition === "boolean" ? point.attributes.ignition : null,
  address: point.address,
  // The platform's own odometer (metres). Trip distance comes from it, as on its movement reports.
  totalDistance: odometerM(point.attributes.totaldistance)
});

function odometerM(value: unknown): number | null {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const metres = Number(value);
  return Number.isFinite(metres) && metres >= 0 ? metres : null;
}

/**
 * Streamax units report ignition on a few positions only (11 of 470 in a day). Ignition decides trips
 * only when every moving position carries it; otherwise a position without it would count as
 * "ignition off" and a day of driving would shrink to seconds. Movement decides instead.
 */
function streamaxTripRules(points: StreamaxRoutePoint[], rules: TripRules): TripRules {
  const moving = points.filter((point) => point.valid && point.speed > rules.movingSpeedKnots);
  const ignitionEverywhere = moving.length > 0 && moving.every((point) => typeof point.attributes.ignition === "boolean");
  return ignitionEverywhere ? rules : { ...rules, useIgnition: false };
}

export const streamaxTrips = (points: StreamaxRoutePoint[], deviceName: string, rules: TripRules) =>
  computeTraccarTrips(points.filter((point) => point.valid).map(toStored), streamaxTripRules(points, rules)).map((trip) => ({
    ...trip,
    deviceName,
    driverUniqueId: null,
    driverName: null
  }));

/** The time between trips, with the first and last position of the window as its edges. */
export function streamaxStops(points: StreamaxRoutePoint[], trips: TraccarTripRow[], deviceName: string) {
  if (!points.length) return [];
  const first = points[0];
  const last = points[points.length - 1];
  const edges = [
    { end: first.fixTime, lat: first.latitude, lon: first.longitude },
    ...trips.map((trip) => ({ end: trip.endTime, lat: trip.endLat, lon: trip.endLon }))
  ];
  return edges.flatMap((edge, index) => {
    const endTime = trips[index]?.startTime ?? last.fixTime;
    const duration = Date.parse(endTime) - Date.parse(edge.end);
    if (duration <= 0) return [];
    return [{
      deviceId: first.deviceId,
      deviceName,
      duration,
      startTime: edge.end,
      startAddress: null,
      startLat: edge.lat,
      startLon: edge.lon,
      endTime,
      endAddress: null,
      endLat: edge.lat,
      endLon: edge.lon,
      // Traccar's names for the place of a stop.
      latitude: edge.lat,
      longitude: edge.lon,
      address: null,
      engineHours: 0,
      spentFuel: 0,
      distance: 0,
      averageSpeed: 0,
      maxSpeed: 0
    }];
  });
}

export function streamaxSummary(deviceId: number, trips: TraccarTripRow[], deviceName: string, from: string, to: string) {
  const distance = trips.reduce((sum, trip) => sum + trip.distance, 0);
  const movingMs = trips.reduce((sum, trip) => sum + trip.movingDuration, 0);
  return {
    deviceId,
    deviceName,
    startTime: from,
    endTime: to,
    distance,
    averageSpeed: movingMs > 0 ? (distance / 1000 / (movingMs / 3_600_000)) * KNOTS_PER_KPH : 0,
    maxSpeed: trips.reduce((max, trip) => Math.max(max, trip.maxSpeed), 0),
    spentFuel: 0,
    // Milliseconds, as Traccar answers.
    engineHours: trips.reduce((sum, trip) => sum + trip.duration, 0)
  };
}

export type StreamaxEvent = {
  id: number;
  platformDeviceId: string;
  /** For example "ignition_on" or "zone_in". */
  type: string;
  alertName: string;
  alertType: string;
  title: string;
  timeMs: number;
  latitude: number | null;
  longitude: number | null;
  speedKph: number | null;
  course: number | null;
  address: string;
  /** Traccar id of the Vivi location, 0 when the geofence is not Vivi's. */
  geofenceId: number;
  geofenceName: string;
  /** The camera's clip or photo of this event is on the platform. */
  hasClip: boolean;
};

const numberOrNull = (value: unknown) => (value === null || value === undefined || value === "" || !Number.isFinite(Number(value)) ? null : Number(value));

export function parseEvent(value: unknown, setup: AccountSetup): StreamaxEvent | null {
  const item = record(value);
  const id = Number(item.id);
  const platformDeviceId = String(item.device_id ?? "").trim();
  const timeMs = fromAccountTime(item.time, setup);
  if (!(id > 0) || !platformDeviceId || !Number.isFinite(timeMs)) return null;
  const speed = numberOrNull(item.speed);
  const geofence = String(record(item.geofence).name ?? "").trim();
  const location = geofence.match(/^VIVI:(\d+):(.*)$/);
  return {
    id,
    platformDeviceId,
    type: String(item.type ?? "").trim(),
    alertName: String(record(item.alert).name ?? "").trim(),
    alertType: String(record(item.alert).type ?? "").trim(),
    title: String(item.name ?? item.message ?? "").trim(),
    timeMs,
    latitude: numberOrNull(item.latitude),
    longitude: numberOrNull(item.longitude),
    speedKph: speed === null ? null : Math.round(speed * setup.kphPerUnit),
    course: numberOrNull(item.course),
    address: String(item.address ?? "").trim(),
    geofenceId: location ? Number(location[1]) : 0,
    geofenceName: location ? location[2] : geofence,
    hasClip: item.has_attachment === true || Number(item.has_attachment) === 1
  };
}

const EVENT_PAGE = 500;
const MAX_EVENT_PAGES = 20;

/** Events of one device, or of the whole account when no device is given. Oldest first. */
export async function loadStreamaxEvents(
  config: TrackeraxConfig,
  input: { platformDeviceId?: string; fromMs: number; toMs: number },
  options: TrackeraxCallOptions = {}
): Promise<StreamaxEvent[]> {
  const setup = await readAccountSetup(config, options);
  const events = new Map<number, StreamaxEvent>();
  for (let page = 1; page <= MAX_EVENT_PAGES; page += 1) {
    const body = await trackeraxGet(
      config,
      "/get_events",
      {
        ...(input.platformDeviceId ? { device_id: input.platformDeviceId } : {}),
        date_from: toAccountTime(input.fromMs - 3_600_000, setup),
        date_to: toAccountTime(input.toMs + 3_600_000, setup),
        includes: "alert",
        limit: EVENT_PAGE,
        page
      },
      { timeoutMs: HISTORY_TIMEOUT_MS, ...options }
    );
    const items = record(body.items);
    if (!Array.isArray(items.data)) throw unreadable();
    for (const row of items.data) {
      const event = parseEvent(row, setup);
      if (!event || event.timeMs < input.fromMs || event.timeMs > input.toMs) continue;
      if (input.platformDeviceId && event.platformDeviceId !== input.platformDeviceId) continue;
      events.set(event.id, event);
    }
    if (!(Number(items.last_page) > page)) break;
  }
  return [...events.values()].sort((a, b) => a.timeMs - b.timeMs || a.id - b.id);
}

const TRACCAR_EVENT_TYPES: Record<string, string> = {
  ignition_on: "ignitionOn",
  ignition_off: "ignitionOff",
  zone_in: "geofenceEnter",
  zone_out: "geofenceExit",
  overspeed: "deviceOverspeed",
  offline_duration: "deviceOffline",
  move_start: "deviceMoving",
  stop_duration: "deviceStopped"
};

/** Event ids of their own, so they never meet a Traccar event in "already sent". */
export const streamaxEventId = (event: StreamaxEvent) => ROW_ID_BASE + event.id;

export const traccarTypeOf = (event: StreamaxEvent) => TRACCAR_EVENT_TYPES[event.type] ?? "alarm";

/** Traccar event for the report pages. `names` are the Vivi notifications it belongs to. */
export function toTraccarEvent(event: StreamaxEvent, names: string[]) {
  const type = traccarTypeOf(event);
  const eventTime = new Date(event.timeMs).toISOString();
  // Traccar's own events go by their type. A speed rule with a name of its own is listed under that name.
  const native = names.some((name) => nativeTraccarTypeForLibraryRow({ description: name }) === type);
  const named = type === "alarm" || (type === "deviceOverspeed" && names.length > 0 && !native);
  return {
    id: streamaxEventId(event),
    type: named ? "alarm" : type,
    eventTime,
    serverTime: eventTime,
    deviceId: streamaxHistoryId(event.platformDeviceId),
    positionId: 0,
    geofenceId: event.geofenceId,
    maintenanceId: 0,
    attributes: {
      source: "streamax",
      ...(named ? { alarm: names[0] || event.title || event.type } : {}),
      ...(event.latitude !== null && event.longitude !== null ? { latitude: event.latitude, longitude: event.longitude } : {}),
      ...(event.speedKph !== null ? { speed: event.speedKph * KNOTS_PER_KPH, speedKph: event.speedKph } : {}),
      ...(event.address ? { address: event.address } : {}),
      ...(event.geofenceName ? { geofenceName: event.geofenceName } : {})
    }
  };
}

/** Traccar raises these for every device; the platform only for devices with an ignition alert. */
export function ignitionEvents(points: StreamaxRoutePoint[]) {
  const out: Array<ReturnType<typeof toTraccarEvent>> = [];
  let last: boolean | null = null;
  for (const point of points) {
    const ignition = point.attributes.ignition;
    if (typeof ignition !== "boolean") continue;
    if (last !== null && ignition !== last) {
      out.push({
        id: point.id,
        type: ignition ? "ignitionOn" : "ignitionOff",
        eventTime: point.fixTime,
        serverTime: point.fixTime,
        deviceId: point.deviceId,
        positionId: point.id,
        geofenceId: 0,
        maintenanceId: 0,
        attributes: { source: "streamax", latitude: point.latitude, longitude: point.longitude, speed: point.speed }
      });
    }
    last = ignition;
  }
  return out;
}
