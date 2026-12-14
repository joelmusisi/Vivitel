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
  // Camera events of the notification library, by their full name.
  [/^vivi passenger overload$/, "video_passenger_overload"],
  [/^vivi abnormal driver$/, "dms_driver_abnormal"],
  [/^vivi abnormal driving$/, "video_abnormal_driving"],
  [/^vivi driver change$/, "dms_driver_change"],
  [/^vivi driver not identified$/, "dms_auth_failed"],
  [/^vivi driver camera photo$/, "dms_auto_capture"],
  [/^vivi road camera photo$/, "adas_active_capture"],
  [/^vivi frequent lane change$/, "adas_flc"],
  [/^vivi obstacle detected$/, "adas_obstacle"],
  [/^vivi traffic sign recognition$/, "adas_road_sign_event"],
  [/^vivi storage fault$/, "video_storage_fault"],
  [/^vivi storage almost full$/, "video_storage_threshold"],
  [/^vivi video equipment fault$/, "video_equipment_fault"],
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
export type StreamaxVideo = { before: number; after: number; channel?: number; /** Without a photo of the event. */ media?: "video" };

/** Quarter hours of each weekday in which an alert may fire, as the platform writes them: { monday: ["08:00", …] }. */
export type StreamaxSchedule = Record<string, string[]>;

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
  dms_driver_abnormal: "VIVI Abnormal Driver",
  dms_ir_sunglasses: "VIVI Infrared Blocked",
  dms_auto_capture: "VIVI Driver Camera Photo",
  dms_driver_change: "VIVI Driver Change",
  dms_auth_failed: "VIVI Driver Not Identified",
  adas_ldw: "VIVI Lane Departure Warning",
  adas_fcw: "VIVI Forward Collision Warning",
  adas_hmw: "VIVI Headway Monitoring Warning",
  adas_pcw: "VIVI Pedestrian Collision Warning",
  adas_flc: "VIVI Frequent Lane Change",
  adas_obstacle: "VIVI Obstacle Detected",
  adas_road_sign_overrun: "VIVI Overspeed",
  adas_active_capture: "VIVI Road Camera Photo",
  bsd_rear: "VIVI Rear Blind Spot",
  bsd_left_rear: "VIVI Left Blind Spot Detection",
  bsd_right_rear: "VIVI Right Blind Spot Detection",
  video_abnormal_driving: "VIVI Abnormal Driving",
  video_passenger_overload: "VIVI Passenger Overload",
  accident: "VIVI Impact",
  sos: "Panic Alert"
};
/** Every video of an event has this length on each side, whatever an older library or compile says: it uses SIM data. */
export const EVENT_VIDEO_SECONDS = 3;
export const CAMERA_EVENT_VIDEO: StreamaxVideo = { before: EVENT_VIDEO_SECONDS, after: EVENT_VIDEO_SECONDS };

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
  /** Only fires in these hours; always without it. */
  schedule?: StreamaxSchedule;
  /** Only there for its video: nobody chose it, so nobody has to hear that the platform refused it. */
  cameraDefault?: boolean;
};

const mergeVideo = (a: StreamaxVideo | undefined, b: StreamaxVideo | undefined): StreamaxVideo | undefined => {
  if (!a || !b) return a ?? b;
  const channel = a.channel === b.channel ? a.channel : a.channel === undefined || b.channel === undefined ? a.channel ?? b.channel : 0;
  return { before: Math.max(a.before, b.before), after: Math.max(a.after, b.after), ...(channel === undefined ? {} : { channel }), ...(a.media && b.media ? { media: a.media } : {}) };
};

/** One alert for two notifications fires whenever either of them may. */
const mergeSchedule = (a: StreamaxSchedule | undefined, b: StreamaxSchedule | undefined): StreamaxSchedule | undefined => {
  if (!a || !b) return undefined;
  return Object.fromEntries(WEEKDAYS.flatMap((day) => {
    const slots = [...new Set([...(a[day] ?? []), ...(b[day] ?? [])])].sort();
    return slots.length ? [[day, slots]] : [];
  }));
};

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const DAY_MINUTES = 24 * 60;

/**
 * The hours of a notification in the platform's quarter hours and the account's time zone; undefined = always.
 * `offsetMinutes` is the UTC offset of the person who set them. An end before the start runs past midnight.
 */
