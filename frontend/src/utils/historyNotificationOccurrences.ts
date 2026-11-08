import type { NotificationRow } from "../data/notificationLibrary";
import { getForwardedTraccarRoute, getTraccarEvents, type TraccarEvent, type TraccarRoutePoint } from "./api";
import { cms808KarongoHierarchyActive, cmsv6StandaloneBypassesTraccar, isCmsv6StandaloneAsset, loadCms808Alarms, mapCms808AlarmTypeToVt, parseCms808TimeMs, resolveCms808DeviceId } from "./cms808";
import { formatTraccarEventValue, resolveTraccarNotificationEvent } from "./notificationEventMatch";
import { loadCmsv6StandaloneOccurrences } from "./cmsv6HistoryAlarms";
import { isCms808Server, isGpsIotServer } from "./regionServers";
import { mapPool } from "./traccarNotificationLibrarySync";

/** One occurrence of a bound notification, named by its library description. */
export type HistoryNotificationOccurrence = {
  id: string;
  atMs: number;
  notificationName: string;
  eventValue: string;
  location: string;
  lat?: number;
  lng?: number;
};

export type HistoryOccurrenceAsset = {
  id: string;
  registration?: string;
  assetDescription?: string;
  /** "yes" for standalone CMSV6 cameras (alarms come from CMSV6, not Traccar). */
  standaloneMode?: string;
};

const finite = (value: unknown): number | undefined => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed !== 0 ? parsed : undefined;
};

const eventValueText = (attrs: Record<string, unknown>): string => formatTraccarEventValue(attrs, "—");

/** Name a raw event by the bound library row it matches; unmatched events are not selectable, so drop them. */
export const resolveOccurrenceName = (
  catalog: NotificationRow[],
  type: string,
  attrs: Record<string, unknown>
): string | null => {
  const resolved = resolveTraccarNotificationEvent(catalog, type, attrs, type);
  if (!resolved) return null;
  const row = catalog[Number(resolved.id) - 1];
  const name = String(row?.description ?? "").trim();
  return name || null;
};

const fromTraccarEvents = (
  assetId: string,
  events: TraccarEvent[],
  catalog: NotificationRow[]
): HistoryNotificationOccurrence[] =>
  events.flatMap((event, index) => {
    const atMs = Date.parse(String(event.eventTime ?? ""));
    if (!Number.isFinite(atMs)) return [];
    const attrs = (event.attributes && typeof event.attributes === "object" ? event.attributes : {}) as Record<string, unknown>;
    const type = String(event.type ?? "").trim() === "alarm"
      ? String(attrs.alarm ?? attrs.eventName ?? "alarm")
      : String(event.type ?? "");
    const name = resolveOccurrenceName(catalog, type, attrs);
    if (!name) return [];
    return [{
      id: `${assetId}-occ-${event.id ?? index}-${atMs}`,
      atMs,
      notificationName: name,
      eventValue: eventValueText(attrs),
      location: String(attrs.address ?? attrs.location ?? attrs.geofenceName ?? "").trim(),
      lat: finite(attrs.latitude ?? attrs.lat),
      lng: finite(attrs.longitude ?? attrs.lng ?? attrs.lon)
    }];
  });

const fromCms808Alarms = (
  assetId: string,
  alarms: Record<string, unknown>[],
  catalog: NotificationRow[]
): HistoryNotificationOccurrence[] =>
  alarms.flatMap((alarm, index) => {
    const atMs = parseCms808TimeMs(alarm.bTime ?? alarm.time ?? alarm.gpsTime ?? alarm.gt);
    if (!Number.isFinite(atMs)) return [];
    const label = mapCms808AlarmTypeToVt(alarm.armType ?? alarm.alarmType ?? alarm.type ?? alarm.desc);
    const name = resolveOccurrenceName(catalog, label, { eventName: label });
    if (!name) return [];
    const lat = finite(alarm.lat ?? alarm.mlat ?? alarm.weiDu);
    const lng = finite(alarm.lng ?? alarm.mlng ?? alarm.jingDu);
    return [{
      id: `${assetId}-occ-${String(alarm.guid ?? alarm.id ?? index)}-${atMs}`,
      atMs,
      notificationName: name,
      eventValue: String(alarm.info ?? alarm.desc ?? "—").trim() || "—",
      location: String(alarm.pos ?? alarm.address ?? "").trim(),
      lat,
      lng
    }];
  });

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Traccar /reports/events for a device-week can exceed the proxy's ~30 s limit and come back
 * empty, so ask for at most a day at a time.
 */
