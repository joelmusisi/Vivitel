/**
 * Location alerts (Location Alerts page) reach Traccar as notifications tagged with
 * `viviLocationAlertId`. They are not notification-library rows, and Traccar's events never
 * say which notification raised them, so each event is matched back to the location alerts
 * that really cover it: same tenant, a device linked to the alert, one of its locations and,
 * for over-speeding, at least its speed.
 */

const KNOTS_TO_KMH = 1.852;

export type LocationAlertScope = {
  traccarType: string;
  description: string;
  /** Set for rules created from Location Alerts (not the notification library). */
  locationAlert?: boolean;
  tenantId?: string;
  site?: string;
  deviceIds?: number[];
  /** Geofence ids or names, lower-case. */
  selectedLocations?: string[];
  speedKph?: number;
};

export function parseDeviceIdList(value: unknown): number[] {
  return String(value ?? "")
    .split(",")
    .map((part) => Math.trunc(Number(part)))
    .filter((id) => Number.isFinite(id) && id > 0);
}

export function readLocationAlertScope(attrs: Record<string, unknown>): Pick<
  LocationAlertScope,
  "locationAlert" | "tenantId" | "site" | "deviceIds" | "speedKph"
> {
  const locationAlert = Boolean(String(attrs.viviLocationAlertId ?? "").trim());
  if (!locationAlert) return {};
  const speedKph = Number(attrs.viviSpeedKph);
  return {
    locationAlert,
    tenantId: String(attrs.viviTenantId ?? "").trim() || undefined,
    site: String(attrs.viviSite ?? "").trim() || undefined,
    deviceIds: parseDeviceIdList(attrs.viviDeviceIds),
    ...(Number.isFinite(speedKph) && speedKph > 0 ? { speedKph } : {})
  };
}

/** Event speed in km/h (Traccar reports knots), when the event carries one. */
export function eventSpeedKph(attrs: Record<string, unknown>): number | undefined {
  const kph = Number(attrs.speedKph);
  if (Number.isFinite(kph)) return kph;
  const knots = Number(attrs.speed);
  return Number.isFinite(knots) ? knots * KNOTS_TO_KMH : undefined;
}

const SPEED_FIELD = /^(speed|road speed|gps velocity)$/i;

/** The limit set on a library event ("Speed > 80"), in km/h. */
export function librarySpeedLimitKph(row: unknown): number | undefined {
  const parameters = (row as { parameters?: { conditions?: Array<{ field?: unknown; operator?: unknown; value?: unknown }> } } | null | undefined)?.parameters;
  const condition = (parameters?.conditions ?? []).find(
    (item) => SPEED_FIELD.test(String(item?.field ?? "").trim()) && [">", ">="].includes(String(item?.operator ?? "").trim())
  );
  const limit = Number(String(condition?.value ?? "").trim() || NaN);
  return limit > 0 ? limit : undefined;
}

/** The limit an event was raised against, in km/h: the event's own (Traccar writes knots), else the library's. */
export function eventSpeedLimitKph(attrs: Record<string, unknown>, row?: unknown): number | undefined {
  const kph = Number(attrs.speedLimitKph);
  if (kph > 0) return Math.round(kph);
  const knots = Number(attrs.speedLimit);
  return knots > 0 ? Math.round(knots * KNOTS_TO_KMH) : librarySpeedLimitKph(row);
}

export const speedLimitText = (kph: number | undefined) => (kph ? `${kph} km/h` : "NA km/h");

/**
 * Drops location-alert rules that do not cover this event. Library rules pass untouched.
 * `geofenceName` is the event's geofence name when known (lower-case compare).
 */
export function locationRulesForEvent<T extends LocationAlertScope>(
  rules: T[],
  event: { tenantId: string; deviceId: number; type: string; geofenceId?: number; geofenceName?: string; attributes?: Record<string, unknown> }
): T[] {
  const geofenceId = Number(event.geofenceId ?? 0);
  const geofenceName = String(event.geofenceName ?? "").trim().toLowerCase();
  const speed = eventSpeedKph(event.attributes ?? {});
  return rules.filter((rule) => {
    if (!rule.locationAlert) return true;
    if (rule.tenantId && rule.tenantId !== event.tenantId) return false;
    if (rule.deviceIds?.length && !rule.deviceIds.includes(event.deviceId)) return false;
    const selected = rule.selectedLocations ?? [];
    if (selected.length) {
      // Geofence and geofence-speed events carry the geofence; one outside the alert's locations never sends.
      const inside =
        (geofenceId > 0 && selected.includes(String(geofenceId)))
        || (Boolean(geofenceName) && selected.includes(geofenceName));
      if (!inside) return false;
    }
    if (event.type === "deviceOverspeed" && rule.speedKph && speed !== undefined && speed < rule.speedKph) return false;
    return true;
  });
}
