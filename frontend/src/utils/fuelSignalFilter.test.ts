import { describe, expect, it } from "vitest";
import { diagnoseFuelData, filterFuelSeries, type FuelFilterSample } from "./fuelSignalFilter";

const MIN = 60_000;
const t0 = Date.parse("2026-10-28T06:00:00Z");

/** Deterministic ±amp jitter. */
const jitter = (i: number, amp: number) => amp * Math.sin(i * 1.7) * Math.cos(i * 0.37);

const series = (count: number, level: (i: number) => number, speed: (i: number) => number = () => 30): FuelFilterSample[] =>
  Array.from({ length: count }, (_, i) => ({ atMs: t0 + i * MIN, liters: level(i), speedKph: speed(i) }));

const isNonIncreasing = (values: number[]) => values.every((value, i) => i === 0 || value <= values[i - 1] + 1e-6);

describe("filterFuelSeries", () => {
  it("turns noisy consumption into a smooth falling slope with no events", () => {
    const samples = series(360, (i) => 100 - (30 * i) / 359 + jitter(i, 3));
    const result = filterFuelSeries(samples, { capacityL: 100 });
    expect(result.refills).toHaveLength(0);
    expect(result.drains).toHaveLength(0);
    expect(isNonIncreasing(result.filtered)).toBe(true);
    expect(result.usedL).toBeGreaterThan(25);
    expect(result.usedL).toBeLessThan(35);
  });

  it("keeps a parked refill as one sharp rise", () => {
    const samples = series(
      240,
      (i) => (i < 120 ? 40 - i * 0.05 : 95 - (i - 120) * 0.05) + jitter(i, 2),
      (i) => (i >= 110 && i <= 135 ? 0 : 40)
    );
    const result = filterFuelSeries(samples, { capacityL: 100 });
    expect(result.refills).toHaveLength(1);
    expect(result.refills[0].deltaLiters).toBeGreaterThan(45);
    expect(result.drains).toHaveLength(0);
  });

  it("keeps a parked drain that holds", () => {
    const samples = series(180, (i) => (i < 90 ? 80 : 50) + jitter(i, 1.5), () => 0);
    const result = filterFuelSeries(samples, { capacityL: 100 });
    expect(result.drains).toHaveLength(1);
    expect(result.drains[0].deltaLiters).toBeLessThan(-25);
    expect(result.refills).toHaveLength(0);
  });

  it("rejects an 85 → 170 → 85 L swing as noise", () => {
    const samples = series(240, (i) => (i >= 100 && i < 140 ? 170 : 85) + jitter(i, 2), () => 0);
    const result = filterFuelSeries(samples, { capacityL: 200 });
    expect(result.refills).toHaveLength(0);
    expect(result.drains).toHaveLength(0);
    expect(result.rejectedSwings).toHaveLength(1);
    expect(Math.max(...result.filtered)).toBeLessThan(95);
    expect(result.classes.filter((c) => c === "swing").length).toBeGreaterThan(30);
  });

  it("removes short spikes and plateaus that do not hold", () => {
    const samples = series(120, (i) => ((i >= 50 && i < 55) || i === 80 ? 160 : 80), () => 0);
    const result = filterFuelSeries(samples, { capacityL: 200 });
    expect(result.refills).toHaveLength(0);
    expect(result.drains).toHaveLength(0);
    expect(Math.max(...result.filtered)).toBeLessThan(82);
  });

  it("does not count a rise while driving as a refill", () => {
    const samples = series(180, (i) => (i < 90 ? 40 : 70), () => 50);
    const result = filterFuelSeries(samples, { capacityL: 100 });
    expect(result.refills).toHaveLength(0);
    expect(result.movingShifts).toBe(1);
  });
});

