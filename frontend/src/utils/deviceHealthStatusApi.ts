import {
  buildUrl,
  canForAction,
  fetchJson,
  getApiKey,
  getAssetsFromApi,
  getTenantId,
  getTraccarDevices,
  getTraccarGroups,
  getTraccarDevicesDetailed,
  getTraccarEvents,
  loadGpsIotLiveDevices,
  type TraccarDevice
} from "./api";
import { isCms808Server, isGpsIotServer } from "./regionServers";
import { findNotificationFaults, type NotificationFault, type TraccarNotificationRecord } from "./traccarNotificationFaults";
import { readActiveSiteName } from "./tenantContext";
import { NO_SITE_LABEL, normalizeImei, type RawEvent, type RawPosition } from "./deviceHealthStatus";
import { resolveAssetSiteName } from "./selectionScope";
import { cmsv6StandaloneBypassesTraccar } from "./cms808";
import { standaloneCameraHealthRows, standaloneCameraId } from "./cmsv6DeviceHealth";

/**
 * Data for Device Health Status (Admin / Own Support only). The IMEI list does not depend on
 * the selected site or on the tracking server: it is every IMEI on any of the tenant's assets
 * (all sites) plus every device registered on the tracking server, so support can check a
 * device whether or not it is assigned, and whether or not the server is reachable.
 */

const MIN_IMEI_DIGITS = 8;

const proxyGet = async <T>(path: string): Promise<T | null> =>
  fetchJson<T>(`/api/traccar/proxy?path=${encodeURIComponent(path)}`, { method: "GET" });

const asArray = <T>(body: unknown, ...keys: string[]): T[] => {
  if (Array.isArray(body)) return body as T[];
  for (const key of keys) {
    const value = (body as Record<string, unknown> | null)?.[key];
    if (Array.isArray(value)) return value as T[];
  }
  return [];
};

/** Unique IMEIs on all of the tenant's assets, every site, with each one's site and asset record (Diagnostics columns). */
export async function loadAssetImeis(
  options?: { force?: boolean }
): Promise<{ imeis: string[]; siteByImei: Map<string, string>; cameraRows: FleetDeviceRow[]; assetByImei: Map<string, Record<string, unknown>> }> {
  const assets = await getAssetsFromApi<Record<string, unknown>>({ force: options?.force }).catch(() => []);
  const list = Array.isArray(assets) ? assets : [];
  // Off ZA, standalone CMSV6 cameras are listed from CMSV6 (by device id), not the tracking server.
  const cameraRows: FleetDeviceRow[] = standaloneCameraHealthRows(list, (asset) => resolveAssetSiteName(asset) || NO_SITE_LABEL);
  const siteByImei = new Map<string, string>();
  const assetByImei = new Map<string, Record<string, unknown>>();
  for (const asset of list) {
    if (cmsv6StandaloneBypassesTraccar(asset)) {
      const cameraId = standaloneCameraId(asset);
      if (cameraId && !assetByImei.has(cameraId)) assetByImei.set(cameraId, asset);
      continue;
    }
    const imei = normalizeImei(asset.imei);
    if (imei.length < MIN_IMEI_DIGITS) continue;
    const site = resolveAssetSiteName(asset);
    if (!siteByImei.has(imei) || (site && !siteByImei.get(imei))) {
      siteByImei.set(imei, site);
      assetByImei.set(imei, asset);
    }
  }
  return { imeis: [...siteByImei.keys()].sort(), siteByImei, cameraRows, assetByImei };
}

/** UK hybrid: GPS IoT live devices by IMEI. Empty on other servers. */
export async function loadGpsIotByImei(): Promise<Map<string, Record<string, unknown>>> {
  const out = new Map<string, Record<string, unknown>>();
  if (!isGpsIotServer()) return out;
  const devices = await loadGpsIotLiveDevices().catch(() => []);
  for (const device of devices) {
    const imei = normalizeImei(device.imei);
    if (imei.length >= MIN_IMEI_DIGITS) out.set(imei, device as unknown as Record<string, unknown>);
  }
  return out;
}

