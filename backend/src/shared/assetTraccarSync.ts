/**
 * Keep the VIVI (Traccar) device in step with an asset saved or deleted in operational storage.
 *
 * Without this an edited IMEI or a deleted asset leaves its old Traccar device behind: the
 * Assets page then lists that device again as a second row, and its IMEI stays "in use".
 */

import { deleteTraccarDeviceByImei, type TraccarFetchFn } from "./deviceDecommission";
import { isCmsv6StandaloneAssetRecord } from "./cmsv6/standalone";
import { isRegionId, regionUsesTraccar } from "./regionServers";
import {
  buildTraccarDeviceHierarchyFields,
  clearMisplacedTraccarModel,
  looksLikeMisplacedDatabaseLabel,
  resolveViviHierarchyFromAsset
} from "./traccarViviNaming";

export const ASSET_DEVICE_SYNC_JOB = "asset-device-sync";
export const ASSET_DEVICE_DELETE_JOB = "asset-device-delete";

export type AssetDeviceSyncPayload = {
  asset: Record<string, unknown>;
  /** IMEI the asset had before this save, when it changed. */
  previousImei?: string;
  /** Site the asset had before this save, when it changed. */
  previousSite?: string;
};

export type AssetDeviceSyncResult = {
  synced: boolean;
  skipped?: boolean;
  traccarDeviceId?: number;
  /** What happened to the device registered under the previous IMEI. */
  previousDevice?: "renamed" | "removed" | "kept";
  error?: string;
};

const text = (value: unknown) => String(value ?? "").trim();

/** False for tenants of regions that do not use Traccar (same rule as regionStorage, VPS-safe). */
export const tenantUsesTraccar = (tenantId: string) => {
  const match = text(tenantId).match(/^region:([a-z0-9]+):/i);
  if (!match) return Boolean(text(tenantId));
  const region = text(match[1]).toLowerCase();
  return isRegionId(region) ? regionUsesTraccar(region) : false;
};

const errorOf = (resp: { status: number; body: unknown }, prefix: string) =>
  `${prefix}: ${text((resp.body as any)?.message ?? (resp.body as any)?.error) || `HTTP ${resp.status}`}`;

const jsonInit = (method: string, body: unknown) => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body)
});

async function findDeviceByImei(
  traccarFetch: TraccarFetchFn,
  imei: string
): Promise<{ device: Record<string, unknown> | null; error?: string }> {
  const byUnique = await traccarFetch(`/api/devices?uniqueId=${encodeURIComponent(imei)}`);
  if (byUnique.ok && Array.isArray(byUnique.body)) {
    const match = (byUnique.body as Record<string, unknown>[]).find((row) => text(row?.uniqueId) === imei);
    return { device: match ?? null };
  }
  // Traccar answers 400/404 for an unknown uniqueId on some versions: confirm with the full list.
  const all = await traccarFetch("/api/devices?all=true");
  if (!all.ok) return { device: null, error: errorOf(all, "Unable to list VIVI devices") };
  const list = Array.isArray(all.body) ? (all.body as Record<string, unknown>[]) : [];
  return { device: list.find((row) => text(row?.uniqueId) === imei) ?? null };
}

async function findOrCreateGroupId(traccarFetch: TraccarFetchFn, siteName: string): Promise<number | undefined> {
  const name = text(siteName);
  if (!name) return undefined;
  const pick = (body: unknown) => {
    if (!Array.isArray(body)) return undefined;
    const row = (body as any[]).find((group) => text(group?.name).toLowerCase() === name.toLowerCase());
    const id = Math.trunc(Number(row?.id ?? 0));
    return id > 0 ? id : undefined;
  };
  const listed = await traccarFetch("/api/groups?all=true");
  const existing = listed.ok ? pick(listed.body) : undefined;
  if (existing) return existing;
  const created = await traccarFetch("/api/groups", jsonInit("POST", { name, attributes: {} }));
  const createdId = Math.trunc(Number((created.body as any)?.id ?? 0));
  if (created.ok && createdId > 0) return createdId;
  const retry = await traccarFetch("/api/groups?all=true");
  return retry.ok ? pick(retry.body) : undefined;
}

/**
 * Create or update the Traccar device for an asset. When the asset's IMEI changed, the device
 * registered under the old IMEI is renamed to the new one (history stays with the vehicle), or
 * removed when the new IMEI already has a device or the asset no longer has one.
 */
