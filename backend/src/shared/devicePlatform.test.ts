import { describe, expect, it } from "vitest";
import { traccarMobileDevices } from "../../../frontend/src/data/traccarMobileDevices";
import { DEVICE_CATEGORIES, PLATFORM_LABEL, placeDevice } from "./devicePlatform";
import { REGION_IDS } from "./regionServers";

const expectAll = (names: string[], region: string, category: string, platform: string) => {
  for (const name of names) expect([region, name, placeDevice(name, region)]).toEqual([region, name, { category, platform }]);
};

describe("placeDevice", () => {
  it("sends Streamax devices to TrackeraX on every server", () => {
    const names = ["Streamax", "STREAMAX AD Plus", "AD Plus", "AD Plus 2.0", "ad-plus", "Streamax MDVR"];
    for (const region of REGION_IDS) expectAll(names, region, "Streamax Devices", "trackerax");
  });

  it("sends no other 808 recorder to 808: only VIVI Vision units go there", () => {
    const names = ["CMS 808", "CMS808", "JT808", "JT/T 808", "MR700", "VC-400", "MDVR-4CH"];
    for (const region of ["uk", "za"]) expectAll(names, region, "GPS IoT Devices", "gpsiot");
    for (const region of ["us", "ent", "ae"]) expectAll(names, region, "Tracking Devices", "traccar");
  });

  it("sends VIVI Vision units to 808 on every server, in their own category", () => {
    const names = ["VIVI Vision A1", "VIVI Vision A1+", "VIVIVision", "vivi vision"];
    for (const region of REGION_IDS) expectAll(names, region, "VIVI Vision Devices", "cms808");
  });

  it("sends other trackers to GPS IoT on UK and ZA, and to Traccar elsewhere", () => {
    const names = ["Teltonika", "FMB130", "Vivi4000", "JT700", "GT06", "Road Plus", "VIVI V410"];
    for (const region of ["uk", "za"]) expectAll(names, region, "GPS IoT Devices", "gpsiot");
    for (const region of ["us", "ent", "ae"]) expectAll(names, region, "Tracking Devices", "traccar");
  });

  it("does not guess when no device type is chosen", () => {
    for (const region of REGION_IDS) for (const empty of ["", "  ", null, undefined]) expect(placeDevice(empty, region)).toBeNull();
  });

  it("changes the platform of only these names in Vivi's built-in device list", () => {
    const moved = traccarMobileDevices.filter((name) => placeDevice(name, "us")?.platform !== "traccar");
    expect(moved.sort()).toEqual(["Streamax", "Streamax AD Plus", "VIVI Vision A1", "VIVI Vision A1+"]);
  });

  it("has names that are safe to show", () => {
    expect([...DEVICE_CATEGORIES, ...Object.values(PLATFORM_LABEL)].join(" ")).not.toMatch(/trackerax|traccar/i);
  });
});
