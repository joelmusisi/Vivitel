import { describe, expect, it } from "vitest";
import {
  ensureSiteTraccarDefaultNotifications,
  isActiveOnlyFuelNotificationDescription,
  isTraccarDefaultNotificationDescription,
  isViviBuiltInDefaultNotification,
  notificationRows,
  toCanonicalNotificationDescription,
  VIVI_BUILT_IN_DEFAULT_NOTIFICATIONS,
  type NotificationRow
} from "./notificationLibrary";
import { resolveTraccarNotificationEvent } from "../utils/notificationEventMatch";

const find = (items: NotificationRow[], description: string) =>
  items.find((row) => row.description.toLowerCase() === description.toLowerCase());

describe("Fuel drop and Fuel raise defaults", () => {
  it("are locked Traccar defaults in every new site library", () => {
    for (const name of ["Fuel drop", "Fuel raise"]) {
      const row = find(notificationRows, name);
      expect(row, name).toBeDefined();
      expect(row?.type).toBe("Default");
      expect(row?.availability).toBe("Available");
      expect(isTraccarDefaultNotificationDescription(name)).toBe(true);
      expect(isActiveOnlyFuelNotificationDescription(name)).toBe(true);
    }
    expect(find(notificationRows, "Fuel increase")).toBeUndefined();
  });

  it("a stored \"Fuel increase\" becomes \"Fuel raise\" and keeps the user's settings", () => {
    const stored: NotificationRow[] = [
      {
        description: "Fuel increase",
        type: "Default",
        availability: "Available",
        eventId: "9",
        notificationVideo: { enabled: true, beforeSeconds: 5, afterSeconds: 5 },
        parameters: { actions: { buzzer: { enabled: true, duration: "5 seconds" } } }
      }
    ];
    const { items, changed } = ensureSiteTraccarDefaultNotifications(stored);
    expect(changed).toBe(true);
    expect(find(items, "Fuel increase")).toBeUndefined();
    const raise = find(items, "Fuel raise");
    expect(raise?.availability).toBe("Available");
    expect(raise?.notificationVideo?.enabled).toBe(true);
    expect(raise?.parameters?.actions?.buzzer?.enabled).toBe(true);
    expect(toCanonicalNotificationDescription("Fuel increase")).toBe("Fuel raise");
  });

  it("Traccar's fuelIncrease event shows as Fuel raise in analysis", () => {
    const catalog = ensureSiteTraccarDefaultNotifications([]).items;
    const hit = resolveTraccarNotificationEvent(catalog, "fuelIncrease");
    expect(hit && catalog[Number(hit.id) - 1]?.description).toBe("Fuel raise");
    const current = resolveTraccarNotificationEvent(catalog, "deviceFuelIncrease");
    expect(current && catalog[Number(current.id) - 1]?.description).toBe("Fuel raise");
  });
});

