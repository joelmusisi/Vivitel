import { siteScopesMatch } from "../scopeIsolation";
import { isCmsv6StandaloneAssetRecord, normalizeCmsv6DeviceId, paired808DeviceId } from "./standalone";

/**
 * Site isolation for CMSV6 (off the ZA server).
 *
 * One CMSV6 login can see every company and device under it, so a site's own scope is
 * the standalone assets of that tenant + site, and the 808 cameras beside its trackers. Every list is filtered to it and every
 * request that names a device or plate outside it is refused with 403.
 */

const text = (value: unknown) => String(value ?? "").trim();

export type Cmsv6DeviceScope = {
  /** Normalized device ids (leading zeros dropped). */
  deviceIds: Set<string>;
  /** Lower-case plates / registrations of the same assets. */
  plates: Set<string>;
};

export function buildCmsv6DeviceScope(assets: Array<Record<string, unknown>>, site: string): Cmsv6DeviceScope {
  const scope: Cmsv6DeviceScope = { deviceIds: new Set(), plates: new Set() };
  if (!text(site)) return scope;
  for (const asset of Array.isArray(assets) ? assets : []) {
    const standalone = Boolean(asset) && isCmsv6StandaloneAssetRecord(asset);
    const beside = standalone ? "" : paired808DeviceId(asset);
    if (!standalone && !beside) continue;
    if (!siteScopesMatch(text(asset.site), site)) continue;
    // A tracker's own IMEI is not an 808 device.
    for (const raw of standalone ? [asset.cameraSerial, asset.devIdno, asset.imei] : [beside]) {
      const id = normalizeCmsv6DeviceId(raw);
      if (id) scope.deviceIds.add(id);
    }
    for (const raw of [asset.registration, asset.assetDescription, asset.fleetNumber]) {
      const plate = text(raw).toLowerCase();
      if (plate) scope.plates.add(plate);
    }
  }
  return scope;
}

export function cmsv6ScopeHasDevice(scope: Cmsv6DeviceScope, raw: unknown): boolean {
  const id = normalizeCmsv6DeviceId(raw);
  return Boolean(id) && scope.deviceIds.has(id);
}

function cmsv6ScopeHasPlate(scope: Cmsv6DeviceScope, raw: unknown): boolean {
  const plate = text(raw).toLowerCase();
  if (!plate) return false;
  // MR700 vehicles on CMSV6 often use the 12-digit device number as the plate.
  return scope.plates.has(plate) || cmsv6ScopeHasDevice(scope, plate);
}

/** A platform vehicle row belongs to the scope when its device id does. */
export function cmsv6VehicleInScope(scope: Cmsv6DeviceScope, vehicle: { devIdno?: unknown; deviceId?: unknown }): boolean {
  return cmsv6ScopeHasDevice(scope, vehicle.devIdno) || cmsv6ScopeHasDevice(scope, vehicle.deviceId);
}

const DEVICE_KEYS = ["devIdno", "DevIDNO", "did", "deviceId", "imei", "cameraSerial", "devIdnos"];
const PLATE_KEYS = ["vehiIdno", "PlateNum", "registration", "vehiIdnos"];

const splitList = (value: unknown) =>
  text(value)
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

function collect(source: Record<string, unknown>, keys: string[]) {
  return keys.flatMap((key) => splitList(source[key]));
}

/** Paths that name no device. /cmsv6/vehicles is allowed and filtered afterwards. */
export const CMSV6_UNSCOPED_PATHS = new Set(["/cmsv6/catalog", "/cmsv6/config", "/cmsv6/test", "/cmsv6/sso", "/cmsv6/vehicles"]);

export type Cmsv6ScopeCheck =
  | { ok: true; payload: Record<string, unknown> }
  | { ok: false; status: 403; error: string };

/**
 * Check one request against the site's scope. Devices must all be in scope; a plate that
 * is not in scope is dropped when in-scope devices are given (the device decides),
 * otherwise refused. Requests that name nothing are refused, except the unscoped paths.
 */
export function checkCmsv6RequestScope(
  path: string,
  payload: Record<string, unknown>,
  scope: Cmsv6DeviceScope
): Cmsv6ScopeCheck {
  if (CMSV6_UNSCOPED_PATHS.has(path)) return { ok: true, payload };
  const nested = payload.params && typeof payload.params === "object" ? (payload.params as Record<string, unknown>) : null;
  const devices = [...collect(payload, DEVICE_KEYS), ...(nested ? collect(nested, DEVICE_KEYS) : [])];
  const plates = [...collect(payload, PLATE_KEYS), ...(nested ? collect(nested, PLATE_KEYS) : [])];
  const denied = { ok: false as const, status: 403 as const, error: "This device is not a standalone camera of the selected site." };

  if (!devices.length && !plates.length) {
    return { ok: false, status: 403, error: "A device of the selected site is required." };
  }
  if (devices.some((id) => !cmsv6ScopeHasDevice(scope, id))) return denied;
  if (plates.every((plate) => cmsv6ScopeHasPlate(scope, plate))) return { ok: true, payload };
  if (!devices.length) return denied;

  const strip = (source: Record<string, unknown>) => {
    const next = { ...source };
    for (const key of PLATE_KEYS) delete next[key];
    return next;
  };
  const next = strip(payload);
  if (nested) next.params = strip(nested);
  return { ok: true, payload: next };
}

export type Cmsv6DeviceLink = "this-site" | "other-site";

/**
 * Where each device id is already on an asset (as IMEI, camera serial or device id, whether
 * set up as standalone yet or not). The import links "this-site" ones to the existing asset,
 * creates "free" ones, and leaves "other-site" ones alone. Other sites are never named.
 */
export function cmsv6DeviceLinks(
  rows: Array<{ tenantId: string; asset: Record<string, unknown> }>,
  tenantId: string,
  site: string
): Map<string, Cmsv6DeviceLink> {
  const links = new Map<string, Cmsv6DeviceLink>();
  for (const row of rows) {
    if (!row?.asset) continue;
    const here = text(row.tenantId) === text(tenantId) && siteScopesMatch(text(row.asset.site), site);
    for (const raw of [row.asset.cameraSerial, row.asset.devIdno, row.asset.imei]) {
      const id = normalizeCmsv6DeviceId(raw);
      if (!id) continue;
      if (here) links.set(id, "this-site");
      else if (!links.has(id)) links.set(id, "other-site");
    }
  }
  return links;
}