describe("filterFuelSeries on a noisy analogue sender", () => {
  it("reports one refill and no drains despite dozens of ±85 L jumps", () => {
    let seed = 7;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    // 12 h at 1-minute samples: 95 → 60 L, refill to 170 L at 8 h, then on down.
    const base = (i: number) => (i < 480 ? 95 - (35 * i) / 480 : 170 - (20 * (i - 480)) / 240);
    const level = Array.from({ length: 720 }, (_, i) => base(i) + (rand() - 0.5) * 4);
    for (let k = 0; k < 26; k += 1) {
      const at = 10 + Math.floor(rand() * 690);
      const len = 1 + Math.floor(rand() * 20);
      const jump = (rand() > 0.5 ? 1 : -1) * (60 + rand() * 30);
      for (let i = at; i < Math.min(720, at + len); i += 1) {
        if (Math.abs(i - 480) > 25) level[i] = Math.max(0, level[i] + jump);
      }
    }
    const samples = level.map((liters, i) => ({
      atMs: t0 + i * MIN,
      liters,
      speedKph: i >= 470 && i <= 495 ? 0 : 35
    }));
    const result = filterFuelSeries(samples, { capacityL: 200 });
    expect(result.refills).toHaveLength(1);
    expect(result.refills[0].deltaLiters).toBeGreaterThan(90);
    expect(result.drains).toHaveLength(0);
    expect(result.usedL).toBeGreaterThan(45);
    expect(result.usedL).toBeLessThan(70);
    const issues = diagnoseFuelData({ registration: "UA 157EF", samples, result, capacityL: 200, analogInput: "IO6" });
    expect(issues.map((issue) => issue.id)).toContain("jumpy");
  });

  it("finds a refill on a tracker that reports every 15 minutes", () => {
    const samples = Array.from({ length: 24 }, (_, i) => ({
      atMs: t0 + i * 15 * MIN,
      liters: i < 12 ? 50 - i : 120 - (i - 12),
      speedKph: 0
    }));
    const result = filterFuelSeries(samples, { capacityL: 150 });
    expect(result.refills).toHaveLength(1);
    expect(result.drains).toHaveLength(0);
  });
});

describe("filterFuelSeries ignition and saturation", () => {
  it("drops a flat 82 → 400 L plateau lasting 2.5 h as a saturated sender", () => {
    const samples = series(360, (i) => (i >= 120 && i < 270 ? 400 : 82 - i * 0.01), () => 0);
    const result = filterFuelSeries(samples, {});
    expect(result.refills).toHaveLength(0);
    expect(result.drains).toHaveLength(0);
    expect(Math.max(...result.filtered)).toBeLessThan(90);
  });

  it("holds the level through ignition off and counts a refill made while off", () => {
    const samples: FuelFilterSample[] = [
      ...series(60, (i) => 40 - i * 0.05, () => 40).map((s) => ({ ...s, ignition: true })),
      // Ignition off for an hour: sender reads garbage.
      ...Array.from({ length: 60 }, (_, i) => ({ atMs: t0 + (60 + i) * MIN, liters: i % 2 ? 0 : 150, speedKph: 0, ignition: false })),
      // Ignition on and driving straight away; the first 5 minutes are still settling.
      ...Array.from({ length: 60 }, (_, i) => ({ atMs: t0 + (120 + i) * MIN, liters: i < 5 ? 20 : 95 - i * 0.05, speedKph: 40, ignition: true }))
    ];
    const result = filterFuelSeries(samples, { capacityL: 120 });
    const held = result.filtered.slice(60, 125);
    expect(Math.max(...held) - Math.min(...held)).toBeLessThan(0.5);
    expect(result.refills).toHaveLength(1);
    expect(result.refills[0].deltaLiters).toBeGreaterThan(45);
    expect(result.drains).toHaveLength(0);
  });
});

describe("filterFuelSeries ignition without a value", () => {
  it("ends the ignition-off hold when the truck drives on packets without ignition", () => {
    const samples: FuelFilterSample[] = [
      { atMs: t0, liters: 100, speedKph: 0, ignition: true },
      { atMs: t0 + MIN, liters: 100, speedKph: 0, ignition: false },
      ...Array.from({ length: 240 }, (_, i) => ({ atMs: t0 + (2 + i) * MIN, liters: 100 - i * 0.1, speedKph: 50, ignition: null }))
    ];
    const result = filterFuelSeries(samples, { capacityL: 200 });
    expect(result.usedL).toBeGreaterThan(18);
  });
});

describe("diagnoseFuelData", () => {
  it("explains jumpy readings with a calibration fix", () => {
    const samples = series(240, (i) => (Math.floor(i / 20) % 2 ? 170 : 85), () => 0);
    const result = filterFuelSeries(samples, { capacityL: 200 });
    const issues = diagnoseFuelData({ registration: "UA 157EF", samples, result, capacityL: 200, analogInput: "IO6" });
    const jumpy = issues.find((issue) => issue.id === "jumpy");
    expect(jumpy?.reason).toMatch(/±85 L/);
    expect(jumpy?.fix).toMatch(/IO6 calibration/);
    expect(jumpy?.fix).toMatch(/UA 157EF/);
  });

  it("flags a device that reports too rarely", () => {
    const samples = Array.from({ length: 20 }, (_, i) => ({ atMs: t0 + i * 15 * MIN, liters: 80 - i, speedKph: 0 }));
    const result = filterFuelSeries(samples, { capacityL: 100 });
    const issues = diagnoseFuelData({ registration: "X", samples, result, capacityL: 100 });
    expect(issues.map((issue) => issue.id)).toContain("sparse");
  });
});
