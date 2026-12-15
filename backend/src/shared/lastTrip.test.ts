import { describe, expect, it } from "vitest";
import { resolveLastTrip } from "./lastTrip";
import { streamaxPositionPatch } from "./trackerax/positions";

const DROVE = "2026-12-15T04:16:18.000Z";
const PARKED = "2026-12-15T06:21:35.000Z";

describe("Last Trip", () => {
  it("does not move when a parked vehicle reports", () => {
    expect(resolveLastTrip(DROVE, { at: PARKED, speed: 0, movement: "stationary" })).toBe(DROVE);
  });
  it("advances to a driving fix", () => {
    expect(resolveLastTrip(DROVE, { at: PARKED, speed: 42 })).toBe(PARKED);
    expect(resolveLastTrip("", { at: PARKED, speed: 0, ignition: true })).toBe(PARKED);
  });
  it("uses recorded drives when nothing is stored, and stays empty when the vehicle never drove", () => {
    expect(resolveLastTrip("", { at: PARKED, speed: 0 }, DROVE)).toBe(DROVE);
    expect(resolveLastTrip("", { at: PARKED, speed: 0 })).toBe("");
  });
  it("saves Last Trip for a TrackerAX unit only while it drives", () => {
    const asset = { id: "a", imei: "00F1", devicePlatform: "streamax", platformDeviceId: "7", platformImei: "00F1", lastSeen: DROVE };
    const at = (speedKph: number) => new Map([["7", { platformImei: "00F1", positionAt: PARKED, latitude: 1, longitude: 2, speedKph }]]) as any;
    expect(streamaxPositionPatch(asset, at(40))).toMatchObject({ lastTrip: PARKED });
    expect(streamaxPositionPatch(asset, at(0))).not.toHaveProperty("lastTrip");
  });
});
