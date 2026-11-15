import { apiFetch } from "./client";
import { fetchAssets, type FleetAsset } from "./fleet";
import { fetchTraccarLive, type TraccarLiveRow } from "./liveTracking";

type TraccarEvent = {
  id?: string | number;
  deviceId?: number | string;
  type?: string;
  eventTime?: string;
  attributes?: Record<string, unknown>;
};

export type FleetAlert = {
  id: string;
  label: string;
  asset: string;
  atMs: number;
  severity: "info" | "warning" | "critical";
};

export type AlertDayGroup = {
  dayKey: string;
  dayLabel: string;
  alerts: FleetAlert[];
};

const normalize = (value: unknown) => String(value ?? "").trim().toLowerCase();

function assetLabel(asset: FleetAsset): string {
  return (
    String(asset.registration ?? "").trim() ||
    String(asset.assetDescription ?? "").trim() ||
    String(asset.assetId ?? asset.id ?? "").trim() ||
    "Unknown asset"
  );
}

function toEventLabel(event: TraccarEvent): string {
  const rawType = String(event.type ?? "").trim();
  const alarm = String(event.attributes?.alarm ?? "").trim();
  const source = alarm || rawType || "Vehicle event";
  return source
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^./, (character) => character.toUpperCase());
}

function eventSeverity(event: TraccarEvent): FleetAlert["severity"] {
  const text = `${event.type ?? ""} ${event.attributes?.alarm ?? ""}`.toLowerCase();
  if (text.includes("alarm") || text.includes("overspeed") || text.includes("sos")) return "critical";
  if (text.includes("geofence") || text.includes("ignition") || text.includes("motion")) return "warning";
  return "info";
}

function unwrapEvents(body: unknown): TraccarEvent[] {
  if (Array.isArray(body)) return body as TraccarEvent[];
  if (body && typeof body === "object") {
    const record = body as { events?: unknown; data?: unknown; body?: unknown };
    if (Array.isArray(record.events)) return record.events as TraccarEvent[];
    if (Array.isArray(record.data)) return record.data as TraccarEvent[];
    if (Array.isArray(record.body)) return record.body as TraccarEvent[];
  }
  return [];
}

function matchAsset(
  row: TraccarLiveRow,
  assets: FleetAsset[],
  byDeviceId: Map<string, FleetAsset>
): FleetAsset | undefined {
  const deviceId = String(row.deviceId ?? "").trim();
  const direct = byDeviceId.get(deviceId);
  if (direct) return direct;
  const imei = normalize(row.imei);
  if (imei) {
    const byImei = assets.find((asset) => normalize(asset.imei) === imei);
    if (byImei) return byImei;
  }
  const name = normalize(row.name);
  return assets.find(
    (asset) => name && [asset.registration, asset.assetDescription].some((value) => normalize(value) === name)
  );
}

const localIsoDay = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

function dayLabel(dayKey: string): string {
  return new Date(`${dayKey}T12:00:00`).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short"
  });
}

export async function fetchRecentAlertGroups(
  days = 7,
  siteName = ""
): Promise<{ hasDevices: boolean; degraded: boolean; groups: AlertDayGroup[] }> {
  const [allAssets, liveResult] = await Promise.all([fetchAssets(), fetchTraccarLive()]);
  const normalizedSite = normalize(siteName);
  const assets = normalizedSite
    ? allAssets.filter((asset) => normalize(asset.site) === normalizedSite)
    : allAssets;
  const assetByDeviceId = new Map<string, FleetAsset>();
  for (const asset of assets) {
    for (const id of [asset.traccarDeviceId, asset.deviceId]) {
      const key = String(id ?? "").trim();
      if (key) assetByDeviceId.set(key, asset);
    }
  }

  const deviceAssets = new Map<string, FleetAsset>();
  for (const row of liveResult.rows) {
    const asset = matchAsset(row, assets, assetByDeviceId);
    if (asset && row.deviceId != null) deviceAssets.set(String(row.deviceId), asset);
  }
  const deviceIds = [...deviceAssets.keys()];
  if (deviceIds.length === 0) {
    return { hasDevices: false, degraded: liveResult.degraded, groups: [] };
  }

  const to = new Date();
  const from = new Date(to.getTime() - Math.max(1, days) * 86400000);
  const allEvents: TraccarEvent[] = [];
  for (let index = 0; index < deviceIds.length; index += 50) {
    const query = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() });
    for (const deviceId of deviceIds.slice(index, index + 50)) query.append("deviceId", deviceId);
    const reportPath = `/reports/events?${query.toString()}`;
    const body = await apiFetch<unknown>(
      `/api/traccar/proxy?path=${encodeURIComponent(reportPath)}`,
      { method: "GET" }
    );
    allEvents.push(...unwrapEvents(body));
  }

  const byDay = new Map<string, FleetAlert[]>();
  for (const event of allEvents) {
    const deviceId = String(event.deviceId ?? "").trim();
    const asset = deviceAssets.get(deviceId);
    const atMs = Date.parse(String(event.eventTime ?? ""));
    if (!asset || !Number.isFinite(atMs)) continue;
    const dayKey = localIsoDay(new Date(atMs));
    const alerts = byDay.get(dayKey) ?? [];
    alerts.push({
      id: `${deviceId}-${String(event.id ?? `${event.eventTime}-${alerts.length}`)}`,
      label: toEventLabel(event),
      asset: assetLabel(asset),
      atMs,
      severity: eventSeverity(event)
    });
    byDay.set(dayKey, alerts);
  }

  const groups = [...byDay.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([dayKey, alerts]) => ({
      dayKey,
      dayLabel: dayLabel(dayKey),
      alerts: alerts.sort((a, b) => b.atMs - a.atMs)
    }));
  return { hasDevices: true, degraded: liveResult.degraded, groups };
}
