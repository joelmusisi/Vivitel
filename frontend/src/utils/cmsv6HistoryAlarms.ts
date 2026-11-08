import type { NotificationRow } from "../data/notificationLibrary";
import { callCmsv6 } from "./api";
import { cms808RangeFromDates, parseCms808TimeMs } from "./cms808";
import { cmsv6AlarmMappingForAlert } from "./cmsv6AlarmTypes";

/**
 * History notifications for standalone CMSV6 cameras off the ZA server: CMSV6 alarms named
 * by the bound VIVI alert they map to (cmsv6AlarmTypes.ts). Live platform alarms and the
 * alarms the cron stored (/cmsv6/alarm-events) are merged, so history survives platform
 * paging limits and sign-in gaps. ZA / Karongo keep their own path.
 */

export type Cmsv6HistoryOccurrence = {
  id: string;
  atMs: number;
  notificationName: string;
  eventValue: string;
  location: string;
  lat?: number;
  lng?: number;
};

const finite = (value: unknown): number | undefined => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed === 0) return undefined;
  if (Math.abs(parsed) > 180) {
    const scaled = parsed / 1_000_000;
    return Math.abs(scaled) <= 180 ? scaled : undefined;
  }
  return parsed;
};

/** armType → the first bound catalog row that maps to it. */
export function cmsv6CatalogIndex(catalog: NotificationRow[]): Map<number, string> {
  const byCode = new Map<number, string>();
  for (const row of catalog ?? []) {
    const name = String(row?.description ?? "").trim();
    const mapping = name ? cmsv6AlarmMappingForAlert(name) : null;
    if (!mapping) continue;
    for (const code of mapping.armTypes) if (!byCode.has(code)) byCode.set(code, name);
  }
  return byCode;
}

type AlarmLike = Record<string, unknown>;

function occurrenceFrom(assetId: string, alarm: AlarmLike, index: number, byCode: Map<number, string>, tag: string): Cmsv6HistoryOccurrence[] {
  const armType = Number(alarm.armType ?? alarm.alarmType ?? alarm.atp ?? alarm.type);
  const name = Number.isFinite(armType) ? byCode.get(armType) : undefined;
  if (!name) return [];
  const iso = String(alarm.createdAt ?? "").trim();
  const atMs = iso ? Date.parse(iso) : parseCms808TimeMs(alarm.bTime ?? alarm.time ?? alarm.gpsTime ?? alarm.gt);
  if (!Number.isFinite(atMs)) return [];
  return [{
    id: `${assetId}-cmsv6-${tag}-${String(alarm.guid ?? alarm.id ?? index)}-${atMs}`,
    atMs,
    notificationName: name,
    eventValue: String(alarm.info ?? alarm.desc ?? "—").trim() || "—",
    location: String(alarm.location ?? alarm.pos ?? alarm.address ?? "").trim(),
    lat: finite(alarm.lat ?? alarm.mlat ?? alarm.weiDu),
    lng: finite(alarm.lng ?? alarm.mlng ?? alarm.jingDu)
  }];
}

/** Live rows first; a stored alarm of the same name within a minute is the same alarm. */
export function mergeCmsv6Occurrences(live: Cmsv6HistoryOccurrence[], stored: Cmsv6HistoryOccurrence[]): Cmsv6HistoryOccurrence[] {
  const merged = live.slice();
  for (const occ of stored) {
    if (merged.some((row) => row.notificationName === occ.notificationName && Math.abs(row.atMs - occ.atMs) <= 60_000)) continue;
    merged.push(occ);
  }
  return merged.sort((a, b) => a.atMs - b.atMs);
}

export function cmsv6OccurrencesFromAlarms(
  assetId: string,
  live: AlarmLike[],
  stored: AlarmLike[],
  catalog: NotificationRow[]
): Cmsv6HistoryOccurrence[] {
  const byCode = cmsv6CatalogIndex(catalog);
  if (!byCode.size) return [];
  const liveOcc = live.flatMap((alarm, index) => occurrenceFrom(assetId, alarm, index, byCode, "live"));
  const storedOcc = stored.flatMap((alarm, index) => occurrenceFrom(assetId, alarm, index, byCode, "stored"));
  return mergeCmsv6Occurrences(liveOcc, storedOcc);
}

export async function loadCmsv6StandaloneOccurrences(opts: {
  assetId: string;
  devIdno: string;
  from: Date;
  to: Date;
  catalog: NotificationRow[];
}): Promise<Cmsv6HistoryOccurrence[]> {
  const byCode = cmsv6CatalogIndex(opts.catalog);
  if (!byCode.size || !opts.devIdno) return [];
  const armType = Array.from(byCode.keys()).sort((a, b) => a - b).join(",");
  const [live, stored] = await Promise.all([
    callCmsv6<{ alarms?: unknown }>("/cmsv6/alarms", {
      method: "POST",
      body: JSON.stringify({ devIdno: opts.devIdno, ...cms808RangeFromDates(opts.from, opts.to), armType, currentPage: 1, pageRecords: 100 })
    })
      .then((result) => (Array.isArray(result?.alarms) ? (result.alarms as AlarmLike[]) : []))
      .catch(() => [] as AlarmLike[]),
    callCmsv6<{ events?: Array<{ createdAt?: string; alarm?: AlarmLike }> }>(
      `/cmsv6/alarm-events?devIdno=${encodeURIComponent(opts.devIdno)}&from=${encodeURIComponent(opts.from.toISOString())}&to=${encodeURIComponent(opts.to.toISOString())}`
    )
      .then((result) =>
        (Array.isArray(result?.events) ? result.events : [])
          .filter((event) => event?.alarm && typeof event.alarm === "object")
          .map((event) => ({ ...(event.alarm as AlarmLike), createdAt: event.createdAt }))
      )
      .catch(() => [] as AlarmLike[])
  ]);
  return cmsv6OccurrencesFromAlarms(opts.assetId, live, stored, opts.catalog);
}
