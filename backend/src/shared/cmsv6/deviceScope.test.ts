import { afterEach, describe, expect, it } from "vitest";
import { cmsv6SessionCacheKey } from "./client";
import { buildCmsv6DeviceScope, checkCmsv6RequestScope, cmsv6DeviceLinks } from "./deviceScope";
import { handleCmsv6Request, type Cmsv6HandleInput } from "./handleRequest";
import { cmsv6ConfigKey } from "./storage";

const TENANT = "dealer:org:riham";
const OTHER_TENANT = "dealer:org:other";

// One CMSV6 login ("test2") that sees all four fleetscontrol cameras.
const ACCOUNT_VEHICLES = ["052040000933", "053020001022", "053020000769", "052049999997"].map((id) => ({ nm: id, id: `v-${id}`, dl: [{ id }] }));

const asset = (id: string, site: string, extra: Record<string, unknown> = {}) => ({
  id: `asset-cam-${id}`,
  standaloneMode: "yes",
  cameraSerial: id,
  registration: id,
  site,
  ...extra
});

const ASSETS = [
  asset("052040000933", "Riham Demo"),
  asset("053020001022", "Riham Demo"),
  asset("053020000769", "Kampala Yard"),
  { id: "asset-truck-1", standaloneMode: "no", imei: "052049999997", site: "Riham Demo" }
];

function memoryKv() {
  const store = new Map<string, string>();
  for (const site of ["Riham Demo", "Kampala Yard"]) {
    store.set(
      cmsv6ConfigKey(TENANT, site),
      JSON.stringify({ site, enabled: true, baseUrl: "https://fleetscontrol.com", account: "test2", password: "secret", mediaHost: "fleetscontrol.com", mediaPort: 6604 })
    );
  }
  return { get: async (key: string) => store.get(key) ?? null, set: async (key: string, value: string) => void store.set(key, value) };
}

