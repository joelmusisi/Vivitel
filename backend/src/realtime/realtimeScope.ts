/**
 * Realtime data is scoped to the socket's tenant and, when one is selected, its site:
 * Traccar is one shared server, so live positions and stream events are filtered down to
 * the devices whose assets belong to that tenant/site before anything is sent.
 */

export type RealtimeScope = {
  deviceIds: Set<number>;
  imeis: Set<string>;
};

const siteToken = (value: unknown) =>
  String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

export function sitesMatch(a: unknown, b: unknown): boolean {
  const x = siteToken(a);
  return Boolean(x) && x === siteToken(b);
}

/** Devices visible to a tenant (and site, when set): its assets matched to Traccar ids by id or IMEI. */
export function buildRealtimeScope(
  assets: Array<Record<string, any>>,
  traccarDevices: Array<Record<string, any>>,
  site: string,
  allowedSites?: string[] | null
): RealtimeScope {
  const deviceIds = new Set<number>();
  const imeis = new Set<string>();
  const wantSite = siteToken(site);
  for (const asset of assets) {
    if (!asset) continue;
    const assetSite = asset.site ?? asset.siteName ?? asset.dbSite;
    if (wantSite && siteToken(assetSite) !== wantSite) continue;
    // A site-limited user only ever gets devices on their own sites.
    if (allowedSites && !allowedSites.some((allowed) => sitesMatch(assetSite, allowed))) continue;
    const imei = String(asset.imei ?? asset.uniqueId ?? "").trim();
    if (imei) imeis.add(imei);
    const id = Number(asset.traccarDeviceId);
    if (Number.isFinite(id) && id > 0) deviceIds.add(id);
  }
  for (const device of traccarDevices) {
    const uniqueId = String(device?.uniqueId ?? "").trim();
    const id = Number(device?.id);
    if (uniqueId && imeis.has(uniqueId) && Number.isFinite(id) && id > 0) deviceIds.add(id);
  }
  return { deviceIds, imeis };
}

export function inScope(scope: RealtimeScope, deviceId: unknown, imei?: unknown): boolean {
  const id = Number(deviceId);
  if (Number.isFinite(id) && scope.deviceIds.has(id)) return true;
  const unique = String(imei ?? "").trim();
  return Boolean(unique) && scope.imeis.has(unique);
}

/** Alerts carry their site; with a site selected, other sites' alerts are dropped. */
export function alertInSite(alert: Record<string, any>, site: string, allowedSites?: string[] | null): boolean {
  const alertSite = alert?.site ?? alert?.siteName ?? alert?.data?.site;
  if (allowedSites && siteToken(alertSite) && !allowedSites.some((allowed) => sitesMatch(alertSite, allowed))) {
    return false;
  }
  if (!siteToken(site)) return true;
  return !siteToken(alertSite) || sitesMatch(alertSite, site);
}

/** Header the Worker sets on a socket upgrade for a user limited to some sites of the tenant. */
export const ALLOWED_SITES_HEADER = "x-vivi-allowed-sites";

export function encodeAllowedSites(sites: string[]): string {
  return encodeURIComponent(JSON.stringify(sites));
}

/** null = every site of the tenant (header absent or unreadable as a list). */
export function parseAllowedSites(raw: unknown): string[] | null {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  try {
    const parsed = JSON.parse(decodeURIComponent(text));
    if (!Array.isArray(parsed)) return [];
    return parsed.map((value) => String(value ?? "").trim()).filter(Boolean);
  } catch {
    // A header that is present but unreadable must narrow, never widen.
    return [];
  }
}

/** The site a socket subscribes to: what it asked for when allowed, else all of its own sites (""). */
export function clampSocketSite(requested: unknown, allowedSites: string[] | null): string {
  const site = String(requested ?? "").trim();
  if (!allowedSites) return site;
  return site && allowedSites.some((allowed) => sitesMatch(site, allowed)) ? site : "";
}
