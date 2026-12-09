import { libraryRowDelayMs, nativeTraccarTypeForLibraryRow, type LibraryCondition, type ServerLibraryRow } from "../serverAlertRules";
import { trackeraxGet, trackeraxPost, TrackeraxError, type TrackeraxCallOptions } from "./client";
import type { TrackeraxConfig } from "./secrets";

/**
 * Notifications of one Streamax device, as alerts on the platform. One alert per device and event: an alert can
 * never cover another customer's vehicle. Vivi recognises its own alerts by name and only ever adds them, changes
 * them, or switches them on and off.
 */
const normalize = (value: unknown) => String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Events without a setting, by name. First match wins. Events with a limit take it from the notification library. */
const ALERT_TYPES: Array<[RegExp, string | null]> = [
  [/cancel|passenger|parked/, null],
  // The camera alarm of this name compares the speed with the road sign it read.
  [/^vivi overspeed$|speed sign|road sign/, "adas_road_sign_overrun"],
  [/fatigue|eye clos|drows|yawn/, "dms_drowsy"],
  [/phone/, "dms_phone"],
  [/smok/, "dms_smoking"],
  [/distract/, "dms_distracted"],
  [/seat ?belt/, "dms_seatbelt"],
  [/no driver/, "dms_driver_absent"],
  [/driver id mismatch/, "dms_auth_failed"],
  [/lane depart/, "adas_ldw"],
  [/forward collision/, "adas_fcw"],
  [/following distance|headway/, "adas_hmw"],
  [/pedestrian/, "adas_pcw"],
  [/blind spot.*left|left blind/, "bsd_left_rear"],
  [/blind spot.*right|right blind/, "bsd_right_rear"],
  [/rear blind|blind spot.*rear/, "bsd_rear"],
  [/infrared blocked|sunglasses/, "dms_ir_sunglasses"],
  [/video loss/, "video_signal_loss"],
  [/lens covered|camera covered/, "video_occlusion"],
  [/storage exception/, "video_storage_fault"],
  [/\bsos\b|panic/, "sos"],
  [/impact|crash|possible accident/, "accident"]
];

export const streamaxAlertType = (eventName: unknown): string | null => {
  const name = normalize(eventName);
  return (name && ALERT_TYPES.find(([pattern]) => pattern.test(name))?.[1]) || null;
};

/** Seconds of video to keep around an event. Without a channel the platform takes the camera that saw it. */
export type StreamaxVideo = { before: number; after: number; channel?: number };

/**
 * What the camera notices by itself, with the name people see. Its clips are kept even when nobody is told about the
 * event, unless the site switched video off for that "VIVI" camera alarm in the notification library.
 */
export const CAMERA_EVENTS: Record<string, string> = {
  dms_drowsy: "VIVI Driver Fatigue",
  dms_phone: "VIVI Phone Distraction",
  dms_smoking: "VIVI Smoking",
  dms_distracted: "VIVI Distraction",
  dms_seatbelt: "VIVI Seatbelt",
  dms_driver_absent: "VIVI No Driver",
  dms_driver_abnormal: "Abnormal driver behaviour",
  dms_ir_sunglasses: "VIVI Infrared Blocked",
  dms_auto_capture: "Driver camera photo",
  adas_ldw: "VIVI Lane Departure Warning",
  adas_fcw: "VIVI Forward Collision Warning",
  adas_hmw: "VIVI Headway Monitoring Warning",
  adas_pcw: "VIVI Pedestrian Collision Warning",
  adas_flc: "Frequent lane change",
  adas_obstacle: "Obstacle ahead",
  adas_road_sign_overrun: "Ai: Speed sign overspeeding",
  adas_active_capture: "Road camera photo",
  bsd_rear: "VIVI Rear Blind Spot",
  bsd_left_rear: "VIVI Left Blind Spot Detection",
  bsd_right_rear: "VIVI Right Blind Spot Detection",
  video_abnormal_driving: "Abnormal driving",
  accident: "Impact Detect",
  sos: "Panic button"
};
export const CAMERA_EVENT_VIDEO: StreamaxVideo = { before: 10, after: 10 };

/** One alert Vivi wants on the platform for one device. */
export type StreamaxAlertSpec = {
  /** Last part of the alert's name; the same for every device. */
  key: string;
  type: string;
  /** Limits, in the account's units. */
  fields: Record<string, number>;
  /** Vivi notifications this alert stands for. */
  names: string[];
  /** Only these platform events count, for an alert that raises more than one kind. */
  events?: string[];
  /** Traccar ids of the locations it watches. */
  locations?: number[];
  /** Channels of a location alert, which is not a notification library row. */
  delivery?: { email: boolean; inApp: boolean; sms: boolean };
  video?: StreamaxVideo;
  /** Only there for its video: nobody chose it, so nobody has to hear that the platform refused it. */
  cameraDefault?: boolean;
};

