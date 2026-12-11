import { describe, expect, it } from "vitest";
import { addPlaces, permissionsOfGroup, roleNeedsWholeDatabase } from "./groupPermissions";
import { assignmentToScopes, buildScopeTree, flattenScopes, scopesToAssignment, toggleScope } from "./scopeTree";
import { resolveEditSaveTenantId, scopesOutsideTree } from "./userAssignmentScope";
import type { Dealer } from "./types";

const site = (id: string) => ({ id, name: id.toUpperCase() });
const dealers: Dealer[] = [
  {
    id: "d1",
    name: "D1",
    organisations: [
      { id: "o1", name: "O1", databases: [{ id: "a", name: "A", sites: [site("s1"), site("s2")] }, { id: "ab", name: "AB", sites: [site("s3")] }] }
    ]
  },
  { id: "d2", name: "D2", organisations: [{ id: "o2", name: "O2", databases: [{ id: "c", name: "C", sites: [] }] }] }
];
const A = "d1:o1:a";
const AB = "d1:o1:ab";

describe("choosing places in the hierarchy", () => {
  it("drops places below one that is chosen, and nothing that only starts the same", () => {
    expect(toggleScope([`${A}|s1`, AB], A)).toEqual([AB, A]);
    expect(toggleScope([A, AB, "d2"], "d1")).toEqual(["d2", "d1"]);
    expect(toggleScope(["d1"], "d1")).toEqual([]);
  });

  it("narrows a chosen place to the single site ticked below it", () => {
    for (const above of ["d1", "d1:o1", A]) {
      const chosen = toggleScope(["d2", above], `${A}|s1`);
      expect(chosen).toEqual(["d2", `${A}|s1`]);
      expect(scopesToAssignment(chosen.slice(1), dealers)).toEqual({
        tenantIds: [A],
        siteAssignments: [{ tenantId: A, siteId: "s1", siteName: "S1" }]
      });
    }
    expect(toggleScope([`${A}|s1`], `${A}|s2`)).toEqual([`${A}|s1`, `${A}|s2`]);
  });

  it("moves a hidden level's content up", () => {
    const tree = buildScopeTree(dealers, { showDealer: false, showOrganisation: true, showDatabase: false });
    expect(tree.map((node) => node.name)).toEqual(["O1", "O2"]);
    expect(tree[0].children.map((node) => node.key)).toEqual([`${A}|s1`, `${A}|s2`, `${AB}|s3`]);
  });

  it("stores a dealer as its databases, a database in full and a site as a limit, and reads them back", () => {
    expect(scopesToAssignment(["d1"], dealers)).toEqual({ tenantIds: [A, AB], siteAssignments: [] });
    const chosen = [AB, `${A}|s2`];
    const stored = scopesToAssignment(chosen, dealers);
    expect(stored).toEqual({ tenantIds: [A, AB], siteAssignments: [{ tenantId: A, siteId: "s2", siteName: "S2" }] });
    expect(assignmentToScopes(stored.tenantIds, stored.siteAssignments).sort()).toEqual([...chosen].sort());
  });

  it("keeps stored places that are not in the hierarchy on screen", () => {
    const stored = [{ tenantId: A, siteId: "old", siteName: "Old yard" }];
    expect(scopesOutsideTree([A, "x:y:z", `${A}|old`, "default"], dealers, stored)).toEqual([
      { key: "x:y:z", tenantId: "x:y:z", siteId: "", siteName: "" },
      { key: `${A}|old`, tenantId: A, siteId: "old", siteName: "Old yard" }
    ]);
  });
});

describe("security group permissions", () => {
  it("groups roles by place and only adds places that are new", () => {
    const rows = ["r1", "r2"].map((roleId) => ({ groupId: "g", scopeId: A, siteId: "", roleId }));
    const current = permissionsOfGroup([...rows, { groupId: "other", scopeId: AB, siteId: "", roleId: "r1" }], "g");
    expect(current).toEqual([{ scopeId: A, siteId: "", siteName: "", roleIds: ["r1", "r2"] }]);
    const nodes = new Map(flattenScopes(buildScopeTree(dealers)).map((node) => [node.key, node]));
    const { next, added } = addPlaces(current, [A, `${AB}|s3`], nodes);
    expect(added).toEqual([`${AB}|s3`]);
    expect(next).toEqual([...current, { scopeId: AB, siteId: "s3", siteName: "S3", roleIds: [] }]);
  });

  it("knows which roles need a whole database", () => {
    expect(["Admin", "Database Support", "Advanced User", "Basic User", "Dispatcher"].map((name) => roleNeedsWholeDatabase({ name }))).toEqual([
      true,
      true,
      false,
      false,
      false
    ]);
  });
});

describe("resolveEditSaveTenantId", () => {
  it("keeps the user on their existing tenant so extra assignments can be written", () => {
    expect(
      resolveEditSaveTenantId({
        editingUserTenantId: "d1:o1:db1",
        activeTenantId: "d1:o1:db1",
        resolvedRoleTenantId: "d1:o2:db2",
        assignmentTenantIds: ["d1:o2:db2", "d1:o1:db1"],
        siteTenantIds: ["d1:o2:db2"]
      })
    ).toBe("d1:o1:db1");
  });
});
