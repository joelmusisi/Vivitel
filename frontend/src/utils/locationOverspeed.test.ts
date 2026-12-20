import { describe, expect, it } from "vitest";
import {
  isLocationBindingOverspeedMarker,
  knotsToKph,
  kphToKnots,
  speedLimitKnots,
  locationBindingOverspeedMarker,
  parseSpeedKph,
  planLocationAlertNotifications,
  planLocationBindingOverspeedNotification,
  resolveLocationOverspeed,
  resolveLocationOverspeedKph,
  selectStaleLocationOverspeedLinks
} from "./locationOverspeed";

describe("speed units", () => {
  it("converts km/h to Traccar knots and back", () => {
    expect(kphToKnots(80)).toBeCloseTo(43.1965, 4);
    expect(knotsToKph(kphToKnots(80))).toBeCloseTo(80, 9);
  });

  it("does not count driving exactly at the limit as over it, and counts 1 km/h more", () => {
    // Knots as the Traccar server stored them for 20 and 21 km/h.
    expect(speedLimitKnots(20)).toBeGreaterThan(10.799140000000001);
    expect(speedLimitKnots(20)).toBeLessThan(11.339097);
    for (let kph = 1; kph <= 200; kph += 1) expect(Math.round(knotsToKph(speedLimitKnots(kph)))).toBe(kph);
    expect(speedLimitKnots(0)).toBe(0);
  });

  it("parses library speed text", () => {
    expect(parseSpeedKph("80")).toBe(80);
    expect(parseSpeedKph("80 KPH")).toBe(80);
    expect(parseSpeedKph("50kph")).toBe(50);
    expect(parseSpeedKph("60 km/h")).toBe(60);
    expect(parseSpeedKph("72,5")).toBe(72.5);
    expect(parseSpeedKph(45)).toBe(45);
    expect(parseSpeedKph("")).toBe(0);
    expect(parseSpeedKph("fast")).toBe(0);
    expect(parseSpeedKph(-10)).toBe(0);
  });
});

describe("resolveLocationOverspeedKph", () => {
  it("uses the library speed over the legacy 20 km/h placeholder", () => {
    expect(resolveLocationOverspeedKph({ overSpeedKph: 20, bufferKph: 0 }, "80")).toBe(80);
  });

  it("keeps a deliberate legacy binding value that is not the placeholder", () => {
    expect(resolveLocationOverspeedKph({ overSpeedKph: 60, bufferKph: 0 }, "80")).toBe(60);
  });

  it("follows the library when the entry is library-sourced", () => {
    expect(resolveLocationOverspeedKph({ overSpeedKph: 50, speedSource: "library" }, "80 KPH")).toBe(80);
  });

  it("lets an explicit binding override win", () => {
    expect(resolveLocationOverspeedKph({ overSpeedKph: 20, speedSource: "binding" }, "80")).toBe(20);
  });

  it("falls back to the binding value when the library has no speed", () => {
    expect(resolveLocationOverspeedKph({ overSpeedKph: 20 }, "")).toBe(20);
    expect(resolveLocationOverspeedKph({ overSpeedKph: 0 }, "")).toBe(0);
  });

  it("adds the buffer to the limit but not to the zone speed", () => {
    expect(resolveLocationOverspeed({ overSpeedKph: 20, bufferKph: 5 }, "80")).toEqual({ baseKph: 80, limitKph: 85 });
  });
});

describe("location binding overspeed notification planning", () => {
  const marker = (bindingId: string, geo?: number) =>
    geo ? `vivi:loc-binding:${bindingId}:geo:${geo}:overspeed` : locationBindingOverspeedMarker(bindingId);
  const row = (id: number, m: string, tenant = "t1") => ({
    id,
    type: "deviceOverspeed",
    attributes: { viviLocationOverspeedMarker: m, viviTenantId: tenant }
  });

  it("recognises current and legacy per-geofence markers for the same binding only", () => {
    expect(isLocationBindingOverspeedMarker(marker("b1"), "b1")).toBe(true);
    expect(isLocationBindingOverspeedMarker(marker("b1", 7), "b1")).toBe(true);
    expect(isLocationBindingOverspeedMarker(marker("b10", 7), "b1")).toBe(false);
    expect(isLocationBindingOverspeedMarker(marker("b2"), "b1")).toBe(false);
    expect(isLocationBindingOverspeedMarker("vivi:loc-binding:b1:geo::overspeed", "b1")).toBe(false);
  });

  it("keeps the current-marker row and deletes this binding's legacy duplicates", () => {
    const plan = planLocationBindingOverspeedNotification(
      [row(5, marker("b1", 11)), row(9, marker("b1")), row(6, marker("b1", 12)), row(7, marker("b2"))],
      "b1",
      "t1"
    );
    expect(plan).toEqual({ keepId: 9, deleteIds: [5, 6] });
  });

  it("reuses the oldest legacy row when no current-marker row exists", () => {
    expect(
      planLocationBindingOverspeedNotification([row(12, marker("b1", 2)), row(4, marker("b1", 1))], "b1", "t1")
    ).toEqual({ keepId: 4, deleteIds: [12] });
  });

  it("never touches other tenants or unmarked notifications", () => {
    const plan = planLocationBindingOverspeedNotification(
      [row(3, marker("b1"), "other"), { id: 8, type: "deviceOverspeed", attributes: {} }],
      "b1",
      "t1"
    );
    expect(plan).toEqual({ keepId: null, deleteIds: [] });
  });

  it("selects stale location-overspeed links on a device", () => {
    const linked = [
      row(9, marker("b1")),
      row(5, marker("b1", 11)),
      row(7, marker("b2")),
      { id: 20, type: "deviceOverspeed", attributes: { viviLibraryId: "lib" } }
    ];
    expect(selectStaleLocationOverspeedLinks(linked, [9])).toEqual([5, 7]);
    expect(selectStaleLocationOverspeedLinks(linked, [])).toEqual([9, 5, 7]);
  });
});

describe("planLocationAlertNotifications", () => {
  const alertRow = (id: number, type: string, alertId = "a1", tenant = "t1") => ({
    id,
    type,
    attributes: { viviLocationAlertId: alertId, viviTenantId: tenant }
  });

  it("keeps one notification per wanted type and deletes the rest", () => {
    const plan = planLocationAlertNotifications(
      [
        alertRow(4, "deviceOverspeed"),
        alertRow(2, "deviceOverspeed"),
        alertRow(3, "geofenceEnter"),
        alertRow(6, "deviceOverspeed", "a2"),
        alertRow(7, "deviceOverspeed", "a1", "t2")
      ],
      "a1",
      ["deviceOverspeed"],
      "t1"
    );
    expect([...plan.keepByType]).toEqual([["deviceOverspeed", 2]]);
    expect(plan.deleteIds).toEqual([3, 4]);
  });

  it("does nothing without an alert id", () => {
    const plan = planLocationAlertNotifications([alertRow(1, "deviceOverspeed", "")], "", ["deviceOverspeed"], "t1");
    expect(plan.keepByType.size).toBe(0);
    expect(plan.deleteIds).toEqual([]);
  });
});
