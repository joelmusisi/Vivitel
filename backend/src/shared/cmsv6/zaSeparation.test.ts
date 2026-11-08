import { afterEach, describe, expect, it } from "vitest";
import { migrateZaKarongoPartition } from "../migrateZaKarongo";
import { regionStorageKey } from "../regionStorage";
import { clearCmsv6Session, cmsv6SessionCacheKey } from "./client";
import { handleCmsv6Request } from "./handleRequest";
import { matchStandaloneAssetForTerminal, standaloneCmsv6RefreshTenants, zaCms808RefreshTenants } from "./standalone";
import { cmsv6ConfigKey, cmsv6SsoSessionKey } from "./storage";

/**
 * Riham Demo (FleetsControl, off ZA) must never interfere with ZA's CMS808 / Karongo setup:
 * sessions, default login, refresh, JT808 routing and storage keys stay apart.
 */

const ZA_TENANT = "region:za:africa:east-africa:advanced-securities";
const RIHAM_TENANT = "vivitech:riham-uganda:riham";
const FLEETS_DEVICES = ["052040000933", "053020001022", "053020000769", "052049999997"];
const KARONGO_DEVICE = "020262202629";

afterEach(() => {
  delete (globalThis as any).fetch;
});

function memoryKv(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    get: async (key: string) => store.get(key) ?? null,
    set: async (key: string, value: string) => void store.set(key, value),
    put: async (key: string, value: string) => void store.set(key, value),
    list: async ({ prefix = "" }: { prefix?: string }) => ({
      keys: Array.from(store.keys()).filter((name) => name.startsWith(prefix)).map((name) => ({ name })),
      list_complete: true
    })
  };
}

const rihamConfig = JSON.stringify({ site: "Riham Demo", enabled: true, baseUrl: "https://fleetscontrol.com", account: "test2", password: "riham-secret" });