const calls: string[] = [];
function installPlatform() {
  calls.length = 0;
  (globalThis as any).fetch = async (url: string) => {
    const action = new URL(url).pathname.split("/").pop() ?? "";
    calls.push(action);
    const body = action.startsWith("StandardApiAction_login")
      ? { result: 0, jsession: "sess-1" }
      : action.startsWith("StandardApiAction_queryUserVehicle")
        ? { result: 0, vehicles: ACCOUNT_VEHICLES }
        : { result: 0, status: [{ id: "x", mlat: 0.3, mlng: 32.5, gt: "2026-11-03 10:00:00" }] };
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
}

afterEach(() => {
  delete (globalThis as any).fetch;
});

const request = (site: string, pathname: string, query: Record<string, string> = {}, extra: Partial<Cmsv6HandleInput> = {}) =>
  handleCmsv6Request({
    method: "GET",
    pathname,
    query,
    body: {},
    tenantId: TENANT,
    site,
    kv: memoryKv(),
    actor: { userId: "u1", email: "ops@example.com" },
    allowDefaultLogin: false,
    deviceScope: async () => buildCmsv6DeviceScope(ASSETS, site),
    ...extra
  });

describe("CMSV6 site isolation", () => {
  it("builds a site's scope from its own standalone assets only", () => {
    const scope = buildCmsv6DeviceScope(ASSETS, "Riham Demo");
    expect([...scope.deviceIds].sort()).toEqual(["52040000933", "53020001022"]);
    // The Traccar tracker in the same site and Kampala's camera are not in it.
    expect(scope.deviceIds.has("52049999997")).toBe(false);
    expect(scope.deviceIds.has("53020000769")).toBe(false);
  });

  it("adds the 808 camera beside a tracker by its serial number, not the tracker's IMEI", () => {
    const truck = { id: "t", standaloneMode: "no", imei: "356307042441013", site: "Riham Demo", cameraSerial: "0530200011", videoPlatform: "808", videoDeviceSerial: "0530200011" };
    expect([...buildCmsv6DeviceScope([truck], "Riham Demo").deviceIds]).toEqual(["530200011"]);
    expect(buildCmsv6DeviceScope([{ ...truck, videoPlatform: "streamax" }], "Riham Demo").deviceIds.size).toBe(0);
  });

  it("gives two sites on one CMSV6 account only their own vehicles", async () => {
    installPlatform();
    const riham = await request("Riham Demo", "/cmsv6/vehicles");
    const kampala = await request("Kampala Yard", "/cmsv6/vehicles");
    expect((riham.body.vehicles as any[]).map((row) => row.devIdno).sort()).toEqual(["052040000933", "053020001022"]);
    expect((kampala.body.vehicles as any[]).map((row) => row.devIdno)).toEqual(["053020000769"]);
  });

  it("refuses another site's device on status, track, video and playback URLs", async () => {
    installPlatform();
    for (const path of ["/cmsv6/gps", "/cmsv6/track", "/cmsv6/alarms", "/cmsv6/live", "/cmsv6/open-url", "/cmsv6/device-settings", "/cmsv6/forwarding"]) {
      const denied = await request("Riham Demo", path, { devIdno: "053020000769", kind: "playback" });
      expect(denied.status, path).toBe(403);
    }
    const allowed = await request("Riham Demo", "/cmsv6/gps", { devIdno: "052040000933" });
    expect(allowed.status).toBe(200);
    // Denied requests never reached the platform.
    expect(calls.filter((name) => name.startsWith("StandardApiAction_getDeviceStatus"))).toHaveLength(1);
  });

  it("refuses device control and the generic passthrough for other or unnamed devices", async () => {
    installPlatform();
    const control = await request("Riham Demo", "/cmsv6/device-control", {}, {
      method: "POST",
      body: { devIdno: "053020000769", action: "restart", confirm: true }
    });
    expect(control.status).toBe(403);
    const passthrough = await request("Riham Demo", "/cmsv6/call", {}, {
      method: "POST",
      body: { action: "StandardApiAction_queryUserVehicle", params: {} }
    });
    expect(passthrough.status).toBe(403);
    const hidden = await request("Riham Demo", "/cmsv6/call", {}, {
      method: "POST",
      body: { action: "StandardApiAction_getDeviceStatus", params: { devIdno: "053020000769" } }
    });
    expect(hidden.status).toBe(403);
  });

  it("drops a plate that is not the site's when the device is", () => {
    const scope = buildCmsv6DeviceScope(ASSETS, "Riham Demo");
    const checked = checkCmsv6RequestScope("/cmsv6/track", { devIdno: "052040000933", vehiIdno: "053020000769" }, scope);
    expect(checked).toEqual({ ok: true, payload: { devIdno: "052040000933" } });
    expect(checkCmsv6RequestScope("/cmsv6/track", { vehiIdno: "053020000769" }, scope).ok).toBe(false);
    // MR700 plate equal to the device number is accepted.
    expect(checkCmsv6RequestScope("/cmsv6/track", { vehiIdno: "053020001022" }, scope).ok).toBe(true);
  });

  it("keeps cached platform sessions per tenant", () => {
    const base = { baseUrl: "https://fleetscontrol.com", account: "test2", site: "Riham Demo" };
    expect(cmsv6SessionCacheKey({ ...base, tenantId: TENANT })).not.toBe(cmsv6SessionCacheKey({ ...base, tenantId: OTHER_TENANT }));
  });
});

describe("Import CMSV6 vehicles into a site", () => {
  it("needs asset edit rights", async () => {
    installPlatform();
    const denied = await request("Riham Demo", "/cmsv6/platform-vehicles", {}, { platformImport: { allowed: false, links: async () => new Map() } });
    expect(denied.status).toBe(403);
  });

  it("marks devices already on an asset in this site (standalone or not) or another site", async () => {
    installPlatform();
    const rows = [
      ...ASSETS.map((row) => ({ tenantId: TENANT, asset: row as Record<string, unknown> })),
      { tenantId: OTHER_TENANT, asset: asset("052049999997", "Somewhere") }
    ];
    const result = await request("Riham Demo", "/cmsv6/platform-vehicles", {}, {
      platformImport: { allowed: true, links: async () => cmsv6DeviceLinks(rows, TENANT, "Riham Demo") }
    });
    expect(result.status).toBe(200);
    const links = Object.fromEntries((result.body.vehicles as any[]).map((row) => [row.devIdno, row.link]));
    expect(links).toEqual({
      "052040000933": "this-site",
      "053020001022": "this-site",
      "053020000769": "other-site",
      // A tracker-style asset in Riham Demo already carries this id as its IMEI: link it, don't duplicate.
      "052049999997": "this-site"
    });
  });
});
