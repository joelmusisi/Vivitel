import { describe, expect, it } from "vitest";
import { BUILT_IN_DEFAULT_NOTIFICATIONS, withBuiltInDefaultNotifications } from "./builtInDefaultNotifications";
import { libraryRowDeviceActions } from "./alertDeviceActions";
import {
  advanceRuleEpisode,
  evaluateLibraryRow,
  isServerEvaluatedLibraryRow,
  libraryRowDelayMs,
  nativeTraccarTypeForLibraryRow,
  type ServerLibraryRow
} from "./serverAlertRules";
import { bindingCoversSiteEvent, libraryNotificationIsAvailable } from "./siteNotificationScope";

const library = withBuiltInDefaultNotifications([]);
const row = (description: string) => {
  const found = library.find((item) => item.description === description);
  if (!found) throw new Error(`missing built-in: ${description}`);
  return found;
};
const position = (attributes: Record<string, unknown>, speedKph = 0) => ({ speed: speedKph / 1.852, attributes });

describe("built-in default notifications", () => {
  it("are all present, on, locked as Default and evaluated by the server", () => {
    expect(library).toHaveLength(BUILT_IN_DEFAULT_NOTIFICATIONS.length);
    for (const item of library) {
      expect(item.type).toBe("Default");
      expect(item.availability).toBe("Available");
      expect(isServerEvaluatedLibraryRow(item), item.description).toBe(true);
    }
  });

  it("switch on a stored row that was unavailable, keeping what the user set on it", () => {
    const stored: ServerLibraryRow[] = [
      {
        description: "Power Disconnected",
        type: "System",
        availability: "Unavailable",
        eventId: "23",
        parameters: { actions: { relayOne: { enabled: true, duration: "5 seconds" } } } as any
      }
    ];
    const merged = withBuiltInDefaultNotifications(stored);
    const power = merged[0];
    expect(power).toMatchObject({ description: "Power Disconnected", type: "Default", availability: "Available", eventId: "23" });
    expect(libraryRowDeviceActions(power as any)).toEqual([{ kind: "relayOne", output: 1, delayMs: 0, seconds: 5 }]);
    expect(libraryNotificationIsAvailable(merged, "Power Disconnected")).toBe(true);
  });

  it("Power Disconnected fires on the device alarm or on a dead supply, case-insensitively", () => {
    const power = row("Power Disconnected");
    expect(evaluateLibraryRow(power, position({ alarm: "powerCut" }))).toBe(true);
    expect(evaluateLibraryRow(power, position({ alarm: "jamming,powerCut" }))).toBe(true);
    expect(evaluateLibraryRow(power, position({ power: 0.4 }))).toBe(true);
    expect(evaluateLibraryRow(power, position({ power: 13.8 }))).toBe(false);
    // A parameter catalog that names the field "Power" still reads Traccar's "power".
    expect(evaluateLibraryRow(power, position({ power: 0.4 }), [{ name: "Power" }])).toBe(true);
  });

  it("Power Reconnected, jamming, tamper, tow and panic follow the device alarm", () => {
    expect(evaluateLibraryRow(row("Power Reconnected"), position({ alarm: "powerRestored" }))).toBe(true);
    expect(evaluateLibraryRow(row("Power Reconnected"), position({ power: 13.8 }))).toBe(false);
    expect(evaluateLibraryRow(row("GPS jamming"), position({ alarm: "jamming" }))).toBe(true);
    expect(evaluateLibraryRow(row("Tamper detected"), position({ alarm: "tampering" }))).toBe(true);
    expect(evaluateLibraryRow(row("Asset Towed"), position({ alarm: "tow" }))).toBe(true);
    expect(evaluateLibraryRow(row("Panic Alert"), position({ alarm: "sos" }))).toBe(true);
  });

  it("GPS signal loss needs fewer than 3 satellites for 2 minutes", () => {
    const gps = row("GPS signal loss");
    expect(evaluateLibraryRow(gps, position({ sat: 1 }))).toBe(true);
    expect(evaluateLibraryRow(gps, position({ sat: 9 }))).toBe(false);
    expect(evaluateLibraryRow(gps, position({}))).toBe(false);
    expect(libraryRowDelayMs(gps)).toBe(120_000);
    let step = advanceRuleEpisode(undefined, true, 0, libraryRowDelayMs(gps));
    expect(step.fire).toBe(false);
    step = advanceRuleEpisode(step.state, true, 119_000, libraryRowDelayMs(gps));
    expect(step.fire).toBe(false);
    step = advanceRuleEpisode(step.state, true, 121_000, libraryRowDelayMs(gps));
    expect(step.fire).toBe(true);
  });

  it("CAN loss fires only for a moving, running vehicle whose CAN engine speed reads zero", () => {
    const can = row("CAN loss detected");
    expect(evaluateLibraryRow(can, position({ ignition: true, rpm: 0 }, 40))).toBe(true);
    expect(evaluateLibraryRow(can, position({ ignition: true, rpm: 1400 }, 40))).toBe(false);
    expect(evaluateLibraryRow(can, position({ ignition: true, rpm: 0 }, 0))).toBe(false);
    // A tracker with no CAN data never raises it.
    expect(evaluateLibraryRow(can, position({ ignition: true }, 40))).toBe(false);
    expect(libraryRowDelayMs(can)).toBe(60_000);
  });

  it("harsh acceleration, braking and cornering fire on the tracker's alarm or Teltonika io253", () => {
    const accel = row("Harsh acceleration");
    const brake = row("Harsh braking");
    const corner = row("Harsh Cornering");
    expect(evaluateLibraryRow(accel, position({ alarm: "hardAcceleration" }, 40))).toBe(true);
    expect(evaluateLibraryRow(brake, position({ alarm: "hardBraking" }, 40))).toBe(true);
    expect(evaluateLibraryRow(corner, position({ alarm: "hardCornering" }, 40))).toBe(true);
    expect(evaluateLibraryRow(accel, position({ io253: 1 }, 40))).toBe(true);
    expect(evaluateLibraryRow(brake, position({ io253: 2 }, 40))).toBe(true);
    expect(evaluateLibraryRow(corner, position({ io253: 3 }, 40))).toBe(true);
    // Each fires only for its own event.
    expect(evaluateLibraryRow(accel, position({ alarm: "hardBraking", io253: 2 }, 40))).toBe(false);
    expect(evaluateLibraryRow(brake, position({ io253: 3 }, 40))).toBe(false);
    expect(evaluateLibraryRow(corner, position({}, 40))).toBe(false);
    for (const item of [accel, brake, corner]) expect(libraryRowDelayMs(item)).toBe(0);
  });

  it("an existing harsh row keeps its name and the user's actions when it becomes a default", () => {
    const merged = withBuiltInDefaultNotifications([
      {
        description: "Harsh braking",
        type: "System",
        availability: "Unavailable",
        parameters: {
          conditions: [{ field: "Speed", operator: ">", value: "5" }],
          actions: { buzzer: { enabled: true, duration: "Sound the buzzer for 3 seconds" } }
        } as any
      }
    ]);
    const brake = merged.find((item) => item.description === "Harsh braking");
    expect(merged.filter((item) => item.description?.toLowerCase() === "harsh braking")).toHaveLength(1);
    expect(brake).toMatchObject({ type: "Default", availability: "Available" });
    expect(libraryRowDeviceActions(brake as any)).toEqual([{ kind: "buzzer", output: 2, delayMs: 0, seconds: 3 }]);
    // The old Speed > 5 condition is replaced by the alarm conditions.
    expect(evaluateLibraryRow(brake!, position({}, 60))).toBe(false);
  });

  it("Excessive idle is ignition on and stationary for 10 minutes", () => {
    const idle = row("Excessive idle");
    expect(evaluateLibraryRow(idle, position({ ignition: true, motion: false }))).toBe(true);
    expect(evaluateLibraryRow(idle, position({ ignition: true, motion: true }))).toBe(false);
    expect(libraryRowDelayMs(idle)).toBe(600_000);
  });

  it("GPS speed fallback fires when the asset moves with no ignition signal", () => {
    const fallback = row("Diagnostic: GPS velocity as speed fallback");
    expect(evaluateLibraryRow(fallback, position({ ignition: false }, 30))).toBe(true);
    expect(evaluateLibraryRow(fallback, position({ ignition: true }, 30))).toBe(false);
    expect(evaluateLibraryRow(fallback, position({ ignition: false }, 2))).toBe(false);
    expect(libraryRowDelayMs(fallback)).toBe(60_000);
  });
});

