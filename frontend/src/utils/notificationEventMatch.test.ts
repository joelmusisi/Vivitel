import { describe, expect, it } from "vitest";
import { groupTimelineRows, timelineRowDisplayLabel, timelineRowGroup } from "./tripTimelineRows";
import { resolveOccurrenceName } from "./historyNotificationOccurrences";
import { placeOccurrencesOnTrail } from "./historyNotificationOccurrences";

const catalog = [
  { description: "Ignition on", type: "Default", availability: "Available" },
  { description: "Ignition off", type: "Default", availability: "Available" },
  { description: "Over speeding", type: "Default", availability: "Available" },
  { description: "Panic", type: "Default", availability: "Available" }
];

describe("resolveOccurrenceName", () => {
  it("names Traccar event types by the bound library description", () => {
    expect(resolveOccurrenceName(catalog, "ignitionOn", {})).toBe("Ignition on");
    expect(resolveOccurrenceName(catalog, "ignitionOff", {})).toBe("Ignition off");
    expect(resolveOccurrenceName(catalog, "deviceOverspeed", {})).toBe("Over speeding");
  });

  it("names alarm subtypes and drops events with no bound row", () => {
    expect(resolveOccurrenceName(catalog, "sos", { alarm: "sos" })).toBe("Panic");
    expect(resolveOccurrenceName(catalog, "deviceOnline", {})).toBeNull();
  });
});

describe("placeOccurrencesOnTrail", () => {
  it("takes coordinates from the nearest trail sample", () => {
    const placed = placeOccurrencesOnTrail(
      [{ id: "a", atMs: 1_050, notificationName: "Panic", eventValue: "—", location: "" }],
      [
        { atMs: 1_000, lat: 1, lng: 2, location: "A" },
        { atMs: 2_000, lat: 3, lng: 4, location: "B" }
      ]
    );
    expect(placed[0]).toMatchObject({ lat: 1, lng: 2, location: "A" });
  });
});

describe("timeline row groups", () => {
  it("puts rows under named group headers", () => {
    expect(timelineRowGroup({ key: "ignition-on", label: "* Ignition On" })).toBe("Ignition");
    expect(timelineRowGroup({ key: "custom-4", label: "TEG101 - Distress Signal (panic pressed)" })).toBe("Panic Alert");
    expect(timelineRowGroup({ key: "overspeed", label: "Over speeding" })).toBe("Speeding");
    expect(timelineRowGroup({ key: "custom-9", label: "Mulu Entry and Exit" })).toBe("Locations");
  });

  it("keeps first-seen group order and strips the legacy star", () => {
    const groups = groupTimelineRows([
      { key: "overspeed", label: "Over speeding" },
      { key: "ignition-off", label: "* Ignition Off" },
      { key: "ignition-on", label: "* Ignition On" }
    ]);
    expect(groups.map((g) => g.group)).toEqual(["Speeding", "Ignition"]);
    expect(groups[1].rows).toHaveLength(2);
    expect(timelineRowDisplayLabel("* Ignition Off")).toBe("Ignition Off");
  });
});

import { deriveEventsFromPositions } from "./historyNotificationOccurrences";

describe("deriveEventsFromPositions", () => {
  it("turns ignition transitions and alarms into events", () => {
    const at = (min: number) => new Date(Date.UTC(2026, 9, 22, 8, min)).toISOString();
    const pos = (id: number, min: number, attributes: Record<string, unknown>) =>
      ({ id, deviceId: 7, fixTime: at(min), latitude: 0.3, longitude: 32.5, attributes } as any);
    const events = deriveEventsFromPositions([
      pos(1, 0, { ignition: false }),
      pos(2, 1, { ignition: true }),
      pos(3, 2, { ignition: true, alarm: "powerCut" }),
      pos(4, 3, { ignition: false })
    ]);
    expect(events.map((e) => e.type === "alarm" ? `alarm:${e.attributes.alarm}` : e.type)).toEqual([
      "ignitionOn",
      "alarm:powerCut",
      "ignitionOff"
    ]);
  });
});
