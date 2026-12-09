import { resolveBindingByRef } from "../bindingResolve";
import { resolveUserAlertDeliveryFromPayload } from "../notificationAlertDelivery";
import { siteScopesMatch } from "../scopeIsolation";
import { isServerEvaluatedLibraryRow, type ServerLibraryRow } from "../serverAlertRules";
import { libraryNotificationIsAvailable } from "../siteNotificationScope";
import { applyStreamaxAlerts, CAMERA_EVENT_VIDEO, CAMERA_EVENTS, mergeAlertSpecs, slug, streamaxAlertFor, streamaxAlertType, type StreamaxAlertSpec, type StreamaxVideo } from "./alerts";
import type { TrackeraxCallOptions } from "./client";
import { ensureStreamaxGeofences, type Area, type KnownAreas } from "./geofences";
import type { TrackeraxConfig } from "./secrets";

/**
 * What users set in Vivi for one Streamax asset (notification bindings and alerts, the notification library,
 * location alerts and the location binding), brought onto the platform. The result is remembered per device, so
 * an unchanged setting sends nothing, and an event of the platform is found back under its Vivi name.
 */
type Row = Record<string, any>;

export type SettingsSource = {
  tenantId: string;
  /** Configuration groups and bindings of the asset's tenant. */
  groups: Row[];
  notificationBindings: Row[];
  locationBindings: Row[];
  /** Notification library of the asset's site. */
  library: ServerLibraryRow[];
  /** All of Traccar's notifications and geofences: Vivi keeps location alerts and locations there. */
  traccarNotifications: Row[];
  traccarGeofences: Row[];
  kphPerUnit: number;
};

const text = (value: unknown) => String(value ?? "").trim();
const same = (a: unknown, b: unknown) => text(a).toLowerCase() === text(b).toLowerCase();
const attributes = (row: Row) => (row.attributes && typeof row.attributes === "object" ? row.attributes : {}) as Row;
const parse = (value: unknown): any => {
  try {
    return typeof value === "string" ? JSON.parse(value) : value;
  } catch {
    return null;
  }
};

/** The names under which an alert may have stored this asset. */
const assetLabels = (asset: Row) => {
  const description = text(asset.assetDescription ?? asset.description ?? asset.name);
  const registration = text(asset.registration ?? asset.plate);
  return [[description, registration].filter(Boolean).join(" - "), description, registration, text(asset.imei)].filter(Boolean).map((label) => label.toLowerCase());
};

const selects = (selected: unknown, labels: string[]) => {
  const list = (Array.isArray(selected) ? selected : []).map((item) => text(item).toLowerCase()).filter(Boolean);
  return !list.length || list.some((item) => labels.includes(item));
};

/** Streamax cameras are wired road, cabin, driver; a camera with two channels sees the driver from the cabin. */
export function viewChannels(views: unknown, channelCount: unknown): number[] {
  const count = Number(channelCount) || 3;
  const channels = (Array.isArray(views) ? views : []).map((view) => {
    const name = text(view).toLowerCase().replace(/[^a-z]/g, "");
    const channel = /road|front|forward|adas/.test(name) ? 1 : /incab|cabin/.test(name) ? 2 : /driver|dms/.test(name) ? 3 : 0;
    return Math.min(channel, Math.max(1, count));
  });
  return [...new Set(channels.filter((channel) => channel > 0))].sort((a, b) => a - b);
}

/** The "Record video" part of a notification, or undefined while it is off. */
export function libraryVideo(row: unknown, channelCount: unknown): (StreamaxVideo & { channels: number[] }) | undefined {
  const video = (row as Row | undefined)?.notificationVideo as Row | undefined;
  if (!video?.enabled) return undefined;
  const seconds = (value: unknown, fallback: number) => {
    const parsed = Number(value ?? fallback);
    return Math.min(120, Math.max(0, Math.round(Number.isFinite(parsed) ? parsed : fallback)));
  };
  const before = seconds(video.beforeSeconds, 10);
  const after = seconds(video.afterSeconds, 10);
  const channels = viewChannels(video.views, channelCount);
  // The platform takes one channel or all of them.
  const channel = channels.length === 1 ? channels[0] : channels.length ? 0 : undefined;
  return { before, after: before + after > 0 ? after : 10, channels, ...(channel === undefined ? {} : { channel }) };
}

