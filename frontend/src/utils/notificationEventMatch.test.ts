import { describe, expect, it } from "vitest";
import { buildVisibleTimelineRows, groupTimelineRows, timelineRowDisplayLabel, timelineRowGroup } from "./tripTimelineRows";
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

  it("never files Traccar's own speed-limit events under a custom notification that mentions speeding", () => {
    const site = [
      { description: "Ignition on", type: "Default", availability: "Available" },
      { description: "Mulu Over Speeding", type: "Custom", availability: "Available" },
      { description: "Depot Entry and Exit", type: "Custom", availability: "Available" }
    ];
    expect(resolveOccurrenceName(site, "deviceOverspeed", {})).toBeNull();
    expect(resolveOccurrenceName(site, "alarm", { alarm: "overspeed" })).toBeNull();
    // The device's own Mulu Over Speeding event (stamped with its binding) still resolves.
    expect(
      resolveOccurrenceName(site, "alarm", { viviConfig: { description: "Mulu Over Speeding" } })
    ).toBe("Mulu Over Speeding");
    // Geofence names still find their location row.
    expect(resolveOccurrenceName(site, "geofenceEnter", { geofenceName: "Depot" })).toBe("Depot Entry and Exit");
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

describe("buildVisibleTimelineRows", () => {
  it("shows a custom notification under its own name, not the generic Over speeding lane", () => {
    const notifications = [
      { id: "1", name: "Over speeding" },
      { id: "2", name: "Mulu Over Speeding" },
      { id: "3", name: "Ignition on" }
    ];
    const onlyCustom = buildVisibleTimelineRows(["2", "3"], notifications);
    expect(onlyCustom.map((row) => row.label)).toEqual(["* Ignition On", "Mulu Over Speeding"]);
    // Keeps the speeding marker style and sits under the Speeding group.
    expect(onlyCustom[1]).toMatchObject({ key: "custom-2", markerVariant: "speed" });
    expect(timelineRowGroup(onlyCustom[1])).toBe("Speeding");
    // The library's own "Over speeding" still uses the fixed lane.
    expect(buildVisibleTimelineRows(["1"], notifications).map((row) => row.key)).toEqual(["overspeed"]);
  });
});
