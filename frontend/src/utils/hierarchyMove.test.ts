import { describe, expect, it } from "vitest";
import type { HierarchyRoot } from "./api";
import { locateHierarchyItem, moveCountRows, moveTargets, placeTenantId } from "./hierarchyMove";

const tree: HierarchyRoot = {
  dealers: [
    {
      id: "d1",
      name: "Dealer One",
      organisations: [
        {
          id: "o1",
          name: "Org One",
          databases: [
            { id: "db1", name: "Fleet", sites: [{ id: "s1", name: "Depot" }] },
            { id: "db2", name: "Other", sites: [{ id: "s2", name: "depot" }] },
            { id: "db3", name: "Third", sites: [] }
          ]
        },
        { id: "o2", name: "Org Two", databases: [{ id: "db4", name: "fleet", sites: [] }] },
        { id: "o3", name: "Org Three", databases: [] }
      ]
    }
  ]
};

describe("move targets", () => {
  it("offers every database for a site, marking its own and same-named ones", () => {
    const item = locateHierarchyItem(tree, "site", "s1");
    expect(item).toMatchObject({ name: "Depot", dbId: "db1", orgId: "o1" });
    expect(moveTargets(tree, item).map((target) => [target.id, target.blocked])).toEqual([
      ["db1", "current"],
      ["db2", "name"],
      ["db3", ""],
      ["db4", ""]
    ]);
    expect(moveTargets(tree, item)[0].group).toBe("Dealer One › Org One");
  });

  it("offers every organisation for a database, marking its own and same-named ones", () => {
    const item = locateHierarchyItem(tree, "database", "db1");
    expect(moveTargets(tree, item).map((target) => [target.id, target.blocked])).toEqual([
      ["o1", "current"],
      ["o2", "name"],
      ["o3", ""]
    ]);
  });

  it("returns nothing for an unknown item", () => {
    expect(moveTargets(tree, locateHierarchyItem(tree, "site", "nope"))).toEqual([]);
  });
});

describe("move counts", () => {
  it("folds tables into readable rows and drops zeros", () => {
    expect(moveCountRows({ assets: 3, site_asset_seq: 1, kv_store: 2, worker_kv: 1, telemetry_events: 40, alerts: 0, rbac_user_sites: 2, odd_table: 1 })).toEqual([
      { label: "Telemetry", count: 40 },
      { label: "Assets", count: 3 },
      { label: "Settings and libraries", count: 3 },
      { label: "User rights", count: 2 },
      { label: "Odd table", count: 1 }
    ]);
  });

  it("builds the browser tenant key from a place", () => {
    expect(placeTenantId({ dealerId: "d1", orgId: "o1", dbId: "db1" })).toBe("d1:o1:db1");
  });
});