describe("ZA / Karongo stays separate from Riham Demo", () => {
  it("1. sessions are keyed by tenant and site, even with the same account name", () => {
    const shared = { baseUrl: "https://gps.hboiot.com:8088", account: "test2" };
    const za = cmsv6SessionCacheKey({ ...shared, site: "Karongo", tenantId: ZA_TENANT });
    const riham = cmsv6SessionCacheKey({ ...shared, site: "Riham Demo", tenantId: RIHAM_TENANT });
    const rihamSameSiteName = cmsv6SessionCacheKey({ ...shared, site: "Karongo", tenantId: RIHAM_TENANT });
    expect(new Set([za, riham, rihamSameSiteName]).size).toBe(3);
    expect(cmsv6SsoSessionKey(ZA_TENANT, "Karongo", "u1")).not.toBe(cmsv6SsoSessionKey(RIHAM_TENANT, "Karongo", "u1"));
  });

  it("2a. ZA keeps its server login and sees the same vehicles with or without a Riham Demo config", async () => {
    const calls: string[] = [];
    (globalThis as any).fetch = async (url: string) => {
      const parsed = new URL(url);
      calls.push(`${parsed.host}${parsed.pathname}?account=${parsed.searchParams.get("account") ?? ""}`);
      const action = parsed.pathname.split("/").pop() ?? "";
      const body = action.startsWith("StandardApiAction_login")
        ? { result: 0, jsession: "za-session" }
        : { result: 0, vehicles: [{ nm: "UBP-119H", id: "v1", dl: [{ id: KARONGO_DEVICE }] }] };
      return { ok: true, status: 200, text: async () => JSON.stringify(body) };
    };
    const zaRequest = (kv: ReturnType<typeof memoryKv>) =>
      handleCmsv6Request({
        method: "GET",
        pathname: "/cmsv6/vehicles",
        query: {},
        body: {},
        tenantId: ZA_TENANT,
        site: "Karongo",
        kv,
        actor: { userId: "za-user" },
        defaultLogin: { account: "karongo-account", password: "za-secret", baseUrl: "https://gps.hboiot.com:8088" }
      });
    const zaSession = { baseUrl: "https://gps.hboiot.com:8088", account: "karongo-account", site: "Karongo", tenantId: ZA_TENANT };
    clearCmsv6Session(zaSession);
    const without = await zaRequest(memoryKv());
    const callsWithout = calls.splice(0);
    clearCmsv6Session(zaSession);
    const withRiham = await zaRequest(memoryKv({ [cmsv6ConfigKey(RIHAM_TENANT, "Riham Demo")]: rihamConfig }));
    const callsWith = calls.splice(0);
    expect(JSON.stringify(withRiham)).toBe(JSON.stringify(without));
    expect(callsWith).toEqual(callsWithout);
    expect(callsWithout.every((call) => call.startsWith("gps.hboiot.com:8088/"))).toBe(true);
    expect(callsWithout.some((call) => call.includes("account=karongo-account"))).toBe(true);
  });

  it("2b. the ZA cron refresh picks the same tenants with or without Riham Demo", () => {
    const za = [ZA_TENANT, "region:za:other:db"];
    expect(zaCms808RefreshTenants([...za, RIHAM_TENANT])).toEqual(zaCms808RefreshTenants(za));
    expect(standaloneCmsv6RefreshTenants([...za, RIHAM_TENANT])).toEqual([RIHAM_TENANT]);
  });

  it("3. JT808: FleetsControl devices never attach to ZA, ZA devices never attach to Riham Demo", () => {
    const candidates = [
      // A ZA asset that happens to carry one FleetsControl id, and the Karongo camera.
      { tenantId: ZA_TENANT, asset: { id: "za-1", standaloneMode: "yes", cameraSerial: FLEETS_DEVICES[0], site: "Karongo" } },
      { tenantId: ZA_TENANT, asset: { id: "za-2", standaloneMode: "yes", cameraSerial: KARONGO_DEVICE, site: "Karongo" } },
      // Riham Demo: the four FleetsControl cameras, plus a mistaken copy of the Karongo id.
      ...FLEETS_DEVICES.map((id) => ({ tenantId: RIHAM_TENANT, asset: { id: `asset-cam-${id}`, standaloneMode: "yes", cameraSerial: id, site: "Riham Demo" } })),
      { tenantId: RIHAM_TENANT, asset: { id: "riham-copy", standaloneMode: "yes", cameraSerial: KARONGO_DEVICE, site: "Riham Demo" } }
    ];
    // Device id held by a ZA asset: no standalone match at all (ZA routing unchanged).
    expect(matchStandaloneAssetForTerminal(candidates, FLEETS_DEVICES[0])).toBeNull();
    expect(matchStandaloneAssetForTerminal(candidates, KARONGO_DEVICE)).toBeNull();
    // The other FleetsControl devices go to Riham Demo only.
    for (const id of FLEETS_DEVICES.slice(1)) {
      expect(matchStandaloneAssetForTerminal(candidates, id)).toMatchObject({ tenantId: RIHAM_TENANT, site: "Riham Demo" });
    }
  });

  it("4a. Riham Demo's storage keys share no key or prefix with ZA's cmsv6 keys", () => {
    const za = [cmsv6ConfigKey(ZA_TENANT, "Karongo"), cmsv6SsoSessionKey(ZA_TENANT, "Karongo", "u1"), `cms808:live-fix:${ZA_TENANT}:${KARONGO_DEVICE}`];
    const riham = [
      cmsv6ConfigKey(RIHAM_TENANT, "Riham Demo"),
      cmsv6SsoSessionKey(RIHAM_TENANT, "Riham Demo", "u1"),
      ...FLEETS_DEVICES.map((id) => `cms808:live-fix:${RIHAM_TENANT}:${id}`)
    ];
    for (const a of za) {
      for (const b of riham) {
        expect(a === b || a.startsWith(b) || b.startsWith(a), `${a} vs ${b}`).toBe(false);
      }
    }
    // The ZA partition prefixes every ZA key on top of that.
    expect(regionStorageKey("za", za[0]).startsWith("region:za:")).toBe(true);
  });

  it("4b. the first-ZA-request partition copy never copies Riham Demo's config", async () => {
    const hierarchy = {
      dealers: [
        {
          name: "AFRICA",
          organisations: [
            { name: "EAST AFRICA", databases: [{ name: "Advanced Securities", sites: [{ name: "Karongo" }] }] },
            { name: "VIVITECH", databases: [{ name: "RIHAM UGANDA", sites: [{ name: "Riham Demo" }] }] }
          ]
        }
      ]
    };
    const karongoKey = cmsv6ConfigKey("africa:east-africa:advanced-securities", "Karongo");
    const rihamKey = cmsv6ConfigKey(RIHAM_TENANT, "Riham Demo");
    const kv = memoryKv({
      "hierarchy:v1:global": JSON.stringify(hierarchy),
      [karongoKey]: JSON.stringify({ site: "Karongo", enabled: true }),
      [rihamKey]: rihamConfig
    });
    const result = await migrateZaKarongoPartition(kv as any);
    expect(result.cmsv6Copied).toBe(1);
    expect(kv.store.has(regionStorageKey("za", karongoKey))).toBe(true);
    expect(kv.store.has(regionStorageKey("za", rihamKey))).toBe(false);
    expect(Array.from(kv.store.keys()).filter((key) => key.startsWith("region:za:") && key.includes("riham"))).toEqual([]);
  });
});
