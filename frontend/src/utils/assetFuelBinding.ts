import { resolveBindingByRef, sitesEquivalent } from "./bindingResolve";
import { listBindingSensors, type AssetSensor } from "./assetSensors";
import { readDeviceFuelConfigFromBinding, type DeviceFuelConfig } from "./traccarFuel";

type AssetLike = {
  site?: string;
  configGroup?: string;
  configurationGroup?: string;
  configBindingOverrideFlag?: unknown;
  deviceBindingOverride?: unknown;
};

type GroupLike = { id?: string; name?: string; site?: string; deviceBinding?: string };
type BindingLike = { id?: string; name?: string; site?: string };

const readGroupName = (asset: AssetLike): string =>
  String(asset?.configGroup ?? asset?.configurationGroup ?? "").trim();

/** Per-asset device binding override set in Configuration groups (same rule as compile). */
const readDeviceBindingOverride = (asset: AssetLike): string => {
  const flag = asset?.configBindingOverrideFlag;
  if (flag !== true && String(flag ?? "").trim() !== "true") return "";
  return String(asset?.deviceBindingOverride ?? "").trim();
};

/**
 * Cache key for an asset's fuel binding: site + config group + any per-asset device override,
 * so two assets share a cached formula only when compile gives them the same device binding.
 */
export function assetFuelBindingKey(asset: AssetLike, fallbackSite = ""): string {
  const site = String(asset?.site ?? fallbackSite ?? "").trim().toLowerCase();
  const group = readGroupName(asset).toLowerCase();
  const override = readDeviceBindingOverride(asset).toLowerCase();
  return override ? `${site}::${group}::${override}` : `${site}::${group}`;
}

/**
 * The device binding compiled to this asset: its override, else its configuration group's binding,
 * resolved within the asset's own site. Never another group's or another site's binding.
 */
export function resolveAssetDeviceBinding<B extends BindingLike>(
  asset: AssetLike,
  groups: GroupLike[],
  deviceBindings: B[],
  fallbackSite = ""
): B | null {
  const site = String(asset?.site ?? fallbackSite ?? "").trim();
  if (!site) return null;
  const override = readDeviceBindingOverride(asset);
  if (override) return resolveBindingByRef(deviceBindings, override, site);
  // Assets store the group id (cfg-…); older rows may hold the group name.
  const groupRef = readGroupName(asset).toLowerCase();
  if (!groupRef) return null;
  const atSite = groups.filter((row) => sitesEquivalent(String(row?.site ?? ""), site));
  const group =
    atSite.find((row) => String(row?.id ?? "").trim().toLowerCase() === groupRef)
    ?? atSite.find((row) => String(row?.name ?? "").trim().toLowerCase() === groupRef);
  if (!group) return null;
  return resolveBindingByRef(deviceBindings, String(group.deviceBinding ?? ""), site);
}

/** All calibrated fuel and temperature sensors of the device binding compiled to this asset. */
export function resolveAssetSensors(
  asset: AssetLike,
  groups: GroupLike[],
  deviceBindings: BindingLike[],
  fallbackSite = ""
): AssetSensor[] {
  const binding = resolveAssetDeviceBinding(asset, groups, deviceBindings, fallbackSite);
  return listBindingSensors(binding as Parameters<typeof listBindingSensors>[0]);
}

/** Fuel formula (input, mV range, tank, chart) of the device binding compiled to this asset. */
export function resolveAssetFuelConfig(
  asset: AssetLike,
  groups: GroupLike[],
  deviceBindings: BindingLike[],
  fallbackSite = ""
): DeviceFuelConfig | null {
  const binding = resolveAssetDeviceBinding(asset, groups, deviceBindings, fallbackSite);
  return readDeviceFuelConfigFromBinding(binding as Parameters<typeof readDeviceFuelConfigFromBinding>[0]);
}
