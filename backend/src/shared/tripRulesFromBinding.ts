import { VIVITEL_TRIP_RULES, type TripRules } from "./traccarTrips";

/**
 * Trip rules come from the asset's device binding (Bindings → Advanced settings):
 *   Arming delay   → ignition must stay off this long before the trip closes
 *   Standing delay → stationary (ignition on) this long ends a driving leg
 *   Ignition wired → when off, movement stands in for ignition
 * Missing or invalid values keep the Vivitel defaults (30 s / 30 s, ignition wired).
 */

type Hms = { hours?: unknown; minutes?: unknown; seconds?: unknown };

export function hmsToMs(value: unknown): number | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Hms;
  const total = (Number(v.hours) || 0) * 3600 + (Number(v.minutes) || 0) * 60 + (Number(v.seconds) || 0);
  return Number.isFinite(total) && total > 0 ? Math.round(total * 1000) : null;
}

export type BindingTripRules = TripRules & { source: "binding" | "default"; bindingName?: string };

export function tripRulesFromAdvancedSettings(
  advanced: Record<string, unknown> | null | undefined,
  bindingName?: string
): BindingTripRules {
  if (!advanced || typeof advanced !== "object") return { ...VIVITEL_TRIP_RULES, source: "default" };
  const arming = hmsToMs(advanced.armingDelay);
  const standing = hmsToMs(advanced.standingDelay);
  return {
    ...VIVITEL_TRIP_RULES,
    ignitionOffMs: arming ?? VIVITEL_TRIP_RULES.ignitionOffMs,
    stationaryMs: standing ?? VIVITEL_TRIP_RULES.stationaryMs,
    useIgnition: advanced.ignitionWired !== false,
    source: "binding",
    ...(bindingName ? { bindingName } : {})
  };
}

/**
 * Device binding for a Traccar device: asset (by traccarDeviceId, else IMEI) → configuration
 * group → device binding (or the asset's override), same path as buildDeviceSettingsPayload.
 */
export function createDeviceTripRulesResolver(deps: {
  listAssets: (tenant: string) => Array<Record<string, any>>;
  listConfigGroups: (tenant: string) => Array<Record<string, any>>;
  listDeviceBindings: (tenant: string) => Array<Record<string, any>>;
  resolveByNameOrId: (rows: Array<Record<string, any>>, ref: string) => Record<string, any> | null | undefined;
  resolveBindingByRef: (rows: Array<Record<string, any>>, ref: string, site: string) => Record<string, any> | null;
  cacheMs?: number;
}) {
  const cache = new Map<string, { at: number; rules: BindingTripRules }>();
  const cacheMs = deps.cacheMs ?? 60_000;

  const resolveUncached = (tenant: string, deviceId: number, imei: string): BindingTripRules => {
    if (!tenant) return tripRulesFromAdvancedSettings(null);
    const assets = deps.listAssets(tenant);
    const asset =
      assets.find((a) => Number(a?.traccarDeviceId) === deviceId) ??
      (imei ? assets.find((a) => String(a?.imei ?? "").trim() === imei) : undefined);
    if (!asset) return tripRulesFromAdvancedSettings(null);
    const group = deps.resolveByNameOrId(deps.listConfigGroups(tenant), String(asset.configGroup ?? "").trim());
    const site = String(group?.site ?? asset.site ?? "").trim();
    const override =
      (asset.configBindingOverrideFlag === true || String(asset.configBindingOverrideFlag ?? "") === "true") &&
      String(asset.deviceBindingOverride ?? "").trim();
    const ref = override || String(group?.deviceBinding ?? "").trim();
    if (!ref) return tripRulesFromAdvancedSettings(null);
    const binding = deps.resolveBindingByRef(deps.listDeviceBindings(tenant), ref, site);
    return tripRulesFromAdvancedSettings(
      (binding?.advancedSettings ?? null) as Record<string, unknown> | null,
      String(binding?.name ?? ref)
    );
  };

  return (tenant: string, deviceId: number, imei = ""): BindingTripRules => {
    const key = `${tenant}|${deviceId}|${imei}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < cacheMs) return hit.rules;
    let rules: BindingTripRules;
    try {
      rules = resolveUncached(tenant, deviceId, imei);
    } catch {
      rules = tripRulesFromAdvancedSettings(null);
    }
    if (cache.size > 2_000) cache.clear();
    cache.set(key, { at: Date.now(), rules });
    return rules;
  };
}
