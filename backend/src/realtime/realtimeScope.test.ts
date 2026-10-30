import { describe, expect, it } from "vitest";
import { alertInSite, buildRealtimeScope, inScope } from "./realtimeScope";

const assets = [
  { imei: "111", site: "MMULU COMPANY", traccarDeviceId: 20 },
  { imei: "222", site: "MMULU COMPANY" }, // no stored Traccar id: matched by IMEI
  { imei: "333", site: "WJL", traccarDeviceId: 31 }
];
const devices = [
  { id: 20, uniqueId: "111" },
  { id: 21, uniqueId: "222" },
  { id: 31, uniqueId: "333" },
  { id: 99, uniqueId: "999" } // another organisation's device on the shared Traccar
];

describe("realtime scope", () => {
  it("limits a site to its own assets' devices", () => {
    const scope = buildRealtimeScope(assets, devices, "Mmulu Company");
    expect([...scope.deviceIds].sort()).toEqual([20, 21]);
    expect(inScope(scope, 31)).toBe(false);
    expect(inScope(scope, 99)).toBe(false);
    expect(inScope(scope, undefined, "222")).toBe(true);
  });

  it("without a site, covers the tenant's assets only — never other tenants' devices", () => {
    const scope = buildRealtimeScope(assets, devices, "");
    expect([...scope.deviceIds].sort()).toEqual([20, 21, 31]);
    expect(inScope(scope, 99)).toBe(false);
  });

  it("an unknown tenant (no assets) sees nothing", () => {
    expect(buildRealtimeScope([], devices, "").deviceIds.size).toBe(0);
  });

  it("drops alerts from other sites when a site is selected", () => {
    expect(alertInSite({ site: "WJL" }, "MMULU COMPANY")).toBe(false);
    expect(alertInSite({ site: "mmulu company" }, "MMULU COMPANY")).toBe(true);
    expect(alertInSite({ site: "WJL" }, "")).toBe(true);
  });
});
