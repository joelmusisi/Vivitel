import { describe, expect, it } from "vitest";
import { planMissingAssetIds } from "./assets";
import { summarizeTelemetryFaults } from "./telemetry-summary";

const row = (id: string, site: string, assetId: number, updatedAt = "2026-01-01T00:00:00.000Z") => ({
  id,
  data: { id, site, assetId } as Record<string, unknown>,
  updatedAt
});

const idsAfter = (rows: ReturnType<typeof row>[], counters?: Map<string, number>) => {
  const updates = new Map(planMissingAssetIds(rows, counters).updates.map((u) => [u.id, Number(u.data.assetId)]));
  return Object.fromEntries(rows.map((r) => [r.id, updates.get(r.id) ?? r.data.assetId]));
};

describe("planMissingAssetIds", () => {
  it("never changes an existing Asset ID, even with gaps or a site move", () => {
    const rows = [row("a1", "Site A", 1), row("a3", "Site A", 3), row("moved", "Site A", 7), row("b1", "Site B", 1)];
    expect(planMissingAssetIds(rows).updates).toEqual([]);
  });

  it("gives a new asset the next number in its own site only, oldest first", () => {
    const rows = [
      row("a1", "Site A", 1),
      row("a2", "Site A", 2),
      row("b1", "Site B", 1),
      row("newer", "Site B", 0, "2026-03-01T00:00:00.000Z"),
      row("new", "Site B", 0, "2026-02-01T00:00:00.000Z"),
      row("c-first", "Site C", 0)
    ];
    expect(idsAfter(rows)).toEqual({ a1: 1, a2: 2, b1: 1, newer: 3, new: 2, "c-first": 1 });
  });

  it("does not reuse a deleted asset's ID when the site counter is higher", () => {
    const rows = [row("a1", "Site A", 1), row("new", "Site A", 0)];
    const result = planMissingAssetIds(rows, new Map([["site a", 5]]));
    expect(result.updates.map((u) => u.data.assetId)).toEqual([5]);
    expect(result.nextBySite.get("site a")).toBe(6);
  });

  it("matches sites case-insensitively", () => {
    expect(idsAfter([row("a1", "Site A", 4), row("new", "site a ", 0)])).toEqual({ a1: 4, new: 5 });
  });
});

describe("summarizeTelemetryFaults", () => {
  it("lists DTC codes and a fault alarm", () => {
    expect(summarizeTelemetryFaults("P0301 P0420", "fault")).toBe("P0301, P0420, Fault");
    expect(summarizeTelemetryFaults(undefined, "overspeed")).toBe("");
  });
});
