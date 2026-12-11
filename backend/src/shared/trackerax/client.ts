import type { TrackeraxConfig } from "./secrets";

/**
 * The only TrackeraX reads Vivi makes. TrackeraX also deletes and changes things over GET
 * (for example /destroy_device), so "GET only" is not enough: every path must be listed here.
 */
export const TRACKERAX_READ_PATHS = ["/get_devices_light", "/get_devices_latest", "/get_devices_map", "/devices_groups", "/get_alerts", "/get_geofences", "/get_history", "/get_events", "/edit_setup_data", "/edit_device_data", "/cameras/events", "/get_user_data"] as const;
export type TrackeraxReadPath = (typeof TRACKERAX_READ_PATHS)[number];

/**
 * The only changes: add a device, group, alert or geofence, change an alert or geofence, and switch an alert on
 * or off; and ask a camera again for an event's clip. `trackeraxEditDevice` changes a device. Vivi deletes only through
 * `trackeraxDestroyDevice`, for devices the Streamax clean-up listed and an administrator confirmed: a deleted
 * device loses its history for good.
 */
export const TRACKERAX_WRITE_PATHS = ["/add_device", "/devices_groups/store", "/add_alert", "/edit_alert", "/change_active_alert", "/add_geofence", "/edit_geofence", "/events/video_retry"] as const;
export type TrackeraxWritePath = (typeof TRACKERAX_WRITE_PATHS)[number];

export const TRACKERAX_TIMEOUT_MS = 8_000;

/**
 * Messages reach the browser, so they never contain the request address (it carries the key) and
 * never name the platform behind Vivi: users only know the device brand, Streamax.
 */
export class TrackeraxError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** The server read the request and said no to its values, so the same request never works. */
    readonly refused = false
  ) {
    super(message);
    this.name = "TrackeraxError";
  }
}

export type TrackeraxFetch = (url: string, init: RequestInit) => Promise<Response>;

export type TrackeraxCallOptions = { fetchImpl?: TrackeraxFetch; timeoutMs?: number };

async function call(
  config: TrackeraxConfig,
  path: string,
  query: Record<string, string | number>,
  payload: Record<string, unknown> | null,
  options: TrackeraxCallOptions
): Promise<unknown> {
  const url = new URL(`${config.baseUrl}${path}`);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));
  url.searchParams.set("lang", "en");
  url.searchParams.set("user_api_hash", config.apiHash);

  const fetchImpl: TrackeraxFetch = options.fetchImpl ?? ((target, init) => fetch(target, init));
  const controller = new AbortController();
  // Covers the body too: a server that answers and then stalls must not hold the request open.
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? TRACKERAX_TIMEOUT_MS);
  let status = 0;
  let text = "";
  try {
    // Never follow a redirect: it would carry the key to another address.
    const response = await fetchImpl(url.toString(), {
      method: payload ? "POST" : "GET",
      headers: { accept: "application/json", ...(payload ? { "content-type": "application/json" } : {}) },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
      redirect: "manual",
      signal: controller.signal
    });
    status = response.status;
    text = await response.text();
  } catch {
    throw controller.signal.aborted
      ? new TrackeraxError("The Streamax server did not answer in time.", 504)
      : new TrackeraxError("The Streamax server could not be reached.", 502);
  } finally {
    clearTimeout(timer);
  }

  // 502, not 401: the browser reads 401 as "your Vivi session ended".
  // TrackeraX also answers 401 when its API is switched off and 403 when the caller's address is blocked.
  if (status === 401 || status === 403) {
    throw new TrackeraxError("The Streamax server refused access. Check the account key, and that its API is on and Vivi is not blocked.", 502);
  }
  if (status === 429) throw new TrackeraxError("The Streamax server is limiting requests. Try again shortly.", 503);
  if (status < 200 || status >= 300) {
    const fields = refusedFields(text);
    throw new TrackeraxError(
      fields ? `The Streamax server did not accept: ${fields}.` : `The Streamax server answered with an error (${status}) to ${path.split("/")[1]}.`,
      502,
      Boolean(fields) || status === 422
    );
  }

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  if (!body || typeof body !== "object") throw unreadable();
  if ((body as Record<string, unknown>).status === 0) throw new TrackeraxError("The Streamax server rejected the request.", 502, true);
  return body;
}

