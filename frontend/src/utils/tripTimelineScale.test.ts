import { describe, expect, it } from "vitest";
import { buildTimelineScale, timelineLabelStepMs } from "./tripTimelineScale";
import { timelineAnchorSnapMinutes, timelineWindowFromAnchor } from "./tripTimelineRows";

const HOUR = 60 * 60 * 1000;

describe("timeline scale", () => {
  it("labels a 24h window every 3 hours on the site's clock, naming midnight and midday", () => {
    // 11/12/2026 13:51 EAT (UTC+3) for 24 hours.
    const start = Date.UTC(2026, 11, 11, 10, 51);
    const scale = buildTimelineScale(start, start + 24 * HOUR, "Africa/Nairobi");
    expect(scale.labels.map((l) => l.label)).toEqual([
      "15:00", "18:00", "21:00", "Midnight", "03:00", "06:00", "09:00", "Midday"
    ]);
    expect(scale.labels.filter((l) => l.named).map((l) => l.label)).toEqual(["Midnight", "Midday"]);
    expect(scale.labels.find((l) => l.midnight)?.atMs).toBe(Date.UTC(2026, 11, 11, 21, 0));
    // Ticks every 30 minutes, taller on the hour and on the labels.
    expect(scale.ticks.filter((t) => t.level === "label")).toHaveLength(8);
    expect(scale.ticks.filter((t) => t.level === "mid")).toHaveLength(16);
  });

  it("keeps a handful of labels for short windows", () => {
    expect(timelineLabelStepMs(5 * 60 * 1000)).toBe(60 * 1000);
    expect(timelineLabelStepMs(HOUR)).toBe(10 * 60 * 1000);
    expect(timelineLabelStepMs(7 * 24 * HOUR)).toBe(24 * HOUR);
  });
});

describe("window anchor snapping", () => {
  it("lets short windows start inside the hour and takes fractional offsets", () => {
    const anchor = new Date(2026, 11, 12, 10, 37);
    expect(timelineAnchorSnapMinutes("24h")).toBe(60);
    expect(new Date(timelineWindowFromAnchor(anchor, "24h").startMs).getMinutes()).toBe(0);
    expect(new Date(timelineWindowFromAnchor(anchor, "1h").startMs).getMinutes()).toBe(30);
    expect(new Date(timelineWindowFromAnchor(anchor, "5m").startMs).getMinutes()).toBe(37);
    const shifted = timelineWindowFromAnchor(anchor, "24h", 1.5);
    expect(shifted.startMs - timelineWindowFromAnchor(anchor, "24h").startMs).toBe(1.5 * HOUR);
  });
});
