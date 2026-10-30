import { describe, expect, it } from "vitest";
import { buildTraccarFixAssetPatch } from "./traccarFix";

const asset = {
  id: "kdx-123",
  imei: "350000000000001",
  attributes: { configGroup: "Fleet A", fuelFormula: "x*2" },
  lastSeen: "2026-10-30T10:00:00.000Z",
  lastPosition: "2026-10-30T09:00:00.000Z"
};

const fix = (createdAt: string) => ({
  id: "350000000000001",
  imei: "350000000000001",
  deviceId: "42",
  lat: 0.31,
  lng: 32.58,
  speed: 0,
  ignition: undefined,
  locationName: "",
  attributes: { ignition: false, sat: 9 },
  raw: { id: 1 },
  lastSeen: createdAt,
  lastPosition: createdAt
});

describe("buildTraccarFixAssetPatch", () => {
  it("ignores a fix that is not newer than what the asset shows", () => {
    expect(buildTraccarFixAssetPatch(asset, fix("2026-10-30T10:00:00.000Z"), "2026-10-30T10:00:00.000Z")).toBeNull();
    expect(buildTraccarFixAssetPatch(asset, fix("2026-10-30T08:00:00.000Z"), "2026-10-30T08:00:00.000Z")).toBeNull();
  });

  it("patches a newer fix onto the asset without touching its configuration attributes", () => {
    const at = "2026-10-31T07:30:00.000Z";
    const patch = buildTraccarFixAssetPatch(asset, fix(at), at);
    expect(patch).toEqual({ id: "kdx-123", imei: "350000000000001", lat: 0.31, lng: 32.58, speed: 0, lastSeen: at, lastPosition: at });
    expect(patch).not.toHaveProperty("attributes");
    expect(patch).not.toHaveProperty("raw");
    expect(patch).not.toHaveProperty("deviceId");
  });

  it("accepts the first fix for an asset that has never reported", () => {
    const at = "2026-10-31T07:30:00.000Z";
    expect(buildTraccarFixAssetPatch({ id: "a1", imei: "1" }, fix(at), at)).toMatchObject({ id: "a1", imei: "1", lastSeen: at });
  });

  it("skips fixes without an asset id or a valid time", () => {
    expect(buildTraccarFixAssetPatch({ imei: "1" }, fix("2026-10-31T07:30:00.000Z"), "2026-10-31T07:30:00.000Z")).toBeNull();
    expect(buildTraccarFixAssetPatch(asset, fix("bad"), "not-a-date")).toBeNull();
  });
});
