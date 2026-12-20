/**
 * Location overspeed: one source of truth for the km/h limit written to Traccar,
 * and update-in-place planning for the Traccar `deviceOverspeed` notifications VIVI owns.
 *
 * Traccar raises `deviceOverspeed` from the geofence `speedLimit` attribute (knots).
 * A `deviceOverspeed` notification has no geofence filter: every one linked to a device
 * fires for every overspeed event, so VIVI keeps exactly one per location binding.
 */

export const KPH_PER_KNOT = 1.852;

/** Placeholder the Bindings picker used to store when a library location had no speed. */
export const LEGACY_DEFAULT_OVERSPEED_KPH = 20;

export type LocationSpeedSource = "library" | "binding";

export type LocationOverspeedSettings = {
  overSpeedKph?: unknown;
  bufferKph?: unknown;
  /** "binding" = user typed the value in Location settings; otherwise the library speed wins. */
  speedSource?: unknown;
};

export function kphToKnots(kph: number): number {
  return kph / KPH_PER_KNOT;
}

/**
 * The limit written to Traccar. Trackers send whole km/h, which Traccar keeps in rounded knots: at exactly
 * 20 km/h it stored 10.79914 against a limit of 10.79913607 and raised an overspeed. The margin
 * (0.002 km/h) makes "at the limit" not "over the limit".
 */
export function speedLimitKnots(kph: number): number {
  return kph > 0 ? Math.ceil((kphToKnots(kph) + 0.001) * 10_000) / 10_000 : 0;
}

export function knotsToKph(knots: number): number {
  return knots * KPH_PER_KNOT;
}