export async function syncAssetDeviceToTraccar(
  traccarFetch: TraccarFetchFn,
  payload: AssetDeviceSyncPayload,
  options?: {
    /** True when another asset still uses this IMEI, so its device must be left alone. */
    isImeiUsedByAnotherAsset?: (imei: string) => boolean;
  }
): Promise<AssetDeviceSyncResult> {
  const asset = payload.asset ?? {};
  // Standalone CMSV6 cameras never get a Traccar device.
  if (isCmsv6StandaloneAssetRecord(asset)) return { synced: false, skipped: true };

  const imei = text(asset.imei);
  const previousImei = text(payload.previousImei);
  const imeiChanged = Boolean(previousImei && previousImei !== imei);
  const previousFree = imeiChanged && !options?.isImeiUsedByAnotherAsset?.(previousImei);

  try {
    let previousDevice: AssetDeviceSyncResult["previousDevice"];
    let current: Record<string, unknown> | null = null;

    if (imei) {
      const found = await findDeviceByImei(traccarFetch, imei);
      if (found.error) return { synced: false, error: found.error };
      current = found.device;
    }

    if (imeiChanged) {
      if (!previousFree) {
        previousDevice = "kept";
      } else if (imei && !current) {
        // Same vehicle, new tracker: move the existing device to the new IMEI.
        const old = await findDeviceByImei(traccarFetch, previousImei);
        if (old.error) return { synced: false, error: old.error };
        if (old.device) {
          current = old.device;
          previousDevice = "renamed";
        }
      } else {
        const removed = await deleteTraccarDeviceByImei(traccarFetch, previousImei);
        if (!removed.removed && !removed.skipped) {
          return { synced: false, error: removed.error || "Unable to remove the previous VIVI device." };
        }
        previousDevice = "removed";
      }
    }

    if (!imei) return { synced: true, ...(previousDevice ? { previousDevice } : {}) };

    const hierarchy = resolveViviHierarchyFromAsset(asset as any);
    if (looksLikeMisplacedDatabaseLabel(hierarchy.database)) hierarchy.database = "";
    const hierarchyFields = buildTraccarDeviceHierarchyFields(hierarchy);
    const name = text(asset.registration) || text(asset.assetDescription) || imei;

    // An existing device keeps its group unless the asset moved to another site.
    const site = text(hierarchy.site);
    const siteChanged = Boolean(text(payload.previousSite) && text(payload.previousSite) !== site);
    const needsGroup = Boolean(site) && (!current || siteChanged || !(Number((current as any).groupId ?? 0) > 0));
    const groupId = needsGroup ? await findOrCreateGroupId(traccarFetch, site) : undefined;

    if (current) {
      const traccarId = Math.trunc(Number((current as any).id ?? 0));
      if (!(traccarId > 0)) return { synced: false, error: "Invalid VIVI device id." };
      const updated = await traccarFetch(
        `/api/devices/${traccarId}`,
        jsonInit("PUT", {
          ...current,
          name,
          uniqueId: imei,
          ...hierarchyFields,
          ...clearMisplacedTraccarModel(hierarchyFields, (current as any).model, [asset.mobileDevice, asset.model]),
          ...(groupId ? { groupId } : {}),
          attributes:
            (current as any).attributes && typeof (current as any).attributes === "object"
              ? (current as any).attributes
              : {}
        })
      );
      if (!updated.ok) return { synced: false, error: errorOf(updated, "Unable to update the VIVI device") };
      return { synced: true, traccarDeviceId: traccarId, ...(previousDevice ? { previousDevice } : {}) };
    }

    const created = await traccarFetch(
      "/api/devices",
      jsonInit("POST", { name, uniqueId: imei, ...hierarchyFields, ...(groupId ? { groupId } : {}), attributes: {} })
    );
    const createdId = Math.trunc(Number((created.body as any)?.id ?? 0));
    if (!created.ok || !(createdId > 0)) {
      return { synced: false, error: errorOf(created, "Unable to create the VIVI device") };
    }
    return { synced: true, traccarDeviceId: createdId, ...(previousDevice ? { previousDevice } : {}) };
  } catch (err: any) {
    return { synced: false, error: text(err?.message ?? err) || "VIVI device sync failed." };
  }
}

/** Remove the Traccar devices of deleted assets. IMEIs another asset still uses are left alone. */
export async function removeAssetDevicesFromTraccar(
  traccarFetch: TraccarFetchFn,
  imeis: string[],
  options?: { isImeiUsedByAnotherAsset?: (imei: string) => boolean }
): Promise<{ removed: string[]; failed: Array<{ imei: string; error: string }> }> {
  const removed: string[] = [];
  const failed: Array<{ imei: string; error: string }> = [];
  for (const imei of [...new Set(imeis.map(text).filter(Boolean))]) {
    if (options?.isImeiUsedByAnotherAsset?.(imei)) continue;
    try {
      const result = await deleteTraccarDeviceByImei(traccarFetch, imei);
      if (result.removed) removed.push(imei);
      else if (!result.skipped) failed.push({ imei, error: result.error || "VIVI device delete failed." });
    } catch (err: any) {
      failed.push({ imei, error: text(err?.message ?? err) || "VIVI device delete failed." });
    }
  }
  return { removed, failed };
}
