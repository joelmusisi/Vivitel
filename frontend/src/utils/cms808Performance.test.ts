import { describe, expect, it } from "vitest";
import type { Cms808MileageRow } from "./cms808";
import { cms808MileageTotal, cms808PerformanceRange, cms808TopAlarms } from "./cms808Performance";

const row = (mileageKm: number, platformMilesKm = mileageKm) => ({ mileageKm, platformMilesKm }) as Cms808MileageRow;

describe("cms808 performance helpers", () => {
  it("prefers the platform summary and falls back to the sum of trips", () => {
    expect(cms808MileageTotal([row(12.5), row(7.5)], [row(1)])).toEqual({ km: 20, source: "summary" });
    expect(cms808MileageTotal([row(0)], [row(3, 4), row(2, 1)])).toEqual({ km: 6, source: "trips" });
  });

  it("separates zero mileage from no data", () => {
    expect(cms808MileageTotal([row(0)], [])).toEqual({ km: 0, source: "summary" });
    expect(cms808MileageTotal([], [])).toEqual({ km: null, source: "" });
  });

  it("ranks alarm types by count and limits the list", () => {
    const rows = [{ desc: "fatigue" }, { desc: "phone call" }, { desc: "fatigue" }, { desc: "seat belt" }, { desc: "smoking" }];
    const top = cms808TopAlarms(rows, 2);
    expect(top).toHaveLength(2);
    expect(top[0].count).toBe(2);
    expect(top[0].type.toLowerCase()).toContain("fatigue");
  });

  it("includes today in the 7 and 30 day ranges", () => {
    const now = new Date(2026, 10, 8, 15, 30);
    expect(cms808PerformanceRange("today", now).from).toEqual(new Date(2026, 10, 8));
    expect(cms808PerformanceRange("7d", now).from).toEqual(new Date(2026, 10, 2));
    expect(cms808PerformanceRange("30d", now).from).toEqual(new Date(2026, 9, 10));
    expect(cms808PerformanceRange("7d", now).to).toEqual(now);
  });
});
