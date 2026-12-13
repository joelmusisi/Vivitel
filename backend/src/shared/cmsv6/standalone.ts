import { sitesMatch } from "../../realtime/realtimeScope";
import { parseCmsv6Config } from "./storage";

/**
 * Standalone CMSV6 cameras (MiTAC MR700 and other JT/T 808 + 1078 devices).
 *
 * An asset whose `standaloneMode` is "yes" is a CMSV6 device: its positions come from
 * the CMSV6 platform (API poll) or from raw JT/T 808 that the CMSV6 server forwards to
 * the VPS JT808 listener. Traccar never feeds or configures it.
 */

const text = (value: unknown) => String(value ?? "").trim();

export function isCmsv6StandaloneAssetRecord(asset: unknown): boolean {
  if (!asset || typeof asset !== "object") return false;
  const row = asset as Record<string, unknown>;
  const mode = text(row.standaloneMode).toLowerCase();
  return mode === "yes" || mode === "true" || mode === "1" || text(row.id).toLowerCase().startsWith("cms808:");
}

export const PAIRED_808 = "808";

/** The 808 camera beside a tracker (Video Telematics), or "". The asset itself stays on its tracker platform. */
export function paired808DeviceId(asset: unknown): string {
  const row = (asset ?? {}) as Record<string, unknown>;
  const serial = text(row.cameraSerial);
  return row.videoPlatform === PAIRED_808 && serial && serial === text(row.videoDeviceSerial) ? serial : "";
}

/**
 * Comparison key for a CMSV6 / JT808 device ID. CMSV6 shows MR700 IDs as 12 digits
 * (e.g. 020262202629) while the JT808 header BCD decoder drops leading zeros, and
 * 2019-format headers pad to 20 digits. Digits only, leading zeros removed.
 */
export function normalizeCmsv6DeviceId(value: unknown): string {
  const digits = text(value).replace(/^cms808:/i, "").replace(/\D+/g, "");
  if (digits.length < 6) return "";
  return digits.replace(/^0+/, "") || "0";
}

/** The 12-digit form CMSV6 expects for MR700 devices. */
export function padCmsv6DeviceId(value: unknown): string {
  const key = normalizeCmsv6DeviceId(value);
  if (!key) return "";
  return key.length >= 12 ? key : key.padStart(12, "0");
}

/** Device IDs a standalone asset can be reached by (camera serial first). */
export function cmsv6StandaloneDeviceIds(asset: Record<string, unknown>): string[] {
  const ids = [asset.cameraSerial, asset.devIdno, asset.imei, asset.assetId, asset.id]
    .map(normalizeCmsv6DeviceId)
    .filter(Boolean);
  return Array.from(new Set(ids));
}

export type StandaloneAssetCandidate = {
  tenantId: string;
  asset: Record<string, unknown>;
  updatedAt?: string;
};

export type StandaloneTerminalMatch = {
  tenantId: string;
  assetId: string;
  /** The asset's stored IMEI (kept so the telemetry row matches the asset), or "". */
  imei: string;
  /** 12-digit CMSV6 device ID. */
  deviceId: string;
  site: string;
};

/**
 * Resolve an inbound JT808 terminal ID to its standalone asset and tenant. Only
 * standalone assets match. A device id on more than one standalone asset is ambiguous:
 * the frame is dropped (onAmbiguous is told) rather than attached to the wrong site.
 */
const isZaTenant = (tenantId: unknown) => /^region:za:/i.test(text(tenantId));

/** Cron: ZA tenants for the existing CMS808 refresh (unchanged rule). */
export function zaCms808RefreshTenants(tenantIds: string[]): string[] {
  return tenantIds.map(text).filter((id) => id.startsWith("region:za:")).slice(0, 6);
}

/** Cron: tenants with standalone assets for the CMSV6 fallback poll; ZA tenants never. */
export function standaloneCmsv6RefreshTenants(tenantIds: string[]): string[] {
  return tenantIds.map(text).filter((id) => id && !isZaTenant(id)).slice(0, 6);
}

export function matchStandaloneAssetForTerminal(
  candidates: StandaloneAssetCandidate[],
  terminalId: unknown,
  onAmbiguous?: (matches: StandaloneAssetCandidate[]) => void
): StandaloneTerminalMatch | null {
  const key = normalizeCmsv6DeviceId(terminalId);
  if (!key) return null;
  const holders = candidates
    .filter((row) => row && isCmsv6StandaloneAssetRecord(row.asset) && text(row.tenantId))
    .filter((row) => cmsv6StandaloneDeviceIds(row.asset).includes(key));
  // ZA (Karongo) keeps its existing JT808 routing in both directions: a ZA device never
  // attaches to another site's asset, and no ZA asset is ever a standalone match.
  if (holders.some((row) => isZaTenant(row.tenantId))) return null;
  const matches = holders;
  // One device id on two standalone assets (any tenant or site): attach to neither.
  const owners = new Set(matches.map((row) => `${text(row.tenantId)}::${text(row.asset.id)}`));
  if (owners.size > 1) {
    onAmbiguous?.(matches);
    return null;
  }
  const best = matches[0];
  if (!best) return null;
  const assetId = text(best.asset.id);
  if (!assetId) return null;
  return {
    tenantId: text(best.tenantId),
    assetId,
    imei: text(best.asset.imei),
    deviceId: padCmsv6DeviceId(key),
    site: text(best.asset.site)
  };
}

