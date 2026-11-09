/**
 * Finds Traccar notifications that make the server throw when they fire. Traccar looks up every
 * channel named in `notificators` and throws for a blank or disabled one. On a deviceOnline
 * notification that closes the device's connection straight after its login is acknowledged.
 * The errors themselves are only in Traccar's log file, so Device Health detects the cause.
 */

export type TraccarNotificationRecord = {
  id?: number | string;
  type?: string;
  description?: string | null;
  notificators?: string | null;
  always?: boolean;
};

export type NotificationFault = {
  id: number;
  type: string;
  description: string;
  /** Channels Traccar cannot find. "" is a blank channel. */
  badChannels: string[];
  /** Fires on connection, so the device is dropped at every login. */
  dropsAtLogin: boolean;
  /** Applies to every device, without a per-device link. */
  always: boolean;
};

/** Same result as Traccar's Java `notificators.split(",")` with each part trimmed. */
export function parseNotificatorChannels(value: string | null | undefined): string[] {
  if (value == null) return [];
  const parts = value.split(",");
  if (parts.length > 1) {
    while (parts.length && parts[parts.length - 1] === "") parts.pop();
  }
  return parts.map((part) => part.trim());
}

/** `enabled` is null when the server's channel list could not be read: only blank channels are then reported. */
export function invalidNotificatorChannels(
  value: string | null | undefined,
  enabled: ReadonlySet<string> | null
): string[] {
  return parseNotificatorChannels(value).filter((channel) => channel === "" || (enabled !== null && !enabled.has(channel)));
}

export function findNotificationFaults(
  records: TraccarNotificationRecord[],
  enabled: ReadonlySet<string> | null
): NotificationFault[] {
  const faults: NotificationFault[] = [];
  for (const record of records) {
    const badChannels = invalidNotificatorChannels(record.notificators, enabled);
    if (!badChannels.length) continue;
    const type = String(record.type ?? "").trim();
    faults.push({
      id: Number(record.id),
      type,
      description: String(record.description ?? "").trim(),
      badChannels,
      dropsAtLogin: type === "deviceOnline",
      always: record.always === true
    });
  }
  return faults;
}

export function describeNotificationFault(fault: NotificationFault): string {
  const name = fault.description || fault.type || `Notification ${fault.id}`;
  const channels = fault.badChannels.map((channel) => channel || "blank").join(", ");
  const effect = fault.dropsAtLogin
    ? "the tracking server drops this device straight after every login"
    : `the tracking server throws an error each time ${fault.type || "this event"} fires`;
  return `${name}: invalid channel (${channels}), so ${effect}.`;
}
