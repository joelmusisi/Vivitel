import { dispatchDeviceAlertEmailsForTraccarEvent } from "../deviceAlertDispatch";
import type { UserAlertDispatchEnv, ViviNotificationRule } from "../userAlertDispatch";
import { specsForEvent } from "./alerts";
import { streamaxEventId, streamaxHistoryId, traccarTypeOf, type StreamaxEvent } from "./history";
import type { StreamaxSettingsState } from "./settings";

/**
 * Tells people about events the Streamax platform raised: email, in-app and SMS, through the same sending as every
 * other alert. The channels, the people and the site come from Vivi; the platform itself never writes to anyone.
 */
export type LinkedTenantAsset = { tenantId: string; env: UserAlertDispatchEnv; asset: Record<string, unknown>; settings: StreamaxSettingsState };

/** Where the next run starts: everything up to `id` is done, except the `retry` ones. */
export type EventCursor = { id: number; retry: number[] };

/** How far back a first run looks: switching this on must not send a day of old alerts. */
export const FIRST_RUN_MS = 10 * 60_000;
/** Older events are not emailed any more, so they are not tried again either. */
export const EVENT_WINDOW_MS = 60 * 60_000;

export async function sendStreamaxEventAlerts(
  events: StreamaxEvent[],
  owners: Map<string, LinkedTenantAsset>,
  cursor: EventCursor | null,
  now = Date.now()
): Promise<{ cursor: EventCursor; sent: number }> {
  const next: EventCursor = { id: cursor?.id ?? 0, retry: [] };
  let sent = 0;
  for (const event of events) {
    next.id = Math.max(next.id, event.id);
    const isNew = cursor ? event.id > cursor.id || cursor.retry.includes(event.id) : now - event.timeMs <= FIRST_RUN_MS;
    const owner = isNew ? owners.get(event.platformDeviceId) : undefined;
    if (!owner) continue;
    const specs = specsForEvent(owner.settings.devices[event.platformDeviceId]?.specs ?? [], event);
    if (!specs.length) continue;
    const names = [...new Set(specs.flatMap((spec) => spec.names))];
    const rules = specs
      .filter((spec) => spec.delivery)
      .flatMap((spec) => spec.names.map((description): ViviNotificationRule => ({ traccarType: traccarTypeOf(event), description, delivery: spec.delivery!, locationAlert: true })));
    try {
      const result = await dispatchDeviceAlertEmailsForTraccarEvent(owner.env, {
        tenantId: owner.tenantId,
        serverRule: true,
        rules,
        notificationName: names[0],
        notificationNames: names,
        device: { uniqueId: String(owner.asset.imei ?? "").trim(), name: String(owner.asset.registration ?? "").trim() },
        traccarEvent: {
          id: streamaxEventId(event),
          type: traccarTypeOf(event),
          eventTime: new Date(event.timeMs).toISOString(),
          deviceId: streamaxHistoryId(event.platformDeviceId),
          attributes: {
            alarm: names[0],
            ...(event.latitude !== null && event.longitude !== null ? { latitude: event.latitude, longitude: event.longitude } : {}),
            ...(event.speedKph !== null ? { speedKph: event.speedKph } : {}),
            ...(event.course !== null ? { course: event.course } : {}),
            ...(event.geofenceName || event.address ? { address: event.geofenceName || event.address } : {})
          }
        }
      });
      if (result.dispatched) sent += 1;
    } catch (error) {
      // People already told are skipped when this event is tried again.
      next.retry.push(event.id);
      console.warn("Streamax alert failed:", String((error as Error)?.message ?? error));
    }
  }
  return { cursor: next, sent };
}
