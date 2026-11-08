import { beforeEach, describe, expect, it } from "vitest";
import {
  CMSV6_SERVER_PRESETS,
  cms808HierarchyActive,
  cms808KarongoHierarchyActive,
  cms808SeedVehicles,
  cms808TripPlaybackWindow,
  cmsv6ImportableVehicles,
  planCmsv6Import,
  cmsv6StandaloneAssetFromVehicle,
  cmsv6SitePlatformEnabled,
  cmsv6StandaloneBypassesTraccar,
  cmsv6StandaloneSiteActive,
  cmsv6VehicleFromStandaloneAsset,
  isCmsv6SourcedAsset,
  isCmsv6StandaloneAsset,
  loadCms808VehiclesForActiveHierarchy,
  matchCmsv6ServerPreset,
  rememberCmsv6SitePlatform
} from "./cms808";

const installMemoryStorage = (hostname: string) => {
  const store = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => store.clear()
  };
  (globalThis as any).window = { localStorage, location: { hostname } };
  (globalThis as any).localStorage = localStorage;
};

const selectSite = (site: string, path: string, tenant = "dealer:org:db") => {
  window.localStorage.setItem("vivi.activeSite", site);
  window.localStorage.setItem("vivi.selectedPath", path);
  window.localStorage.setItem("vivi.tenantId", tenant);
};

describe("CMSV6 standalone source switch", () => {
  beforeEach(() => installMemoryStorage("us.vivitelematics.ca"));

  it("marks standalone assets as CMSV6 devices", () => {
    expect(isCmsv6StandaloneAsset({ standaloneMode: "yes" })).toBe(true);
    expect(isCmsv6StandaloneAsset({ standaloneMode: "no" })).toBe(false);
    expect(isCmsv6StandaloneAsset({ id: "cms808:020262202629" })).toBe(true);
    expect(isCmsv6StandaloneAsset(null)).toBe(false);
  });

  it("keeps standalone cameras off Traccar on the US server, and trackers on it", () => {
    expect(cmsv6StandaloneBypassesTraccar({ standaloneMode: "yes" })).toBe(true);
    expect(isCmsv6SourcedAsset({ standaloneMode: "yes", imei: "020262202631" })).toBe(true);
    expect(isCmsv6SourcedAsset({ standaloneMode: "no", imei: "350000000000001", device: "Teltonika" })).toBe(false);
  });

  it("activates a site only once its CMSV6 platform is saved and enabled", () => {
    selectSite("Nairobi Yard", "AFRICA / EAST AFRICA / Fleet Co / Nairobi Yard");
    expect(cms808HierarchyActive()).toBe(false);
    rememberCmsv6SitePlatform(true);
    expect(cmsv6SitePlatformEnabled()).toBe(true);
    expect(cmsv6StandaloneSiteActive()).toBe(true);
    expect(cms808HierarchyActive()).toBe(true);
    // Flag is per tenant + site: another site stays on Traccar.
    selectSite("Mombasa", "AFRICA / EAST AFRICA / Fleet Co / Mombasa");
    expect(cms808HierarchyActive()).toBe(false);
    rememberCmsv6SitePlatform(false, "Nairobi Yard");
    selectSite("Nairobi Yard", "AFRICA / EAST AFRICA / Fleet Co / Nairobi Yard");
    expect(cms808HierarchyActive()).toBe(false);
  });

  it("never offers the Karongo seed camera off the ZA server", () => {
    expect(cms808SeedVehicles()).toEqual([]);
  });

  it("loads only the site's own standalone cameras (no API call without the platform)", async () => {
    let called = 0;
    (globalThis as any).fetch = async () => {
      called += 1;
      return { ok: false, status: 404, json: async () => null };
    };
    selectSite("Nairobi Yard", "AFRICA / EAST AFRICA / Fleet Co / Nairobi Yard");
    expect(await loadCms808VehiclesForActiveHierarchy()).toEqual([]);
    expect(called).toBe(0);
  });

  it("polls a standalone asset by its 12-digit device ID when the platform list misses it", () => {
    expect(
      cmsv6VehicleFromStandaloneAsset({ id: "asset-77", standaloneMode: "yes", cameraSerial: "020262202631", registration: "KDA 123A", site: "Nairobi Yard" })
    ).toEqual({ vehiIdno: "KDA 123A", vehicleId: "KDA 123A", devIdno: "020262202631", deviceId: "020262202631", company: "Nairobi Yard" });
    expect(cmsv6VehicleFromStandaloneAsset({ id: "asset-78", standaloneMode: "yes" })).toBeNull();
  });
});

describe("ZA / Karongo CMS808 stays as it was", () => {
  beforeEach(() => installMemoryStorage("za.vivitelematics.com"));

  it("uses the Karongo hierarchy rule and ignores the per-site flag", () => {
    selectSite("Karongo", "AFRICA / EAST AFRICA / Advanced Securities / Karongo", "region:za:a:b:c");
    expect(cms808KarongoHierarchyActive()).toBe(true);
    expect(cms808HierarchyActive()).toBe(true);

    selectSite("Other ZA Site", "AFRICA / SOUTH AFRICA / Other Co / Other ZA Site", "region:za:a:b:d");
    rememberCmsv6SitePlatform(true);
    expect(cmsv6StandaloneSiteActive()).toBe(false);
    expect(cms808HierarchyActive()).toBe(false);
  });

  it("keeps standalone assets on the existing ZA paths and still seeds Karongo", () => {
    expect(cmsv6StandaloneBypassesTraccar({ standaloneMode: "yes" })).toBe(false);
    expect(cms808SeedVehicles().map((row) => row.vehiIdno)).toEqual(["UBP-119H"]);
  });
});