/** Clips the camera makes on its own: kept unless the site switched them off in its library. */
function cameraDefaults(library: ServerLibraryRow[]): StreamaxAlertSpec[] {
  return Object.entries(CAMERA_EVENTS).flatMap(([type, name]) => {
    const own = library.filter((row) => /^vivi /i.test(text(row.description)) && streamaxAlertType(row.description) === type);
    const on = own.filter((row) => (row as Row).notificationVideo?.enabled && libraryNotificationIsAvailable([row], text(row.description)));
    if (own.length && !on.length) return [];
    const { channels: _channels, ...video } = libraryVideo(on[0], undefined) ?? { ...CAMERA_EVENT_VIDEO, channels: [] };
    // Only the seconds: without a channel the platform takes the camera that saw the event.
    return [{ key: type, type, fields: {}, names: [name], video: { before: video.before, after: video.after }, cameraDefault: true }];
  });
}

const groupOf = (asset: Row, groups: Row[]) => {
  const ref = text(asset.configGroup ?? asset.configurationGroup ?? asset.configGroupName);
  return ref ? groups.find((group) => (same(group.name, ref) || same(group.id, ref)) && siteScopesMatch(text(group.site), text(asset.site))) : undefined;
};

/** Notifications monitored for this asset: its group's binding and every alert on its site that includes it. */
export function monitoredNames(asset: Row, source: Pick<SettingsSource, "groups" | "notificationBindings">): string[] {
  const site = text(asset.site);
  const labels = assetLabels(asset);
  const ref = text(groupOf(asset, source.groups)?.notificationBinding);
  const own = ref ? resolveBindingByRef(source.notificationBindings as any, ref, site) : null;
  const bindings = source.notificationBindings.filter((binding) => siteScopesMatch(text(binding.site), site) && selects(binding.selectedAssets, labels));
  const names = [own as Row | null, ...bindings].flatMap((binding) => (Array.isArray(binding?.monitoredEvents) ? binding!.monitoredEvents : [])).map(text).filter(Boolean);
  return names.filter((name, index) => names.findIndex((other) => same(other, name)) === index);
}

const LOCATION_TYPES: Record<string, string> = {
  geofenceEnter: "geofence_in",
  geofenceExit: "geofence_out",
  deviceOverspeed: "overspeed",
  deviceMoving: "move_start"
};

export type DesiredSettings = { specs: StreamaxAlertSpec[]; areas: Area[]; notApplied: string[] };

