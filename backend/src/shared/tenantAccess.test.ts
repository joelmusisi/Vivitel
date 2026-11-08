import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  filterOperationalBody,
  findOwnedDevice,
  isReservedKvKey,
  kvAccessDenial,
  parseKvScope,
  rowInSiteScope,
  rowsInWriteBody,
  tenantSeparatedKvKey
} from "./tenantAccess";
import {
  alertInSite,
  buildRealtimeScope,
  clampSocketSite,
  encodeAllowedSites,
  parseAllowedSites
} from "../realtime/realtimeScope";

const north = { siteNames: ["North Yard"] };
const all = { siteNames: null };

describe("site filtering of operational rows", () => {
  const body = {
    assets: [
      { id: "a1", site: "North Yard" },
      { id: "a2", site: "South Depot" },
      { id: "a3" }
    ],
    groups: [{ id: "g1" }, { id: "g2", site: "South Depot" }, { id: "g3", site: "north-yard" }],
    bindings: [{ id: "b1", site: "South Depot" }, { id: "b2", site: "North Yard" }],
    cameras: [{ cameraId: "c1", site: "South Depot" }],
    count: 3,
    tenantId: "d:o:db"
  };

  it("keeps only the caller's sites; assets without a site are dropped", () => {
    const out = filterOperationalBody(body, north) as any;
    expect(out.assets.map((row: any) => row.id)).toEqual(["a1"]);
    expect(out.groups.map((row: any) => row.id)).toEqual(["g1", "g3"]);
    expect(out.bindings.map((row: any) => row.id)).toEqual(["b2"]);
    expect(out.cameras).toEqual([]);
    expect(out.tenantId).toBe("d:o:db");
  });

  it("leaves tenant-wide callers untouched", () => {
    expect(filterOperationalBody(body, all)).toBe(body);
  });

  it("hides a single row on another site", () => {
    expect(filterOperationalBody({ asset: { id: "a2", site: "South Depot" } }, north)).toBeNull();
    expect(filterOperationalBody({ asset: { id: "a1", site: "North Yard" } }, north)).toEqual({
      asset: { id: "a1", site: "North Yard" }
    });
  });

  it("matches site names the way the frontend tokens do", () => {
    expect(rowInSiteScope({ site: "NORTH  yard" }, north, { siteRequired: true })).toBe(true);
    expect(rowInSiteScope({ siteName: "North Yard" }, north, { siteRequired: true })).toBe(true);
  });

  it("collects the rows a write carries", () => {
    expect(rowsInWriteBody({ id: "a1", site: "x" })).toEqual([{ id: "a1", site: "x" }]);
    expect(rowsInWriteBody({ assets: [{ id: "a1" }, { id: "a2" }] })).toHaveLength(2);
    expect(rowsInWriteBody([{ id: "a1" }, null])).toEqual([{ id: "a1" }]);
    expect(rowsInWriteBody(null)).toEqual([]);
  });
});