/** Parses "80", "80 km/h", "80kph", "80 KPH" → 80. Returns 0 when there is no positive number. */
export function parseSpeedKph(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : 0;
  const match = String(value ?? "").trim().match(/^(\d+(?:[.,]\d+)?)\s*(?:km\/?h|kph|kmh)?$/i);
  if (!match) return 0;
  const parsed = Number(match[1].replace(",", "."));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

/**
 * Effective overspeed limit (km/h, buffer included) for one location of a location binding.
 * Library speed wins unless the binding value was set explicitly in Location settings.
 * Legacy entries (no speedSource) keep their binding value unless it is the old 20 km/h
 * placeholder or simply mirrors the library.
 */
export function resolveLocationOverspeedKph(
  settings: LocationOverspeedSettings | null | undefined,
  librarySpeed: unknown
): number {
  return resolveLocationOverspeed(settings, librarySpeed).limitKph;
}

/** `baseKph` is the zone speed (what the Location Library shows); `limitKph` adds the buffer. */
export function resolveLocationOverspeed(
  settings: LocationOverspeedSettings | null | undefined,
  librarySpeed: unknown
): { baseKph: number; limitKph: number } {
  const bindingKph = parseSpeedKph(settings?.overSpeedKph);
  const libraryKph = parseSpeedKph(librarySpeed);
  const bufferKph = parseSpeedKph(settings?.bufferKph);
  const source = String(settings?.speedSource ?? "").trim().toLowerCase();

  let baseKph: number;
  if (source === "binding") {
    baseKph = bindingKph || libraryKph;
  } else if (source === "library") {
    baseKph = libraryKph || bindingKph;
  } else {
    baseKph = libraryKph > 0 && (bindingKph <= 0 || bindingKph === LEGACY_DEFAULT_OVERSPEED_KPH)
      ? libraryKph
      : bindingKph || libraryKph;
  }
  return baseKph > 0 ? { baseKph, limitKph: baseKph + bufferKph } : { baseKph: 0, limitKph: 0 };
}

export type TraccarNotificationLike = {
  id?: number | string;
  type?: string;
  attributes?: Record<string, unknown> | null;
};

const positiveId = (value: unknown): number => {
  const id = Math.trunc(Number(value ?? 0));
  return Number.isFinite(id) && id > 0 ? id : 0;
};

const attr = (row: TraccarNotificationLike, key: string): string => {
  const attrs = row.attributes && typeof row.attributes === "object" ? row.attributes : {};
  return String((attrs as Record<string, unknown>)[key] ?? "").trim();
};

const tenantMatches = (row: TraccarNotificationLike, tenantId: string): boolean => {
  const rowTenant = attr(row, "viviTenantId");
  return !rowTenant || !tenantId || rowTenant === tenantId;
};

export function locationBindingOverspeedMarker(bindingId: string): string {
  return `vivi:loc-binding:${bindingId}:overspeed`;
}

/** Matches the current per-binding marker and the legacy per-geofence `…:geo:<id>:overspeed` markers. */
export function isLocationBindingOverspeedMarker(marker: string, bindingId: string): boolean {
  const id = String(bindingId ?? "").trim();
  if (!id) return false;
  const value = String(marker ?? "").trim();
  if (value === locationBindingOverspeedMarker(id)) return true;
  const prefix = `vivi:loc-binding:${id}:geo:`;
  return value.startsWith(prefix) && value.endsWith(":overspeed") && value.length > prefix.length + ":overspeed".length;
}

export type NotificationUpsertPlan = { keepId: number | null; deleteIds: number[] };

/**
 * Which existing Traccar notification a location binding updates in place, and which of
 * its own older copies (legacy per-geofence ones, duplicates) to delete. Rows owned by other
 * bindings, tenants or by users are never touched.
 */
export function planLocationBindingOverspeedNotification(
  notifications: TraccarNotificationLike[],
  bindingId: string,
  tenantId: string
): NotificationUpsertPlan {
  const current = locationBindingOverspeedMarker(bindingId);
  const owned = (Array.isArray(notifications) ? notifications : [])
    .filter((row) => positiveId(row.id) > 0)
    .filter((row) => tenantMatches(row, tenantId))
    .filter((row) => isLocationBindingOverspeedMarker(attr(row, "viviLocationOverspeedMarker"), bindingId))
    .sort((a, b) => {
      const aCurrent = attr(a, "viviLocationOverspeedMarker") === current ? 0 : 1;
      const bCurrent = attr(b, "viviLocationOverspeedMarker") === current ? 0 : 1;
      return aCurrent - bCurrent || positiveId(a.id) - positiveId(b.id);
    });
  const keepId = owned.length ? positiveId(owned[0].id) : null;
  return { keepId, deleteIds: owned.slice(1).map((row) => positiveId(row.id)) };
}

/**
 * Location-binding overspeed notifications linked to a device other than the ones being kept
 * (legacy per-geofence copies, a binding the device's config group no longer uses).
 * Only rows carrying VIVI's location-overspeed marker are returned.
 */
export function selectStaleLocationOverspeedLinks(
  linkedToDevice: TraccarNotificationLike[],
  keepIds: Iterable<number>
): number[] {
  const keep = new Set(Array.from(keepIds, (id) => positiveId(id)));
  return (Array.isArray(linkedToDevice) ? linkedToDevice : [])
    .filter((row) => attr(row, "viviLocationOverspeedMarker").startsWith("vivi:loc-binding:"))
    .map((row) => positiveId(row.id))
    .filter((id) => id > 0 && !keep.has(id));
}

/**
 * Per Traccar type, the notification a location alert updates in place; every other copy
 * created for the same alert id (older types, duplicates) is deleted.
 */
export function planLocationAlertNotifications(
  notifications: TraccarNotificationLike[],
  alertId: string,
  types: string[],
  tenantId: string
): { keepByType: Map<string, number>; deleteIds: number[] } {
  const id = String(alertId ?? "").trim();
  const wanted = new Set(types);
  const keepByType = new Map<string, number>();
  const deleteIds: number[] = [];
  if (!id) return { keepByType, deleteIds };
  const owned = (Array.isArray(notifications) ? notifications : [])
    .filter((row) => positiveId(row.id) > 0)
    .filter((row) => tenantMatches(row, tenantId))
    .filter((row) => attr(row, "viviLocationAlertId") === id)
    .sort((a, b) => positiveId(a.id) - positiveId(b.id));
  for (const row of owned) {
    const type = String(row.type ?? "").trim();
    if (wanted.has(type) && !keepByType.has(type)) keepByType.set(type, positiveId(row.id));
    else deleteIds.push(positiveId(row.id));
  }
  return { keepByType, deleteIds };
}