/**
 * Shared telemetry event id for one CMSV6 fix, whichever path delivered it (API poll in
 * the Worker, or forwarded JT808 on the VPS). Same fix → same row (INSERT OR REPLACE).
 */
export function cms808TelemetryEventId(assetId: unknown, fixTime: unknown): string {
  const raw = text(fixTime);
  const ms = Date.parse(raw);
  // ISO input (the ZA refresh's fix.iso) passes through unchanged.
  const at = Number.isFinite(ms) ? new Date(ms).toISOString() : raw;
  return `cms808:${text(assetId)}:${at}`;
}

/** True when a stored site config (raw KV value) is saved and enabled. */
export function cmsv6StoredConfigEnabled(raw: string | null | undefined): boolean {
  const parsed = parseCmsv6Config(raw ?? null);
  return Boolean(parsed?.enabled);
}

/**
 * An asset saved as a Standalone camera is what puts its site on CMSV6, with no separate
 * switch to find, and so does an 808 camera beside a tracker. A site of trackers stays out of CMSV6.
 */
export function cmsv6SiteHasStandaloneCamera(assets: unknown, site: string): boolean {
  if (!site || !Array.isArray(assets)) return false;
  return assets.some(
    (asset) => (isCmsv6StandaloneAssetRecord(asset) || Boolean(paired808DeviceId(asset))) && sitesMatch((asset as Record<string, unknown>).site, site)
  );
}

export type Cmsv6ForwardingSource = "jt808" | "api";

/** Latest fix time per source from cms808 telemetry rows (newest first or any order). */
export function summarizeCmsv6Forwarding(
  rows: Array<{ id?: unknown; created_at?: unknown; data?: unknown }>
): Record<Cmsv6ForwardingSource, string | null> {
  const out: Record<Cmsv6ForwardingSource, string | null> = { jt808: null, api: null };
  for (const row of rows) {
    let source: Cmsv6ForwardingSource = "api";
    try {
      const parsed = typeof row.data === "string" ? JSON.parse(row.data) : row.data;
      const tag = text((parsed as any)?.source ?? (parsed as any)?.data?.provider).toLowerCase();
      if (tag === "jt808") source = "jt808";
    } catch {
      // untagged rows are API polls
    }
    const at = text(row.created_at);
    if (!at) continue;
    if (!out[source] || at > String(out[source])) out[source] = at;
  }
  return out;
}

export type Jt808LocationFix = {
  lat: number;
  lon: number;
  speed?: number;
  heading?: number;
  satellites?: number;
  altitude?: number;
  timestamp?: string;
  alarm?: number;
  status?: number;
  ignition?: boolean;
  valid?: boolean;
  odometerM?: number;
  rssi?: number;
};

/** Device Health Diagnostics fields of a standalone camera's fix. Other JT808 units, including ZA, stay exactly as they were. */
function jt808DiagnosticFields(tenant: string, location: Jt808LocationFix): Record<string, unknown> {
  if (isZaTenant(tenant)) return {};
  return {
    ...(typeof location.ignition === "boolean" ? { ignition: location.ignition } : {}),
    ...(typeof location.valid === "boolean" ? { valid: location.valid } : {}),
    ...(typeof location.odometerM === "number" ? { odometer: location.odometerM } : {}),
    ...(typeof location.rssi === "number" ? { rssi: location.rssi } : {})
  };
}

/**
 * Telemetry body for one JT/T 808 0x0200 location frame. A CMSV6 server that forwards
 * 808 carries many cameras on one socket, so the frame's own terminal ID is used. When it
 * matches a standalone asset the fix goes to that asset and tenant with the shared
 * cms808 event id; otherwise the existing IMEI → tenant lookup applies unchanged.
 */
export function buildJt808LocationTelemetry(input: {
  terminalId: string;
  location: Jt808LocationFix;
  messageId: number;
  defaultTenant: string;
  findTenantForImei: (imei: string, preferredDefaultTenant?: string) => string;
  resolveStandalone?: (terminalId: string) => StandaloneTerminalMatch | null;
}): { tenant: string; body: Record<string, any>; standalone: StandaloneTerminalMatch | null } {
  const terminalId = text(input.terminalId);
  const standalone = terminalId && input.resolveStandalone ? input.resolveStandalone(terminalId) : null;
  const { location } = input;
  const data = {
    imei: standalone ? standalone.imei : terminalId,
    lat: location.lat,
    lon: location.lon,
    speed: location.speed,
    heading: location.heading,
    satellites: typeof location.satellites === "number" ? location.satellites : undefined,
    altitude: location.altitude,
    timestamp: location.timestamp,
    provider: "jt808",
    messageId: input.messageId,
    alarm: location.alarm,
    status: location.status
  };
  if (!standalone) {
    return { tenant: input.findTenantForImei(terminalId, input.defaultTenant), body: { data }, standalone: null };
  }
  return {
    tenant: standalone.tenantId,
    standalone,
    body: {
      cmsv6AssetId: standalone.assetId,
      eventId: cms808TelemetryEventId(standalone.assetId, location.timestamp || new Date().toISOString()),
      source: "jt808",
      data: { ...data, ...jt808DiagnosticFields(standalone.tenantId, location), cmsv6DeviceId: standalone.deviceId }
    }
  };
}
