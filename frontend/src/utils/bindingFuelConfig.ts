import { getBindings, getConfigurationGroups, getTenantId, getTraccarRoute } from "./api";
import { resolveAssetFuelConfig } from "./assetFuelBinding";
import {
  computeTripUsedFuelLitres,
  fuelNeedsBindingChart,
  hasFuelChart,
  type DeviceFuelConfig
} from "./traccarFuel";

const LISTS_FRESH_MS = 60_000;

/** null: the asset's binding has no fuel settings. undefined: the bindings did not load. */
type Resolver = (asset: unknown, fallbackSite?: string) => DeviceFuelConfig | null | undefined;

/** A group names a binding but none came back: the request failed, so no one can say "no chart". */
export const bindingListsIncomplete = (groups: Array<{ deviceBinding?: string }>, bindings: unknown[]): boolean =>
  !bindings.length && groups.some((group) => String(group?.deviceBinding ?? "").trim());

let cached: { tenant: string; at: number; value: Promise<Resolver> } | null = null;

/** Finds an asset's fuel settings (input and calibration chart) in the device binding attached to it. */
export function loadFuelConfigResolver(): Promise<Resolver> {
  const tenant = String(getTenantId() ?? "");
  if (cached && cached.tenant === tenant && Date.now() - cached.at < LISTS_FRESH_MS) return cached.value;
  const value = Promise.all([
    getConfigurationGroups<Record<string, string>>(),
    getBindings<Record<string, string>>("devices")
  ]).then(([groups, bindings]): Resolver => {
    if (bindingListsIncomplete(groups, bindings)) {
      if (cached === entry) cached = null;
      return () => undefined;
    }
    return (asset, fallbackSite = "") =>
      asset && typeof asset === "object" ? resolveAssetFuelConfig(asset, groups, bindings, fallbackSite) : null;
  });
  const entry = { tenant, at: Date.now(), value };
  cached = entry;
  value.catch(() => {
    if (cached === entry) cached = null;
  });
  return value;
}

type FuelWindow = { startMs: number; endMs: number; spentFuel?: unknown };

/**
 * Litres used in each window (trip). On Traccar servers the sender voltages of the period go through
 * the binding's chart; without a chart every figure is 0 and no positions are requested.
 */
export async function loadUsedFuelForWindows(params: {
  deviceId: string | number;
  fuelConfig: DeviceFuelConfig | null | undefined;
  windows: FuelWindow[];
}): Promise<number[]> {
  const { deviceId, fuelConfig, windows } = params;
  if (!fuelNeedsBindingChart()) {
    return windows.map((row) => {
      const spent = Number(row.spentFuel ?? 0);
      return Number.isFinite(spent) ? spent : 0;
    });
  }
  const valid = windows.filter((row) => Number.isFinite(row.startMs) && row.endMs > row.startMs);
  if (!hasFuelChart(fuelConfig) || !valid.length) return windows.map(() => 0);
  const routePoints = await getTraccarRoute({
    deviceId,
    from: new Date(Math.min(...valid.map((row) => row.startMs))).toISOString(),
    to: new Date(Math.max(...valid.map((row) => row.endMs))).toISOString(),
    allowPositionsFallback: false
  });
  return windows.map((row) =>
    computeTripUsedFuelLitres({ routePoints, startMs: row.startMs, endMs: row.endMs, fuelConfig })
  );
}
