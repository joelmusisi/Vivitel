import { TrackeraxError, trackeraxGet, trackeraxGetMap, type TrackeraxCallOptions } from "./client";
import type { TrackeraxConfig } from "./secrets";

/**
 * TrackeraX identifiers keep their own names. Nothing may save them as an asset's `imei` by accident:
 * the Traccar and GPS IoT forwarding endpoints find a vehicle's owner by that field.
 */
export type TrackeraxDevice = {
  platformDeviceId: string;
  platformImei: string;
  name: string;
  status: string;
  noGps: boolean;
};

export type TrackeraxLiveDevice = {
  platformDeviceId: string;
  platformImei: string;
  name: string;
  plate: string;
  status: string;
  /** ISO time of the last position, or null when the device never reported. */
  positionAt: string | null;
  latitude: number | null;
  longitude: number | null;
  /** Null when TrackeraX names a speed unit Vivi does not know. */
  speedKph: number | null;
  course: number | null;
  ignition: boolean | null;
  address: string;
};

const row = (value: unknown) =>
  (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<string, unknown>;

/** TrackeraX writes "-" for "no value". */
const text = (value: unknown) => {
  const out = String(value ?? "").trim();
  return out === "-" ? "" : out;
};

const num = (value: unknown): number | null => {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const KPH_PER_UNIT: Record<string, number> = { "": 1, kph: 1, kmh: 1, "km/h": 1, mph: 1.609344, kn: 1.852 };

const speedKph = (value: unknown, unit: unknown) => {
  const speed = num(value);
  const factor = KPH_PER_UNIT[text(unit).toLowerCase()];
  return speed === null || factor === undefined ? null : Math.round(speed * factor * 10) / 10;
};

/** The exact 0,0 point means "no fix yet", not a vehicle in the Gulf of Guinea. */
const coordinates = (item: Record<string, unknown>) => {
  const latitude = num(item.lat);
  const longitude = num(item.lng);
  const valid =
    latitude !== null &&
    longitude !== null &&
    Math.abs(latitude) <= 90 &&
    Math.abs(longitude) <= 180 &&
    !(latitude === 0 && longitude === 0);
  return valid ? { latitude, longitude } : { latitude: null, longitude: null };
};

export function mapTrackeraxDevice(value: unknown): TrackeraxDevice | null {
  const item = row(value);
  const id = text(item.id);
  if (!id) return null;
  return {
    platformDeviceId: id,
    platformImei: text(item.imei),
    name: text(item.name),
    status: text(item.status),
    noGps: item.no_gps === true
  };
}

export function mapTrackeraxLiveDevice(value: unknown): TrackeraxLiveDevice | null {
  const item = row(value);
  const data = row(item.device_data);
  const id = text(item.id);
  if (!id) return null;
  const seconds = num(item.timestamp);
  return {
    platformDeviceId: id,
    platformImei: text(data.imei),
    name: text(item.name),
    plate: text(data.plate_number),
    status: text(item.online),
    positionAt: seconds && seconds > 0 && seconds < 1e11 ? new Date(seconds * 1000).toISOString() : null,
    ...coordinates(item),
    speedKph: speedKph(item.speed, item.distance_unit_hour),
    course: num(item.course),
    ignition: typeof item.engine_status === "boolean" ? item.engine_status : null,
    address: text(item.address)
  };
}

const list = <T>(value: unknown, map: (item: unknown) => T | null): T[] => {
  // A missing list is a changed or broken answer. Showing it as "no devices" would hide the fault.
  if (!Array.isArray(value)) throw new TrackeraxError("The Streamax server sent an answer Vivi could not read.", 502);
  return value.map(map).filter((item): item is T => item !== null);
};

export async function listTrackeraxDevices(
  config: TrackeraxConfig,
  input: { page: number; limit: number; search?: string },
  options?: TrackeraxCallOptions
) {
  const body = await trackeraxGet(config, "/get_devices_light", { page: input.page, limit: input.limit, ...(input.search ? { s: input.search } : {}) }, options);
  const pagination = row(body.pagination);
  const devices = list(body.data, mapTrackeraxDevice);
  return {
    devices,
    page: num(pagination.current_page) ?? input.page,
    total: num(pagination.total) ?? devices.length,
    hasMore: pagination.has_more_pages === true
  };
}

/**
 * Devices that changed since `since` (Unix seconds from the previous answer). TrackeraX does not document
 * what comes back without it, so a page must not treat the first answer as the full device list.
 */
export async function listTrackeraxLive(config: TrackeraxConfig, since: number | null, options?: TrackeraxCallOptions) {
  const body = await trackeraxGet(config, "/get_devices_latest", since === null ? {} : { time: since }, options);
  return { devices: list(body.items, mapTrackeraxLiveDevice), since: num(body.time) };
}

const MAP_PAGE = 1000;

/** Every device of the account with its last position, by device id. */
export async function loadTrackeraxPositions(config: TrackeraxConfig, options?: TrackeraxCallOptions) {
  const devices = new Map<string, TrackeraxLiveDevice>();
  for (let page = 1; page <= 10; page += 1) {
    const groups = await trackeraxGetMap(config, { page, limit: MAP_PAGE }, options);
    const items = groups.flatMap((group) => list(row(group).items, mapTrackeraxLiveDevice));
    const before = devices.size;
    for (const device of items) devices.set(device.platformDeviceId, device);
    // A short page is the last one; a page with nothing new means the server ignored paging.
    if (items.length < MAP_PAGE || devices.size === before) break;
  }
  return devices;
}

/** The camera channels of a vehicle and what each one sees (front, driver, cabin…), as set on the platform. */
export type CameraViews = { channels: number[]; roles: Record<string, string> };

export async function loadCameraViews(config: TrackeraxConfig, options?: TrackeraxCallOptions): Promise<Map<string, CameraViews>> {
  const views = new Map<string, CameraViews>();
  for (let page = 1; page <= 10; page += 1) {
    const items = (await trackeraxGetMap(config, { page, limit: MAP_PAGE }, options)).flatMap((group) => {
      const found = row(group).items;
      return Array.isArray(found) ? found.map(row) : [];
    });
    const before = views.size;
    for (const item of items) {
      const data = row(item.device_data);
      const listed = item.camera_channels ?? data.camera_channels;
      const channels = (Array.isArray(listed) ? listed : []).map(Number).filter((channel) => Number.isInteger(channel) && channel >= 1 && channel <= 8);
      const roles = Object.fromEntries(Object.entries(row(item.camera_channel_roles ?? data.camera_channel_roles)).map(([channel, role]) => [channel, String(role)]));
      views.set(String(item.id ?? data.id ?? ""), { channels: [...new Set(channels)].sort((a, b) => a - b), roles });
    }
    if (items.length < MAP_PAGE || views.size === before) break;
  }
  return views;
}

/** The channel that shows the wanted view (1 road, 2 cabin, 3 driver) on this vehicle. */
export function channelOfView(wanted: number, views: CameraViews | undefined): number {
  if (!views?.channels.length) return wanted;
  const roles = wanted === 1 ? ["front"] : wanted === 2 ? ["cabin", "driver"] : wanted === 3 ? ["driver", "cabin"] : [];
  for (const role of roles) {
    const channel = views.channels.find((entry) => views.roles[entry] === role);
    if (channel) return channel;
  }
  return [...views.channels].reverse().find((channel) => channel <= wanted) ?? views.channels[0];
}
