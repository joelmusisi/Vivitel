import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { LATEST_TELEMETRY_SQL, lastDriveSql, resolveLastTrip } from "./lastTrip";
import { toPositionalSql } from "./vpsWorkerStorage";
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

// Loaded at run time: the deploy check's test runner does not know this built-in module by import.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

describe("fleet list queries", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE assets (id TEXT, tenant_id TEXT);
    CREATE TABLE telemetry_events (id TEXT, tenant_id TEXT, asset_id TEXT, imei TEXT, created_at TEXT, data TEXT, PRIMARY KEY (id, tenant_id));
    INSERT INTO assets VALUES ('a', 't'), ('b', 't'), ('c', 't');`);
  const add = db.prepare("INSERT INTO telemetry_events VALUES (?, ?, ?, '', ?, ?)");
  [["1", "t", "a", "2026-01-01", 50], ["2", "t", "a", "2026-01-02", 0], ["3", "t", "b", "2026-01-03", 0], ["4", "other", "a", "2026-01-09", 50], ["2", "other", "a", "2026-01-08", 50]].forEach(
    ([id, tenant, asset, at, speed]) => add.run(id, tenant, asset, at, JSON.stringify({ data: { speed } }))
  );

  it("reads the newest record of each vehicle of this site only", () => {
    const query = toPositionalSql(LATEST_TELEMETRY_SQL, ["t"]);
    const rows = db.prepare(query.sql).all(...(query.params as string[])) as any[];
    expect(rows.map((row) => [row.asset_id, row.created_at])).toEqual([["a", "2026-01-02"], ["b", "2026-01-03"]]);
  });
  it("finds the last drive, and nothing for a vehicle that never drove", () => {
    const rows = db.prepare(lastDriveSql(3)).all("t", "a", "b", "c") as any[];
    expect(rows.map((row) => [row.assetId, row.at])).toEqual([["a", "2026-01-01"], ["b", null], ["c", null]]);
  });
});
