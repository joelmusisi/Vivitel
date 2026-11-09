import { describe, expect, it } from "vitest";
import {
  RING_OTHER_COLOUR,
  buildBreakdown,
  computeAxis,
  computeTrendGeometry,
  formatAgo,
  formatWorkHours,
  listDayKeys,
  pickTickIndexes
} from "./vtDashboardCharts";

describe("listDayKeys", () => {
  it("lists each day inclusive, across a month end", () => {
    expect(listDayKeys("2026-10-30", "2026-11-02")).toEqual(["2026-10-30", "2026-10-31", "2026-11-01", "2026-11-02"]);
  });

  it("returns nothing for a reversed or invalid range", () => {
    expect(listDayKeys("2026-11-02", "2026-11-01")).toEqual([]);
    expect(listDayKeys("nope", "2026-11-01")).toEqual([]);
  });

  it("keeps the most recent days when capped", () => {
    expect(listDayKeys("2026-11-01", "2026-11-05", 2)).toEqual(["2026-11-04", "2026-11-05"]);
  });
});

describe("computeAxis", () => {
  it("uses whole numbers for small counts", () => {
    expect(computeAxis([0, 1, 3])).toEqual({ top: 3, ticks: [0, 1, 2, 3] });
  });

  it("rounds the top up for larger counts", () => {
    const axis = computeAxis([0, 37]);
    expect(axis.top).toBe(40);
    expect(axis.ticks).toEqual([0, 10, 20, 30, 40]);
  });

  it("has a usable scale with no data", () => {
    expect(computeAxis([0, 0])).toEqual({ top: 1, ticks: [0, 1] });
  });
});

describe("computeTrendGeometry", () => {
  it("keeps points off the chart edges and scales to the axis", () => {
    const { points } = computeTrendGeometry([0, 4], 4);
    expect(points).toEqual([
      { x: 25, y: 100 },
      { x: 75, y: 0 }
    ]);
  });

  it("closes the area under the first and last points", () => {
    const { area } = computeTrendGeometry([1, 1], 2);
    expect(area.endsWith("L 75.00 100 L 25.00 100 Z")).toBe(true);
  });
});

describe("pickTickIndexes", () => {
  it("labels every day when they fit", () => {
    expect(pickTickIndexes(3, 7)).toEqual([0, 1, 2]);
  });

  it("thins long ranges but keeps both ends", () => {
    const picked = pickTickIndexes(31, 7);
    expect(picked.length).toBeLessThanOrEqual(7);
    expect(picked[0]).toBe(0);
    expect(picked[picked.length - 1]).toBe(30);
  });
});

describe("buildBreakdown", () => {
  const items = Array.from({ length: 12 }, (_, i) => ({ label: `device-${i}`, value: 12 - i }));

  it("totals every item, not only the top N", () => {
    const breakdown = buildBreakdown(items, 5);
    expect(breakdown.total).toBe(78);
    expect(breakdown.rows).toHaveLength(5);
    expect(breakdown.otherValue).toBe(78 - (12 + 11 + 10 + 9 + 8));
  });

  it("gives the first seven rows distinct colours and greys the rest", () => {
    const { rows } = buildBreakdown(items, 10);
    expect(new Set(rows.slice(0, 7).map((row) => row.colour)).size).toBe(7);
    expect(rows.slice(7).every((row) => row.colour === RING_OTHER_COLOUR)).toBe(true);
  });

  it("keeps a device's colour when another device drops out", () => {
    const before = buildBreakdown([{ label: "a", value: 5 }, { label: "bb", value: 4 }], 5);
    const after = buildBreakdown([{ label: "bb", value: 9 }], 5);
    expect(after.rows[0].colour).toBe(before.rows.find((row) => row.label === "bb")?.colour);
  });

  it("draws one full ring for a single device", () => {
    const { gradient, rows } = buildBreakdown([{ label: "a", value: 3 }], 5);
    expect(rows[0].pct).toBe(100);
    expect(gradient).toContain("0.00% 100.00%");
  });

  it("is empty when nothing has a count", () => {
    expect(buildBreakdown([{ label: "a", value: 0 }], 5)).toMatchObject({ total: 0, rows: [], gradient: "none" });
  });
});

describe("formatting", () => {
  it("shows short work times in minutes", () => {
    expect(formatWorkHours(0.5)).toBe("30 min");
    expect(formatWorkHours(2.25)).toBe("2.3 h");
  });

  it("describes how long ago something happened", () => {
    const now = Date.parse("2026-11-09T12:00:00Z");
    expect(formatAgo(now - 20_000, now)).toBe("just now");
    expect(formatAgo(now - 5 * 60_000, now)).toBe("5 min ago");
    expect(formatAgo(now - 3 * 3_600_000, now)).toBe("3 h ago");
    expect(formatAgo(now - 72 * 3_600_000, now)).toBe("3 d ago");
  });
});
