import { describe, expect, it } from "vitest";
import { VIVI_CAMERA_ALARM_NOTIFICATION_NAMES } from "../../../../frontend/src/data/notificationLibrary";
import { applyStreamaxAlerts, CAMERA_EVENTS, mergeAlertSpecs, streamaxAlertType, streamaxSchedule, type StreamaxAlertSpec } from "./alerts";
import { desiredStreamaxSettings, readSettingsState, SETTINGS_RECHECK_MS, settingsOrder, syncStreamaxSettings, type SettingsSource } from "./settings";

/** Every camera event in the platform's own list of alert types. */
const PLATFORM_CAMERA_EVENTS = [
  "adas_fcw", "adas_ldw", "adas_hmw", "adas_pcw", "adas_flc", "adas_road_sign_overrun", "adas_obstacle", "adas_road_sign_event", "adas_active_capture",
  "dms_drowsy", "dms_phone", "dms_smoking", "dms_distracted", "dms_driver_abnormal", "dms_auto_capture", "dms_driver_change", "dms_seatbelt",
  "dms_driver_absent", "dms_ir_sunglasses", "dms_auth_failed", "bsd_rear", "bsd_left_rear", "bsd_right_rear", "video_signal_loss", "video_occlusion",
  "video_storage_fault", "video_equipment_fault", "video_passenger_overload", "video_abnormal_driving", "video_storage_threshold", "accident"
];
const config = { baseUrl: "https://platform.test/api", apiHash: "key" } as any;
const platform = (alerts: object[] = []) => {
  const sent: Array<[string, any]> = [];
  const fetchImpl = async (url: string, init: RequestInit) => {
    if (init.method === "POST") sent.push([new URL(url).pathname.replace("/api", ""), JSON.parse(String(init.body))]);
    return new Response(JSON.stringify({ status: 1, items: { alerts } }));
  };
  return { sent, options: { fetchImpl } };
};
const smoking = (extra: Partial<StreamaxAlertSpec> = {}): StreamaxAlertSpec => ({ key: "dms_smoking", type: "dms_smoking", fields: {}, names: ["VIVI Smoking"], ...extra });

describe("camera events of the notification library", () => {
  it("has a notification for every camera event of the platform", () => {
    const mapped = new Set(VIVI_CAMERA_ALARM_NOTIFICATION_NAMES.map(streamaxAlertType));
    expect(PLATFORM_CAMERA_EVENTS.filter((type) => !mapped.has(type))).toEqual([]);
    expect(VIVI_CAMERA_ALARM_NOTIFICATION_NAMES.filter((name) => !streamaxAlertType(name))).toEqual([
      "VIVI No Mask", "VIVI Device Disconnected", "VIVI Rolling Stop", "VIVI Front Blind Area"
    ]);
  });

  it("shows an event under the name of the notification behind it", () => {
    for (const [type, name] of Object.entries(CAMERA_EVENTS)) expect(streamaxAlertType(name), name).toBe(type);
  });
});

describe("active hours", () => {
  const hours = (extra = {}) => ({ enabled: true, days: ["monday"], from: "08:00", to: "09:00", offsetMinutes: 0, ...extra });

  it("become quarter hours in the account's time zone", () => {
    expect(streamaxSchedule(hours(), 0)).toEqual({ monday: ["08:00", "08:15", "08:30", "08:45"] });
    // 08:00 in Kampala is midnight at UTC-5.
    expect(streamaxSchedule(hours({ offsetMinutes: 180 }), -300)).toEqual({ monday: ["00:00", "00:15", "00:30", "00:45"] });
    expect(streamaxSchedule(hours({ from: "23:30", to: "00:30", days: ["sunday"] }), 0)).toEqual({ sunday: ["23:30", "23:45"], monday: ["00:00", "00:15"] });
    expect(streamaxSchedule(hours({ from: "00:00", to: "00:30", offsetMinutes: 180 }), 0)).toEqual({ sunday: ["21:00", "21:15"] });
    for (const always of [undefined, hours({ enabled: false }), hours({ days: [] }), hours({ from: "" })]) expect(streamaxSchedule(always, 0)).toBeUndefined();
  });

  it("never narrow a second notification that shares the alert", () => {
    const schedule = { monday: ["08:00"] };
    expect(mergeAlertSpecs([smoking({ schedule }), smoking()])[0].schedule).toBeUndefined();
    expect(mergeAlertSpecs([smoking({ schedule }), smoking({ schedule: { monday: ["09:00"], friday: ["10:00"] } })])[0].schedule).toEqual({ monday: ["08:00", "09:00"], friday: ["10:00"] });
  });

  it("reach the alert with the video settings, are left alone when equal, and come off again", async () => {
    const schedule = { monday: ["08:00", "08:15"] };
    const spec = smoking({ schedule, video: { before: 15, after: 20, channel: 3, media: "video" } });
    const add = platform();
    await applyStreamaxAlerts(config, "42", [spec], undefined, add.options);
    const alert = { name: "VIVI:42:dms_smoking", type: "dms_smoking", active: 1, devices: [42], download_video: 1, media_type: "video", video_seconds_before: 3, video_seconds_after: 3, video_channel: 3, schedule: 1, schedules: schedule };
    expect(add.sent).toEqual([["/add_alert", alert]]);

    const equal = platform([{ id: 7, ...alert, schedules: JSON.stringify(schedule) }]);
    await applyStreamaxAlerts(config, "42", [spec], undefined, equal.options);
    expect(equal.sent).toEqual([]);

    const off = platform([{ id: 7, ...alert }]);
    await applyStreamaxAlerts(config, "42", [smoking({ video: spec.video })], undefined, off.options);
    expect(off.sent.map(([path, body]) => [path, body.schedule, "schedules" in body])).toEqual([["/edit_alert", 0, false]]);
  });

  it("come from the library row of the notification", () => {
    const source: SettingsSource = {
      tenantId: "a:b:c", groups: [], locationBindings: [], traccarNotifications: [], traccarGeofences: [], kphPerUnit: 1, accountOffsetMinutes: 0,
      notificationBindings: [{ site: "Depot", selectedAssets: ["T1"], monitoredEvents: ["VIVI Smoking", "VIVI Storage Fault"] }],
      library: [{ description: "VIVI Smoking", availability: "Available", parameters: { conditions: [], schedule: hours({ to: "08:15" }) } }] as any
    };
    const { specs, notApplied } = desiredStreamaxSettings({ site: "Depot", registration: "T1" }, source);
    expect(specs.map((spec) => [spec.key, spec.schedule])).toEqual([["dms_smoking", { monday: ["08:00"] }], ["video_storage_fault", undefined]]);
    expect(notApplied).toEqual([]);
  });
});

