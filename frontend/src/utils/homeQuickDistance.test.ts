import { describe, expect, it } from "vitest";
import { storeCoversRangeStart } from "./homeRangeMetrics";

const from = Date.parse("2026-12-16T21:00:00Z");

describe("storeCoversRangeStart", () => {
  it("accepts vehicles whose history starts before the range, and ones that never reported", () => {
    expect(storeCoversRangeStart({ "1": { firstMs: from - 1 }, "2": { firstMs: null } }, ["1", "2", "3"], from)).toBe(true);
  });
  it("refuses when one vehicle's history starts inside the range, because the total would be too low", () => {
    expect(storeCoversRangeStart({ "1": { firstMs: from - 1 }, "2": { firstMs: from + 3_600_000 } }, ["1", "2"], from)).toBe(false);
  });
  it("refuses when the store has nothing", () => {
    expect(storeCoversRangeStart({}, ["1"], from)).toBe(false);
  });
});