describe("/kv key access", () => {
  const user = { isAdmin: false, checkedTenant: "dealer:org:db-a", allowedTenants: ["dealer:org:db-a"], siteNames: null };

  it.each([
    "auth:userSession:forged",
    "auth:session:forged",
    "auth:admin:passwordHash",
    "AUTH:admin:email",
    "share:live:token",
    "pat:index",
    "hierarchy:v1:global",
    "system:maintenance:v1",
    "rbac:invite:x",
    "vivi:shared-demo-tenant",
    "vivi:demo-access:user-1",
    "region:za:auth:session:x",
    "chat:index:dealer:org:db-a",
    "scoped-kv:libraries:notification:tenant:x:site:y"
  ])("refuses the server-internal key %s for everyone, admins included", (key) => {
    expect(isReservedKvKey(key)).toBe(true);
    expect(kvAccessDenial({ ...user, key })).toMatch(/reserved/);
    expect(kvAccessDenial({ ...user, isAdmin: true, key })).toMatch(/reserved/);
  });

  it.each([
    "libraries:firmware",
    "libraries:generic:firmware-library",
    "admin-modal:Users",
    "live-tracking:map-layers",
    "Track:default-options",
    "settings:siteTimeZones",
    "device-remote-actions:asset:1",
    "libraries:notification:tenant:dealer_org_db_a:site:north_yard",
    "fleet:drivers:tenant:global"
  ])("lets a signed-in user use the app key %s", (key) => {
    expect(isReservedKvKey(key)).toBe(false);
    expect(kvAccessDenial({ ...user, key })).toBeNull();
  });

  it("refuses another tenant's scoped key", () => {
    expect(kvAccessDenial({ ...user, key: "libraries:notification:tenant:dealer_org_db_b:site:x" })).toMatch(
      /another tenant/
    );
    expect(kvAccessDenial({ ...user, isAdmin: true, key: "libraries:notification:tenant:dealer_org_db_b" })).toBeNull();
  });

  it("accepts a tenant the user holds even when another one is selected", () => {
    expect(
      kvAccessDenial({
        ...user,
        checkedTenant: "dealer:org:db-c",
        allowedTenants: ["dealer:org:db-a", "region:za:dealer:org:db-b"],
        key: "fleet:passengers:tenant:dealer_org_db_b:site:x"
      })
    ).toBeNull();
  });

  it("refuses a site key outside a site-limited user's sites", () => {
    const limited = { ...user, siteNames: ["North Yard"] };
    expect(kvAccessDenial({ ...limited, key: "libraries:location:tenant:dealer_org_db_a:site:north_yard" })).toBeNull();
    expect(kvAccessDenial({ ...limited, key: "libraries:location:tenant:dealer_org_db_a:site:south_depot" })).toMatch(
      /another site/
    );
  });

  it("needs a tenant for app keys unless the caller is a platform key", () => {
    expect(kvAccessDenial({ ...user, checkedTenant: "", key: "libraries:firmware" })).toMatch(/tenant is required/);
    expect(kvAccessDenial({ ...user, checkedTenant: "", isAdmin: true, key: "libraries:firmware" })).toBeNull();
  });

  it("keeps per-user keys to their owner", () => {
    const owner = { ...user, userId: "u1" };
    expect(kvAccessDenial({ ...owner, key: "user-prefs:journey-alerts:u1" })).toBeNull();
    expect(kvAccessDenial({ ...owner, key: "user-prefs:journey-alerts:u2" })).toMatch(/another user/);
  });

  it("stores shared app keys per tenant", () => {
    const stored = tenantSeparatedKvKey("libraries:firmware", "dealer:org:db-a");
    expect(stored).toBe("libraries:firmware:tenant:dealer_org_db_a");
    expect(tenantSeparatedKvKey("libraries:firmware", "dealer:org:db-b")).not.toBe(stored);
    expect(tenantSeparatedKvKey("settings:siteTimeZones", "region:za:dealer:org:db-a")).toBe(
      "settings:siteTimeZones:tenant:dealer_org_db_a"
    );
    expect(tenantSeparatedKvKey("control:contacts:tenant:global:site:x", "d:o:db")).toBe(
      "control:contacts:tenant:d_o_db:site:x"
    );
  });

  it("leaves tenant-named, per-user and tenantless keys as sent", () => {
    const named = "libraries:location:tenant:d_o_db:site:north";
    expect(tenantSeparatedKvKey(named, "d:o:db")).toBe(named);
    expect(tenantSeparatedKvKey("user-prefs:journey-alerts:u1", "d:o:db")).toBe("user-prefs:journey-alerts:u1");
    expect(tenantSeparatedKvKey("libraries:firmware", "")).toBe("libraries:firmware");
  });

  it("parses tenant and site tokens", () => {
    expect(parseKvScope("fleet:drivers:tenant:D-1:site:North Yard")).toEqual({ tenantToken: "d_1", siteToken: "north_yard" });
    expect(parseKvScope("libraries:firmware")).toBeNull();
  });
});

describe("device ownership", () => {
  const assets = [
    { id: "a1", imei: "861111", site: "North Yard" },
    { id: "a2", imei: "862222", site: "South Depot", cameraSerial: "CAM-2" },
    { id: "a3", imei: "863333" }
  ];
  const cameras = [{ cameraId: "CAM-9", site: "" }];

  it("finds the tenant's device by imei, camera serial or id", () => {
    expect(findOwnedDevice("861111", assets, cameras, all)?.id).toBe("a1");
    expect(findOwnedDevice("CAM-2", assets, cameras, all)?.id).toBe("a2");
    expect(findOwnedDevice("CAM-9", assets, cameras, all)).toEqual(cameras[0]);
  });

  it("refuses a device that is not in the tenant", () => {
    expect(findOwnedDevice("999999", assets, cameras, all)).toBeNull();
    expect(findOwnedDevice("", assets, cameras, all)).toBeNull();
  });

  it("refuses a device on another site for a site-limited user", () => {
    expect(findOwnedDevice("861111", assets, cameras, north)?.id).toBe("a1");
    expect(findOwnedDevice("862222", assets, cameras, north)).toBeNull();
    expect(findOwnedDevice("863333", assets, cameras, north)).toBeNull();
  });
});

