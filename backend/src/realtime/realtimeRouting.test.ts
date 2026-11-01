import { describe, expect, it } from "vitest";
import { isVerifiedRealtimeUser, realtimeHubForRegion } from "./realtimeRouting";

describe("REALTIME_WS_VPS_REGIONS", () => {
  it("keeps every region on the VPS hub when the var is missing (production since 2026-10-22)", () => {
    expect(realtimeHubForRegion(undefined, "za")).toBe("vps");
    expect(realtimeHubForRegion(undefined, "west-africa")).toBe("vps");
  });

  it("sends every region to the VPS hub with * or all", () => {
    expect(realtimeHubForRegion("*", "uk")).toBe("vps");
    expect(realtimeHubForRegion(" ALL ", "za")).toBe("vps");
  });

  it("turns the VPS hub on only for the listed regions", () => {
    expect(realtimeHubForRegion("za, uk", "za")).toBe("vps");
    expect(realtimeHubForRegion("za,uk", "UK")).toBe("vps");
    expect(realtimeHubForRegion("za,uk", "west-africa")).toBe("do");
    expect(realtimeHubForRegion("za", undefined)).toBe("do");
  });

  it("rolls every region back to the Durable Object when empty, none or off", () => {
    for (const flag of ["", "  ", "none", "OFF", "false"]) {
      expect(realtimeHubForRegion(flag, "za")).toBe("do");
    }
  });
});

describe("isVerifiedRealtimeUser", () => {
  it("treats Worker placeholders as unverified", () => {
    expect(isVerifiedRealtimeUser("user-1")).toBe(true);
    expect(isVerifiedRealtimeUser("__admin__")).toBe(false);
    expect(isVerifiedRealtimeUser("__session__")).toBe(false);
    expect(isVerifiedRealtimeUser("")).toBe(false);
  });
});
