import { fetchSiteFleet, toLiveMapMarkers } from "../src/api/liveTracking";
import { apiFetch } from "../src/api/client";
import { resolveAssetDotStatus } from "../src/utils/assetStatus";
import { assetsAtSite, siteMatches, sitesFromHierarchy, tenantLabel } from "../src/utils/siteScope";

jest.mock("../src/api/client", () => ({ apiFetch: jest.fn() }));
const now = () => new Date().toISOString();
const old = () => new Date(Date.now() - 3 * 3600_000).toISOString();

const hierarchy = [
  {
    id: "d1",
    name: "Dealer",
    organisations: [
      { id: "o1", name: "Alpha", databases: [{ id: "db1", name: "Alpha Fleet", sites: [{ id: "s1", name: "Depot" }, { id: "s2", name: "CPP/Kampala" }] }] },
      { id: "o2", name: "Beta", databases: [{ id: "db2", name: "Beta Fleet", sites: [{ id: "s3", name: "Depot" }] }] }
    ]
  }
];

describe("site matching", () => {
  test.each([
    ["Depot", "depot", true],
    ["Kampala", "CPP/Kampala", true],
    ["CPP/Kampala", "Kampala", true],
    ["EACOP/Kampala", "CPP/Kampala", false],
    ["Depot 2", "Depot", false],
    ["", "Depot", false]
  ])("asset at %p, site %p: %p", (asset, site, expected) => {
    expect(siteMatches(asset, site)).toBe(expected);
  });

  test("no site selected keeps the whole database; a blank site falls back to the tracker group", () => {
    const rows = [{ site: "Depot" }, { site: "", group: "Depot" }, { site: "Yard" }, {}];
    expect(assetsAtSite(rows, "")).toHaveLength(4);
    expect(assetsAtSite(rows, "Depot")).toEqual([rows[0], rows[1]]);
  });

  test("same-named sites stay separate and carry their own database", () => {
    const sites = sitesFromHierarchy(hierarchy);
    expect(sites.filter((site) => site.name === "Depot").map((site) => site.tenantId)).toEqual(["d1:o1:db1", "d1:o2:db2"]);
    expect(tenantLabel(hierarchy, "d1:o2:db2")).toEqual({ name: "Beta Fleet", context: "Dealer · Beta" });
  });
});

describe("vehicle status matches the website", () => {
  test.each([
    [{ lastSeen: now(), speedKph: 40 }, "online"],
    [{ lastSeen: now(), speedKph: 0 }, "warning"],
    [{ lastSeen: old(), speedKph: 40 }, "stale"],
    [{ lastSeen: now(), speedKph: 40, availability: "unavailable" }, "offline"],
    [{}, "offline"]
  ])("%j is %s", (asset, status) => {
    expect(resolveAssetDotStatus(asset)).toBe(status);
  });
});

describe("site fleet", () => {
  const assets = [
    { id: "1", assetId: "1", registration: "AAA", site: "Depot", imei: "111", lastSeen: old() },
    { id: "2", assetId: "2", registration: "BBB", site: "Yard", imei: "222" },
    { id: "3", assetId: "3", registration: "CCC", site: "Depot", imei: "333" }
  ];
  const live = [
    { deviceId: 10, imei: "111", position: { lat: 1, lng: 2, speed: 20, fixTime: now() } },
    { deviceId: 20, imei: "222", position: { lat: 3, lng: 4, speed: 0, fixTime: now() } }
  ];

  test("only the site's vehicles, with live status; vehicles without a position are not mapped", async () => {
    jest.mocked(apiFetch).mockImplementation(async (path) => (path === "/d1/assets" ? { assets } : { live }) as never);
    const fleet = await fetchSiteFleet("Depot");
    expect(fleet.vehicles.map((row) => [row.asset.registration, row.status])).toEqual([["AAA", "online"], ["CCC", "offline"]]);
    expect(toLiveMapMarkers(fleet.vehicles).map((marker) => marker.label)).toEqual(["AAA"]);
  });

  test("still lists the site when the live feed fails", async () => {
    jest.mocked(apiFetch).mockImplementation(async (path) => {
      if (path === "/d1/assets") return { assets } as never;
      throw new Error("down");
    });
    const fleet = await fetchSiteFleet("Depot");
    expect(fleet.degraded).toBe(true);
    expect(fleet.vehicles.map((row) => row.status)).toEqual(["stale", "offline"]);
  });
});
