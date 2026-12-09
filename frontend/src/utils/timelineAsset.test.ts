import { describe, expect, it } from "vitest";
import { findTimelineAsset, noTimelineTripsMessage } from "./timelineAsset";

const truck = { id: "1", assetDescription: "Truck", registration: "ABC 12", imei: "861000000000001" };
const trailer = { id: "2", assetDescription: "Trailer", registration: "ABC 123", imei: "861000000000002" };
const unnamed = { id: "3", registration: "", imei: "861000000000003" };

describe("the asset behind the trip timeline", () => {
  it("never picks an asset without a registration for another vehicle", () => {
    expect(findTimelineAsset([unnamed, truck], { registration: "ABC 12" })).toBe(truck);
    expect(findTimelineAsset([unnamed], { registration: "ABC 12", label: "Truck - ABC 12" })).toBeUndefined();
  });

  it("prefers the exact registration to one that only contains it", () => {
    expect(findTimelineAsset([trailer, truck], { registration: "abc 12" })).toBe(truck);
    expect(findTimelineAsset([truck, trailer], { registration: "ABC 123" })).toBe(trailer);
  });

  it("goes by IMEI first, and finds nothing for an asset of another site", () => {
    expect(findTimelineAsset([truck, trailer], { imei: "861000000000002", registration: "ABC 12" })).toBe(trailer);
    expect(findTimelineAsset([truck, trailer], { registration: "XYZ 9", label: "Van - XYZ 9" })).toBeUndefined();
  });

  it("says what is really wrong", () => {
    expect(noTimelineTripsMessage(truck, "ABC 12")).toMatch(/No trips found/);
    expect(noTimelineTripsMessage(null, "ABC 12")).toMatch(/ABC 12 was not found in this site/);
    expect(noTimelineTripsMessage({ imei: "" }, "x")).toMatch(/has no device IMEI/);
    expect(noTimelineTripsMessage({ imei: "12345" }, "x")).toMatch(/not valid/);
    expect(noTimelineTripsMessage({ imei: "00D203ADD3", devicePlatform: "streamax" }, "x")).toMatch(/not linked yet/);
    expect(noTimelineTripsMessage({ imei: "00D203ADD3", devicePlatform: "streamax", platformDeviceId: 5 }, "x")).toMatch(/No trips found/);
  });
});