describe("Fuel raise (renamed from Fuel increase)", () => {
  it("is Traccar's deviceFuelIncrease event under either name", () => {
    expect(nativeTraccarTypeForLibraryRow({ description: "Fuel raise" })).toBe("deviceFuelIncrease");
    expect(nativeTraccarTypeForLibraryRow({ description: "Fuel increase" })).toBe("deviceFuelIncrease");
  });

  it("Fuel drop and Fuel raise are always on, even in a library saved before the change", () => {
    const merged = withBuiltInDefaultNotifications([
      { description: "Fuel drop", type: "Default", availability: "Unavailable" },
      { description: "Fuel increase", type: "Default", availability: "Unavailable" }
    ]);
    expect(libraryNotificationIsAvailable(merged, "Fuel drop")).toBe(true);
    expect(libraryNotificationIsAvailable(merged, "Fuel raise")).toBe(true);
  });

  it("bindings and libraries saved under the old name still match", () => {
    expect(bindingCoversSiteEvent({ site: "WJL", monitoredEvents: ["Fuel increase"] }, "Fuel raise", "WJL")).toBe(true);
    expect(bindingCoversSiteEvent({ site: "WJL", monitoredEvents: ["Fuel raise"] }, "Fuel increase", "WJL")).toBe(true);
    expect(libraryNotificationIsAvailable([{ description: "Fuel increase", availability: "Available" }], "Fuel raise")).toBe(true);
  });
});
