import { describe, expect, it, vi } from "vitest";
import type { TraccarRoutePoint } from "./api";
import { readDeviceFuelConfig } from "./traccarFuel";
import { analyzeFuelSample, buildFuelAnalysisRows, buildLiveFuelPopupFromRoute } from "./fuelSensorAnalysis";

// These cases cover servers that report their own litres (GPS IoT, CMS 808). The chart-only rule of
// Traccar servers is covered in traccarFuel.bindingChart.test.ts.
vi.mock("./regionServers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./regionServers")>()),
  isGpsIotServer: () => true
}));

const base = {
  assetId: "a1",
  registration: "DEMO-001",
  imei: "123",
  trackerModel: "Teltonika FMB140",
  deviceTimeMs: Date.parse("2026-10-09T08:15:01Z"),
  receivedTimeMs: Date.parse("2026-10-09T08:15:02Z"),
  latitude: -25.9692,
  longitude: 32.5732,
  speedKph: 0,
  ignition: "OFF"
};

describe("fuel sensor analysis table", () => {
  it("keeps an Omnicomm LLS code out of the millivolt column", () => {
    const row = analyzeFuelSample({
      ...base,
      attributes: { io201: 1640, io202: 23, fuelLevel: 42 }
    }, null);
    expect(row.cells.recordId.startsWith("DEMO-001-")).toBe(true);
    expect(row.cells.sensorFamily).toBe("OMNICOMM");
    expect(row.cells.raw).toContain("1640");
    expect(row.cells.voltageMv).toBe("—");
    expect(row.cells.voltageSource).toBe("NOT_AVAILABLE");
    expect(row.cells.temperature).toBe("23.0");
    expect(row.cells.currentL).toBe("42.0");
    expect(row.cells.tankAngle).toBe("—");
    expect(row.cells.angleSource).toBe("not_available");
  });

  it("uses the tracking device angle as the sensor tilt", () => {
    const row = analyzeFuelSample({
      ...base,
      deviceAngleDeg: 47,
      attributes: { io201: 1640, fuelLevel: 42 }
    }, null);
    expect(row.cells.tankAngle).toBe("47.0");
    expect(row.cells.tiltStatus).toBe("NO");
    expect(row.cells.angleSource).toBe("tracking device");
  });

  it("marks tilt YES only when the 3-axis G-sensor is off level", () => {
    const level = analyzeFuelSample({
      ...base,
      attributes: { io17: 0, io18: 0, io19: 1000, fuelLevel: 42 }
    }, null);
    const sloped = analyzeFuelSample({
      ...base,
      attributes: { io17: 500, io18: 0, io19: 866, fuelLevel: 42 }
    }, null);
    expect(level.cells.tiltStatus).toBe("NO");
    expect(sloped.cells.tiltStatus).toBe("YES");
  });

  it("records measured analogue millivolts and calibrated litres", () => {
    const config = readDeviceFuelConfig({
      analogInput: "IO6",
      tankCapacity: 75,
      calibrationPoints: [
        { mv: 0, liters: 0 },
        { mv: 6500, liters: 10 }
      ]
    });
    const row = analyzeFuelSample({
      ...base,
      attributes: { io6: 6500 },
      fuelConfig: config
    }, null);
    expect(row.cells.voltageMv).toBe("6500");
    expect(row.cells.voltageSource).toBe("MEASURED_MV");
    expect(row.cells.currentL).toBe("10.0");
    expect(row.cells.capacity).toBe("75.0");
  });

  it("marks a 5 litre rise green and a 5 litre drop red", () => {
    const rows = buildFuelAnalysisRows([
      { ...base, attributes: { fuelLevel: 42 }, deviceTimeMs: base.deviceTimeMs },
      { ...base, attributes: { fuelLevel: 50 }, deviceTimeMs: base.deviceTimeMs + 1000 },
      { ...base, attributes: { fuelLevel: 34 }, deviceTimeMs: base.deviceTimeMs + 2000 }
    ]);
    expect(rows[1]?.event).toBe("RAISE");
    expect(rows[1]?.cells.deltaL).toBe("+8.0");
    expect(rows[1]?.cells.filteredL).toBe("+8.0");
    expect(rows[2]?.event).toBe("SIPHONING");
    expect(rows[2]?.cells.deltaL).toBe("-16.0");
    expect(rows[2]?.cells.filteredL).toBe("16.0");
  });
});

const routePoint = (
  iso: string,
  attributes: Record<string, unknown>,
  speedKnots = 0
): TraccarRoutePoint => ({
  fixTime: iso,
  deviceTime: iso,
  serverTime: iso,
  speed: speedKnots,
  attributes
} as TraccarRoutePoint);

