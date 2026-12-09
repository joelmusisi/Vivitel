import { siteScopesMatch } from "./scopeIsolation";

/** Earlier names of an event: bindings and libraries saved under them keep matching. */
const RENAMED_EVENTS: Record<string, string> = {
  "fuel increase": "fuel raise",
  "fuel refill (detected)": "fuel raise"
};

const eventKey = (value: unknown) => {
  const key = String(value ?? "").trim().toLowerCase();
  return RENAMED_EVENTS[key] ?? key;
};

/** A notification binding applies only when it is anchored to the asset's site and monitors that event. */
export function bindingCoversSiteEvent(
  binding: { site?: string; monitoredEvents?: string[] },
  notificationName: string,
  assetSite: string
): boolean {
  if (!siteScopesMatch(String(binding.site ?? ""), String(assetSite ?? ""))) return false;
  const name = eventKey(notificationName);
  if (!name) return false;
  return (binding.monitoredEvents ?? []).some((item) => eventKey(item) === name);
}

const plain = (value: unknown) => String(value ?? "").trim().toLowerCase();

/** The names under which an alert may have stored this asset. The alert page saves "Description - Registration". */
export function alertAssetLabels(asset: Record<string, unknown>): string[] {
  const description = plain(asset.assetDescription ?? asset.description ?? asset.name);
  const registration = plain(asset.registration ?? asset.plate);
  return [[description, registration].filter(Boolean).join(" - "), description, registration, plain(asset.name), plain(asset.imei)].filter(Boolean);
}

/** Whether a list of chosen assets includes this one. An empty list means every asset. */
export function selectionIncludesAsset(selected: unknown, asset: Record<string, unknown>): boolean {
  const chosen = (Array.isArray(selected) ? selected : []).map(plain).filter(Boolean);
  if (!chosen.length) return true;
  const labels = alertAssetLabels(asset);
  // The registration still finds the asset after its description was changed.
  const registration = plain(asset.registration ?? asset.plate);
  return chosen.some((item) => labels.includes(item) || Boolean(registration && item.endsWith(` - ${registration}`)));
}

/** An alert limited to chosen assets or drivers must not notify for any other asset or driver. */
export function alertSelectionAllows(
  binding: { sendFor?: string; selectedAssets?: string[]; selectedDrivers?: string[] },
  asset: Record<string, unknown>,
  driverName: string
): boolean {
  const assets = (binding.selectedAssets ?? []).map(plain).filter(Boolean);
  const drivers = (binding.selectedDrivers ?? []).map(plain).filter(Boolean);
  const sendFor = plain(binding.sendFor);
  // "Send alert for" decides which list counts when both were filled in.
  const ignoreDrivers = sendFor === "assets" && assets.length > 0;
  const ignoreAssets = sendFor === "drivers" && drivers.length > 0;
  if (!ignoreAssets && !selectionIncludesAsset(assets, asset)) return false;
  return ignoreDrivers || !drivers.length || drivers.includes(plain(driverName));
}

/** True when at least one binding on the asset's site monitors this notification. */
export function siteMonitorsNotification(
  bindings: Array<{ site?: string; monitoredEvents?: string[] }>,
  notificationName: string,
  assetSite: string
): boolean {
  return bindings.some((binding) => bindingCoversSiteEvent(binding, notificationName, assetSite));
}

/** A library row can alert only after it has been set to Available. */
export function libraryNotificationIsAvailable(
  items: Array<{ description?: string; availability?: string }>,
  notificationName: string
): boolean {
  const name = eventKey(notificationName);
  if (!name) return false;
  const row = items.find((item) => eventKey(item.description) === name);
  if (!row) return false;
  return eventKey(row.availability) === "available";
}