describe("VIVI built-in defaults", () => {
  const library = ensureSiteTraccarDefaultNotifications([]).items;

  it("are in every site library, on, locked, with fixed conditions", () => {
    for (const def of VIVI_BUILT_IN_DEFAULT_NOTIFICATIONS) {
      const row = find(library, def.description);
      expect(row, def.description).toBeDefined();
      expect(row?.type).toBe("Default");
      expect(row?.availability).toBe("Available");
      expect(row?.parameters?.conditions?.length).toBe(def.conditions.length);
      expect(isViviBuiltInDefaultNotification(def.description)).toBe(true);
    }
  });

  it("harsh acceleration, braking and cornering are kept as defaults (not dropped as Traccar exclusions)", () => {
    const stored: NotificationRow[] = [
      { description: "Harsh braking", type: "Default", availability: "Available", eventId: "40" },
      { description: "Harsh acceleration", type: "Default", availability: "Available", eventId: "41" }
    ];
    const items = ensureSiteTraccarDefaultNotifications(stored).items;
    for (const name of ["Harsh acceleration", "Harsh braking", "Harsh Cornering"]) {
      const row = find(items, name);
      expect(row, name).toBeDefined();
      expect(row?.type).toBe("Default");
      expect(row?.availability).toBe("Available");
      expect(row?.parameters?.conditions?.[0]?.field).toBe("alarm");
      expect(items.filter((item) => item.description.toLowerCase() === name.toLowerCase())).toHaveLength(1);
    }
    // Running the library through again changes nothing more.
    expect(ensureSiteTraccarDefaultNotifications(items).items.map((row) => row.eventId)).toEqual(items.map((row) => row.eventId));
  });

  it("Traccar's harsh-driving alarms show under these notifications in analysis", () => {
    const catalog = ensureSiteTraccarDefaultNotifications([]).items;
    for (const [alarm, name] of [
      ["hardAcceleration", "Harsh acceleration"],
      ["hardBraking", "Harsh braking"],
      ["hardCornering", "Harsh Cornering"]
    ]) {
      const hit = resolveTraccarNotificationEvent(catalog, "alarm", { alarm });
      expect(hit && catalog[Number(hit.id) - 1]?.description, alarm).toBe(name);
    }
  });

  it("thresholds cannot be changed: they are put back on every load", () => {
    const tampered: NotificationRow[] = [
      {
        description: "GPS signal loss",
        type: "Custom",
        availability: "Unavailable",
        eventId: "40",
        parameters: {
          conditions: [{ id: 1, field: "Satellites", operator: "<", value: "99" }],
          record: { delay: { hours: "5", minutes: "0", seconds: "0" } }
        }
      }
    ];
    const row = find(ensureSiteTraccarDefaultNotifications(tampered).items, "GPS signal loss");
    expect(row?.type).toBe("Default");
    expect(row?.availability).toBe("Available");
    expect(row?.parameters?.conditions?.find((c) => c.field === "Satellites")?.value).toBe("3");
    expect(row?.parameters?.record?.delay).toEqual({ hours: "0", minutes: "2", seconds: "0" });
  });

  it("keep the user's buzzer, relay, video and message choices", () => {
    const stored: NotificationRow[] = [
      {
        description: "Power Disconnected",
        type: "Default",
        availability: "Available",
        eventId: "23",
        notificationVideo: { enabled: true, beforeSeconds: 10, afterSeconds: 10, views: ["road"] },
        parameters: {
          actions: {
            buzzer: { enabled: true, duration: "Sound the buzzer for 5 seconds" },
            relayOne: { enabled: true, duration: "continuously when the condition is true" },
            relayTwo: { enabled: true, delay: { hours: "0", minutes: "0", seconds: "30" } }
          },
          active: { enabled: true, userAlerts: { email: true, inApp: true, sms: true } },
          record: { recordingType: "Alert", event: true }
        }
      }
    ];
    const row = find(ensureSiteTraccarDefaultNotifications(stored).items, "Power Disconnected");
    expect(row?.notificationVideo).toEqual(stored[0].notificationVideo);
    expect(row?.parameters?.actions).toEqual(stored[0].parameters?.actions);
    expect(row?.parameters?.active).toEqual(stored[0].parameters?.active);
    expect(row?.parameters?.record?.recordingType).toBe("Alert");
    expect(row?.parameters?.record?.event).toBe(true);
  });

  it("are added after the site's own rows, which keep their IDs", () => {
    const stored: NotificationRow[] = [
      { description: "Ignition on", type: "Default", availability: "Available", eventId: "2" },
      { description: "My custom alert", type: "Custom", availability: "Available", eventId: "16" }
    ];
    const items = ensureSiteTraccarDefaultNotifications(stored).items;
    const custom = Number(find(items, "My custom alert")?.eventId);
    expect(custom).toBe(16);
    for (const def of VIVI_BUILT_IN_DEFAULT_NOTIFICATIONS) {
      expect(Number(find(items, def.description)?.eventId), def.description).toBeGreaterThan(custom);
    }
    const ids = items.map((row) => row.eventId);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
