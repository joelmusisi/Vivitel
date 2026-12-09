import { describe, expect, it } from "vitest";
import { buildVisibleTimelineRows, carrySelection, rangeToMilliseconds, timelineWindowFromAnchor } from "./tripTimelineRows";

describe("timeline windows", () => {
  it("keeps a 24h window on the selected day", () => {
    const anchor = new Date(2026, 9, 8, 0, 0, 0);
    const window = timelineWindowFromAnchor(anchor, "24h");
    expect(window.endMs - window.startMs).toBe(rangeToMilliseconds("24h"));
    expect(new Date(window.startMs).getDate()).toBe(8);
    expect(new Date(window.endMs).getDate()).toBe(9);
  });

  it("looks backward across a month ending on the selected day", () => {
    const anchor = new Date(2026, 9, 8, 0, 0, 0);
    const window = timelineWindowFromAnchor(anchor, "30d");
    expect(window.endMs - window.startMs).toBe(30 * 24 * 60 * 60 * 1000);
    expect(new Date(window.endMs).getDate()).toBe(9);
    expect(new Date(window.startMs).getMonth()).toBe(8);
  });
});

import { localWallClockToZone, zonedParts } from "./zonedClock";

describe("EAT timeline clock", () => {
  it("reads a picked local date/time as the same wall-clock in EAT, in any browser zone", () => {
    const pickedMidnight = new Date(2026, 9, 24, 0, 0, 0).getTime(); // 24 Oct 00:00 on the user's PC
    expect(zonedParts(localWallClockToZone(pickedMidnight, "Africa/Nairobi"), "Africa/Nairobi")).toMatchObject({ year: 2026, month: 10, day: 24, hour: 0, minute: 0 });
    const picked0630 = new Date(2026, 9, 23, 6, 30, 0).getTime();
    expect(zonedParts(localWallClockToZone(picked0630, "Africa/Nairobi"), "Africa/Nairobi")).toMatchObject({ day: 23, hour: 6, minute: 30 });
  });
});

describe("selected notifications while the list loads or changes", () => {
  it("shows no placeholder row before the names are known", () => {
    expect(buildVisibleTimelineRows(["1", "2", "13"], [])).toEqual([]);
  });

  it("keeps the same notifications selected when the list changes", () => {
    expect(carrySelection(["1", "3"], ["Fatigue", "Panic", "Smoking"], ["Crash", "Fatigue", "Smoking"])).toEqual(["2", "3"]);
  });
});
