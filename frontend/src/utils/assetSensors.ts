import { bluetoothLineIsCalibrated } from "./bluetoothSensorAttribute";
import { hasUsableFuelCalibration, interpolateFuelLitersFromCalibration } from "./fuelCalibration";
import {
  isFuelSensorLine,
  isLineConnected,
  isTemperatureSensorLine,
  resolveAnalogInputFromDeviceLine,
  resolveFuelAnalogLineFromDeviceBinding,
  type DeviceBindingLike,
  type DeviceBindingLineLike
} from "./fuelComputeFromDevice";
import {
  computeFuelLitersFromAnalog,
  hasFuelChart,
  parseRoutePointTimestampMs,
  readDeviceFuelConfigFromLine,
  readFuelInputMillivolts,
  type DeviceFuelConfig
} from "./traccarFuel";
import type { TraccarRoutePoint } from "./api";

/**
 * Every calibrated fuel and temperature sensor of a device binding. Fuel tanks are T1, T2, T3…;
 * temperature sensors are Temp 1, Temp 2…. T1 is always the tank the rest of the app reports on.
 */
export type AssetSensor = {
  /** Binding line id; unique within a binding. */
  key: string;
  label: string;
  kind: "fuel" | "temperature";
  unit: "L" | "°C";
  input: string;
  /** Name of the wire/line it is connected to, e.g. "I3/F1". */
  lineName: string;
  /** Fuel sensors only: this tank's own chart. */
  fuelConfig?: DeviceFuelConfig;
  read: (attributes: Record<string, unknown> | null | undefined) => number | undefined;
};

export type AssetSensorReading = Pick<AssetSensor, "key" | "label" | "kind" | "unit"> & { value?: number };

/** Temperature of a calibrated line: its chart, else the straight line between minimum and maximum. */
export function readTemperatureFromLine(
  line: DeviceBindingLineLike,
  attributes: Record<string, unknown> | null | undefined
): number | undefined {
  const raw = readFuelInputMillivolts(attributes, resolveAnalogInputFromDeviceLine(line));
  if (typeof raw !== "number") return undefined;
  if (hasUsableFuelCalibration(line.fuelCalibration, { signed: true })) {
    return interpolateFuelLitersFromCalibration(raw, line.fuelCalibration, { signed: true });
  }
  const [fromRaw, toRaw, from, to] = [line.analogMvMin, line.analogMvMax, line.tankCapacityMin, line.tankCapacityMax].map(Number);
  const value = from + ((raw - fromRaw) * (to - from)) / (toRaw - fromRaw);
  return Number.isFinite(value) ? value : undefined;
}

export function listBindingSensors(binding?: DeviceBindingLike | null): AssetSensor[] {
  const lines = (Array.isArray(binding?.lines) ? binding!.lines! : []).filter(
    (line) => isLineConnected(line) && resolveAnalogInputFromDeviceLine(line)
  );
  const primary = resolveFuelAnalogLineFromDeviceBinding(binding);
  const base = (line: DeviceBindingLineLike) => ({
    key: String(line.id ?? "").trim().toLowerCase(),
    input: resolveAnalogInputFromDeviceLine(line),
    lineName: String(line.line ?? line.id ?? "").trim()
  });

  // The same order as the primary tank is chosen in, then the order of the binding page.
  const order = ["fuel", "f1i3", "f2i4"];
  const rank = (line: DeviceBindingLineLike) => {
    if (line === primary) return -1;
    const index = order.indexOf(String(line.id ?? "").trim().toLowerCase());
    return index < 0 ? order.length : index;
  };
  const fuel = lines
    .filter(isFuelSensorLine)
    .sort((a, b) => rank(a) - rank(b))
    .flatMap((line) => {
      const config = readDeviceFuelConfigFromLine(line);
      return hasFuelChart(config) ? [{ line, config }] : [];
    })
    .map(({ line, config }, index): AssetSensor => ({
      ...base(line),
      label: `T${index + 1}`,
      kind: "fuel",
      unit: "L",
      fuelConfig: config,
      read: (attributes) => computeFuelLitersFromAnalog(attributes, config)
    }));

  const temperature = lines
    .filter((line) => isTemperatureSensorLine(line) && bluetoothLineIsCalibrated(line))
    .map((line, index): AssetSensor => ({
      ...base(line),
      label: `Temp ${index + 1}`,
      kind: "temperature",
      unit: "°C",
      read: (attributes) => readTemperatureFromLine(line, attributes)
    }));

  return [...fuel, ...temperature];
}

