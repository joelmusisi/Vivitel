import { describe, expect, it } from "vitest";
import { assetFuelBindingKey, resolveAssetDeviceBinding, resolveAssetFuelConfig } from "./assetFuelBinding";

const fuelLine = (analogInput: string, tank: string, mvMax: string) => ({
  id: "fuel",
  line: "Fuel",
  connected: true,
  analogInput,
  tankCapacityMax: tank,
  analogMvMin: "0",
  analogMvMax: mvMax
});

const bindings = [
  { id: "dev-shackman", name: "SHACKMAN 400L", site: "WJL", lines: [fuelLine("IO6", "400", "3500")] },
  { id: "dev-mitsubishi", name: "Mitsubishi 200L", site: "WJL", lines: [fuelLine("IO6", "200", "10000")] },
  { id: "dev-other-site", name: "Mitsubishi 200L", site: "MMULU COMPANY", lines: [fuelLine("IO9", "90", "5000")] }
];
const groups = [
  { id: "cfg-trucks", name: "Trucks", site: "WJL", deviceBinding: "SHACKMAN 400L" },
  { id: "cfg-pickups", name: "Pickups", site: "WJL", deviceBinding: "Mitsubishi 200L" },
  { id: "cfg-pickups-mmulu", name: "Pickups", site: "MMULU COMPANY", deviceBinding: "Mitsubishi 200L" }
];

describe("asset fuel binding resolution", () => {
  it("uses the asset's own configuration group binding, not another binding at the site", () => {
    const mitsubishi = { site: "WJL", configGroup: "Pickups" };
    const shackman = { site: "WJL", configGroup: "Trucks" };
    expect(resolveAssetDeviceBinding(mitsubishi, groups, bindings)?.id).toBe("dev-mitsubishi");
    expect(resolveAssetDeviceBinding(shackman, groups, bindings)?.id).toBe("dev-shackman");
    expect(resolveAssetFuelConfig(mitsubishi, groups, bindings)?.tankCapacity).toBe(200);
    expect(resolveAssetFuelConfig(shackman, groups, bindings)?.tankCapacity).toBe(400);
  });

  it("matches the configuration group id that assets store", () => {
    expect(resolveAssetDeviceBinding({ site: "WJL", configGroup: "cfg-pickups" }, groups, bindings)?.id).toBe("dev-mitsubishi");
    expect(resolveAssetDeviceBinding({ site: "WJL", configGroup: "cfg-pickups-mmulu" }, groups, bindings)).toBeNull();
  });

  it("resolves a same-named group and binding within the asset's site only", () => {
    const config = resolveAssetFuelConfig({ site: "MMULU COMPANY", configGroup: "Pickups" }, groups, bindings);
    expect(config?.analogInput).toBe("IO9");
    expect(config?.tankCapacity).toBe(90);
  });

  it("never borrows a site binding when the asset has no compiled group", () => {
    expect(resolveAssetFuelConfig({ site: "WJL" }, groups, bindings)).toBeNull();
    expect(resolveAssetFuelConfig({ site: "WJL", configGroup: "Unknown" }, groups, bindings)).toBeNull();
  });

  it("honours the per-asset device binding override used at compile", () => {
    const overridden = {
      site: "WJL",
      configGroup: "Trucks",
      configBindingOverrideFlag: "true",
      deviceBindingOverride: "Mitsubishi 200L"
    };
    expect(resolveAssetDeviceBinding(overridden, groups, bindings)?.id).toBe("dev-mitsubishi");
    expect(assetFuelBindingKey(overridden)).not.toBe(assetFuelBindingKey({ site: "WJL", configGroup: "Trucks" }));
  });

  it("keys the cache by site and group so groups at different sites never share a formula", () => {
    expect(assetFuelBindingKey({ site: "WJL", configGroup: "Pickups" })).not.toBe(
      assetFuelBindingKey({ site: "MMULU COMPANY", configGroup: "Pickups" })
    );
    expect(assetFuelBindingKey({ configGroup: "Pickups" }, "WJL")).toBe(
      assetFuelBindingKey({ site: "WJL", configGroup: "Pickups" })
    );
  });
});
