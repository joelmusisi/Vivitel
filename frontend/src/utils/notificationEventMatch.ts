import { toCanonicalNotificationDescription, type NotificationRow } from "../data/notificationLibrary";
import { eventMatchesAllowedLabels, traccarEventToLabel } from "./streamLive";
import { TIMELINE_ROW_ORDER } from "./tripTimelineRows";

/**
 * Traccar /reports/events → bound notification library rows.
 * Shared by the Trip timeline and History so both name occurrences the same way.
 * Ids returned are 1-based catalog indexes (as strings).
 */

export const normalizeNotificationLabel = (value: string) => value
  .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
  .replace(/[\-_]+/g, " ")
  .replace(/\s+/g, " ")
  .trim()
  .toLowerCase();

/** US Traccar /reports/events type → library descriptions users bind / select. */
export const TRACCAR_TYPE_LIBRARY_LABELS: Record<string, string[]> = {
  ignitionon: ["Ignition on", "Ignition On"],
  ignitionoff: ["Ignition off", "Ignition Off"],
  deviceoverspeed: [
    "Over speeding",
    "Speed limit exceeded",
    "Speed Limit Exceeded",
    "Road Speed Limit Exceeded",
    "Over Speeding Pre-Warning"
  ],
  overspeed: [
    "Over speeding",
    "Speed limit exceeded",
    "Speed Limit Exceeded",
    "Road Speed Limit Exceeded"
  ],
  geofenceenter: ["Geofence entered", "Geofence Entered"],
  geofenceexit: ["Geofence exited", "Geofence Exited"],
  deviceonline: ["Status online", "Status Online"],
  deviceoffline: ["Status offline", "Status Offline"],
  deviceunknown: ["Device Inactive", "Device inactive"],
  devicemoving: ["Device Moving", "Device moving"],
  devicestopped: ["Device Stopped", "Device stopped"],
  fueldrop: ["Fuel drop", "Fuel Siphoning", "Fuel siphoning (detected)"],
  fuelincrease: ["Fuel raise", "Fuel increase", "Fuel refill (detected)"],
  harshacceleration: ["Harsh acceleration", "Harsh Acceleration (excessive)"],
  harshbraking: ["Harsh braking", "Harsh Braking (excessive)"],
  harshcornering: ["Harsh Cornering", "Harsh cornering"],
  overrevving: ["Over revving", "Over revving - WARNING"],
  idling: ["Idle - excessive", "Excessive idle", "Idle"],
  greenband: ["Out of green band driving", "Extended Trip - Green Band"],
  alarm: ["Alarm"]
};

/** Traccar attributes.alarm subtypes → library rows. */
export const TRACCAR_ALARM_LIBRARY_LABELS: Record<string, string[]> = {
  overspeed: TRACCAR_TYPE_LIBRARY_LABELS.deviceoverspeed,
  powercut: ["Power Disconnected", "Power cut", "External Power Cut", "Main Power Supply Disconnected"],
  powerrestored: ["Power Reconnected", "Power restored", "Main Power Supply Connected"],
  sos: ["Panic Alert", "SOS", "Panic", "Emergency"],
  vibration: ["Vibration", "Shock"],
  movement: ["Device Moving", "Movement"],
  lowbattery: ["Low Battery", "Battery Low"],
  tampering: ["Tamper detected", "Tamper", "Tampering"],
  jamming: ["GPS jamming", "Jamming Detect", "Possible GPS jamming"],
  gpsantennacut: ["GPS signal loss", "GPS antenna disconnected"],
  tow: ["Asset Towed"],
  idle: ["Excessive idle", "Idle - excessive"],
  hardacceleration: ["Harsh acceleration", "Harsh Acceleration (excessive)"],
  hardbraking: ["Harsh braking", "Harsh Braking (excessive)"],
  hardcornering: ["Harsh Cornering", "Harsh cornering"]
};

const KNOTS_TO_KMH = 1.852;

/**
 * The value shown for an occurrence, as a whole number. Traccar stores `speed` in knots, so a
 * value taken from it is converted to km/h first; other values are only rounded.
 */
export const formatTraccarEventValue = (attrs: Record<string, unknown>, empty = "0"): string => {
  const fromSpeed = attrs.value == null && attrs.eventValue == null && attrs.speed != null;
  const raw = attrs.value ?? attrs.eventValue ?? attrs.speed ?? attrs.roadSpeed ?? attrs.additionalEventInfo;
  const text = raw === null || raw === undefined ? "" : String(raw).trim();
  if (!text) return empty;
  const numeric = Number(text);
  if (!Number.isFinite(numeric)) return text;
  return String(Math.round(fromSpeed ? numeric * KNOTS_TO_KMH : numeric));
};