describe("CMSV6 server presets", () => {
  it("matches FleetsControl and the legacy HBO IoT server", () => {
    expect(matchCmsv6ServerPreset({ baseUrl: "https://fleetscontrol.com/" })?.id).toBe("fleetscontrol");
    expect(matchCmsv6ServerPreset({ baseUrl: "https://gps.hboiot.com:8088" })?.id).toBe("hboiot");
    expect(matchCmsv6ServerPreset({ baseUrl: "https://cms.example.net" })).toBeNull();
    const fleets = CMSV6_SERVER_PRESETS.find((row) => row.id === "fleetscontrol");
    expect(fleets).toMatchObject({ mediaHost: "fleetscontrol.com", mediaPort: 6604, playbackPort: 6611 });
  });
});

describe("Whole-trip playback window", () => {
  it("covers the ignition-on trip in one range, in the platform clock", () => {
    expect(
      cms808TripPlaybackWindow({ start: "2026-11-03T05:00:00.000Z", end: "2026-11-03T07:45:00.000Z" })
    ).toEqual({ begintime: "2026-11-03 07:59:30", endtime: "2026-11-03 10:45:30" });
  });

  it("rejects missing or reversed trips", () => {
    expect(cms808TripPlaybackWindow({ start: "", end: "" })).toBeNull();
    expect(cms808TripPlaybackWindow({ start: "2026-11-03T07:00:00Z", end: "2026-11-03T06:00:00Z" })).toBeNull();
  });
});

describe("Riham Demo: CMSV6 vehicles become standalone assets of that site only", () => {
  const naming = { dealer: "AFRICA", organisation: "VIVITECH", database: "RIHAM UGANDA", site: "Riham Demo" };
  const platform = [
    { vehiIdno: "052040000933", devIdno: "052040000933", link: "free" as const },
    { vehiIdno: "053020001022", devIdno: "053020001022", link: "free" as const },
    { vehiIdno: "053020000769", devIdno: "053020000769", link: "this-site" as const },
    { vehiIdno: "052049999997", devIdno: "052049999997", link: "other-site" as const }
  ];

  it("imports only devices that are not a VIVI asset anywhere yet", () => {
    expect(cmsv6ImportableVehicles(platform).map((row) => row.devIdno)).toEqual(["052040000933", "053020001022"]);
  });

  it("creates a selectable standalone camera under the selected site", () => {
    const asset = cmsv6StandaloneAssetFromVehicle(platform[0], naming);
    expect(asset).toMatchObject({
      id: "asset-cam-052040000933",
      standaloneMode: "yes",
      cameraSerial: "052040000933",
      registration: "052040000933",
      site: "Riham Demo",
      database: "RIHAM UGANDA",
      importedFrom: "cmsv6"
    });
    expect(isCmsv6StandaloneAsset(asset)).toBe(true);
    expect(cmsv6StandaloneAssetFromVehicle(platform[0], { ...naming, site: "" })).toBeNull();
  });
});

describe("Mapping CMSV6 vehicles onto assets already in the site", () => {
  const site = "Riham Demo";
  const assets = [
    // Added by hand as a camera with the device id in the IMEI field (not standalone yet).
    { id: "asset-UA-342", registration: "UA 342AB", imei: "053020001022", cameraModel: "VC-400", site, standaloneMode: "no" },
    // Already mapped.
    { id: "asset-cam-052040000933", registration: "052040000933", cameraSerial: "052040000933", site, standaloneMode: "yes" },
    // Same id in another site of the tenant must not be touched from here.
    { id: "asset-other", imei: "053020000769", site: "Kampala Yard" }
  ];
  const vehicles = [
    { devIdno: "053020001022", vehiIdno: "053020001022", link: "this-site" as const },
    { devIdno: "052040000933", vehiIdno: "052040000933", link: "this-site" as const },
    { devIdno: "053020000769", vehiIdno: "053020000769", link: "other-site" as const },
    { devIdno: "052049999997", vehiIdno: "052049999997", link: "free" as const }
  ];

  it("links by shared IMEI / serial, keeps the IMEI, and only creates the missing one", () => {
    const plan = planCmsv6Import(vehicles, assets, site);
    expect(plan.link).toHaveLength(1);
    expect(plan.link[0].patch).toMatchObject({
      id: "asset-UA-342",
      imei: "053020001022",
      cameraSerial: "053020001022",
      standaloneMode: "yes",
      registration: "UA 342AB"
    });
    expect(plan.create.map((row) => row.devIdno)).toEqual(["052049999997"]);
    expect(plan.skipped.map((row) => [row.vehicle.devIdno, row.reason])).toEqual([
      ["052040000933", "already-linked"],
      ["053020000769", "other-site"]
    ]);
  });
});