export function streamaxSchedule(value: unknown, accountOffsetMinutes: number): StreamaxSchedule | undefined {
  const schedule = (value && typeof value === "object" ? value : {}) as { enabled?: unknown; days?: unknown; from?: unknown; to?: unknown; offsetMinutes?: unknown };
  const minutesOf = (time: unknown) => {
    const match = String(time ?? "").match(/^([01]\d|2[0-3]):([0-5]\d)$/);
    return match ? Number(match[1]) * 60 + Number(match[2]) : NaN;
  };
  const from = minutesOf(schedule.from);
  const to = minutesOf(schedule.to);
  const days = (Array.isArray(schedule.days) ? schedule.days : []).map((day) => WEEKDAYS.indexOf(String(day).toLowerCase())).filter((day) => day >= 0);
  if (schedule.enabled !== true || !days.length || !Number.isFinite(from) || !Number.isFinite(to)) return undefined;
  const shift = accountOffsetMinutes - (Number(schedule.offsetMinutes) || 0);
  const start = Math.floor(from / 15) * 15;
  const end = Math.ceil((to > from ? to : to + DAY_MINUTES) / 15) * 15;
  const slots = new Map<number, Set<string>>();
  for (const day of days) {
    for (let at = start; at < end; at += 15) {
      const week = 7 * DAY_MINUTES;
      const minute = (((day * DAY_MINUTES + at + shift) % week) + week) % week;
      const inDay = Math.floor((minute % DAY_MINUTES) / 15) * 15;
      const time = `${String(Math.floor(inDay / 60)).padStart(2, "0")}:${String(inDay % 60).padStart(2, "0")}`;
      const weekday = Math.floor(minute / DAY_MINUTES);
      slots.set(weekday, (slots.get(weekday) ?? new Set()).add(time));
    }
  }
  return Object.fromEntries([...slots].sort(([a], [b]) => a - b).map(([day, times]) => [WEEKDAYS[day], [...times].sort()]));
}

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
      const schedule = mergeSchedule(same.schedule, spec.schedule);
      if (schedule) same.schedule = schedule;
      else delete same.schedule;
      if (!spec.cameraDefault) delete same.cameraDefault;
    } else out.push({ ...spec, names: [...spec.names] });
  }
  return out;
}

export const alertName = (deviceId: string, key: string) => `VIVI:${deviceId}:${key}`;

/** What an alert watches, without its name: an alert may only be renamed to one that watches the same thing. */
const alertFamily = (key: string) => {
  const [kind, rest = ""] = key.split(":");
  return `${kind}|${/^(loc-|zone-|zones$)/.exec(rest)?.[0] ?? (rest ? "named" : "")}`;
};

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
        media_type: video.media ?? "photo_video",
        video_seconds_before: EVENT_VIDEO_SECONDS,
        video_seconds_after: EVENT_VIDEO_SECONDS,
        ...(video.channel === undefined ? {} : { video_channel: video.channel })
      }
    : { download_video: 0 };

/** The same hours, however the platform orders them. */
const scheduleKey = (value: unknown) => {
  let schedules = value;
  if (typeof schedules === "string") {
    try {
      schedules = JSON.parse(schedules);
    } catch {
      return "";
    }
  }
  const days = (schedules && typeof schedules === "object" ? schedules : {}) as Record<string, unknown>;
  return JSON.stringify(WEEKDAYS.map((day) => (Array.isArray(days[day]) ? [...(days[day] as unknown[])].map(String).sort() : [])));
};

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
    wanted.set(name, { key: spec.key, payload: { name, type: spec.type, active: 1, devices: [Number(deviceId)], ...spec.fields, ...area, ...videoFields(spec.video), ...(spec.schedule ? { schedule: 1, schedules: spec.schedule } : {}) } });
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
        console.warn(`Streamax alert ${payload.name}: kept without video. ${error.message}`);
        const { media_type: _media, video_seconds_before: _before, video_seconds_after: _after, video_channel: _channel, ...rest } = payload;
        return write(key, path, { ...rest, download_video: 0 });
      }
      result.refused.push(key);
      return false;
    }
  };

  // A renamed notification keeps its alert: without this the platform got a second one beside the old, switched-off one.
  const renamed = new Map<Record<string, unknown>, string>();
  const missing = [...wanted].filter(([name]) => !own.some((alert) => alert.name === name));
  const spare = own.filter((alert) => !wanted.has(String(alert.name)));
  for (const [name, { key }] of missing) {
    if (!key.includes(":")) continue;
    const index = spare.findIndex((alert) => alertFamily(String(alert.name).slice(alertName(deviceId, "").length)) === alertFamily(key));
    if (index >= 0) renamed.set(spare.splice(index, 1)[0], name);
  }

  for (const alert of own) {
    const isRenamed = renamed.has(alert);
    const name = renamed.get(alert) ?? String(alert.name);
    const want = wanted.get(name);
    const on = Number(alert.active) === 1;
    wanted.delete(name);
    const switchTo = (active: number) => trackeraxPost(config, "/change_active_alert", { id: Number(alert.id), active }, options);
    if (!want) {
      if (on) await switchTo(0);
      continue;
    }
    // Hours that were taken off the notification must not keep limiting its alert.
    if (!want.payload.schedules && Number(alert.schedule) === 1) want.payload.schedule = 0;
    const { name: _name, type: _type, active: _active, devices: _devices, schedules, ...settings } = want.payload;
    const changed = isRenamed || (schedules !== undefined && scheduleKey(schedules) !== scheduleKey(alert.schedules)) || Object.entries(settings).some(([field, value]) =>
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