const compactLabel =(value: string) => normalizeNotificationLabel(value).replace(/\s/g, "");

/**
 * Traccar's own event names and their library synonyms ("deviceOverspeed", "Over speeding", …).
 * These only name a bound row exactly; they never match a custom row by substring, or Traccar's
 * server speed-limit events would show up as "Mulu Over Speeding".
 */
const GENERIC_EVENT_LABELS = new Set<string>(
  [
    ...Object.entries(TRACCAR_TYPE_LIBRARY_LABELS).flatMap(([key, labels]) => [key, ...labels]),
    ...Object.entries(TRACCAR_ALARM_LIBRARY_LABELS).flatMap(([key, labels]) => [key, ...labels]),
    ...TIMELINE_ROW_ORDER.flatMap((row) => row.libraryLabels)
  ].map(compactLabel)
);

export const isGenericTraccarEventLabel = (label: string) => {
  const compact = compactLabel(label);
  return Boolean(compact) && (GENERIC_EVENT_LABELS.has(compact) || GENERIC_EVENT_LABELS.has(compactLabel(traccarEventToLabel(label))));
};

export const findNotificationIndexByDescription =(catalog: NotificationRow[], target: string) => {
  const normalized = normalizeNotificationLabel(target);
  if (!normalized) return -1;
  return catalog.findIndex((row) => normalizeNotificationLabel(String(row.description ?? "")) === normalized);
};

export const resolveNotificationIdByLabel = (catalog: NotificationRow[], label: string): string | null => {
  const raw = String(label ?? "").trim();
  const normalized = normalizeNotificationLabel(raw);
  if (!normalized) return null;

  if (normalized.includes("ignition")) {
    if (/\boff\b/.test(normalized)) {
      const offIndex = findNotificationIndexByDescription(catalog, "ignition off");
      return offIndex >= 0 ? String(offIndex + 1) : null;
    }
    if (/\bon\b/.test(normalized)) {
      const onIndex = findNotificationIndexByDescription(catalog, "ignition on");
      return onIndex >= 0 ? String(onIndex + 1) : null;
    }
    // Bare "Ignition" is state, not a Traccar on/off event — do not guess.
    return null;
  }

  const tryLabels = [
    raw,
    toCanonicalNotificationDescription(raw),
    ...(TRACCAR_TYPE_LIBRARY_LABELS[normalized.replace(/\s/g, "")] ?? []),
    ...(TRACCAR_ALARM_LIBRARY_LABELS[normalized.replace(/\s/g, "")] ?? [])
  ];

  for (const candidate of tryLabels) {
    const index = findNotificationIndexByDescription(catalog, candidate);
    if (index >= 0) return String(index + 1);
  }

  // Timeline lane synonyms (Over speeding ↔ Speed limit exceeded, etc.)
  for (const row of TIMELINE_ROW_ORDER) {
    const labels = row.libraryLabels.map((item) => normalizeNotificationLabel(item));
    if (!labels.some((item) => item === normalized || item.replace(/\s/g, "") === normalized.replace(/\s/g, ""))) {
      continue;
    }
    for (const libraryLabel of row.libraryLabels) {
      const index = findNotificationIndexByDescription(catalog, libraryLabel);
      if (index >= 0) return String(index + 1);
    }
  }

  // Bound stream-style exact alias match (no broad substring wildcards).
  for (let index = 0; index < catalog.length; index += 1) {
    const description = String(catalog[index]?.description ?? "").trim();
    if (!description) continue;
    if (
      eventMatchesAllowedLabels(
        { event: traccarEventToLabel(raw), traccarType: raw },
        [description]
      )
    ) {
      return String(index + 1);
    }
  }

  // Location / custom rows: geofence or alert name appears in the bound description.
  // Never for Traccar's generic event names (see GENERIC_EVENT_LABELS).
  if (normalized.length >= 3 && !isGenericTraccarEventLabel(raw)) {
    const index = catalog.findIndex((row) => {
      const description = normalizeNotificationLabel(String(row.description ?? ""));
      if (!description || description.length < 3) return false;
      return description.includes(normalized) || normalized.includes(description);
    });
    if (index >= 0) return String(index + 1);
  }

  return null;
};