describe("realtime sockets for site-limited users", () => {
  const assets = [
    { imei: "1", traccarDeviceId: 11, site: "North Yard" },
    { imei: "2", traccarDeviceId: 22, site: "South Depot" }
  ];

  it("keeps a socket on the user's own sites", () => {
    expect(clampSocketSite("South Depot", ["North Yard"])).toBe("");
    expect(clampSocketSite("north yard", ["North Yard"])).toBe("north yard");
    expect(clampSocketSite("South Depot", null)).toBe("South Depot");
  });

  it("never scopes in devices on other sites", () => {
    expect([...buildRealtimeScope(assets, [], "", ["North Yard"]).deviceIds]).toEqual([11]);
    expect([...buildRealtimeScope(assets, [], "", null).deviceIds]).toEqual([11, 22]);
  });

  it("drops alerts from other sites", () => {
    expect(alertInSite({ site: "South Depot" }, "", ["North Yard"])).toBe(false);
    expect(alertInSite({ site: "North Yard" }, "", ["North Yard"])).toBe(true);
  });

  it("reads the Worker's header and narrows when it is unreadable", () => {
    expect(parseAllowedSites(encodeAllowedSites(["North Yard", "Dépôt Sud"]))).toEqual(["North Yard", "Dépôt Sud"]);
    expect(parseAllowedSites(undefined)).toBeNull();
    expect(parseAllowedSites("%%%")).toEqual([]);
  });
});

describe("Worker wiring", () => {
  const source = readFileSync(new URL("../worker.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const between = (from: string, to: string) => {
    const start = source.indexOf(from);
    expect(start).toBeGreaterThan(0);
    return source.slice(start, source.indexOf(to, start));
  };

  it("applies a rights change within 3 seconds", () => {
    expect(source).toContain("const OPERATIONAL_ACCESS_TTL_MS = 3_000;");
  });

  it("checks rights without writing to D1 or KV", () => {
    const fn = between("async function readOperationalAccess(", "\n}\n");
    expect(fn).not.toMatch(/INSERT|UPDATE|DELETE|\.run\(|kvPut|ViviTEL\.put|ensureTenantGrantsFromSiteAssignments|readRbacActorContext/);
  });

  it("uses the read-only check on every operational gate", () => {
    const operational = between("if (isOperationalD1Path(url.pathname)) {", "switch (url.pathname) {");
    expect(operational).toContain("readOperationalAccess(request, env, tenantId)");
    expect(operational).toContain("operationalWriteOutsideSites(");
    expect(operational).toContain("scopeOperationalResponse(proxied, siteScope)");
    expect(operational).not.toContain("readRbacActorContext");

    const device = between("if (isCameraDeviceVpsPath(url.pathname)) {", "if (isOperationalD1Path(url.pathname)) {");
    expect(device.indexOf("findOwnedDevice(")).toBeGreaterThan(0);
    expect(device.indexOf("findOwnedDevice(")).toBeLessThan(device.indexOf("proxyOperationalRequestToVps("));

    const kv = between('if (url.pathname.startsWith("/kv/")) {', "return notFound();");
    expect(kv.indexOf("kvAccessDenial(")).toBeGreaterThan(0);
    expect(kv.indexOf("kvAccessDenial(")).toBeLessThan(kv.indexOf('if (request.method === "POST")'));
    // Saves only ever go to the tenant's own key; the shared row is read-only.
    expect(kv).toContain("kvPutWithVpsFallback(env, kvStoredKey, payloadText, tenantId)");
    expect(kv).not.toContain("kvPutWithVpsFallback(env, key,");

    const ws = between('if (wsPath === "/ws" || wsPath === "/stream/ws" || wsPath === "/realtime/ws") {', 'if (wsPath === "/realtime/ping")');
    expect(ws).toContain("readOperationalAccess(authedRequest, env, tenantId)");
    expect(ws.match(/encodeAllowedSites\(wsAccess\.siteNames\)/g)).toHaveLength(2);
  });
});