export type FleetDeviceRow = {
  imei: string;
  /** IMEI is on a VIVI asset (false = registered on the tracking server only). */
  onAsset: boolean;
  /** Asset site; server-only devices use their tracking-server group name. */
  site: string;
  device: TraccarDevice | null;
  position: RawPosition | null;
  /** VIVI asset record (Diagnostics: description, registration, asset id, SIM). */
  asset?: Record<string, unknown> | null;
  /** UK GPS IoT live device. */
  gpsiot?: Record<string, unknown> | null;
  /** "cmsv6": a standalone camera; its status comes from CMSV6, not the tracking server. */
  source?: "cmsv6";
};

/**
 * Union of asset IMEIs and tracking-server devices, each with its device record and latest
 * position. Asset IMEIs are always returned, even when the tracking server does not know them
 * or cannot be reached (`serverReachable: false`).
 */
export async function loadFleetDevices(
  assetImeis: string[],
  siteByImei: Map<string, string> = new Map(),
  cameraRows: FleetDeviceRow[] = [],
  assetByImei: Map<string, Record<string, unknown>> = new Map()
): Promise<{ rows: FleetDeviceRow[]; serverReachable: boolean }> {
  const [detailed, groups, gpsiotByImei] = await Promise.all([
    getTraccarDevicesDetailed().catch(() => ({ devices: [] as TraccarDevice[], unreachable: true })),
    getTraccarGroups().catch(() => []),
    loadGpsIotByImei().catch(() => new Map<string, Record<string, unknown>>())
  ]);
  const groupNameById = new Map<number, string>();
  for (const group of groups) {
    const name = String(group?.name ?? "").trim();
    if (group?.id != null && name) groupNameById.set(Number(group.id), name);
  }
  const byImei = new Map<string, TraccarDevice>();
  for (const device of Array.isArray(detailed.devices) ? detailed.devices : []) {
    const imei = normalizeImei(device.uniqueId);
    if (imei.length >= MIN_IMEI_DIGITS) byImei.set(imei, device);
  }

  // Without parameters Traccar returns the latest position of every device in one call.
  const positionsById = new Map<number, RawPosition>();
  if (byImei.size) {
    const body = await proxyGet<unknown>("/positions").catch(() => null);
    for (const position of asArray<RawPosition>(body, "positions", "data")) {
      if (position?.id != null) positionsById.set(Number(position.id), position);
    }
  }

  const onAsset = new Set(assetImeis);
  const cameraIds = new Set(cameraRows.map((row) => row.imei));
  for (const id of cameraIds) byImei.delete(id);
  // CMS 808 status only fills Diagnostics columns on rows that already exist, so the ZA list is unchanged.
  const imeis = [...new Set([...assetImeis, ...byImei.keys(), ...gpsiotByImei.keys()])].filter((imei) => !cameraIds.has(imei)).sort();
  const rows = imeis.map((imei) => {
    const device = byImei.get(imei) ?? null;
    const position = device ? positionsById.get(Number(device.positionId)) ?? null : null;
    const site =
      siteByImei.get(imei) || (device ? groupNameById.get(Number(device.groupId)) ?? "" : "") || NO_SITE_LABEL;
    return {
      imei,
      onAsset: onAsset.has(imei),
      site,
      device,
      position,
      asset: assetByImei.get(imei) ?? null,
      gpsiot: gpsiotByImei.get(imei) ?? null
    };
  });
  return {
    rows: [...rows, ...cameraRows.map((row) => ({ ...row, asset: assetByImei.get(row.imei) ?? null }))],
    serverReachable: !detailed.unreachable
  };
}

/** Every stored position for one device in the window, unthinned and with all attributes. */
export async function loadDevicePositions(deviceId: number | string, from: string, to: string): Promise<RawPosition[]> {
  const query = new URLSearchParams({ deviceId: String(deviceId), from, to });
  const body = await proxyGet<unknown>(`/positions?${query.toString()}`).catch(() => null);
  return asArray<RawPosition>(body, "positions", "data");
}

