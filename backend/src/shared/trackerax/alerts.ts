import { trackeraxGet, trackeraxPost, TrackeraxError, type TrackeraxCallOptions } from "./client";
import type { TrackeraxConfig } from "./secrets";

/**
 * A notification binding applied to one Streamax device when its configuration group is compiled.
 * One alert per device and event: an alert can never cover another customer's vehicle. Vivi recognises
 * its own alerts by name and only ever adds them or switches them on and off.
 */
const normalize = (value: unknown) => String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** First match wins. Events that need a limit Vivi would have to guess (speed, idle time) are left out on purpose. */
const ALERT_TYPES: Array<[RegExp, string | null]> = [
  [/cancel|passenger|parked/, null],
  [/fatigue|eye clos|drows|yawn/, "dms_drowsy"],
  [/phone/, "dms_phone"],
  [/smok/, "dms_smoking"],
  [/distract/, "dms_distracted"],
  [/seat ?belt/, "dms_seatbelt"],
  [/no driver/, "dms_driver_absent"],
  [/driver id mismatch/, "dms_auth_failed"],
  [/lane depart/, "adas_ldw"],
  [/forward collision/, "adas_fcw"],
  [/following distance|headway/, "adas_hmw"],
  [/pedestrian/, "adas_pcw"],
  [/speed sign|road sign/, "adas_road_sign_overrun"],
  [/blind spot.*left|left blind/, "bsd_left_rear"],
  [/blind spot.*right|right blind/, "bsd_right_rear"],
  [/video loss/, "video_signal_loss"],
  [/lens covered|camera covered/, "video_occlusion"],
  [/storage exception/, "video_storage_fault"],
  [/\bsos\b|panic/, "sos"],
  [/impact|crash/, "accident"]
];

export const streamaxAlertType = (eventName: unknown): string | null => {
  const name = normalize(eventName);
  return (name && ALERT_TYPES.find(([pattern]) => pattern.test(name))?.[1]) || null;
};

const alertName = (deviceId: string, type: string) => `VIVI:${deviceId}:${type}`;

export type AlertSyncResult = { applied: string[]; notApplied: string[] };

export async function applyNotificationBinding(
  config: TrackeraxConfig,
  deviceId: string,
  events: unknown[],
  options?: TrackeraxCallOptions
): Promise<AlertSyncResult> {
  const names = [...new Set(events.map((event) => String(event ?? "").trim()).filter(Boolean))];
  const applied = names.filter((name) => streamaxAlertType(name));
  const wanted = new Set(applied.map((name) => alertName(deviceId, streamaxAlertType(name)!)));

  const body = await trackeraxGet(config, "/get_alerts", {}, options);
  const listed = (body.items as { alerts?: unknown } | undefined)?.alerts;
  // An unreadable list must not look like "no alerts yet": that would add every alert again.
  if (!Array.isArray(listed)) throw new TrackeraxError("The Streamax server sent an answer Vivi could not read.", 502);
  const own = (listed as Array<Record<string, unknown>>).filter((alert) => String(alert.name ?? "").startsWith(`VIVI:${deviceId}:`));

  for (const alert of own) {
    const name = String(alert.name);
    const on = Number(alert.active) === 1;
    if (on !== wanted.has(name)) await trackeraxPost(config, "/change_active_alert", { id: Number(alert.id), active: on ? 0 : 1 }, options);
    wanted.delete(name);
  }
  for (const name of wanted) {
    // No "notifications": people are told by Vivi, never by the platform behind it.
    await trackeraxPost(config, "/add_alert", { name, type: name.split(":")[2], active: 1, devices: [Number(deviceId)] }, options);
  }
  return { applied, notApplied: names.filter((name) => !applied.includes(name)) };
}