describe("keeping every vehicle's alerts in place", () => {
  it("compares unchanged settings with the platform again after a while, which puts back a removed alert", async () => {
    const state = readSettingsState(null);
    const desired = { specs: [smoking()], areas: [], notApplied: [] };
    expect(await syncStreamaxSettings(config, "42", desired, state, false, platform().options)).toBe(true);
    expect(await syncStreamaxSettings(config, "42", desired, state, false, platform().options)).toBe(false);
    state.devices["42"].appliedAtMs! -= SETTINGS_RECHECK_MS;
    const later = platform();
    expect(await syncStreamaxSettings(config, "42", desired, state, false, later.options)).toBe(true);
    expect(later.sent.map(([path]) => path)).toEqual(["/add_alert"]);
  });

  it("lets vehicles that keep failing wait behind the others", () => {
    const state = { ...readSettingsState(null), failed: { "1": 200, "2": 100 } };
    expect(settingsOrder(["1", "2", "3", "4"], (id) => id, state)).toEqual(["3", "4", "2", "1"]);
    expect(readSettingsState(JSON.stringify(state)).failed).toEqual(state.failed);
  });
});

describe("speed events on the platform", () => {
  const speed = (name: string, limit: number): StreamaxAlertSpec => ({ key: `overspeed:${name}`, type: "overspeed", fields: { overspeed: limit }, names: [name] });
  const existing = { id: 7, name: "VIVI:42:overspeed:mulu-speed", type: "overspeed", active: 1, overspeed: 80, download_video: 0 };
  const run = async (alerts: object[], specs: StreamaxAlertSpec[]) => {
    const server = platform(alerts);
    await applyStreamaxAlerts(config, "42", specs, undefined, server.options);
    return server.sent.map(([path, body]) => [path, body.id, body.name, body.overspeed ?? body.active]);
  };

  it("are edited in place for a new limit and for a new name", async () => {
    expect(await run([existing], [speed("mulu-speed", 90)])).toEqual([["/edit_alert", 7, "VIVI:42:overspeed:mulu-speed", 90]]);
    expect(await run([existing], [speed("town-speed", 80)])).toEqual([["/edit_alert", 7, "VIVI:42:overspeed:town-speed", 80]]);
    expect(await run([existing], [speed("mulu-speed", 80)])).toEqual([]);
  });

  it("are added beside an event that stays, and never take over a zone's or another device's alert", async () => {
    const add = ["/add_alert", undefined, "VIVI:42:overspeed:town-speed", 80];
    expect(await run([existing], [speed("mulu-speed", 80), speed("town-speed", 80)])).toEqual([add]);
    expect(await run([{ ...existing, name: "VIVI:42:overspeed:zone-3" }], [speed("town-speed", 80)])).toEqual([["/change_active_alert", 7, undefined, 0], add]);
    expect(await run([{ ...existing, name: "VIVI:43:overspeed:mulu-speed" }], [speed("town-speed", 80)])).toEqual([add]);
  });
});