/** All Traccar events (online/offline/unknown, alarms, ignition, geofence, …) — no type filter. */
export async function loadDeviceEvents(deviceIds: Array<number | string>, from: string, to: string): Promise<RawEvent[]> {
  if (!deviceIds.length) return [];
  const events = await getTraccarEvents({ deviceIds, from, to }).catch(() => []);
  return (Array.isArray(events) ? events : []) as unknown as RawEvent[];
}

export type DeviceFeedStatus = {
  socket?: boolean;
  lastSocketAt?: string | null;
  lastForwardAt?: string | null;
  error?: string;
};

/** VIVI push-feed status (Traccar socket / forwarding) for one device; null when not available. */
export async function loadDeviceFeedStatus(deviceId: number | string): Promise<{ feed: DeviceFeedStatus | null; history: RawPosition[] }> {
  const body = await fetchJson<{ ok?: boolean; feed?: DeviceFeedStatus; history?: RawPosition[] }>(
    `/api/device-health?deviceId=${encodeURIComponent(String(deviceId))}`
  ).catch(() => null);
  if (!body || body.ok === false) return { feed: null, history: [] };
  return { feed: body.feed ?? null, history: Array.isArray(body.history) ? body.history : [] };
}

/** Fresh Traccar device record (status, lastUpdate, attributes) by IMEI. */
export async function loadDeviceRecord(imei: string): Promise<TraccarDevice | null> {
  const devices = await getTraccarDevices({ uniqueId: imei }).catch(() => [] as TraccarDevice[]);
  return (Array.isArray(devices) ? devices : []).find((device) => normalizeImei(device.uniqueId) === imei) ?? null;
}

/** Runs async jobs with a small concurrency limit (keeps Traccar proxy slots free for other pages). */
export async function runLimited<T>(items: T[], limit: number, job: (item: T) => Promise<void>, isCancelled?: () => boolean) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      if (isCancelled?.()) return;
      const item = items[next];
      next += 1;
      await job(item).catch(() => undefined);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/**
 * Notification faults per IMEI, read-only. Devices are only queried one by one when the server has
 * a faulty notification, so a healthy server costs two calls. Only this tenant's rows are returned.
 * Not used on the CMS 808 server, which has no Traccar notifications.
 */
export async function loadNotificationFaults(rows: FleetDeviceRow[]): Promise<Map<string, NotificationFault[]>> {
  const faultsByImei = new Map<string, NotificationFault[]>();
  if (isCms808Server()) return faultsByImei;
  const devices = rows.filter((row) => row.device && row.source !== "cmsv6");
  if (!devices.length) return faultsByImei;

  const [allBody, channelsBody] = await Promise.all([
    proxyGet<unknown>("/notifications?all=true").catch(() => null),
    proxyGet<unknown>("/notifications/notificators").catch(() => null)
  ]);
  const body = allBody ?? (await proxyGet<unknown>("/notifications").catch(() => null));
  const channels = asArray<{ type?: string }>(channelsBody)
    .map((row) => String(row?.type ?? "").trim())
    .filter(Boolean);
  const faults = findNotificationFaults(asArray<TraccarNotificationRecord>(body), channels.length ? new Set(channels) : null);
  if (!faults.length) return faultsByImei;

  const always = faults.filter((fault) => fault.always);
  const faultById = new Map(faults.map((fault) => [fault.id, fault]));
  await runLimited(devices, 6, async (row) => {
    const linkedBody = await proxyGet<unknown>(`/notifications?deviceId=${encodeURIComponent(String(row.device!.id))}`).catch(() => null);
    const linked = asArray<TraccarNotificationRecord>(linkedBody)
      .map((record) => faultById.get(Number(record.id)))
      .filter((fault): fault is NotificationFault => Boolean(fault) && !fault!.always);
    const deviceFaults = [...always, ...linked];
    if (deviceFaults.length) faultsByImei.set(row.imei, deviceFaults);
  });
  return faultsByImei;
}

