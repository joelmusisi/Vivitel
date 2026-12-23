import { describe, expect, it, vi } from "vitest";

vi.mock("./regionServers", async (original) => ({
  ...(await original<typeof import("./regionServers")>()),
  isGpsIotServer: () => false,
  isCms808Server: () => false
}));

import { bindingSensorsProblem, buildTemperatureTrend, formatSensorSummary, hasSensorBreakdown, listBindingSensors, readAssetSensors } from "./assetSensors";
import { analyzeFuelSample, getFuelAnalysisColumns, withSensorColumns } from "./fuelSensorAnalysis";
import { readDeviceFuelConfigFromBinding } from "./traccarFuel";

const tank = (id: string, analogInput: string, liters: number, extra = {}) => ({
  id, line: id.toUpperCase(), connected: true, analogInput, tankCapacityMax: String(liters),
  fuelCalibration: [{ mv: 0, liters: 0 }, { mv: 10000, liters }], ...extra
});
const probe = (id: string, analogInput: string, extra = {}) => ({
  id, line: id.toUpperCase(), connected: true, analogInput, sensorType: "temperature",
  fuelCalibration: [{ mv: 0, liters: -40 }, { mv: 10000, liters: 60 }], ...extra
});

describe("sensors of a device binding", () => {
  it("numbers tanks from the tank the app already reports, each with its own chart", () => {
    const binding = { lines: [tank("i3f1", "IO3", 100, { sensorType: "fuel" }), tank("f1i3", "IO9", 200), tank("fuel", "IO6", 400)] };
    const sensors = listBindingSensors(binding);
    expect(sensors.map((s) => [s.label, s.key])).toEqual([["T1", "fuel"], ["T2", "f1i3"], ["T3", "i3f1"]]);
    expect(sensors[0].fuelConfig).toEqual(readDeviceFuelConfigFromBinding(binding));
    expect(readAssetSensors(sensors, { io6: 5000, io9: 5000, io3: 5000 }).map((r) => r.value)).toEqual([200, 100, 50]);
  });

  it("keeps the plain display for one tank", () => {
    expect(hasSensorBreakdown(listBindingSensors({ lines: [tank("fuel", "IO6", 400)] }))).toBe(false);
  });

  it("shows a line only when it is connected, has an input and is calibrated", () => {
    const lines = [tank("fuel", "IO6", 400), tank("f1i3", "IO9", 200, { connected: false }), tank("f2i4", "", 200), tank("i4f2", "IO4", 90)];
    expect(listBindingSensors({ lines }).map((s) => s.key)).toEqual(["fuel"]);
    expect(listBindingSensors({ lines: [tank("fuel", "IO6", 400), tank("f1i3", "IO9", 200, { fuelCalibration: [] })] })).toHaveLength(1);
  });

  it("never takes a temperature sensor for a tank, and reads below zero", () => {
    const lines = [probe("f1i3", "IO9"), tank("f2i4", "IO6", 200)];
    expect(readDeviceFuelConfigFromBinding({ lines })?.analogInput).toBe("IO6");
    const sensors = listBindingSensors({ lines });
    const readings = readAssetSensors(sensors, { io6: 5000, io9: 2000 });
    expect(formatSensorSummary(readings)).toBe("T1 100.00 · Temp 1 -20.0 °C");
    expect(readDeviceFuelConfigFromBinding({ lines: [probe("f1i3", "IO9")] })).toBeNull();
    const ranged = probe("f1i3", "IO9", { fuelCalibration: [], analogMvMin: "0", analogMvMax: "10000", tankCapacityMin: "-10", tankCapacityMax: "30" });
    expect(listBindingSensors({ lines: [ranged] })[0].read({ io9: 5000 })).toBe(10);
  });

  it("reports a silent input as missing, not as zero", () => {
    const sensors = listBindingSensors({ lines: [tank("fuel", "IO6", 400), tank("f1i3", "IO9", 200)] });
    expect(formatSensorSummary(readAssetSensors(sensors, { io6: 5000 }))).toBe("T1 200.00 · T2 —");
  });

  it("draws temperature history in time order", () => {
    const [sensor] = listBindingSensors({ lines: [probe("f1i3", "IO9")] });
    const at = (minute: number, io9?: number) => ({ fixTime: `2026-12-23T10:0${minute}:00Z`, attributes: { io9 } }) as never;
    expect(buildTemperatureTrend([at(2, 5000), at(1, 4000), at(3)], sensor).map((p) => p.value)).toEqual([0, 10]);
  });
});

describe("checks when a binding is saved", () => {
  it("leaves a one-tank binding alone", () => {
    expect(bindingSensorsProblem([tank("fuel", "IO6", 400, { fuelCalibration: [] })], true)).toBe("");
  });
  it("wants a different input and a chart for every tank", () => {
    expect(bindingSensorsProblem([tank("fuel", "IO6", 400), tank("f1i3", "IO6", 200)], true)).toContain("both use IO6");
    expect(bindingSensorsProblem([tank("fuel", "IO6", 400), tank("f1i3", "IO9", 200, { fuelCalibration: [] })], true)).toContain("calibration chart");
    expect(bindingSensorsProblem([tank("fuel", "IO6", 400), tank("f1i3", "IO9", 200)], true)).toBe("");
  });
  it("wants an input and calibration for a temperature sensor", () => {
    expect(bindingSensorsProblem([probe("i4f2", "")], true)).toContain("choose the analogue input");
    expect(bindingSensorsProblem([probe("i4f2", "IO4", { fuelCalibration: [] })], true)).toContain("calibrate");
  });
});

it("adds a column per sensor to the Fuel/Temp Analysis only when needed", () => {
  const input = { assetId: "a", registration: "A", imei: "1", trackerModel: "FMB", deviceTimeMs: 1, receivedTimeMs: 1, attributes: { io6: 5000, io9: 5000 } };
  const base = getFuelAnalysisColumns(true);
  const sensors = listBindingSensors({ lines: [tank("fuel", "IO6", 400), probe("f1i3", "IO9")] });
  const labels = withSensorColumns(base, [analyzeFuelSample({ ...input, sensors }, null)]).map((c) => c.label);
  expect(labels).toEqual(expect.arrayContaining(["T1 Fuel (L)", "Temp 1 (°C)"]));
  expect(withSensorColumns(base, [analyzeFuelSample(input, null)])).toHaveLength(base.length);
});
