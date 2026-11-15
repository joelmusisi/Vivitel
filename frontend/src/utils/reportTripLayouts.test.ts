import { describe, expect, it } from "vitest";
import {
  buildTripLayoutSection,
  composeTripTable,
  locationCellLink,
  tripExtraColumnsForLayout,
  tripLayoutColumns,
  tripLayoutForReport,
  type TripFact,
  type TripLayoutId
} from "./reportTripLayouts";

const HOUR = 3_600_000;
const at = (day: number, hour: number) => new Date(2026, 10, day, hour, 0, 0).getTime();

const fact = (day: number, hour: number, patch: Partial<TripFact> = {}): TripFact => ({
  startMs: at(day, hour),
  endMs: at(day, hour + 1),
  driver: "Unknown",
  departedFrom: "Serule B, Buliisa",
  arrivedAt: "Bugana, Buliisa",
  startLat: 2.1,
  startLng: 31.4,
  endLat: 2.2,
  endLng: 31.5,
  durationMs: HOUR,
  movingMs: HOUR / 2,
  standingAtLocationMs: HOUR,
  nextDepartureMs: null,
  distanceKm: 20,
  maxSpeedKph: 80,
  avgSpeedKph: 40,
  startOdometerKm: 1000,
  endOdometerKm: 1020,
  fuelUsedL: 2,
  timeZone: "EAT",
  ...patch
});

const facts = [
  fact(8, 8),
  fact(8, 12, { startOdometerKm: 1020, endOdometerKm: 1040 }),
  fact(9, 9, { startOdometerKm: 1040, endOdometerKm: 1060 })
];
const asset = { assetDescription: "Patrol 3", registration: "UA 956EW", siteName: "WJL", ispSerial: "F-7" };
const fmt = {
  dateOnly: (ms: number) => new Date(ms).toLocaleDateString("en-GB"),
  timeOnly: (ms: number) => new Date(ms).toLocaleTimeString("en-GB"),
  dateTime: (ms: number) => new Date(ms).toLocaleString("en-GB"),
  duration: (ms: number) => `${Math.round(ms / 60000)}m`
};
const build = (layout: TripLayoutId) => buildTripLayoutSection(layout, facts, asset, fmt);

describe("tripLayoutForReport", () => {
  it("gives every movement, mileage and trip report its own layout", () => {
    const names = [
      "Daily Movement Report",
      "Movement Overview Report",
      "Mileage Detail Report",
      "Mileage Daily Monthly Report",
      "Mileage Monthly Report",
      "Mileage Summary Report"
    ];
    const layouts = names.map((name) => tripLayoutForReport("Movement Reports", name));
    expect(new Set(layouts).size).toBe(names.length);
    expect(layouts).not.toContain(null);
    const columnSets = layouts.map((layout) => tripLayoutColumns(layout as TripLayoutId).join("|"));
    expect(new Set(columnSets).size).toBe(names.length);
  });

  it("leaves summary and non-trip reports on their own paths", () => {
    expect(tripLayoutForReport("Movement Reports", "Summary Movement Report")).toBeNull();
    expect(tripLayoutForReport("Trip Reports", "Summary Trip Report")).toBeNull();
    expect(tripLayoutForReport("Fuel Reports", "Detailed Trip Report")).toBeNull();
    expect(tripLayoutForReport("Trip Reports", "Detailed Trip Report")).toBe("tripDetailed");
  });
});

