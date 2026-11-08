import { describe, expect, it } from "vitest";
import { registerCmsv6Vehicle } from "./registerAsset";

const ok = (data: Record<string, unknown> = {}) => ({ ok: true, result: 0, message: "Success", action: "", data });

const listing = (vehicles: unknown[], companys: unknown[] = [{ id: 5, nm: "Top", pid: 0 }]) => ok({ vehicles, companys });

function platform(list = listing([]), addResult = ok()) {
  const calls: Array<{ action: string; params: Record<string, unknown> }> = [];
  const call = async (action: string, params: Record<string, unknown>) => {
    calls.push({ action, params });
    return action.endsWith("queryUserVehicle") ? list : addResult;
  };
  return { call, calls, added: () => calls.filter((row) => row.action.endsWith("addVehicle")) };
}

const asset = { registration: "UA 1", standaloneMode: "yes", imei: "053020001022", cameraSerial: "" };

describe("putting a Standalone camera on CMSV6", () => {
  it("creates a new camera under the account's company", async () => {
    const cms = platform();
    const result = await registerCmsv6Vehicle({ call: cms.call, asset });
    expect(result.status).toBe("created");
    expect(cms.added()[0].params).toMatchObject({ vehiIdno: "UA 1", devIdno: "053020001022", devType: 7, factoryType: 0, companyName: "Top" });
  });

  it("uses the site's linked company, by id", async () => {
    const cms = platform(listing([], [{ id: 5, nm: "Top", pid: 0 }, { id: 9, nm: "Riham Demo", pid: 5 }]));
    await registerCmsv6Vehicle({ call: cms.call, asset, companyLink: { companyId: 9, companyName: "Old name" } as any });
    expect(cms.added()[0].params.companyName).toBe("Riham Demo");
  });

  it("leaves a camera already on the account untouched", async () => {
    const cms = platform(listing([{ nm: "053020001022", dl: [{ id: "053020001022" }] }]));
    const result = await registerCmsv6Vehicle({ call: cms.call, asset });
    expect(result).toMatchObject({ ok: true, status: "already-on-cmsv6" });
    expect(cms.added()).toHaveLength(0);
  });

  it("never overwrites another vehicle that has the same plate", async () => {
    const cms = platform(listing([{ nm: "UA 1", dl: [{ id: "999999999999" }] }]));
    const result = await registerCmsv6Vehicle({ call: cms.call, asset });
    expect(result.ok).toBe(false);
    expect(cms.added()).toHaveLength(0);
  });

  it("does not guess when the account has several top companies", async () => {
    const cms = platform(listing([], [{ id: 1, nm: "A", pid: 0 }, { id: 2, nm: "B", pid: 0 }]));
    expect((await registerCmsv6Vehicle({ call: cms.call, asset })).ok).toBe(false);
    expect(cms.added()).toHaveLength(0);
  });

  it("reports a refusal from CMSV6", async () => {
    const cms = platform(listing([]), { ok: false, result: 2, message: "No permission", action: "", data: {} });
    expect(await registerCmsv6Vehicle({ call: cms.call, asset })).toMatchObject({ ok: false, message: "No permission" });
  });

  it("needs a device ID", async () => {
    const cms = platform();
    expect((await registerCmsv6Vehicle({ call: cms.call, asset: { registration: "UA 1" } })).ok).toBe(false);
    expect(cms.calls).toHaveLength(0);
  });
});
