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
  site: string
): RealtimeScope {
  const deviceIds = new Set<number>();
  const imeis = new Set<string>();
  const wantSite = siteToken(site);
  for (const asset of assets) {
    if (!asset) continue;
    const assetSite = asset.site ?? asset.siteName ?? asset.dbSite;
    if (wantSite && siteToken(assetSite) !== wantSite) continue;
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
export function alertInSite(alert: Record<string, any>, site: string): boolean {
  if (!siteToken(site)) return true;
  const alertSite = alert?.site ?? alert?.siteName ?? alert?.data?.site;
  return !siteToken(alertSite) || sitesMatch(alertSite, site);
}