export function desiredStreamaxSettings(asset: Row, source: SettingsSource): DesiredSettings {
  const site = text(asset.site);
  const labels = assetLabels(asset);
  const specs: StreamaxAlertSpec[] = [];
  const areas = new Map<number, Area>();
  const notApplied: string[] = [];

  // A location of another tenant or site never reaches this vehicle.
  const geofences = source.traccarGeofences.filter((row) => {
    const attrs = attributes(row);
    return text(attrs.viviTenantId) === source.tenantId && siteScopesMatch(text(attrs.viviSite), site) && !same(attrs.viviAvailability, "Unavailable");
  });
  const findLocation = (ref: unknown) => geofences.find((row) => text(row.id) === text(ref)) ?? geofences.find((row) => same(row.name, ref));
  const watch = (rows: Row[]) =>
    rows.map((row) => {
      areas.set(Number(row.id), { id: Number(row.id), name: text(row.name), area: text(row.area) });
      return Number(row.id);
    });

  const locationAlertNames = new Set<string>();
  for (const row of source.traccarNotifications) {
    const attrs = attributes(row);
    const alertId = text(attrs.viviLocationAlertId);
    if (!alertId || text(attrs.viviTenantId) !== source.tenantId || !siteScopesMatch(text(attrs.viviSite), site)) continue;
    const name = text(row.description);
    locationAlertNames.add(name.toLowerCase());
    const config = parse(attrs.viviConfig)?.parameters ?? {};
    const bySite = !same(config.assetMode, "individual");
    if (!(bySite ? selects(config.selectedAssets, [site.toLowerCase()]) : selects(config.selectedAssets, labels))) continue;
    const type = LOCATION_TYPES[text(row.type)];
    const chosen = (Array.isArray(config.selectedLocations) ? config.selectedLocations : []).map(findLocation).filter(Boolean) as Row[];
    const limit = Number(attrs.viviSpeedKph ?? config.speedKph);
    if (!type || !chosen.length || (type === "overspeed" && !(limit > 0))) {
      notApplied.push(name);
      continue;
    }
    specs.push({
      key: `${type}:loc-${slug(alertId)}`,
      type,
      fields: type === "overspeed" ? { overspeed: Math.round(limit / source.kphPerUnit) } : {},
      names: [name],
      locations: watch(chosen),
      delivery: resolveUserAlertDeliveryFromPayload({ viviConfig: attrs.viviConfig }, { locationAlert: true }) ?? { email: false, inApp: false, sms: false }
    });
  }

  // The configuration group's location binding: its zones, each with its own speed limit.
  const locationRef = text(groupOf(asset, source.groups)?.locationBinding);
  const locationBinding = locationRef ? (resolveBindingByRef(source.locationBindings as any, locationRef, site) as Row | null) : null;
  const zones = (Array.isArray(locationBinding?.locationsConfig) ? locationBinding!.locationsConfig : [])
    .map((entry: Row) => findLocation(entry?.id) ?? findLocation(entry?.name))
    .filter(Boolean) as Row[];
  for (const zone of zones) {
    // Traccar keeps the limit with its tolerance included, in knots.
    const limit = Number(attributes(zone).speedLimit) * 1.852;
    if (!(limit > 0)) continue;
    specs.push({
      key: `overspeed:zone-${zone.id}`,
      type: "overspeed",
      fields: { overspeed: Math.round(limit / source.kphPerUnit) },
      names: [`${text(locationBinding!.name)} - location overspeed`, "Speed limit exceeded"],
      locations: watch([zone])
    });
  }

  const withVideo = (spec: StreamaxAlertSpec, row: ServerLibraryRow | undefined): StreamaxAlertSpec => {
    const video = libraryVideo(row, asset.channelCount);
    if (!video) return spec;
    const { channels: _channels, ...rest } = video;
    return { ...spec, video: rest };
  };

  for (const name of monitoredNames(asset, source)) {
    if (locationAlertNames.has(name.toLowerCase())) continue;
    const row = source.library.find((item) => same(item.description, name));
    if (row && !libraryNotificationIsAvailable([row], name)) continue;
    const entry = /^geofence entered$/i.test(name) ? "geofence_in" : /^geofence exited$/i.test(name) ? "geofence_out" : "";
    if (entry && zones.length) {
      specs.push(withVideo({ key: `${entry}:zones`, type: entry, fields: {}, names: [name], locations: watch(zones) }, row));
      continue;
    }
    if (/^speed limit exceeded$/i.test(name) && specs.some((spec) => spec.key.startsWith("overspeed:zone-"))) continue;
    const spec = streamaxAlertFor(name, row, source.kphPerUnit);
    if (spec) specs.push(withVideo(spec, row));
    // Vivi checks every other rule with conditions itself, on the positions it reads.
    else if (!row || !isServerEvaluatedLibraryRow(row)) notApplied.push(name);
  }
  specs.push(...cameraDefaults(source.library));
  return { specs: mergeAlertSpecs(specs), areas: [...areas.values()], notApplied: [...new Set(notApplied)] };
}

export type DeviceSettingsState = {
  /** Fingerprint of what was last applied. */
  signature: string;
  specs: StreamaxAlertSpec[];
  notApplied: string[];
};
export type StreamaxSettingsState = { devices: Record<string, DeviceSettingsState>; areas: KnownAreas };

export const settingsStateKey = (tenantId: string) => `platform:streamax:settings:tenant:${tenantId}`;

export function readSettingsState(raw: string | null | undefined): StreamaxSettingsState {
  const state = parse(raw) as Partial<StreamaxSettingsState> | null;
  return { devices: state?.devices ?? {}, areas: state?.areas ?? {} };
}

async function fingerprint(value: unknown) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value)));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

/** Applies the settings of one device and records them in `state`. Answers whether anything was sent. */
export async function syncStreamaxSettings(
  config: TrackeraxConfig,
  deviceId: string,
  desired: DesiredSettings,
  state: StreamaxSettingsState,
  /** Send even when nothing changed since the last time (the user pressed Compile). */
  force: boolean,
  options?: TrackeraxCallOptions
): Promise<boolean> {
  const signature = await fingerprint([desired.specs, desired.areas, desired.notApplied]);
  if (!force && state.devices[deviceId]?.signature === signature) return false;
  const { ids, known } = await ensureStreamaxGeofences(config, desired.areas, state.areas, options);
  state.areas = known;
  const { refused } = await applyStreamaxAlerts(config, deviceId, desired.specs, ids, options);
  const specs = desired.specs.filter((spec) => !refused.includes(spec.key));
  const lost = desired.specs.filter((spec) => refused.includes(spec.key) && !spec.cameraDefault).flatMap((spec) => spec.names);
  state.devices[deviceId] = { signature, specs, notApplied: [...new Set([...desired.notApplied, ...lost])] };
  return true;
}