describe("live fuel popup", () => {
  const minutes = (count: number, level: (i: number) => number, speedKnots = 0, attrs: Record<string, unknown> = {}) =>
    Array.from({ length: count }, (_, i) =>
      routePoint(new Date(Date.parse("2026-10-10T08:00:00.000Z") + i * 60_000).toISOString(), { fuelLevel: level(i), ignition: true, ...attrs }, speedKnots)
    );

  it("counts a parked rise that holds as one refill and ignores a one-sample blip", () => {
    const model = buildLiveFuelPopupFromRoute(minutes(90, (i) => (i === 20 ? 70 : i < 45 ? 40 : 90)));
    expect(model.refills).toHaveLength(1);
    expect(model.refills[0].deltaLiters).toBeCloseTo(50, 0);
    expect(model.drains).toHaveLength(0);
    expect(model.currentFuelL).toBeCloseTo(90, 0);
    expect(model.line[20]?.liters).toBeCloseTo(40, 0);
    expect(model.raw[20]?.liters).toBe(70);
  });

  it("does not count an up-and-back swing as a refill and a drain", () => {
    const model = buildLiveFuelPopupFromRoute(minutes(120, (i) => (i >= 40 && i < 70 ? 170 : 85)));
    expect(model.refills).toHaveLength(0);
    expect(model.drains).toHaveLength(0);
    expect(Math.max(...model.line.map((point) => point.liters))).toBeLessThan(90);
  });

  it("leaves a tilted-tank sample out of the line but keeps it in raw", () => {
    const model = buildLiveFuelPopupFromRoute([
      routePoint("2026-10-10T08:00:00.000Z", { fuelLevel: 40, ignition: true, io17: 0, io18: 0, io19: 1000 }),
      routePoint("2026-10-10T08:01:00.000Z", { fuelLevel: 55, ignition: true, io17: 500, io18: 0, io19: 866 }),
      routePoint("2026-10-10T08:02:00.000Z", { fuelLevel: 40, ignition: true, io17: 0, io18: 0, io19: 1000 })
    ]);
    expect(model.line.map((point) => point.liters)).toEqual([40, 40, 40]);
    expect(model.raw.map((point) => point.liters)).toEqual([40, 55, 40]);
    expect(model.refills).toHaveLength(0);
    expect(model.drains).toHaveLength(0);
  });

  it("keeps a slow fall as fuel used and draws the line across a long gap", () => {
    const model = buildLiveFuelPopupFromRoute([
      routePoint("2026-10-10T08:00:00.000Z", { fuelLevel: 50, ignition: true }),
      routePoint("2026-10-10T09:00:00.000Z", { fuelLevel: 48, ignition: true }),
      routePoint("2026-10-10T10:00:00.000Z", { fuelLevel: 46, ignition: true }),
      routePoint("2026-10-10T12:00:00.000Z", { fuelLevel: 40, ignition: true })
    ]);
    expect(model.drains).toHaveLength(0);
    expect(model.fuelUsedL).toBeCloseTo(10, 5);
    expect(model.line.some((point) => point.gapBefore)).toBe(false);
    expect(model.currentFuelL).toBe(40);
  });

  it("connects the fuel line across a long ignition-off period", () => {
    const model = buildLiveFuelPopupFromRoute([
      routePoint("2026-10-10T08:00:00.000Z", { fuelLevel: 50, ignition: true }),
      routePoint("2026-10-10T09:00:00.000Z", { fuelLevel: 49, ignition: false }),
      routePoint("2026-10-10T12:00:00.000Z", { fuelLevel: 47, ignition: true }),
      routePoint("2026-10-10T12:10:00.000Z", { fuelLevel: 46, ignition: true })
    ]);
    expect(model.line.some((point) => point.gapBefore)).toBe(false);
    // Held at 50 from ignition off until 5 minutes after ignition on.
    model.line.forEach((point, index) => expect(point.liters).toBeCloseTo([50, 50, 50, 46][index], 0));
  });

  it("holds a dead ignition-off sender instead of plotting an empty tank", () => {
    const model = buildLiveFuelPopupFromRoute([
      routePoint("2026-10-10T08:00:00.000Z", { fuelLevel: 80, ignition: true }),
      routePoint("2026-10-10T08:05:00.000Z", { fuelLevel: 0, ignition: false }),
      routePoint("2026-10-10T08:20:00.000Z", { fuelLevel: 79, ignition: true }),
      routePoint("2026-10-10T08:30:00.000Z", { fuelLevel: 78, ignition: true })
    ]);
    expect(model.line.map((point) => point.liters).slice(0, 3)).toEqual([80, 80, 80]);
    expect(model.drains).toHaveLength(0);
    expect(model.fuelUsedL).toBeCloseTo(2, 0);
  });
});