/** One tank and nothing else keeps the plain "Fuel" display, without T1. */
export const hasSensorBreakdown = (sensors: Array<Pick<AssetSensor, "kind">>): boolean =>
  sensors.length > 1 || sensors.some((sensor) => sensor.kind === "temperature");

export const readAssetSensors = (
  sensors: AssetSensor[],
  attributes: Record<string, unknown> | null | undefined
): AssetSensorReading[] =>
  sensors.map(({ key, label, kind, unit, read }) => ({ key, label, kind, unit, value: read(attributes) }));

export const formatSensorValue = (reading: Pick<AssetSensorReading, "kind" | "value">): string =>
  typeof reading.value === "number" && Number.isFinite(reading.value)
    ? reading.value.toFixed(reading.kind === "fuel" ? 2 : 1)
    : "—";

/** "T1 120.00 · T2 80.00 · Temp 1 4.5 °C" for the Fuel column of the asset list. */
export const formatSensorSummary = (readings: AssetSensorReading[]): string =>
  readings
    .map((row) => `${row.label} ${formatSensorValue(row)}${row.kind === "temperature" ? " °C" : ""}`)
    .join(" · ");

export type TemperaturePoint = { atMs: number; value: number };

export const buildTemperatureTrend = (points: TraccarRoutePoint[], sensor: AssetSensor): TemperaturePoint[] =>
  points
    .flatMap((point) => {
      const atMs = parseRoutePointTimestampMs(point);
      const value = sensor.read((point.attributes ?? {}) as Record<string, unknown>);
      return Number.isFinite(atMs) && typeof value === "number" ? [{ atMs, value }] : [];
    })
    .sort((a, b) => a.atMs - b.atMs);

/**
 * What is still wrong with the sensors of a binding ("" when nothing). A binding with one fuel line
 * is not checked, as before. `needsChart`: litres come from the calibration chart on this server.
 */
export function bindingSensorsProblem(lines: DeviceBindingLineLike[], needsChart: boolean): string {
  const connected = lines.filter(isLineConnected);
  const name = (line: DeviceBindingLineLike) => String(line.line ?? line.id ?? "").trim();
  for (const line of connected) {
    if (String(line.id ?? "").toLowerCase() === "bt" || !line.sensorType) continue;
    if (!resolveAnalogInputFromDeviceLine(line)) return `${name(line)}: choose the analogue input of the sensor.`;
    if (isTemperatureSensorLine(line) && !bluetoothLineIsCalibrated(line)) {
      return `${name(line)}: calibrate the temperature sensor (the minimum and maximum, or at least two chart points).`;
    }
  }
  const withInput = connected.filter(
    (line) => (isFuelSensorLine(line) || isTemperatureSensorLine(line)) && resolveAnalogInputFromDeviceLine(line)
  );
  const used = new Map<string, DeviceBindingLineLike>();
  for (const line of withInput) {
    const input = resolveAnalogInputFromDeviceLine(line).replace(/\s+/g, "").toUpperCase();
    const other = used.get(input);
    if (other) return `${name(other)} and ${name(line)} both use ${resolveAnalogInputFromDeviceLine(line)}. Each sensor needs its own input.`;
    used.set(input, line);
  }
  const tanks = withInput.filter(isFuelSensorLine);
  if (needsChart && tanks.length > 1) {
    const open = tanks.find((line) => !hasFuelChart(readDeviceFuelConfigFromLine(line)));
    if (open) return `${name(open)}: add a calibration chart (at least two points). With more than one fuel sensor, each tank needs its own.`;
  }
  return "";
}
