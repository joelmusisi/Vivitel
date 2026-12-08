import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cms808DisplayTime } from "./cms808";
import { formatTimestampForSite, getAssetsFromApi, getSiteTimeZoneSettings, resolveTimeZoneForSite, timeZoneShortName } from "./api";
import { heldRowId, keepShownTree, savedSiteIsMissing } from "./hierarchySelection";
import { PUBLISHED_MMULU_TENANT_ID } from "./hierarchyDisplay";
import { forgetSiteTimeZonesForTests } from "./siteTimeZoneMemory";
import { localWallClockToZone, zonedParts } from "./zonedClock";

const uuid = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const TENANT = `${uuid(1)}:${uuid(2)}:${uuid(3)}`;
const OTHER = `${uuid(4)}:${uuid(5)}:${uuid(6)}`;
let store: Map<string, string>;

beforeEach(() => {
  store = new Map([["vivi.tenantId", TENANT], ["vivi.activeSite", "Maputo Depot"]]);
  const localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, String(value)),
    removeItem: (key: string) => void store.delete(key),
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    }
  };
  const target = new EventTarget();
  vi.stubGlobal("window", Object.assign(target, { localStorage, sessionStorage: localStorage, location: { hostname: "us.vivitelematics.ca", origin: "https://us.vivitelematics.ca" } }));
  vi.stubGlobal("localStorage", localStorage);
  forgetSiteTimeZonesForTests();
});
afterEach(() => vi.unstubAllGlobals());

const AT = "2026-12-08T10:00:00.000Z";
const CAT = "08/12/2026 12:00:00 CAT";
const answer = (body: unknown, status = 200) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));
const saved = { sites: { "maputo depot": "Africa/Maputo" } };

describe("time zone stays still", () => {
  it("shows the set zone on the first paint of every page, and after a page reload", async () => {
    answer(saved);
    await getSiteTimeZoneSettings();
    expect(formatTimestampForSite(AT, "Maputo Depot", null)).toBe(CAT);
    forgetSiteTimeZonesForTests(); // A reload empties memory but not the browser's storage.
    expect(formatTimestampForSite(AT, "Maputo Depot", null)).toBe(CAT);
    expect(resolveTimeZoneForSite("", null)).toBe("Africa/Maputo");
  });

  it("keeps the set zone when a refresh fails", async () => {
    answer(saved);
    await getSiteTimeZoneSettings();
    vi.resetModules();
    const fresh = await import("./api"); // New module: no request cache left to hide the failure.
    answer({ error: "down" }, 503);
    expect(await fresh.getSiteTimeZoneSettings()).toEqual(saved);
  });

  it("does not carry one database's zones into another", async () => {
    answer(saved);
    await getSiteTimeZoneSettings();
    store.set("vivi.tenantId", OTHER);
    expect(resolveTimeZoneForSite("Maputo Depot", null)).toBe("Africa/Dar_es_Salaam");
  });

  it("shows 808 times in the set zone whichever way the platform writes them", () => {
    const eatClock = ["2026-12-08 13:00:00", "08/12/2026 13:00:00", "08/12/2026 13:00:00 EAT", AT];
    for (const value of eatClock) expect([value, cms808DisplayTime(value, "Maputo Depot", saved)]).toEqual([value, CAT]);
    expect(cms808DisplayTime(CAT, "Maputo Depot", saved)).toBe(CAT);
  });

  it("never labels another zone EAT", () => {
    expect(formatTimestampForSite(AT, "x", { defaultTimeZone: "Asia/Kolkata" })).toMatch(/^08\/12\/2026 15:30:00 (?!EAT)/);
    expect(timeZoneShortName("Africa/Maputo")).toBe("CAT");
  });

  it("reads a picked time as the same clock time in the set zone", () => {
    const picked = new Date(2026, 11, 8, 6, 30).getTime();
    for (const zone of ["Africa/Maputo", "Africa/Nairobi", "Europe/London", "America/New_York", "Asia/Kolkata"]) {
      expect(zonedParts(localWallClockToZone(picked, zone), zone)).toMatchObject({ year: 2026, month: 12, day: 8, hour: 6, minute: 30 });
    }
  });
});

describe("hierarchy selection stays still", () => {
  const rows = [{ id: "east", name: "EAST AFRICA" }, { id: "south", name: "SOUTHERN AFRICA" }];

  it("never swaps a picked row, even when a reload comes back without it", () => {
    expect(heldRowId(rows, "south")).toBe("south");
    expect(heldRowId([rows[0]], "south")).toBe("south");
    expect(heldRowId([], "south")).toBe("south");
    expect(heldRowId(rows, "")).toBe("east");
  });

  it("keeps the tree on screen when a reload comes back without the chosen site", () => {
    const branch = (id: string) => ({ id, organisations: [{ id: `${id}-org`, databases: [{ id: `${id}-db`, sites: [{ id: `${id}-1` }, { id: `${id}-2` }] }] }] });
    const shown = [branch("east"), branch("south")];
    const partial = [branch("east")];
    const ids = { dealerId: "south", orgId: "south-org", dbId: "south-db", siteId: "south-2" };
    const base = { shown, loaded: partial, ids, popupOpen: true, misses: 50 };
    expect(keepShownTree(base)).toBe(true);
    expect([0, 1, 2, 3].map((misses) => keepShownTree({ ...base, popupOpen: false, misses }))).toEqual([true, true, true, false]);
    expect(keepShownTree({ ...base, loaded: [branch("south")] })).toBe(false);
    expect(keepShownTree({ ...base, shown: partial })).toBe(false);
    expect(keepShownTree({ ...base, ids: { dealerId: "south", orgId: "", dbId: "", siteId: "" }, loaded: [] })).toBe(true);
    expect(keepShownTree({ ...base, ids: { dealerId: "", orgId: "", dbId: "", siteId: "" } })).toBe(false);
  });

  it("notices when another site would replace the saved one", () => {
    const pick = { siteId: "s1", siteName: "Maputo Depot" };
    expect(savedSiteIsMissing(pick, { id: "s1", name: "Renamed" })).toBe(false);
    expect(savedSiteIsMissing(pick, { id: "new-id", name: "maputo depot" })).toBe(false);
    expect(savedSiteIsMissing(pick, { id: "s9", name: "MMULU COMPANY" })).toBe(true);
    expect(savedSiteIsMissing(pick, null)).toBe(true);
    expect(savedSiteIsMissing({ siteId: "", siteName: "" }, { id: "s9", name: "MMULU COMPANY" })).toBe(false);
  });

  it("does not jump to Transfleet when the chosen database has no vehicles", async () => {
    store.set("vivi.selectedPath", "EAST AFRICA / AFRICA / TRANSFLEET SOUTH / MAPUTO DEPOT");
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      const tenant = new Headers(init?.headers).get("x-tenant-id");
      const assets = tenant === PUBLISHED_MMULU_TENANT_ID ? Array.from({ length: 5 }, (_, n) => ({ id: `t${n}`, imei: `${n}`, registration: `T${n}`, site: "MMULU COMPANY" })) : [];
      return new Response(JSON.stringify({ assets }), { status: 200 });
    }));
    expect(await getAssetsFromApi({ force: true })).toEqual([]);
    expect(store.get("vivi.tenantId")).toBe(TENANT);
    expect(store.get("vivi.activeSite")).toBe("Maputo Depot");
  });
});
