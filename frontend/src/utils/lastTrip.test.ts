import { describe, expect, it } from "vitest";
import { dropInventedLastTrips } from "./lastTripCache";
import { applyTraccarLiveSnapshotToAsset } from "./traccarLive";

const snap = (speedKph: string, ignition?: boolean) =>
  ({ lat: 1, lng: 2, speedKph, ignition, fixTime: "2026-12-15T06:00:00.000Z", atMs: Date.parse("2026-12-15T06:00:00.000Z") }) as any;
const asset = { lastSeen: "2026-12-15T04:00:00.000Z", lastTrip: "2026-12-15T04:00:00.000Z" } as Record<string, unknown>;

const fakeStorage = () => {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    key: (index: number) => [...items.keys()][index] ?? null,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value)
  } as unknown as Storage;
};

describe("Last Trip on the page", () => {
  it("moves with a driving fix but not with a parked one", () => {
    expect(applyTraccarLiveSnapshotToAsset(asset, snap("0"))).toMatchObject({ lastTrip: asset.lastTrip, lastSeen: "2026-12-15T06:00:00.000Z" });
    expect(applyTraccarLiveSnapshotToAsset(asset, snap("40")).lastTrip).toBe("2026-12-15T06:00:00.000Z");
    expect(applyTraccarLiveSnapshotToAsset(asset, snap("0", true)).lastTrip).toBe("2026-12-15T06:00:00.000Z");
  });

  it("clears the dates saved by older versions once, then leaves saved dates alone", () => {
    const storage = fakeStorage();
    storage.setItem("vivi.assets:t", JSON.stringify([{ id: "1", lastTrip: "x" }]));
    dropInventedLastTrips(storage);
    expect(JSON.parse(storage.getItem("vivi.assets:t")!)[0].lastTrip).toBe("");
    storage.setItem("vivi.assets:t", JSON.stringify([{ id: "1", lastTrip: "y" }]));
    dropInventedLastTrips(storage);
    expect(JSON.parse(storage.getItem("vivi.assets:t")!)[0].lastTrip).toBe("y");
  });
});
