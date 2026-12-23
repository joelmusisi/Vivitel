import { createTraccarComputedAttribute, deleteTraccarComputedAttribute, getTraccarComputedAttributes, updateTraccarComputedAttribute } from "./api";
import { BLUETOOTH_SENSORS, bluetoothInputJexl, bluetoothSensorType } from "../data/bluetoothSensors";
import { buildFuelCalibrationJexlExpression, hasUsableFuelCalibration } from "./fuelCalibration";
import { isTemperatureSensorLine, type DeviceBindingLike, type DeviceBindingLineLike } from "./fuelComputeFromDevice";
import { isGpsIotServer } from "./regionServers";
import { isDatabaseTenant, readActiveTenantId } from "./tenantContext";

/**
 * A calibrated Bluetooth temperature or humidity sensor of a device binding. The tracking server works the value out
 * with one formula per binding. Fuel sensors go through the tank formula instead, like a wired one.
 */
const DESCRIPTION = "Bluetooth sensor (";
const text = (value: unknown) => String(value ?? "").trim();
const positiveId = (value: unknown) => (Number(value) > 0 ? Math.trunc(Number(value)) : null);

export const bluetoothLineOf = (binding: DeviceBindingLike | null | undefined): DeviceBindingLineLike | null =>
  (binding?.lines ?? []).find((line) => text(line.id).toLowerCase() === "bt" && line.connected === true) ?? null;

/** Minimum and maximum of both the sensor and the value, or a chart of two points. */
export function bluetoothLineIsCalibrated(line: DeviceBindingLineLike): boolean {
  if (hasUsableFuelCalibration(line.fuelCalibration, { signed: isTemperatureSensorLine(line) })) return true;
  const range = [line.analogMvMin, line.analogMvMax, line.tankCapacityMin, line.tankCapacityMax].map((value) => (text(value) ? Number(value) : NaN));
  return range.every(Number.isFinite) && range[1] !== range[0];
}

/** What is still to fill in on a Bluetooth line that is switched on ("" when nothing). */
export function bluetoothLineProblem(line: DeviceBindingLineLike): string {
  const type = bluetoothSensorType(line.bluetoothSensorType);
  if (!type) return "Bluetooth is on: choose the sensor type (fuel, temperature or humidity).";
  if (!bluetoothInputJexl(line.analogInput)) return "Bluetooth is on: choose the sensor input.";
  if (!bluetoothLineIsCalibrated(line)) return "Bluetooth is on: add the calibration (the minimum and maximum, or at least two chart points).";
  return "";
}

export function bluetoothSensorFormula(line: DeviceBindingLineLike | null): { attribute: string; expression: string } | null {
  const type = bluetoothSensorType(line?.bluetoothSensorType);
  const input = bluetoothInputJexl(line?.analogInput);
  if (!line || !type || type === "fuel" || !input || !bluetoothLineIsCalibrated(line)) return null;
  const signed = type === "temperature";
  if (hasUsableFuelCalibration(line.fuelCalibration, { signed })) {
    return { attribute: type, expression: buildFuelCalibrationJexlExpression(input, line.fuelCalibration, { signed }) };
  }
  const [fromRaw, toRaw, from, to] = [line.analogMvMin, line.analogMvMax, line.tankCapacityMin, line.tankCapacityMax].map(Number);
  return { attribute: type, expression: `(${input} != null ? (${from} + ((${input} - (${fromRaw})) * ${to - from}) / ${toRaw - fromRaw}) : null)` };
}

type AttributeLike = { id?: number | string; description?: string };
const belongsTo = (item: AttributeLike, bindingId: string) => {
  // The server's copy may carry a [vivi:…] marker behind the description.
  const description = text(text(item.description).replace(/\[vivi:[^\]]*\]/g, ""));
  return description.startsWith(DESCRIPTION) && (description.endsWith(` | ${bindingId})`) || description === `${DESCRIPTION}${bindingId})`);
};

/** Formulas of other bindings, or of a sensor this binding no longer has: they are unlinked from the device. */
export const staleBluetoothAttributeIds = (linked: AttributeLike[], ownId: number | null | undefined): number[] =>
  linked.filter((item) => text(item.description).startsWith(DESCRIPTION)).flatMap((item) => {
    const id = positiveId(item.id);
    return id && id !== positiveId(ownId) ? [id] : [];
  });

/** Deletes the sensor formula this binding created on the tracking server, if there is one. */
export async function removeBluetoothFormula(binding: DeviceBindingLike): Promise<{ ok: boolean; error?: string }> {
  const bindingId = text(binding.id);
  if (!bindingId) return { ok: true };
  try {
    // Strict: a remembered list misses a formula that was created moments ago.
    const find = async () =>
      positiveId((await getTraccarComputedAttributes({ strict: true })).find((item) => belongsTo(item, bindingId))?.id);
    const id = await find();
    if (!id) return { ok: true };
    const result = await deleteTraccarComputedAttribute(id);
    if (result.ok || !(await find())) return { ok: true };
    return { ok: false, error: result.error || "not removed" };
  } catch (error) {
    return { ok: false, error: String((error as { message?: string })?.message ?? error) };
  }
}

/** Creates or updates the binding's formula. `id` is null when the binding has no such sensor. */
export async function syncBluetoothSensorAttribute(binding: DeviceBindingLike): Promise<{ ok: boolean; id: number | null; error?: string }> {
  const formula = bluetoothSensorFormula(bluetoothLineOf(binding));
  const tenantId = readActiveTenantId();
  const bindingId = text(binding.id);
  if (!bindingId || isGpsIotServer() || !tenantId || !isDatabaseTenant(tenantId)) return { ok: true, id: null };
  if (!formula) return { ...(await removeBluetoothFormula(binding)), id: null };
  const name = text(binding.name);
  const payload = {
    description: `${DESCRIPTION}${name ? `${name} | ` : ""}${bindingId})`,
    attribute: formula.attribute,
    expression: formula.expression,
    type: "number" as const,
    priority: 1,
    attributes: {
      viviLibraryId: `device-bluetooth:${bindingId}`,
      viviSource: "device-binding-bluetooth",
      viviDeviceBindingId: bindingId,
      viviTenantId: tenantId,
      viviComputeKind: `bluetooth-${formula.attribute}`,
      viviComputedExpression: formula.expression,
      viviConfig: JSON.stringify({ description: BLUETOOTH_SENSORS[formula.attribute as "temperature"].label, deviceBindingId: bindingId, deviceBindingName: name })
    }
  };
  try {
    const existing = positiveId((await getTraccarComputedAttributes({ strict: true })).find((item) => belongsTo(item, bindingId))?.id);
    const result = existing ? await updateTraccarComputedAttribute(existing, { ...payload, id: existing }) : await createTraccarComputedAttribute(payload);
    const id = positiveId(result.body?.id) ?? existing;
    return result.ok ? { ok: true, id } : { ok: false, id: existing, error: result.error };
  } catch (error) {
    return { ok: false, id: null, error: String((error as { message?: string })?.message ?? error) };
  }
}