const mergeVideo = (a: StreamaxVideo | undefined, b: StreamaxVideo | undefined): StreamaxVideo | undefined => {
  if (!a || !b) return a ?? b;
  const channel = a.channel === b.channel ? a.channel : a.channel === undefined || b.channel === undefined ? a.channel ?? b.channel : 0;
  return { before: Math.max(a.before, b.before), after: Math.max(a.after, b.after), ...(channel === undefined ? {} : { channel }) };
};

export const slug = (value: unknown) => normalize(value).replace(/ /g, "-").slice(0, 60);
const minutes = (ms: number, fallback: number) => Math.max(1, Math.round(ms / 60_000) || fallback);

const isSpeed = (condition: LibraryCondition) => /^(speed|road speed|gps velocity)$/.test(normalize(condition.field));
const isTrue = (condition: LibraryCondition, value: "true" | "false") =>
  ["is", "="].includes(String(condition.operator ?? "").trim()) && normalize(condition.value) === value;

/**
 * The platform alert for one notification, with the limits set in the library; null when the platform has none.
 * Anything it cannot express exactly (two conditions, a delay on speed) stays with Vivi's own rules.
 */
export function streamaxAlertFor(name: string, row: ServerLibraryRow | undefined, kphPerUnit = 1): StreamaxAlertSpec | null {
  const known = streamaxAlertType(name);
  if (known) return { key: known, type: known, fields: {}, names: [name] };
  const delayMs = row ? libraryRowDelayMs(row) : 0;

  switch (nativeTraccarTypeForLibraryRow({ description: name })) {
    case "ignitionOn":
      return { key: "ignition", type: "ignition", fields: {}, names: [name], events: ["ignition_on"] };
    case "ignitionOff":
      return { key: "ignition", type: "ignition", fields: {}, names: [name], events: ["ignition_off"] };
    case "deviceOffline":
      // Ten minutes of silence: when Traccar calls a device offline.
      return { key: "offline_duration", type: "offline_duration", fields: { offline_duration: minutes(delayMs, 10) }, names: [name] };
    case "deviceMoving":
      return { key: "move_start", type: "move_start", fields: {}, names: [name] };
    case "deviceStopped":
      return { key: "stop_duration", type: "stop_duration", fields: { stop_duration: minutes(delayMs, 1) }, names: [name] };
    case "driverChanged":
      return { key: "driver", type: "driver", fields: {}, names: [name] };
    case "":
      break;
    default:
      return null;
  }

  if (normalize(name) === "gps signal loss") {
    return { key: "no_gps_fix", type: "no_gps_fix", fields: { no_gps_duration: minutes(delayMs, 2) }, names: [name] };
  }
  const conditions = (row?.parameters?.conditions ?? []).filter((condition) => normalize(condition.field));
  const [first, second] = conditions;
  const limit = Number(first?.value);
  if (conditions.length === 1 && isSpeed(first) && first.operator === ">" && limit > 0 && delayMs === 0) {
    return { key: `overspeed:${slug(name)}`, type: "overspeed", fields: { overspeed: Math.round(limit / kphPerUnit) }, names: [name] };
  }
  const idle =
    conditions.length === 2
    && normalize(first.join ?? "and") === "and"
    && conditions.some((condition) => normalize(condition.field) === "ignition" && isTrue(condition, "true"))
    && conditions.some((condition) => ["motion", "vehicle moving", "device moving"].includes(normalize(condition.field)) && isTrue(condition, "false"));
  if (idle && second && delayMs >= 60_000) {
    return { key: `idle_duration:${slug(name)}`, type: "idle_duration", fields: { idle_duration: minutes(delayMs, 1) }, names: [name] };
  }
  return null;
}

/** Notifications that share one alert (two names for the same camera event) become one. */
export function mergeAlertSpecs(specs: StreamaxAlertSpec[]): StreamaxAlertSpec[] {
  const out: StreamaxAlertSpec[] = [];
  for (const spec of specs) {
    const same = out.find((other) => other.key === spec.key && JSON.stringify(other.events) === JSON.stringify(spec.events));
    if (same) {
      same.names = [...new Set([...same.names, ...spec.names])];
      // A chosen notification decides its own video; a camera default only fills in when none was set.
      const video = spec.cameraDefault ? same.video ?? spec.video : mergeVideo(same.video, spec.video);
      if (video) same.video = video;
      if (!spec.cameraDefault) delete same.cameraDefault;
    } else out.push({ ...spec, names: [...spec.names] });
  }
  return out;
}

export const alertName = (deviceId: string, key: string) => `VIVI:${deviceId}:${key}`;

