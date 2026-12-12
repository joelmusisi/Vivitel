import { describe, expect, it } from "vitest";
import type { TraccarRoutePoint } from "./api";
import { bindingListsIncomplete } from "./bindingFuelConfig";
import { buildLiveFuelPopupFromRoute } from "./fuelSensorAnalysis";
import {
  buildFuelTrendFromRoute,
  computeTripUsedFuelLitres,
  extractFuelLitersFromPayload,
  extractFuelReading,
  formatFuelReadingFromBinding,
  readDeviceFuelConfig
} from "./traccarFuel";

// A curved tank: 1500 mV is 100 L on the chart, but 171 L on a straight 400 L / 3500 mV line.
const chart = readDeviceFuelConfig({
  viviFuelAnalogInput: "IO6",
  viviFuelTankCapacity: "400",
  viviFuelAnalogMvMax: "3500",
  viviFuelCalibration: JSON.stringify([
    { mv: 500, liters: 0 },
    { mv: 1500, liters: 100 },
    { mv: 3500, liters: 400 }
  ])
});
const rangeOnly = readDeviceFuelConfig({
  viviFuelAnalogInput: "IO6",
  viviFuelTankCapacity: "400",
  viviFuelAnalogMvMax: "3500"
});

const startMs = Date.parse("2026-12-12T08:00:00Z");
const route = [2500, 2400, 2300, 2200, 2100, 2000, 1900, 1800, 1700, 1600, 1500].map((mv, index) => {
  const at = new Date(startMs + index * 600_000).toISOString();
  return {
    id: index,
    deviceId: 10,
    fixTime: at,
    deviceTime: at,
    serverTime: at,
    latitude: 0.3,
    longitude: 32.5 + index * 0.05,
    speed: 30,
    attributes: { io6: mv, fuel: Math.floor((mv * 400) / 3500), ignition: true, motion: true }
  } as unknown as TraccarRoutePoint;
});
const endMs = startMs + 10 * 600_000;

describe("fuel on Traccar servers comes only from the device binding's chart", () => {
  it("reads litres from the chart, not from Traccar's fuel value", () => {
    const attributes = { io6: 1500, fuel: 171 };
    expect(formatFuelReadingFromBinding(attributes, chart)).toBe("100.00");
    expect(extractFuelLitersFromPayload({ position: { attributes } }, chart)).toBeCloseTo(100);
    expect(buildFuelTrendFromRoute(route, chart).slice(-1)[0]?.liters).toBeCloseTo(100);
  });

  it("is 0 when the binding has no chart, or only a voltage range", () => {
    for (const config of [null, rangeOnly]) {
      expect(formatFuelReadingFromBinding({ io6: 1500, fuel: 171 }, config)).toBe("0.00");
      expect(extractFuelLitersFromPayload({ attributes: { io6: 1500, fuel: 171 } }, config)).toBe(0);
      expect(buildFuelTrendFromRoute(route, config).every((point) => point.liters === 0)).toBe(true);
      expect(buildLiveFuelPopupFromRoute(route, config)).toMatchObject({ currentFuelL: 0, fuelUsedL: 0 });
      expect(computeTripUsedFuelLitres({ spentFuel: 80, routePoints: route, startMs, endMs, fuelConfig: config })).toBe(0);
    }
  });

  it("gives trip litres from the chart and ignores Traccar's spent fuel", () => {
    const used = computeTripUsedFuelLitres({ spentFuel: 900, routePoints: route, startMs, endMs, fuelConfig: chart });
    expect(used).toBeGreaterThan(100);
    expect(used).toBeLessThanOrEqual(150);
  });

  it("gives no reading, rather than 0, when the voltage is missing or the binding is not loaded", () => {
    expect(formatFuelReadingFromBinding({ fuel: 171 }, chart)).toBe("");
    expect(extractFuelReading({ attributes: { io6: 1500, fuel: 171 } })).toBe("");
    expect(bindingListsIncomplete([{ deviceBinding: "dev-1" }], [])).toBe(true);
    expect(bindingListsIncomplete([{ deviceBinding: "" }], [])).toBe(false);
  });
});
