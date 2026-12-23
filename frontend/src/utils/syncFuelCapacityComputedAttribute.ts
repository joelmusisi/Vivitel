import {
  createTraccarComputedAttribute,
  deleteTraccarComputedAttribute,
  getTraccarComputedAttributes,
  updateTraccarComputedAttribute,
  type TraccarComputedAttribute,
  type TraccarComputedAttributeWritePayload
} from "./api";
import { readViviLibraryIdFromComputedItem } from "./traccarComputedAttributeApi";
import { buildFuelLevelJexlExpression } from "./traccarAttributeMapper";
import {
  buildFuelComputeConfigFromDeviceLine,
  resolveFuelAnalogLineFromDeviceBinding,
  type DeviceBindingLike
} from "./fuelComputeFromDevice";
import { isGpsIotServer } from "./regionServers";
import { isDatabaseTenant, readActiveTenantId } from "./tenantContext";

const FUEL_CAPACITY_ATTRIBUTE = "fuelLevel";
const FUEL_CAPACITY_DESCRIPTION = "Fuel capacity";
const DEVICE_FUEL_SOURCE = "device-binding-fuel";

function positiveId(value: unknown): number | null {
  const n = Number(value ?? 0);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function deviceFuelLibraryId(bindingId: string): string {
  return `device-fuel:${String(bindingId ?? "").trim()}`;
}

function readDeviceBindingIdFromComputed(
  item: { attributes?: Record<string, unknown> } | null | undefined
): string {
  const attrs = item?.attributes;
  if (!attrs || typeof attrs !== "object") return "";
  return String((attrs as Record<string, unknown>).viviDeviceBindingId ?? "").trim();
}

/**
 * Traccar drops the [vivi:…] description marker and the attributes map, so the binding id is
 * kept in the visible description too; that is what finds the attribute again on the next save.
 */
export function deviceFuelAttributeDescription(bindingId: string, bindingName: string): string {
  const id = String(bindingId ?? "").trim();
  const name = String(bindingName ?? "").trim();
  if (!id) return name ? `${FUEL_CAPACITY_DESCRIPTION} (${name})` : FUEL_CAPACITY_DESCRIPTION;
  return name ? `${FUEL_CAPACITY_DESCRIPTION} (${name} | ${id})` : `${FUEL_CAPACITY_DESCRIPTION} (${id})`;
}

/** Description of a computed attribute, without any [vivi:…] marker. */
function plainDescription(item: { description?: string } | null | undefined): string {
  return String(item?.description ?? "")
    .replace(/\[vivi:[^\]]*\]/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** A per-binding tank formula written by this module (any binding, any version). */
export function isDeviceBindingFuelAttribute(item: {
  attribute?: string;
  description?: string;
  attributes?: Record<string, unknown>;
}): boolean {
  if (String(item?.attribute ?? "").trim() !== FUEL_CAPACITY_ATTRIBUTE) return false;
  if (readDeviceBindingIdFromComputed(item)) return true;
  if (readViviLibraryIdFromComputedItem(item).startsWith("device-fuel:")) return true;
  return plainDescription(item).startsWith(`${FUEL_CAPACITY_DESCRIPTION} (`);
}

export function findExistingFuelCapacityAttribute(
  items: TraccarComputedAttribute[],
  bindingId: string,
  bindingName: string
): TraccarComputedAttribute | null {
  const libraryId = deviceFuelLibraryId(bindingId);
  const byLibrary =
    items.find((item) => readViviLibraryIdFromComputedItem(item) === libraryId) ?? null;
  if (byLibrary) return byLibrary;

  const byBinding = items.find((item) => {
    if (readDeviceBindingIdFromComputed(item) !== bindingId) return false;
    const kind = String(item.attributes?.viviComputeKind ?? "").trim().toLowerCase();
    const source = String(item.attributes?.viviSource ?? "").trim().toLowerCase();
    return kind === "fuel-level" || source === DEVICE_FUEL_SOURCE;
  });
  if (byBinding) return byBinding;

  // The description carries the binding id (the name part may have been renamed since). Never adopt
  // a shared or legacy fuelLevel attribute (site library row, another binding, an old trial):
  // every device linked to it would get this binding's formula.
  const id = String(bindingId ?? "").trim();
  if (!id) return null;
  const exact = deviceFuelAttributeDescription(id, bindingName);
  const withoutName = deviceFuelAttributeDescription(id, "");
  return (
    items.find((item) => {
      if (String(item.attribute ?? "").trim() !== FUEL_CAPACITY_ATTRIBUTE) return false;
      const description = plainDescription(item);
      return description === exact || description === withoutName || description.endsWith(` | ${id})`);
    }) ?? null
  );
}

const FUEL_OUTPUT_KEYS = new Set(["fuel", "fuellevel", "fuel_level"]);

type ComputedLike = { id?: number | string; attribute?: string; description?: string; attributes?: Record<string, unknown> };

/**
 * Whether a computed attribute must not run on a device compiled with this binding's fuel formula.
 * With a binding formula: every other tank-fuel output (another binding's formula, the site
 * library "Fuel level" row whose formula follows whichever group compiled last, old trials).
 * Without one: only other bindings' formulas; hand-made fuel formulas are left alone.
 */
function isForeignFuelAttribute(item: ComputedLike, fuelId: number | null): boolean {
  const id = positiveId(item?.id);
  if (!id || id === fuelId) return false;
  if (fuelId) return FUEL_OUTPUT_KEYS.has(String(item?.attribute ?? "").trim().toLowerCase());
  return isDeviceBindingFuelAttribute(item);
}

/**
 * Formulas linked to a device that also write tank fuel but are not the device binding's own.
 * Only these get unlinked from the device on compile; the formulas themselves are never deleted.
 */
export function selectStaleFuelAttributeIds(
  linkedAttributes: ComputedLike[],
  fuelAttributeId: number | null | undefined
): number[] {
  const fuelId = positiveId(fuelAttributeId);
  return linkedAttributes
    .filter((item) => isForeignFuelAttribute(item, fuelId))
    .map((item) => Math.trunc(Number(item.id)));
}

/** Drop other fuel formulas from the ids a compile links, so a device gets only its binding's. */
export function excludeForeignFuelAttributeIds(
  attributeIds: number[],
  catalog: ComputedLike[],
  fuelAttributeId: number | null | undefined
): number[] {
  const fuelId = positiveId(fuelAttributeId);
  const byId = new Map<number, ComputedLike>();
  for (const item of catalog) {
    const id = positiveId(item?.id);
    if (id) byId.set(Math.trunc(id), item);
  }
  return attributeIds.filter((id) => {
    const item = byId.get(Math.trunc(id));
    return !item || !isForeignFuelAttribute(item, fuelId);
  });
}

export function buildFuelCapacityComputedAttributePayload(
  binding: DeviceBindingLike,
  tenantId: string
): TraccarComputedAttributeWritePayload | null {
  const bindingId = String(binding.id ?? "").trim();
  if (!bindingId) return null;

  const line = resolveFuelAnalogLineFromDeviceBinding(binding);
  const config = buildFuelComputeConfigFromDeviceLine(line);
  if (!config) return null;

  const expression = buildFuelLevelJexlExpression(config);
  if (!expression || expression === "null") return null;

  const bindingName = String(binding.name ?? "").trim();
  const description = deviceFuelAttributeDescription(bindingId, bindingName);
  const libraryId = deviceFuelLibraryId(bindingId);

  return {
    description,
    attribute: FUEL_CAPACITY_ATTRIBUTE,
    expression,
    type: "number",
    priority: 1,
    attributes: {
      viviLibraryId: libraryId,
      viviSource: DEVICE_FUEL_SOURCE,
      viviDeviceBindingId: bindingId,
      viviTenantId: tenantId,
      viviComputeKind: "fuel-level",
      viviComputedExpression: expression,
      viviConfig: JSON.stringify({
        description: FUEL_CAPACITY_DESCRIPTION,
        fuelCompute: config,
        deviceBindingId: bindingId,
        deviceBindingName: bindingName
      })
    }
  };
}

export type SyncFuelCapacityResult = {
  ok: boolean;
  skipped?: boolean;
  created?: boolean;
  id?: number | null;
  error?: string;
};

/** Deletes the tank formula this binding created on the tracking server, if there is one. */
export async function removeFuelFormula(binding: DeviceBindingLike): Promise<{ ok: boolean; error?: string }> {
  const bindingId = String(binding.id ?? "").trim();
  if (!bindingId) return { ok: true };
  try {
    // Strict: a remembered list misses a formula that was created moments ago.
    const find = async () =>
      positiveId(
        findExistingFuelCapacityAttribute(
          await getTraccarComputedAttributes({ strict: true }),
          bindingId,
          String(binding.name ?? "")
        )?.id
      );
    const id = await find();
    if (!id) return { ok: true };
    const result = await deleteTraccarComputedAttribute(id);
    if (result.ok || !(await find())) return { ok: true };
    return { ok: false, error: result.error || "not removed" };
  } catch (err: unknown) {
    return { ok: false, error: String((err as { message?: string })?.message ?? err) };
  }
}

/**
 * When a device binding Fuel line is configured and saved, create/update the
 * "Fuel capacity" computed attribute (attribute key: fuelLevel), one per binding.
 */
export async function syncFuelCapacityComputedAttributeFromDeviceBinding(
  binding: DeviceBindingLike
): Promise<SyncFuelCapacityResult> {
  // UK GPS IoT: fuel calibration lives on the site device binding only — no Traccar attributes.
  if (isGpsIotServer()) {
    return { ok: true, skipped: true };
  }

  const tenantId = readActiveTenantId();
  if (!tenantId || !isDatabaseTenant(tenantId)) {
    return { ok: true, skipped: true };
  }

  const payload = buildFuelCapacityComputedAttributePayload(binding, tenantId);
  if (!payload) {
    // The fuel sensor was switched off or is no longer calibrated: its old formula must not keep running.
    const removed = await removeFuelFormula(binding);
    return { ok: removed.ok, skipped: true, ...(removed.error ? { error: removed.error } : {}) };
  }

  try {
    // Strict: with a remembered list, saving twice in a row created the formula twice.
    const items = await getTraccarComputedAttributes({ strict: true });
    const bindingId = String(binding.id ?? "").trim();
    const existing = findExistingFuelCapacityAttribute(items, bindingId, String(binding.name ?? ""));
    const existingId = positiveId(existing?.id);

    if (existingId) {
      const result = await updateTraccarComputedAttribute(existingId, { ...payload, id: existingId });
      return {
        ok: result.ok,
        created: false,
        id: result.ok ? positiveId(result.body?.id) ?? existingId : existingId,
        ...(result.ok ? {} : { error: result.error })
      };
    }

    const created = await createTraccarComputedAttribute(payload);
    return {
      ok: created.ok,
      created: created.ok,
      id: created.ok ? positiveId(created.body?.id) : null,
      ...(created.ok ? {} : { error: created.error })
    };
  } catch (err: unknown) {
    return { ok: false, error: String((err as { message?: string })?.message ?? err) };
  }
}