async function loadTraccarEventsChunked(
  deviceId: string,
  fromIso: string,
  toIso: string
): Promise<{ events: TraccarEvent[]; missingRanges: Array<[number, number]> }> {
  const fromMs = Date.parse(fromIso);
  const toMs = Date.parse(toIso);
  const chunks: Array<[number, number]> = [];
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || isGpsIotServer()) {
    const events = await getTraccarEvents({ deviceId, from: fromIso, to: toIso }).catch(() => [] as TraccarEvent[]);
    return { events, missingRanges: [] };
  }
  for (let start = fromMs; start < toMs; start += DAY_MS) chunks.push([start, Math.min(toMs, start + DAY_MS)]);
  const parts = await mapPool(chunks, 3, ([from, to]) =>
    getTraccarEvents({ deviceId, from: new Date(from).toISOString(), to: new Date(to).toISOString() }).catch(() => [] as TraccarEvent[])
  );
  // An empty day usually means the report timed out (the proxy answers 200 with no rows).
  const missingRanges = chunks.filter((_, index) => (parts[index] ?? []).length === 0);
  return { events: parts.flat(), missingRanges };
}

/**
 * Ignition on/off and alarm events rebuilt from the positions Traccar forwards to the VPS
 * (sub-second), the same transitions Traccar turns into events. Used alongside the events
 * report so picked notifications still show when that report times out.
 */
export function deriveEventsFromPositions(positions: TraccarRoutePoint[]): TraccarEvent[] {
  const out: TraccarEvent[] = [];
  let lastIgnition: boolean | null = null;
  let lastAlarm = "";
  const sorted = positions
    .map((point) => ({ point, atMs: Date.parse(String(point.fixTime ?? point.deviceTime ?? point.serverTime ?? "")) }))
    .filter((row) => Number.isFinite(row.atMs))
    .sort((a, b) => a.atMs - b.atMs);
  for (const { point, atMs } of sorted) {
    const attrs = (point.attributes ?? {}) as Record<string, unknown>;
    const base = {
      eventTime: new Date(atMs).toISOString(),
      deviceId: Number(point.deviceId) || 0,
      positionId: Number(point.id) || 0,
      geofenceId: 0,
      maintenanceId: 0
    };
    if (typeof attrs.ignition === "boolean") {
      if (lastIgnition !== null && attrs.ignition !== lastIgnition) {
        out.push({
          ...base,
          id: -(out.length + 1),
          type: attrs.ignition ? "ignitionOn" : "ignitionOff",
          attributes: { latitude: point.latitude, longitude: point.longitude, address: point.address, derived: true }
        });
      }
      lastIgnition = attrs.ignition;
    }
    const alarm = String(attrs.alarm ?? "").trim();
    if (alarm && alarm !== lastAlarm) {
      for (const name of alarm.split(",").map((part) => part.trim()).filter(Boolean)) {
        out.push({
          ...base,
          id: -(out.length + 1),
          type: "alarm",
          attributes: { alarm: name, latitude: point.latitude, longitude: point.longitude, address: point.address, derived: true }
        });
      }
    }
    lastAlarm = alarm;
  }
  return out;
}

/** Report events win; derived ones fill in what the report missed (same name within 2 min). */
const mergeOccurrences = (
  primary: HistoryNotificationOccurrence[],
  derived: HistoryNotificationOccurrence[]
): HistoryNotificationOccurrence[] => {
  const merged = primary.slice();
  for (const occ of derived) {
    const duplicate = merged.some(
      (item) => item.notificationName === occ.notificationName && Math.abs(item.atMs - occ.atMs) <= 120_000
    );
    if (!duplicate) merged.push(occ);
  }
  return merged.sort((a, b) => a.atMs - b.atMs);
};

const isCms808Asset = (asset: HistoryOccurrenceAsset) =>
  isCmsv6StandaloneAsset(asset) || isCms808Server() || cms808KarongoHierarchyActive();

