import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleCmsv6Request } from "./handleRequest";
import { buildCmsv6DeviceScope } from "./deviceScope";
import { cmsv6ConfigKey } from "./storage";
import { clearCmsv6Session } from "./client";

const TENANT = "d:o:db";
const SITE = "Riham Demo";
const SECRET = { account: "platform-account", password: "platform-secret" };

type Stored = Record<string, string>;

const platform = (loginOk = true) =>
  vi.fn(async (url: string) => {
    const action = String(url);
    if (action.includes("StandardApiAction_login")) {
      return new Response(JSON.stringify(loginOk ? { result: 0, jsession: "sess-1" } : { result: 7 }));
    }
    if (action.includes("queryUserVehicle")) {
      return new Response(JSON.stringify({ result: 0, vehicles: [{ nm: "UA 1", dl: [{ id: "053020001022" }] }, { nm: "OTHER", dl: [{ id: "999999999999" }] }] }));
    }
    return new Response(JSON.stringify({ result: 0, status: [{ id: "053020001022", mlat: 1, mlng: 2 }] }));
  });

const call = (overrides: Record<string, unknown>, stored: Stored = {}) =>
  handleCmsv6Request({
    method: "GET",
    pathname: "/cmsv6/config",
    query: {},
    body: {},
    tenantId: TENANT,
    site: SITE,
    actor: { userId: "u1", email: "person@example.com" },
    allowDefaultLogin: false,
    serverLogin: SECRET,
    siteHasStandaloneCamera: true,
    kv: { get: async (key: string) => stored[key] ?? null, set: async (key: string, value: string) => void (stored[key] = value) },
    ...overrides
  } as any);

const scopeOf = (assets: Array<Record<string, unknown>>) => async () => buildCmsv6DeviceScope(assets, SITE);
const camera = { site: SITE, standaloneMode: "yes", imei: "053020001022", registration: "UA 1" };
const tracker = { site: SITE, standaloneMode: "no", imei: "861937083471913", registration: "UA 2" };

