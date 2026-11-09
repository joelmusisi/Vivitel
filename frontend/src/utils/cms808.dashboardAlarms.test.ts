import { describe, expect, it } from "vitest";
import { allMappedCmsv6ArmTypes } from "./cmsv6AlarmTypes";
import { mergeCmsv6DashboardAlarms } from "./cms808";

describe("mergeCmsv6DashboardAlarms", () => {
  const at = "2026-11-01T08:00:00.000Z";
  const later = "2026-11-01T08:30:00.000Z";

  it("treats a stored copy of a live alarm as one alarm", () => {
    const merged = mergeCmsv6DashboardAlarms([{ armType: 618, createdAt: at }], [{ atp: 618, createdAt: at }]);
    expect(merged).toHaveLength(1);
  });

  it("adds stored alarms the platform no longer returns", () => {
    const merged = mergeCmsv6DashboardAlarms([{ armType: 618, createdAt: at }], [{ armType: 618, createdAt: later }]);
    expect(merged).toHaveLength(2);
  });

  it("keeps different alarm types at the same moment", () => {
    const merged = mergeCmsv6DashboardAlarms([{ armType: 618, createdAt: at }], [{ armType: 602, createdAt: at }]);
    expect(merged).toHaveLength(2);
  });
});

describe("dashboard alarm request", () => {
  it("covers the AI and video alarm codes", () => {
    const codes = allMappedCmsv6ArmTypes();
    for (const code of [618, 620, 602, 600, 4]) expect(codes).toContain(code);
  });
});