describe("buildTripLayoutSection", () => {
  it("every row matches its layout's column count", () => {
    const layouts: TripLayoutId[] = [
      "dailyMovement", "movementOverview", "mileageDetail", "mileageDaily", "mileageMonthly",
      "mileageSummary", "tripDetailed", "tripDaily", "tripMonthly", "tripLocation", "tripLogbook"
    ];
    for (const layout of layouts) {
      const section = build(layout);
      const width = tripLayoutColumns(layout).length;
      for (const row of [...section.rows, ...(section.totals ? [section.totals] : []), ...(section.averages ? [section.averages] : [])]) {
        expect(row, layout).toHaveLength(width);
      }
      expect(section.points).toHaveLength(section.rows.length);
    }
  });

  it("mileage detail shows the odometer each trip started and ended on", () => {
    const section = build("mileageDetail");
    expect(section.rows).toHaveLength(3);
    expect(section.rows[1][4]).toBe("1020.0");
    expect(section.rows[1][7]).toBe("1040.0");
    expect(section.totals?.[4]).toBe("1000.0");
    expect(section.totals?.[7]).toBe("1060.0");
    expect(section.totals?.[8]).toBe("60.00");
  });

  it("mileage daily rolls trips up per day, from odometer to odometer", () => {
    const section = build("mileageDaily");
    expect(section.rows).toHaveLength(2);
    expect(section.rows[0].slice(1, 5)).toEqual(["2", "1000.0", "1040.0", "40.00"]);
    expect(section.rows[1].slice(1, 5)).toEqual(["1", "1040.0", "1060.0", "20.00"]);
  });

  it("mileage monthly and summary are one row per month / per asset", () => {
    expect(build("mileageMonthly").rows).toEqual([["November 2026", "2", "3", "1000.0", "1060.0", "60.00", "30.00"]]);
    expect(build("mileageSummary").rows).toEqual([["Patrol 3", "UA 956EW", "WJL", "3", "1000.0", "1060.0", "60.00", "90m"]]);
  });

  it("shows a dash when a trip has no odometer reading", () => {
    const section = buildTripLayoutSection("mileageDetail", [fact(8, 8, { startOdometerKm: null, endOdometerKm: null })], asset, fmt);
    expect(section.rows[0][4]).toBe("—");
    expect(section.rows[0][7]).toBe("—");
  });

  it("records the coordinates behind each location cell", () => {
    expect(build("dailyMovement").points[0]).toEqual({ 3: "2.100000,31.400000", 8: "2.200000,31.500000" });
  });
});

describe("composeTripTable", () => {
  it("appends the chosen extra columns to rows and pads the totals", () => {
    const layout: TripLayoutId = "dailyMovement";
    const section = build(layout);
    const base = tripLayoutColumns(layout);
    const table = composeTripTable(base, section, tripExtraColumnsForLayout(layout), ["odometerStart", "odometerEnd", "fleetNumber"]);
    expect(table.columns.slice(base.length)).toEqual(["ISP Serial Number", "End Odometer (km)", "Start Odometer (km)"]);
    expect(table.rows[0].slice(base.length)).toEqual(["F-7", "1020.0", "1000.0"]);
    expect(table.summary.every((row) => row.length === table.columns.length)).toBe(true);
  });

  it("does not offer columns a layout already shows, or any on rolled-up reports", () => {
    const ids = tripExtraColumnsForLayout("mileageDetail").map((extra) => extra.id);
    expect(ids).not.toContain("odometerStart");
    expect(ids).toContain("fuelUsed");
    expect(tripExtraColumnsForLayout("mileageDaily")).toEqual([]);
  });

  it("leaves the table alone when nothing is selected", () => {
    const section = build("dailyMovement");
    const base = tripLayoutColumns("dailyMovement");
    expect(composeTripTable(base, section, tripExtraColumnsForLayout("dailyMovement"), []).columns).toEqual(base);
  });
});

describe("locationCellLink", () => {
  it("links location cells to Google Maps, by coordinates when known", () => {
    expect(locationCellLink("Departed From", "Serule B, Buliisa", "2.1,31.4"))
      .toBe("https://www.google.com/maps/search/?api=1&query=2.1%2C31.4");
    expect(locationCellLink("Start Location", "Serule B, Buliisa"))
      .toBe("https://www.google.com/maps/search/?api=1&query=Serule%20B%2C%20Buliisa");
  });

  it("does not link empty cells or non-location columns", () => {
    expect(locationCellLink("Arrived At", "—")).toBe("");
    expect(locationCellLink("Driver", "Serule")).toBe("");
    expect(locationCellLink("Time at End Location (hh:mm:ss)", "01:00:00")).toBe("");
  });
});