describe("CMSV6 login held on the server (off ZA)", () => {
  let fetchMock: ReturnType<typeof platform>;

  beforeEach(() => {
    fetchMock = platform();
    vi.stubGlobal("fetch", fetchMock);
    clearCmsv6Session({ baseUrl: "https://fleetscontrol.com", account: SECRET.account, site: SITE, tenantId: TENANT });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("never returns the account or password to a browser", async () => {
    const { body } = await call({});
    expect(JSON.stringify(body)).not.toContain(SECRET.account);
    expect(JSON.stringify(body)).not.toContain(SECRET.password);
    expect((body as any).config.passwordSet).toBe(true);
    expect((body as any).ssoConnected).toBe(true);
  });

  it("signs in with the server account, ignoring what the browser sends", async () => {
    const { body } = await call({ method: "POST", pathname: "/cmsv6/sso", body: { account: "person@example.com", password: "typed", force: true } });
    expect((body as any).ok).toBe(true);
    expect((body as any).ssoUser).toBe("person@example.com");
    const login = String(fetchMock.mock.calls[0][0]);
    expect(login).toContain(`account=${SECRET.account}`);
    expect(login).not.toContain("typed");
  });

  it("refuses login changes from a browser and leaves the stored row alone", async () => {
    const stored: Stored = {};
    const result = await call({ method: "POST", body: { account: "x", password: "y" } }, stored);
    expect(result.status).toBe(403);
    expect(stored).toEqual({});
  });

  it("keeps a site's own saved login in use", async () => {
    const saved = JSON.stringify({ site: SITE, enabled: true, baseUrl: "https://fleetscontrol.com", account: "own-account", password: "own-secret" });
    await call({ method: "POST", pathname: "/cmsv6/sso", body: { force: true } }, { [cmsv6ConfigKey(TENANT, SITE)]: saved });
    expect(String(fetchMock.mock.calls[0][0])).toContain("account=own-account");
  });

  it("says plainly when the server has no login, without calling the platform", async () => {
    const result = await call({ pathname: "/cmsv6/vehicles", serverLogin: undefined, deviceScope: scopeOf([camera]) });
    expect(result.status).toBe(503);
    expect((result.body as any).error).toContain("server");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never puts the login in a player link when sign-in fails", async () => {
    vi.stubGlobal("fetch", platform(false));
    const { body } = await call({ pathname: "/cmsv6/open-url", query: { devIdno: "053020001022" }, deviceScope: scopeOf([camera]) });
    expect(JSON.stringify(body)).not.toContain(SECRET.password);
    expect(JSON.stringify(body)).not.toContain(SECRET.account);
  });

  it("does not use the CMSV6 server login on ZA", async () => {
    const { body } = await call({ allowDefaultLogin: undefined, siteHasStandaloneCamera: undefined, defaultLogin: { account: "za", password: "za-secret" } });
    expect((body as any).config.account).toBe("za");
  });
});

describe("a site with trackers and cameras together", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", platform());
    clearCmsv6Session({ baseUrl: "https://fleetscontrol.com", account: SECRET.account, site: SITE, tenantId: TENANT });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("reaches its cameras with no saved settings row", async () => {
    const result = await call({ pathname: "/cmsv6/gps", query: { devIdno: "053020001022" }, deviceScope: scopeOf([camera, tracker]) });
    expect(result.status).toBe(200);
  });

  it("asks for many cameras in one request", async () => {
    const other = { ...camera, imei: "052040000933" };
    const result = await call({ pathname: "/cmsv6/gps", query: { devIdno: "053020001022,052040000933" }, deviceScope: scopeOf([camera, other, tracker]) });
    expect(result.status).toBe(200);
  });

  it("keeps trackers out of CMSV6", async () => {
    const result = await call({ pathname: "/cmsv6/gps", query: { devIdno: "861937083471913" }, deviceScope: scopeOf([camera, tracker]) });
    expect(result.status).toBe(403);
  });

  it("lists only the site's own cameras from a shared account", async () => {
    const { body } = await call({ pathname: "/cmsv6/vehicles", deviceScope: scopeOf([camera, tracker]) });
    expect(JSON.stringify((body as any).vehicles)).not.toContain("999999999999");
  });
});

describe("trips and history use CMSV6's own vehicle name", () => {
  afterEach(() => vi.unstubAllGlobals());

  const report = async (tenantId: string, vehicles: unknown[]) => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      urls.push(String(url));
      if (String(url).includes("StandardApiAction_login")) return new Response(JSON.stringify({ result: 0, jsession: "s" }));
      if (String(url).includes("queryUserVehicle")) return new Response(JSON.stringify({ result: 0, vehicles }));
      return new Response(JSON.stringify({ result: 0, infos: [{ id: 1 }] }));
    }));
    const result = await call({
      tenantId,
      pathname: "/cmsv6/mileage-detail",
      query: { devIdno: "053020001022", vehiIdno: "UA 1", begintime: "2026-11-03 00:00:00", endtime: "2026-11-03 23:59:59" },
      deviceScope: scopeOf([camera])
    });
    return { status: result.status, report: decodeURIComponent(urls.find((url) => url.includes("getOilTrackDetail")) ?? "") };
  };

  it("swaps the VIVI registration for the plate CMSV6 holds", async () => {
    const { status, report: url } = await report("t-plate-1", [{ nm: "053020001022", dl: [{ id: "053020001022" }] }]);
    expect(status).toBe(200);
    expect(url).toContain("vehiIdno=053020001022");
    expect(url).not.toContain("UA");
  });

  it("uses the device ID when CMSV6 has no vehicle for it", async () => {
    const { report: url } = await report("t-plate-2", []);
    expect(url).toContain("vehiIdno=053020001022");
  });
});