/** Names of the refused fields only. The server's own sentences could name the platform or repeat a value. */
function refusedFields(text: string): string {
  try {
    const errors = (JSON.parse(text) as Record<string, unknown>)?.errors;
    if (!errors || typeof errors !== "object" || Array.isArray(errors)) return "";
    return Object.keys(errors).filter((name) => /^[a-z0-9_.]{1,40}$/i.test(name)).slice(0, 6).join(", ");
  } catch {
    return "";
  }
}

const unreadable = () => new TrackeraxError("The Streamax server sent an answer Vivi could not read.", 502);
const notAllowed = () => new TrackeraxError("This call is not allowed.", 403);

const asObject = (body: unknown) => {
  if (Array.isArray(body)) throw unreadable();
  return body as Record<string, unknown>;
};

export async function trackeraxGet(
  config: TrackeraxConfig,
  path: Exclude<TrackeraxReadPath, "/get_devices_map">,
  query: Record<string, string | number> = {},
  options: TrackeraxCallOptions = {}
): Promise<Record<string, unknown>> {
  if (!TRACKERAX_READ_PATHS.includes(path)) throw notAllowed();
  const body = await call(config, path, query, null, options);
  // An account without groups may answer with an empty list instead of an object.
  return path === "/devices_groups" && Array.isArray(body) ? { data: body } : asObject(body);
}

/** Every device with its last position, grouped: [{ id, title, items: [...] }]. */
export async function trackeraxGetMap(
  config: TrackeraxConfig,
  query: Record<string, string | number>,
  options: TrackeraxCallOptions = {}
): Promise<unknown[]> {
  const body = await call(config, "/get_devices_map", query, null, options);
  if (!Array.isArray(body)) throw unreadable();
  return body;
}

export async function trackeraxPost(
  config: TrackeraxConfig,
  path: TrackeraxWritePath,
  payload: Record<string, unknown>,
  options: TrackeraxCallOptions = {}
): Promise<Record<string, unknown>> {
  if (!TRACKERAX_WRITE_PATHS.includes(path)) throw notAllowed();
  return asObject(await call(config, path, {}, payload, options));
}

/** Asks a camera to take a photo on one channel; it uploads the picture to its own gallery. */
export async function trackeraxTakePhoto(
  config: TrackeraxConfig,
  deviceId: string,
  channel: number,
  options: TrackeraxCallOptions = {}
): Promise<Record<string, unknown>> {
  if (!/^\d+$/.test(deviceId) || !Number.isInteger(channel) || channel < 1 || channel > 8) throw notAllowed();
  return asObject(await call(config, `/cameras/photo/${deviceId}`, {}, { channel }, options));
}

export type TrackeraxDeviceFields = { name?: string; plate_number?: string; device_model?: string; group_id?: number };

/** Required in every edit, whatever changes. */
const EDIT_REQUIRED = ["name", "imei", "icon_id", "fuel_measurement_id", "tail_length", "min_moving_speed", "min_fuel_fillings", "min_fuel_thefts"];

/** Changes only the given fields of a device: the required ones are sent back as the platform has them now. */
export async function trackeraxEditDevice(
  config: TrackeraxConfig,
  deviceId: string,
  fields: TrackeraxDeviceFields,
  options: TrackeraxCallOptions = {}
): Promise<void> {
  if (!/^\d+$/.test(deviceId)) throw notAllowed();
  const { item } = asObject(await call(config, "/edit_device_data", { device_id: deviceId }, null, options));
  if (!item || typeof item !== "object") throw unreadable();
  const current = item as Record<string, unknown>;
  const unchanged = Object.fromEntries(EDIT_REQUIRED.filter((name) => current[name] != null).map((name) => [name, current[name]]));
  await call(config, "/edit_device", { device_id: deviceId }, { ...unchanged, ...fields }, options);
}

const DEVICE_READ = /^(live_stream_status\/[1-8]|media|video\/recording_list|video\/downloads)$/;
const DEVICE_WRITE = ["live_stream_start", "live_stream_stop", "video/recording_list_start", "video/file_download_start", "video/playback_start", "video/playback_control"];

