import { describe, expect, it } from "vitest";
import {
  countAssetsForConfigGroups,
  isDefaultConfigGroupRef,
  listAssetsForConfigGroup
} from "./configGroupSiteAssets";

const muluGroup = {
  id: "mulu-fuel-group",
  name: "Mulu_Transport_Fuel_Test_Group",
  site: "MMULU COMPANY"
};

describe("configGroupSiteAssets", () => {
  it("detects default group refs", () => {
    expect(isDefaultConfigGroupRef("default-group")).toBe(true);
    expect(isDefaultConfigGroupRef("Default")).toBe(true);
    expect(isDefaultConfigGroupRef("")).toBe(true);
    expect(isDefaultConfigGroupRef("Mulu_Transport_Fuel_Test_Group")).toBe(false);
  });

  it("starts every group empty: only assigned vehicles are in it", () => {
    const assets = [
      { site: "MMULU COMPANY", configGroup: "mulu-fuel-group", registration: "by id" },
      { site: "MMULU COMPANY", configurationGroup: muluGroup.name, registration: "by name" },
      { site: "MMULU COMPANY", configGroup: "default-group", registration: "default" },
      { site: "MMULU COMPANY", configGroup: "", registration: "none" },
      { site: "OTHER", configGroup: "mulu-fuel-group", registration: "other site" },
      { site: "MMULU COMPANY", configGroup: "other-group", configurationGroup: muluGroup.name, registration: "other group" }
    ];
    expect(listAssetsForConfigGroup(muluGroup, assets).map((row) => row.registration)).toEqual(["by id", "by name"]);
    expect(listAssetsForConfigGroup({ id: "", name: "New group", site: "MMULU COMPANY" }, assets)).toEqual([]);
  });

  it("keeps vehicles in a renamed default group when the site gets a second group", () => {
    const trucks = { id: "default-group", name: "Mulu_Transport_Fuel_Test_Group", site: "MMULU COMPANY" };
    const cameras = { id: "cfg-1", name: "Mulu Camera Trial", site: "MMULU COMPANY" };
    const vehicles = [
      { site: "MMULU COMPANY", configGroup: "default-group", configurationGroup: trucks.name },
      { site: "MMULU COMPANY", configGroup: "default-group" }
    ];
    expect(listAssetsForConfigGroup(cameras, vehicles)).toEqual([]);
    expect(listAssetsForConfigGroup(trucks, vehicles)).toEqual(vehicles);
  });

  it("counts by both group id and name", () => {
    const assets = [
      { site: "MMULU COMPANY", configGroup: "mulu-fuel-group" },
      { site: "MMULU COMPANY", configGroup: "default-group" },
      { site: "MMULU COMPANY", configurationGroup: "Mulu_Transport_Fuel_Test_Group" }
    ];
    const counts = countAssetsForConfigGroups([muluGroup], assets);
    expect(counts.get("mulu-fuel-group")).toBe(2);
    expect(counts.get("mulu_transport_fuel_test_group")).toBe(2);
  });
});
