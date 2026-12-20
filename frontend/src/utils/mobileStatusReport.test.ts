import { describe, expect, it } from "vitest";
import { buildMobileStatusReport, classifyMobileStatus, isMobileStatusReportName, mobileStatusSlices, mobileStatusTableRows } from "./mobileStatusReport";

const NOW = Date.parse("2026-12-15T10:00:00Z");
const pos = (speedKnots: number, fixTime: string, lat = 0.3, lng = 32.5) => ({ speed: speedKnots, fixTime, lat, lng });

describe("Current Mobile Status report", () => {
  it("sorts vehicles into not moving, moving, moving with an old position, and no position", () => {
    const assets = [
      { registration: "UA 1", imei: "350000000000001" },
      { registration: "UA 2", imei: "350000000000002" },
      { registration: "UA 3", imei: "350000000000003" },
      { registration: "UA 4", imei: "350000000000004" }
    ];
    const live = [
      { imei: "350000000000001", position: pos(0, "2026-12-15T09:58:00Z") },
      { imei: "350000000000002", position: pos(30, "2026-12-15T09:59:00Z") },
      { imei: "350000000000003", position: pos(30, "2026-12-15T08:00:00Z") }
    ];
    const report = buildMobileStatusReport(assets, live as any, NOW);
    expect(report.counts).toEqual({ notMoving: 1, moving: 1, movingOld: 1, noPosition: 1 });
    expect(report.vehicles.map((v) => v.status)).toEqual(["notMoving", "moving", "movingOld", "noPosition"]);
    expect(report.vehicles[1].speedKph).toBeCloseTo(55.56, 1);
    expect(report.vehicles[3].lat).toBeNull();
  });

  it("treats a 0,0 fix as no position", () => {
    expect(classifyMobileStatus({ speedKph: 0, fixMs: NOW, hasPosition: false }, NOW)).toBe("noPosition");
  });

  it("recognises the report by name", () => {
    expect(isMobileStatusReportName("Current Mobile Status Report")).toBe(true);
    expect(isMobileStatusReportName("Asset List Report")).toBe(false);
  });

  it("gives the whole pie to the statuses that have vehicles, and lists every vehicle once", () => {
    const slices = mobileStatusSlices({ notMoving: 107, moving: 5, movingOld: 1, noPosition: 0 });
    expect(slices.map((s) => s.key)).toEqual(["notMoving", "moving", "movingOld"]);
    expect(slices[0].from).toBe(0);
    expect(slices[2].to).toBeCloseTo(1, 9);
    const report = buildMobileStatusReport([{ registration: "UA 1", imei: "350000000000001", lat: null, speed: null, telemetryAtMs: null }], [], NOW);
    expect(report).toMatchObject({ liveMissing: true, counts: { noPosition: 1 } });
    expect(mobileStatusTableRows(report, (v) => v)).toEqual([["No position received", "UA 1", "", "", "", "", ""]]);
  });
});