export const DEVICE_HEALTH_PAGE_PATH = "/Control/config/Vivi-d-Track-configuration";

/** "Read server IP" is an explicit role right: hidden and refused unless ticked on a role (admins always). */
export const canReadServerIp = () => canForAction(DEVICE_HEALTH_PAGE_PATH, "read server ip");

export type ServerConfigRequestResult = { ok: boolean; queued?: boolean; command?: string; error?: string };

/** Sends the protocol's server IP/port readback command. The reply arrives later as a packet `result`. */
export async function requestServerConfigReadback(imei: string, protocol?: string): Promise<ServerConfigRequestResult> {
  if (!canReadServerIp()) return { ok: false, error: "Your role does not include Read server IP." };
  try {
    const apiKey = getApiKey();
    const tenantId = getTenantId();
    const response = await fetch(buildUrl("/api/device-health/server-config"), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(apiKey ? { "x-api-key": apiKey } : {}),
        ...(tenantId ? { "x-tenant-id": tenantId } : {})
      },
      body: JSON.stringify({ imei, ...(protocol ? { protocol } : {}) })
    });
    const body = (await response.json().catch(() => null)) as ServerConfigRequestResult | null;
    if (response.status === 401 || response.status === 403) return { ok: false, error: "Your role does not include Read server IP." };
    if (response.status === 404 && !body?.error) return { ok: false, error: "Server IP readback is not deployed on this server yet." };
    if (!response.ok || !body?.ok) return { ok: false, error: body?.error || `Request failed (${response.status})` };
    return body;
  } catch (err) {
    return { ok: false, error: String((err as Error)?.message ?? err) };
  }
}

/** Sending commands to a tracker is an explicit role right (admins always). */
export const canSendDeviceCommand = () => canForAction(DEVICE_HEALTH_PAGE_PATH, "send device command");

export type DeviceCommandInfo = {
  protocol: string;
  family: "teltonika" | "gt06" | null;
  commands: string[];
  phone: string;
  smsReady: boolean;
};

async function deviceCommandRequest(query: string, init?: RequestInit): Promise<{ body: any; error: string }> {
  try {
    const apiKey = getApiKey();
    const tenantId = getTenantId();
    const response = await fetch(buildUrl(`/api/device-health/commands${query}`), {
      ...init,
      headers: {
        "content-type": "application/json",
        ...(apiKey ? { "x-api-key": apiKey } : {}),
        ...(tenantId ? { "x-tenant-id": tenantId } : {})
      }
    });
    const body = (await response.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
    if (response.ok && body?.ok) return { body, error: "" };
    if (response.status === 401 || response.status === 403) return { body: null, error: "Your role does not include sending commands to this device." };
    if (response.status === 404 && !/registered/i.test(String(body?.error ?? ""))) {
      return { body: null, error: "Device commands are not available on this server yet." };
    }
    return { body: null, error: body?.error || `Request failed (${response.status})` };
  } catch (err) {
    return { body: null, error: String((err as Error)?.message ?? err) };
  }
}

/** Which commands this tracker understands, its SIM number, and whether SMS can be sent. */
export async function loadDeviceCommandInfo(imei: string): Promise<{ info: DeviceCommandInfo | null; error: string }> {
  const { body, error } = await deviceCommandRequest(`?imei=${encodeURIComponent(imei)}`);
  return { info: body as DeviceCommandInfo | null, error };
}

export async function sendDeviceHealthCommand(input: {
  imei: string;
  command: string;
  channel: "data" | "sms";
  params: Record<string, string>;
}): Promise<{ ok: boolean; queued?: boolean; error?: string }> {
  const { body, error } = await deviceCommandRequest("", { method: "POST", body: JSON.stringify(input) });
  return body ? { ok: true, queued: Boolean(body.queued) } : { ok: false, error };
}