/** The Vivi notifications behind a platform event of this device; none for an alert Vivi did not make. */
export const specsForEvent = (specs: StreamaxAlertSpec[], event: { platformDeviceId: string; alertName: string; type: string }) =>
  specs.filter((spec) => alertName(event.platformDeviceId, spec.key) === event.alertName && (!spec.events || spec.events.includes(event.type)));

const idsOf = (value: unknown) =>
  Array.isArray(value)
    ? value.map((item) => Number(item && typeof item === "object" ? (item as Record<string, unknown>).id : item)).filter((id) => id > 0).sort((a, b) => a - b)
    : null;

/** Entering and leaving watch `geofences`; every other alert is limited to an area with `zones`. */
const areaFields = (spec: StreamaxAlertSpec, areas: Map<number, number>): Record<string, unknown> => {
  if (!spec.locations) return {};
  const ids = spec.locations.map((id) => areas.get(id)).filter((id): id is number => Boolean(id)).sort((a, b) => a - b);
  return spec.type.startsWith("geofence_") ? { geofences: ids } : { zone: 1, zones: ids };
};

const videoFields = (video: StreamaxVideo | undefined): Record<string, unknown> =>
  video
    ? {
        download_video: 1,
        media_type: "photo_video",
        video_seconds_before: video.before,
        video_seconds_after: video.after,
        ...(video.channel === undefined ? {} : { video_channel: video.channel })
      }
    : { download_video: 0 };

export type AlertSyncResult = { applied: string[]; refused: string[] };

export async function applyStreamaxAlerts(
  config: TrackeraxConfig,
  deviceId: string,
  specs: StreamaxAlertSpec[],
  /** Traccar geofence id → geofence id on the platform. */
  areas: Map<number, number> = new Map(),
  options?: TrackeraxCallOptions
): Promise<AlertSyncResult> {
  const body = await trackeraxGet(config, "/get_alerts", {}, options);
  const listed = (body.items as { alerts?: unknown } | undefined)?.alerts;
  // An unreadable list must not look like "no alerts yet": that would add every alert again.
  if (!Array.isArray(listed)) throw new TrackeraxError("The Streamax server sent an answer Vivi could not read.", 502);
  const own = (listed as Array<Record<string, unknown>>).filter((alert) => String(alert.name ?? "").startsWith(`VIVI:${deviceId}:`));

  const result: AlertSyncResult = { applied: [], refused: [] };
  const wanted = new Map<string, { key: string; payload: Record<string, unknown> }>();
  for (const spec of specs) {
    const area = areaFields(spec, areas);
    // An alert for an area without the area would fire everywhere.
    if (spec.locations && !((area.geofences ?? area.zones) as number[]).length) {
      result.refused.push(spec.key);
      continue;
    }
    const name = alertName(deviceId, spec.key);
    // No "notifications": people are told by Vivi, never by the platform behind it.
    wanted.set(name, { key: spec.key, payload: { name, type: spec.type, active: 1, devices: [Number(deviceId)], ...spec.fields, ...area, ...videoFields(spec.video) } });
  }

  const write = async (key: string, path: "/add_alert" | "/edit_alert", payload: Record<string, unknown>): Promise<boolean> => {
    try {
      await trackeraxPost(config, path, payload, options);
      result.applied.push(key);
      return true;
    } catch (error) {
      // One alert the account does not allow must not stop the others.
      if (!(error instanceof TrackeraxError) || !error.refused) throw error;
      // A device whose video the platform cannot fetch must still raise the alert.
      if (payload.download_video === 1) {
        const { media_type: _media, video_seconds_before: _before, video_seconds_after: _after, video_channel: _channel, ...rest } = payload;
        return write(key, path, { ...rest, download_video: 0 });
      }
      result.refused.push(key);
      return false;
    }
  };

  for (const alert of own) {
    const name = String(alert.name);
    const want = wanted.get(name);
    const on = Number(alert.active) === 1;
    wanted.delete(name);
    const switchTo = (active: number) => trackeraxPost(config, "/change_active_alert", { id: Number(alert.id), active }, options);
    if (!want) {
      if (on) await switchTo(0);
      continue;
    }
    const { name: _name, type: _type, active: _active, devices: _devices, ...settings } = want.payload;
    const changed = Object.entries(settings).some(([field, value]) =>
      Array.isArray(value)
        ? JSON.stringify(idsOf(alert[field])) !== JSON.stringify(value)
        : typeof value === "string" ? String(alert[field] ?? "") !== value : Number(alert[field] ?? 0) !== value
    );
    if (changed) {
      // An alert that kept its old limit would report the wrong thing: off until the new one is accepted.
      if (!(await write(want.key, "/edit_alert", { id: Number(alert.id), ...want.payload })) && on) await switchTo(0);
      continue;
    }
    if (!on) await switchTo(1);
    result.applied.push(want.key);
  }
  for (const { key, payload } of wanted.values()) await write(key, "/add_alert", payload);
  return result;
}