/**
 * Load bound-notification occurrences for History rows over [fromIso, toIso].
 * Traccar (US) and GPS IoT (UK) go through getTraccarEvents, which already picks the site's
 * own source; CMS 808 (ZA) rows read the device's alarms.
 */
export async function loadHistoryNotificationOccurrences(opts: {
  assets: HistoryOccurrenceAsset[];
  fromIso: string;
  toIso: string;
  catalog: NotificationRow[];
  isAborted?: () => boolean;
  /** Called with an asset's early (position-derived) occurrences before the events report lands. */
  onPartial?: (assetId: string, occurrences: HistoryNotificationOccurrence[]) => void;
}): Promise<Record<string, HistoryNotificationOccurrence[]>> {
  const out: Record<string, HistoryNotificationOccurrence[]> = {};
  if (opts.catalog.length === 0) return out;
  const from = new Date(opts.fromIso);
  const to = new Date(opts.toIso);
  await mapPool(opts.assets, 4, async (asset) => {
    if (opts.isAborted?.()) return;
    const assetId = String(asset.id ?? "").trim();
    if (!assetId) return;
    if (isCms808Asset(asset)) {
      const fallback = assetId.replace(/^cms808:/i, "").trim();
      const device = await resolveCms808DeviceId({
        imei: assetId,
        registration: asset.registration ?? "",
        assetDescription: asset.assetDescription ?? ""
      }).catch(() => "");
      const devIdno = device || (/^\d{6,}$/.test(fallback) ? fallback : "");
      if (!devIdno) return;
      if (cmsv6StandaloneBypassesTraccar(asset)) {
        // Off ZA: named by the bound VIVI alert each CMSV6 alarm type maps to, plus stored alarms.
        out[assetId] = await loadCmsv6StandaloneOccurrences({ assetId, devIdno, from, to, catalog: opts.catalog }).catch(() => []);
        return;
      }
      const alarms = await loadCms808Alarms(devIdno, from, to).catch(() => []);
      out[assetId] = fromCms808Alarms(assetId, alarms, opts.catalog);
      return;
    }
    const eventsPromise = loadTraccarEventsChunked(assetId, opts.fromIso, opts.toIso);
    const positions = isGpsIotServer()
      ? null
      : await getForwardedTraccarRoute({ deviceId: assetId, from: opts.fromIso, to: opts.toIso }).catch(() => null);
    const derived = positions?.length
      ? fromTraccarEvents(`${assetId}-pos`, deriveEventsFromPositions(positions), opts.catalog)
      : [];
    if (derived.length && !opts.isAborted?.()) opts.onPartial?.(assetId, derived);
    const { events, missingRanges } = await eventsPromise;
    const reported = fromTraccarEvents(assetId, Array.isArray(events) ? events : [], opts.catalog);
    // Traccar's report is authoritative; positions only fill the days it did not return.
    const fill = derived.filter((occ) => missingRanges.some(([from, to]) => occ.atMs >= from && occ.atMs < to));
    out[assetId] = mergeOccurrences(reported, fill);
  });
  return out;
}

/** Fill coordinates/location from the nearest trail sample (binary search on time). */
export function placeOccurrencesOnTrail<T extends { atMs: number; lat: number; lng: number; location?: string }>(
  occurrences: HistoryNotificationOccurrence[],
  samples: T[]
): HistoryNotificationOccurrence[] {
  if (samples.length === 0) return occurrences;
  return occurrences.map((occ) => {
    if (occ.lat !== undefined && occ.lng !== undefined && occ.location) return occ;
    let lo = 0;
    let hi = samples.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (samples[mid].atMs < occ.atMs) lo = mid + 1;
      else hi = mid;
    }
    const prev = samples[Math.max(0, lo - 1)];
    const next = samples[lo];
    const nearest = Math.abs(prev.atMs - occ.atMs) <= Math.abs(next.atMs - occ.atMs) ? prev : next;
    const lat = occ.lat ?? nearest.lat;
    const lng = occ.lng ?? nearest.lng;
    return {
      ...occ,
      lat,
      lng,
      location: occ.location || nearest.location || `${lat.toFixed(6)}, ${lng.toFixed(6)}`
    };
  });
}
