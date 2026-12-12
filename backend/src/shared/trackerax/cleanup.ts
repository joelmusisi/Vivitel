import { groupForAsset } from "../devicePlatformReport";
import type { TrackeraxDevice } from "./devices";
import { pairedCamera } from "./pairedCamera";
import { STREAMAX_PLATFORM } from "./positions";

/**
 * Which devices on the Streamax platform Vivi keeps. A device stays only when it was commissioned
 * from Vivi (an asset links to it by id and identifier) and that asset is in a configuration group.
 * Everything else is listed for removal: added by hand on the platform, or commissioned for an asset
 * that has no configuration group. Nothing is deleted here; the route deletes only after a confirm.
 */

type Row = Record<string, unknown>;

const text = (value: unknown) => String(value ?? "").trim();

export type StreamaxCleanupTenant = { tenantId: string; assets: Row[]; groups: Row[] };

export type StreamaxCleanupRow = {
  platformDeviceId: string;
  platformImei: string;
  name: string;
  /** The Vivi asset linked to the device, when there is one. */
  tenantId?: string;
  assetId?: string;
  reason?: string;
};

export type StreamaxCleanupPlan = { keep: StreamaxCleanupRow[]; remove: StreamaxCleanupRow[] };

export const NOT_COMMISSIONED = "Not commissioned from Vivi.";
export const NO_CONFIGURATION_GROUP = "Its asset has no configuration group.";

/** The camera beside a tracker is linked by its serial number. */
const pairsWith = (asset: Row, device: TrackeraxDevice) =>
  pairedCamera(asset)?.platformDeviceId === device.platformDeviceId && text(asset.cameraSerial).toLowerCase() === device.platformImei.toLowerCase();

const linksTo = (asset: Row, device: TrackeraxDevice) =>
  asset.devicePlatform === STREAMAX_PLATFORM &&
  text(asset.platformDeviceId) === device.platformDeviceId &&
  text(asset.imei) !== "" &&
  text(asset.platformImei).toLowerCase() === text(asset.imei).toLowerCase() &&
  text(asset.imei).toLowerCase() === device.platformImei.toLowerCase();

export function planStreamaxCleanup(input: { devices: TrackeraxDevice[]; tenants: StreamaxCleanupTenant[] }): StreamaxCleanupPlan {
  const plan: StreamaxCleanupPlan = { keep: [], remove: [] };
  for (const device of input.devices) {
    const base = { platformDeviceId: device.platformDeviceId, platformImei: device.platformImei, name: device.name };
    let linked: { tenantId: string; asset: Row; grouped: boolean } | null = null;
    for (const tenant of input.tenants) {
      for (const asset of tenant.assets) {
        if (!linksTo(asset, device) && !pairsWith(asset, device)) continue;
        const grouped = groupForAsset(tenant.groups, asset) !== null;
        // A grouped link wins over an ungrouped one for the same device.
        if (!linked || (grouped && !linked.grouped)) linked = { tenantId: tenant.tenantId, asset, grouped };
      }
    }
    if (!linked) {
      plan.remove.push({ ...base, reason: NOT_COMMISSIONED });
      continue;
    }
    const row = { ...base, tenantId: linked.tenantId, assetId: text(linked.asset.id) };
    if (linked.grouped) plan.keep.push(row);
    else plan.remove.push({ ...row, reason: NO_CONFIGURATION_GROUP });
  }
  return plan;
}

/** Only ids that were asked for AND are still in the plan's remove list are deleted. */
export function confirmedRemovals(plan: StreamaxCleanupPlan, requested: unknown): StreamaxCleanupRow[] {
  const wanted = new Set((Array.isArray(requested) ? requested : []).map(text).filter(Boolean));
  return plan.remove.filter((row) => wanted.has(row.platformDeviceId));
}