const parseViviConfigDescription = (attrs: Record<string, unknown>): string => {
  const raw = attrs.viviConfig;
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as { description?: unknown };
      return String(parsed?.description ?? "").trim();
    } catch {
      return "";
    }
  }
  if (raw && typeof raw === "object") {
    return String((raw as { description?: unknown }).description ?? "").trim();
  }
  return String(attrs.viviDescription ?? attrs.description ?? "").trim();
};

export const collectTraccarCandidateLabels = (
  traccarType: string,
  attrs: Record<string, unknown>
): string[] => {
  const type = String(traccarType ?? "").trim();
  const compact = normalizeNotificationLabel(type).replace(/\s/g, "");
  const out: string[] = [];
  const push = (value: unknown) => {
    const text = String(value ?? "").trim();
    if (text) out.push(text);
  };

  // Prefer binding description when Traccar stamped viviConfig (custom / location alerts).
  push(parseViviConfigDescription(attrs));
  push(attrs.geofenceName);
  push(attrs.geofence);

  // US Traccar: event.type is authoritative (except alarm subtypes).
  if (type && type !== "alarm") {
    push(type);
    push(traccarEventToLabel(type));
    for (const label of TRACCAR_TYPE_LIBRARY_LABELS[compact] ?? []) push(label);
  }

  const alarm = String(attrs.alarm ?? "").trim();
  if (type === "alarm" || alarm) {
    if (alarm) {
      push(alarm);
      push(traccarEventToLabel(alarm));
      const alarmKey = normalizeNotificationLabel(alarm).replace(/\s/g, "");
      for (const label of TRACCAR_ALARM_LIBRARY_LABELS[alarmKey] ?? TRACCAR_TYPE_LIBRARY_LABELS[alarmKey] ?? []) {
        push(label);
      }
    }
    if (type === "alarm") push("Alarm");
  }

  push(attrs.eventName);
  push(attrs.event);

  const seen = new Set<string>();
  return out.filter((label) => {
    const key = normalizeNotificationLabel(label);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const resolveLocationNotificationId = (
  catalog: NotificationRow[],
  geofenceName: string,
  traccarTypeCompact: string
): string | null => {
  const place = normalizeNotificationLabel(geofenceName);
  if (!place) return null;
  const wantsEnter = traccarTypeCompact === "geofenceenter";
  const wantsExit = traccarTypeCompact === "geofenceexit";
  const index = catalog.findIndex((row) => {
    const description = normalizeNotificationLabel(String(row.description ?? ""));
    if (!description) return false;
    if (!(description.includes(place) || place.includes(description) || description.split(/\s+/).some((part) => part.length >= 4 && place.includes(part)))) {
      return false;
    }
    if (wantsEnter && !/(enter|entry|inside|arrival)/.test(description) && !/location/.test(description)) {
      return false;
    }
    if (wantsExit && !/(exit|left|outside|depart)/.test(description) && !/location/.test(description)) {
      return false;
    }
    return true;
  });
  return index >= 0 ? String(index + 1) : null;
};

export const resolveTraccarNotificationEvent = (
  catalog: NotificationRow[],
  eventType: string,
  attrs: Record<string, unknown> = {},
  traccarType?: string
): { id: string; ignitionState?: "on" | "off" } | null => {
  const type = String(traccarType || eventType || "").trim();
  const compact = normalizeNotificationLabel(type).replace(/\s/g, "");

  // Only real Traccar ignitionOn / ignitionOff — never invent from ignition state bits.
  let ignitionState: "on" | "off" | undefined;
  if (compact === "ignitionon" || type === "ignitionOn") ignitionState = "on";
  if (compact === "ignitionoff" || type === "ignitionOff") ignitionState = "off";

  for (const label of collectTraccarCandidateLabels(type, attrs)) {
    const id = resolveNotificationIdByLabel(catalog, label);
    if (id) return { id, ...(ignitionState ? { ignitionState } : {}) };
  }

  const geofenceName = String(attrs.geofenceName ?? attrs.geofence ?? "").trim();
  if (geofenceName && (compact === "geofenceenter" || compact === "geofenceexit")) {
    const id = resolveLocationNotificationId(catalog, geofenceName, compact);
    if (id) return { id };
  }

  if (ignitionState) {
    const id = resolveNotificationIdByLabel(
      catalog,
      ignitionState === "on" ? "Ignition on" : "Ignition off"
    );
    if (id) return { id, ignitionState };
  }

  return null;
};