/** Video calls of one device. A payload makes it a request to the camera; without one it only reads. */
export async function trackeraxDevice(
  config: TrackeraxConfig,
  deviceId: string,
  action: string,
  payload: Record<string, unknown> | null,
  options: TrackeraxCallOptions = {},
  query: Record<string, string | number> = {}
): Promise<unknown> {
  if (!/^\d+$/.test(deviceId) || !(payload ? DEVICE_WRITE.includes(action) : DEVICE_READ.test(action))) throw notAllowed();
  return call(config, `/devices/${deviceId}/${action}`, query, payload, options);
}

const PLAYBACK_FILE = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.(m3u8|ts)$/;

/** The playlist, or one piece of video, of the recording a camera is playing now. */
export async function trackeraxPlaybackFile(
  config: TrackeraxConfig,
  deviceId: string,
  channel: number,
  file: string,
  options: TrackeraxCallOptions = {}
): Promise<Uint8Array> {
  if (!/^\d+$/.test(deviceId) || !Number.isInteger(channel) || channel < 1 || channel > 8 || !PLAYBACK_FILE.test(file)) throw notAllowed();
  const url = new URL(`${config.baseUrl}/devices/${deviceId}/live_stream_proxy/${channel}/${file}`);
  url.searchParams.set("playback", "1");
  url.searchParams.set("user_api_hash", config.apiHash);
  const fetchImpl: TrackeraxFetch = options.fetchImpl ?? ((target, init) => fetch(target, init));
  let response: Response;
  let bytes: Uint8Array;
  try {
    response = await fetchImpl(url.toString(), { method: "GET", redirect: "manual", signal: AbortSignal.timeout(options.timeoutMs ?? 20_000) });
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch {
    throw new TrackeraxError("The Streamax server could not be reached.", 502);
  }
  if (response.status !== 200 || !bytes.length) throw new TrackeraxError(`The Streamax server answered with an error (${response.status}) to a recording.`, 502);
  return bytes;
}

const MEDIA_PATH = /^\/(events\/\d+\/attachment|devices\/\d+\/media\/file\/[A-Za-z0-9%_=+.-]+|device_media\/camera\/file\/\d+\/[A-Za-z0-9%_=+.-]+)$/;

/** The path of a camera file from an address the platform sent, without its host and key; "" when it is anything else. */
export function trackeraxMediaPath(address: unknown): string {
  try {
    const path = new URL(String(address ?? ""), "https://platform.invalid").pathname.replace(/^\/api(?=\/)/, "");
    return MEDIA_PATH.test(path) ? path : "";
  } catch {
    return "";
  }
}

/** A camera file as the platform sends it. `range` is the player's own Range header. */
export async function trackeraxMedia(
  config: TrackeraxConfig,
  path: string,
  range: string | null = null,
  options: TrackeraxCallOptions = {}
): Promise<Response> {
  if (!MEDIA_PATH.test(path)) throw notAllowed();
  const url = new URL(`${config.baseUrl}${path}`);
  url.searchParams.set("inline", "1");
  url.searchParams.set("user_api_hash", config.apiHash);
  const fetchImpl: TrackeraxFetch = options.fetchImpl ?? ((target, init) => fetch(target, init));
  try {
    return await fetchImpl(url.toString(), { method: "GET", headers: range ? { range } : {}, redirect: "manual", signal: AbortSignal.timeout(options.timeoutMs ?? 120_000) });
  } catch {
    throw new TrackeraxError("The Streamax server could not be reached.", 502);
  }
}

/** The one delete Vivi makes: a device the Streamax clean-up listed and an administrator confirmed. */
export const TRACKERAX_DESTROY_DEVICE_PATH = "/destroy_device";

export async function trackeraxDestroyDevice(config: TrackeraxConfig, deviceId: string, options: TrackeraxCallOptions = {}): Promise<void> {
  const id = Number(deviceId);
  if (!Number.isInteger(id) || id <= 0) throw new TrackeraxError("This device id is not valid.", 400);
  await call(config, TRACKERAX_DESTROY_DEVICE_PATH, { device_id: id }, null, options);
}
