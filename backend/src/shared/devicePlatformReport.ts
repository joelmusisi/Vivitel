import { isCmsv6StandaloneAssetRecord } from "./cmsv6/standalone";
import { DEVICE_CATEGORIES, PLATFORM_LABEL, placeDevice, type DevicePlatform } from "./devicePlatform";
import { regionUsesCms808, regionUsesGpsIot } from "./regionServers";
import { siteScopesMatch } from "./scopeIsolation";

/**
 * Show-only comparison: the platform each asset's device binding points to, next to the one it uses
 * today. It reads assets, configuration groups and device bindings, and changes nothing.
 */
type Row = Record<string, unknown>;

export type DevicePlatformRow = {
  assetId: string;
  registration: string;
  site: string;
  deviceType: string;
  category: string;
  /** Connection the live code uses now, and the one its device type belongs to ("" = none). */
  connectionToday: string;
  connection: string;
  result: "same" | "different" | "undecided";
  reason: string;
};

export type ResolveBinding = (bindings: Row[], ref: string, site: string) => Row | null;

const text = (value: unknown) => String(value ?? "").trim();
const same = (left: unknown, right: unknown) => text(left).toLowerCase() === text(right).toLowerCase();

/** By id first. Two sites may use one group name, so a name only counts on the asset's own site. */
export function groupForAsset(groups: Row[], asset: Row): Row | null {
  for (const ref of [text(asset.configGroup), text(asset.configurationGroup)].filter(Boolean)) {
    const byId = groups.find((group) => same(group.id, ref));
    if (byId) return byId;
    const named = groups.filter((group) => same(group.name, ref));
    const onSite = named.filter((group) => siteScopesMatch(text(group.site), text(asset.site)));
    if (onSite.length === 1) return onSite[0];
    if (named.length === 1 && !text(named[0].site)) return named[0];
  }
  return null;
}

/** Asset → configuration group → device binding → device type ("" when any step is missing). */
export function deviceTypeForAsset(input: { asset: Row; groups: Row[]; deviceBindings: Row[]; resolveBinding: ResolveBinding }) {
  const group = groupForAsset(input.groups, input.asset);
  const bindingRef = text(group?.deviceBinding);
  const binding = bindingRef
    ? input.resolveBinding(input.deviceBindings, bindingRef, text(group?.site) || text(input.asset.site))
    : null;
  return { group, bindingRef, binding, deviceType: text(binding?.deviceType) };
}

/** What the live code does: chosen by server, except that standalone cameras use 808 everywhere. */
function platformToday(asset: Row, region: string): DevicePlatform | null {
  if (regionUsesCms808(region) || isCmsv6StandaloneAssetRecord(asset)) return "cms808";
  if (!text(asset.imei)) return null;
  return regionUsesGpsIot(region) ? "gpsiot" : "traccar";
}

export function buildDevicePlatformReport(input: {
  region: string;
  assets: Row[];
  groups: Row[];
  deviceBindings: Row[];
  resolveBinding: ResolveBinding;
}) {
  const rows = input.assets.map((asset): DevicePlatformRow => {
    const { group, bindingRef, binding, deviceType } = deviceTypeForAsset({ ...input, asset });
    const placement = placeDevice(deviceType, input.region);
    const today = platformToday(asset, input.region);

    let reason = "";
    if (!group) reason = "No matching configuration group.";
    else if (!bindingRef) reason = "The configuration group has no device binding.";
    else if (!binding) reason = "The device binding was not found on this site.";
    else if (!placement) reason = "The device binding has no device type.";

    return {
      assetId: text(asset.id),
      registration: text(asset.registration),
      site: text(asset.site),
      deviceType,
      category: placement?.category ?? "",
      connectionToday: today ? PLATFORM_LABEL[today] : "",
      connection: placement ? PLATFORM_LABEL[placement.platform] : "",
      result: reason ? "undecided" : placement?.platform === today ? "same" : "different",
      reason
    };
  });
  const count = (result: DevicePlatformRow["result"]) => rows.filter((row) => row.result === result).length;
  return {
    showOnly: true,
    total: rows.length,
    same: count("same"),
    different: count("different"),
    undecided: count("undecided"),
    /** Each category with the device types in use under it: the quickest way to spot a wrong match. */
    categories: DEVICE_CATEGORIES.map((category) => {
      const inCategory = rows.filter((row) => row.category === category);
      return {
        category,
        assets: inCategory.length,
        deviceTypes: [...new Set(inCategory.map((row) => row.deviceType))].sort().map((deviceType) => ({
          deviceType,
          assets: inCategory.filter((row) => row.deviceType === deviceType).length
        }))
      };
    }),
    assets: rows
  };
}
