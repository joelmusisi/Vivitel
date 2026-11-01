import { describe, expect, it } from "vitest";
import { databaseTenantAliases, resolveRightsTenantId, roleTenantCovers } from "./rightsTenant";

// Same prefix rules as worker.ts actorCanAccessTenantId.
const canAccess = (allowed: string[], tenantId: string) =>
  allowed.some((a) => a === tenantId || tenantId.startsWith(`${a}:`) || a.startsWith(`${tenantId}:`));

describe("rights tenant resolution", () => {
  it("moves a real login off a stale database to the one holding the user's current role", () => {
    // Created on dealer:org:old with Basic User; an admin then moved the role to dealer:org:riham.
    // The browser still sends the old database (restored hierarchy), which remains a plain grant.
    const resolved = resolveRightsTenantId({
      requestedTenantId: "dealer:org:old",
      allowedTenants: ["dealer:org:old", "dealer:org:riham"],
      roleTenantIds: ["dealer:org:riham"],
      canAccess
    });
    expect(resolved).toBe("dealer:org:riham");
  });

  it("gives real login and impersonation the same database whatever the browser hint", () => {
    const base = { allowedTenants: ["a:b:old", "a:b:new"], roleTenantIds: ["a:b:new"], canAccess };
    const realLogin = resolveRightsTenantId({ ...base, requestedTenantId: "a:b:old" });
    const noHint = resolveRightsTenantId({ ...base, requestedTenantId: "" });
    const impersonation = resolveRightsTenantId({ ...base, requestedTenantId: "a:b:new" });
    expect(realLogin).toBe("a:b:new");
    expect(noHint).toBe("a:b:new");
    expect(impersonation).toBe("a:b:new");
  });

  it("keeps the requested database when the user has a role there", () => {
    expect(
      resolveRightsTenantId({
        requestedTenantId: "a:b:two",
        allowedTenants: ["a:b:one", "a:b:two"],
        roleTenantIds: ["a:b:one", "a:b:two"],
        canAccess
      })
    ).toBe("a:b:two");
  });

  it("keeps databases under a dealer or org where the role is held", () => {
    expect(
      resolveRightsTenantId({
        requestedTenantId: "dealer:org:db9",
        allowedTenants: ["dealer"],
        roleTenantIds: ["dealer"],
        canAccess
      })
    ).toBe("dealer:org:db9");
  });

  it("matches roles stored under legacy short database ids", () => {
    expect(roleTenantCovers("db1", "dealer:org:db1")).toBe(true);
    expect(roleTenantCovers("org:db1", "dealer:org:db1")).toBe(true);
    expect(roleTenantCovers("db2", "dealer:org:db1")).toBe(false);
    expect(databaseTenantAliases("d:o:x")).toEqual(["d:o:x", "x", "o:x"]);
  });

  it("falls back to the first allowed database when the hint is not allowed", () => {
    expect(
      resolveRightsTenantId({
        requestedTenantId: "other:db",
        allowedTenants: ["a:b:one", "a:b:two"],
        roleTenantIds: [],
        canAccess
      })
    ).toBe("a:b:one");
  });

  it("leaves accounts without any role on the requested database", () => {
    expect(
      resolveRightsTenantId({
        requestedTenantId: "a:b:two",
        allowedTenants: ["a:b:one", "a:b:two"],
        roleTenantIds: [],
        canAccess
      })
    ).toBe("a:b:two");
  });
});
