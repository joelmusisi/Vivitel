import { describe, expect, it } from "vitest";
import { readEventSchedule } from "../utils/eventSchedule";
import {
  VIVI_CAMERA_ALARM_NOTIFICATION_NAMES,
  ensureSiteTraccarDefaultNotifications,
  isViviCameraAlarmNotification,
  normalizeNotificationLibraryRow,
  notificationRows
} from "./notificationLibrary";

describe("VIVI camera alarm notifications", () => {
  it("are in the bundled library, available, without conditions, filmed unless a video would show nothing", () => {
    const notFilmed = VIVI_CAMERA_ALARM_NOTIFICATION_NAMES.filter(
      (name) => !notificationRows.find((item) => item.description === name)?.notificationVideo?.enabled
    );
    expect(notFilmed).toEqual([
      "VIVI Driver Camera Photo", "VIVI Traffic Sign Recognition", "VIVI Road Camera Photo", "VIVI Camera Covered",
      "VIVI Storage Fault", "VIVI Storage Almost Full", "VIVI Video Equipment Fault"
    ]);
    for (const name of VIVI_CAMERA_ALARM_NOTIFICATION_NAMES) {
      const row = notificationRows.find((item) => item.description === name);
      expect(row, name).toBeDefined();
      expect(row?.availability).toBe("Available");
      expect(row?.parameters?.conditions ?? [], name).toEqual([]);
      expect(isViviCameraAlarmNotification(name)).toBe(true);
    }
    expect(notificationRows.some((row) => row.description === "VIVI Phone Distraction")).toBe(true);
  });

  it("are added to a site library that lacks them without touching existing rows", () => {
    const custom = { description: "My custom alert", type: "Custom", availability: "Available", eventId: "7" };
    const { items, changed } = ensureSiteTraccarDefaultNotifications([custom]);
    expect(changed).toBe(true);
    for (const name of VIVI_CAMERA_ALARM_NOTIFICATION_NAMES) {
      expect(items.some((row) => row.description === name), name).toBe(true);
    }
    expect(items.some((row) => row.description === "My custom alert")).toBe(true);
  });

  it("have the same fixed number on every site, whatever number was saved before", () => {
    const site = (smokingId: string, extra: number) =>
      ensureSiteTraccarDefaultNotifications([
        ...Array.from({ length: extra }, (_, i) => ({ description: `Custom ${i}`, type: "Custom", availability: "Available", eventId: String(100 + i) })),
        { description: "VIVI Smoking", type: "System", availability: "Available", eventId: smokingId }
      ]).items;
    for (const items of [site("584", 3), site("591", 1100)]) {
      const id = (name: string) => items.find((row) => row.description === name)?.eventId;
      expect(id("VIVI Driver Fatigue")).toBe("1001");
      expect(id("VIVI Smoking")).toBe("1004");
      expect(id("VIVI Video Equipment Fault")).toBe("1036");
      expect(new Set(items.map((row) => row.eventId)).size).toBe(items.length);
      expect(ensureSiteTraccarDefaultNotifications(items).changed).toBe(false);
    }
  });

  it("do not move the number of any other row", () => {
    const before = ensureSiteTraccarDefaultNotifications([]).items.filter((row) => !isViviCameraAlarmNotification(row.description));
    expect(before.map((row) => row.eventId)).toEqual(before.map((_, index) => String(index + 1)));
  });

  it("keep a site's own edits to a VIVI row", () => {
    const edited = {
      description: "VIVI Smoking",
      type: "System",
      availability: "Unavailable",
      notificationVideo: { enabled: false, beforeSeconds: 5, afterSeconds: 5 }
    };
    const { items } = ensureSiteTraccarDefaultNotifications([edited]);
    const row = items.find((item) => item.description === "VIVI Smoking");
    expect(row?.availability).toBe("Unavailable");
    expect(row?.notificationVideo?.enabled).toBe(false);
  });

  it("keep the chosen seconds, photo choice and hours when saved", () => {
    const schedule = { enabled: true, days: ["monday"], from: "18:00", to: "06:00", offsetMinutes: 180 };
    const row = normalizeNotificationLibraryRow({
      description: "VIVI Smoking", type: "System", availability: "Available",
      notificationVideo: { enabled: true, beforeSeconds: 15, afterSeconds: 20, media: "video" },
      parameters: { conditions: [], schedule }
    });
    expect(row?.notificationVideo).toMatchObject({ beforeSeconds: 3, afterSeconds: 3, durationSeconds: 6, media: "video" });
    expect(row?.parameters?.schedule).toEqual(schedule);
    expect(readEventSchedule(schedule)).toEqual({ enabled: true, days: ["monday"], from: "18:00", to: "06:00" });
    expect(readEventSchedule(undefined).enabled).toBe(false);
  });
});
