import { describe, expect, it } from "vitest";
import { confirmedRemovals, NO_CONFIGURATION_GROUP, NOT_COMMISSIONED, planStreamaxCleanup } from "./cleanup";

const device = (id: string, imei: string) => ({ platformDeviceId: id, platformImei: imei, name: imei, status: "", noGps: false });
const groups = [{ id: "g1", name: "Trucks", site: "Depot" }];
const linked = (id: string, imei: string, extra = {}) => ({
  id: `asset-${id}`, imei, site: "Depot", devicePlatform: "streamax", platformDeviceId: id, platformImei: imei, ...extra
});

describe("Streamax clean-up plan", () => {
  const plan = planStreamaxCleanup({
    devices: [device("1", "IMEI1"), device("2", "IMEI2"), device("3", "IMEI3"), device("4", "IMEI4")],
    tenants: [
      {
        tenantId: "a:b:c",
        groups,
        assets: [
          linked("1", "IMEI1", { configGroup: "g1" }), // commissioned, grouped → keep
          linked("2", "IMEI2"), // commissioned, no group → remove
          { id: "asset-3", imei: "IMEI3", configGroup: "g1", site: "Depot" } // same IMEI, never commissioned → remove
        ]
      }
    ]
  });

  it("keeps only devices commissioned from Vivi whose asset has a configuration group", () => {
    expect(plan.keep.map((row) => row.platformDeviceId)).toEqual(["1"]);
  });

  it("lists every other device with its reason", () => {
    expect(plan.remove).toEqual([
      expect.objectContaining({ platformDeviceId: "2", reason: NO_CONFIGURATION_GROUP, assetId: "asset-2" }),
      expect.objectContaining({ platformDeviceId: "3", reason: NOT_COMMISSIONED }),
      expect.objectContaining({ platformDeviceId: "4", reason: NOT_COMMISSIONED })
    ]);
  });

  it("does not count a link whose identifier no longer matches", () => {
    const stale = planStreamaxCleanup({
      devices: [device("9", "NEW")],
      tenants: [{ tenantId: "t", groups, assets: [linked("9", "OLD", { configGroup: "g1" })] }]
    });
    expect(stale.remove[0]).toEqual(expect.objectContaining({ reason: NOT_COMMISSIONED }));
  });

  it("deletes only ids that are both requested and listed for removal", () => {
    expect(confirmedRemovals(plan, ["1", "3", "99"]).map((row) => row.platformDeviceId)).toEqual(["3"]);
    expect(confirmedRemovals(plan, "3")).toEqual([]);
  });
});
