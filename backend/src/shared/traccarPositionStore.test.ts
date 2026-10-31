import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { createTraccarPositionStore, parseForwardedTraccarPosition } from "./traccarPositionStore";

const Database = require("better-sqlite3");

describe("parseForwardedTraccarPosition", () => {
  it("reads Traccar url-forwarder placeholders", () => {
    const p = parseForwardedTraccarPosition({
      deviceId: "21",
      fixTime: "1792800000000",
      lat: "0.3476",
      lon: "32.5825",
      speed: "21.5",
      course: "90",
      attributes: JSON.stringify({ motion: true, ignition: true, totalDistance: 123456.7 })
    });
    expect(p).toMatchObject({ deviceId: 21, fixMs: 1792800000000, lat: 0.3476, speed: 21.5, motion: true, ignition: true, totalDistance: 123456.7 });
  });

  it("rejects rows without a position", () => {
    expect(parseForwardedTraccarPosition({ deviceId: "21", fixTime: "1792800000000" })).toBeNull();
    expect(parseForwardedTraccarPosition({ deviceId: "x", fixTime: "1", lat: "1", lon: "1" })).toBeNull();
  });
});

describe("createTraccarPositionStore", () => {
  const base = { deviceId: 21, lat: 0.3, lon: 32.5, speed: 10, motion: true };

  it("ignores duplicates and reads ranges in order", () => {
    const store = createTraccarPositionStore(Database, ":memory:");
    expect(store.insert([{ ...base, fixMs: 2_000 }, { ...base, fixMs: 1_000 }, { ...base, fixMs: 1_000 }])).toBe(2);
    expect(store.readRange(21, 0, 5_000).map((p) => p.fixMs)).toEqual([1_000, 2_000]);
    expect(store.coverage([21, 22])).toEqual({ "21": { firstMs: 1_000, lastMs: 2_000 }, "22": { firstMs: null, lastMs: null } });
  });

  it("treats Traccar's 10 ms duplicate of a fix as the same position", () => {
    const store = createTraccarPositionStore(Database, ":memory:");
    expect(store.insert([{ ...base, fixMs: 1792482758000 }, { ...base, fixMs: 1792482758010 }])).toBe(1);
  });

  it("archives old days to B2 and deletes only after a successful upload", async () => {
    const store = createTraccarPositionStore(Database, ":memory:");
    const old = Date.UTC(2020, 0, 5, 10);
    store.insert([{ ...base, fixMs: old }, { ...base, fixMs: old + 60_000 }, { ...base, fixMs: Date.now() }]);

    expect(await store.archiveOlderThan(90, async () => false, gzipSync)).toBe(0);
    expect(store.stats().positions).toBe(3);

    const uploaded: string[] = [];
    expect(await store.archiveOlderThan(90, async (key) => { uploaded.push(key); return true; }, gzipSync)).toBe(1);
    expect(uploaded).toEqual(["traccar-positions/21/2020-01-05.jsonl.gz"]);
    expect(store.stats().positions).toBe(1);
  });
});
