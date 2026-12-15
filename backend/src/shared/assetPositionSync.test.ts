import { createRequire } from "node:module";
import { beforeEach, describe, expect, it } from "vitest";
import { createAssetPositionSync } from "./assetPositionSync";
import { createTraccarPositionStore } from "./traccarPositionStore";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const NOW = Date.parse("2026-12-15T12:00:00Z");
const fix = (deviceId: number, time: string, speedKnots: number, ignition: boolean | null = null) =>
  ({ deviceId, fixMs: Date.parse(time), lat: 1, lon: 2, speed: speedKnots, course: 0, motion: null, ignition, totalDistance: null, address: null }) as any;

describe("vehicle records follow forwarded positions", () => {
  let db: InstanceType<typeof DatabaseSync>;
  const save = (id: string, tenant: string, data: object) =>
    db.prepare("INSERT INTO assets VALUES (?, ?, ?, '')").run(id, tenant, JSON.stringify(data));
  const read = (id: string, tenant = "t") =>
    JSON.parse((db.prepare("SELECT data FROM assets WHERE id = ? AND tenant_id = ?").get(id, tenant) as any).data);

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE assets (id TEXT, tenant_id TEXT, data TEXT, updated_at TEXT, PRIMARY KEY (id, tenant_id))");
  });

  it("keeps the last drive when the vehicle has since parked, and leaves other fields alone", () => {
    save("a", "t", { traccarDeviceId: 7, registration: "UA 1", lastTrip: "2026-12-15T08:00:00Z", lastSeen: "2026-12-15T08:00:00Z" });
    const sync = createAssetPositionSync(db, () => NOW);
    sync.add([fix(7, "2026-12-15T11:00:00Z", 30), fix(7, "2026-12-15T11:30:00Z", 0, false)]);
    expect(sync.flush()).toBe(1);
    expect(read("a")).toMatchObject({
      registration: "UA 1", lastTrip: "2026-12-15T11:00:00.000Z", lastSeen: "2026-12-15T11:30:00.000Z", speed: 0, movement: "stationary"
    });
    expect(sync.flush()).toBe(0);
  });

  it("never goes back to an older position, and ignores a tracker clock set in the future", () => {
    save("a", "t", { traccarDeviceId: 7, lastSeen: "2026-12-15T11:00:00Z", lastTrip: "2026-12-15T11:00:00Z" });
    const sync = createAssetPositionSync(db, () => NOW);
    sync.add([fix(7, "2026-12-15T09:00:00Z", 30), fix(7, "2027-12-15T09:00:00Z", 30)]);
    expect(sync.flush()).toBe(0);
    expect(read("a").lastSeen).toBe("2026-12-15T11:00:00Z");
  });

  it("updates only the vehicle holding that tracker, not Streamax or standalone units", () => {
    save("a", "t", { traccarDeviceId: 7 });
    save("a", "other", { traccarDeviceId: 8 });
    save("s", "t", { traccarDeviceId: 7, devicePlatform: "streamax" });
    save("c", "t", { traccarDeviceId: 7, standaloneMode: "yes" });
    const sync = createAssetPositionSync(db, () => NOW);
    sync.add([fix(7, "2026-12-15T11:00:00Z", 30)]);
    expect(sync.flush()).toBe(1);
    expect(read("a").speed).toBeCloseTo(55.6, 1);
    expect(read("a", "other").lastSeen).toBeUndefined();
    expect(read("s").lastSeen).toBeUndefined();
    expect(read("c").lastSeen).toBeUndefined();
  });
});

describe("start-up catch-up reads", () => {
  it("returns only the newest position and the newest drive", () => {
    const mem = new DatabaseSync(":memory:") as any;
    mem.transaction = (fn: any) => fn;
    const store = createTraccarPositionStore(function () { return mem; } as any, ":memory:");
    const at = (m: number) => new Date(NOW - m * 60_000).toISOString();
    store.insert([fix(7, at(50), 30), fix(7, at(40), 2, false), fix(7, at(30), 0, true), fix(7, at(20), 0, false), fix(7, at(10), 0, false)]);
    const rows = store.readLatest(7, NOW - 3_600_000, 2.7);
    expect(rows.map((r) => r.fixMs)).toEqual([NOW - 10 * 60_000, NOW - 30 * 60_000]);
    expect(store.readLatest(7, NOW, 2.7)).toEqual([]);
  });
});
