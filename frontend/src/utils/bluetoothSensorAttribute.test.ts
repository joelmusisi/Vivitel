import { describe, expect, it } from "vitest";
import { bluetoothInputJexl, readBluetoothInput } from "../data/bluetoothSensors";
import { bluetoothLineProblem, bluetoothSensorFormula, staleBluetoothAttributeIds } from "./bluetoothSensorAttribute";
import { resolveFuelAnalogLineFromDeviceBinding } from "./fuelComputeFromDevice";
import { buildFuelCapacityComputedAttributePayload } from "./syncFuelCapacityComputedAttribute";

const line = (extra: object) => ({ id: "bt", connected: true, ...extra });
const range = { analogMvMin: "0", analogMvMax: "4095", tankCapacityMin: "0", tankCapacityMax: "400" };
const run = (expression: string, values: Record<string, unknown>) => {
  const names = ["bleTemp1", "io25", "bleFuel1", "io270"];
  return new Function(...names, `return ${expression}`)(...names.map((name) => values[name]));
};

describe("Bluetooth line", () => {
  it("needs a sensor type, an input and a calibration once it is on", () => {
    expect(bluetoothLineProblem(line({}))).toMatch(/sensor type/);
    expect(bluetoothLineProblem(line({ bluetoothSensorType: "fuel" }))).toMatch(/input/);
    expect(bluetoothLineProblem(line({ bluetoothSensorType: "fuel", analogInput: "BLE Fuel Level #1" }))).toMatch(/calibration/);
    expect(bluetoothLineProblem(line({ bluetoothSensorType: "fuel", analogInput: "BLE Fuel Level #1", ...range }))).toBe("");
  });

  it("calibrates a fuel sensor like the wired fuel line", () => {
    const fuel = line({ bluetoothSensorType: "fuel", analogInput: "BLE Fuel Level #1", ...range });
    const formula = buildFuelCapacityComputedAttributePayload({ id: "b1", name: "B", lines: [fuel] }, "t")!.expression;
    expect(run(formula, { bleFuel1: 4095 })).toBe(400);
    expect(run(formula, { io270: 2047.5 })).toBe(200);
    expect(run(formula, {})).toBeNull();
  });

  it("never takes a temperature sensor for a tank", () => {
    expect(resolveFuelAnalogLineFromDeviceBinding({ lines: [line({ bluetoothSensorType: "temperature", analogInput: "BLE Temperature #1", ...range })] })).toBeNull();
  });

  it("works out temperatures, also below zero, and nothing when the sensor is silent", () => {
    const cold = line({ bluetoothSensorType: "temperature", analogInput: "BLE Temperature #1", analogMvMin: "-20", analogMvMax: "20", tankCapacityMin: "-18", tankCapacityMax: "22" });
    const straight = bluetoothSensorFormula(cold)!;
    expect(straight.attribute).toBe("temperature");
    expect(run(straight.expression, { bleTemp1: -20 })).toBe(-18);
    expect(run(straight.expression, { io25: 2000 })).toBe(22);
    expect(run(straight.expression, {})).toBeNull();
    const chart = bluetoothSensorFormula({ ...cold, fuelCalibration: [{ mv: "-20", liters: "-18" }, { mv: "0", liters: "1" }, { mv: "20", liters: "22" }] })!;
    expect(run(chart.expression, { bleTemp1: -10 })).toBe(-8.5);
  });

  it("reads the value by name or by number", () => {
    expect(readBluetoothInput({ bleTemp2: 4.5 }, "BLE Temperature #2")).toBe(4.5);
    expect(readBluetoothInput({ io86: 455 }, "BLE Humidity #1")).toBe(45.5);
    expect(readBluetoothInput({}, "BLE Humidity #1")).toBeUndefined();
    expect(bluetoothInputJexl("IO6")).toBeNull();
  });

  it("unlinks only formulas of other Bluetooth sensors", () => {
    expect(staleBluetoothAttributeIds([{ id: 1, description: "Bluetooth sensor (A | a)" }, { id: 2, description: "Bluetooth sensor (B | b)" }, { id: 3, description: "Fuel capacity (A | a)" }], 1)).toEqual([2]);
  });
});
