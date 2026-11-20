/**
 * VIVI built-in default notifications: in every site library, switched on, with fixed
 * conditions and thresholds the user never edits. The user still chooses what happens when
 * one fires (active message, recording, video, buzzer, relays).
 *
 * Same table as frontend/src/data/notificationLibrary.ts (VIVI_BUILT_IN_DEFAULT_NOTIFICATIONS).
 * Applied here too, so a site whose stored library predates a default still gets it.
 */

import type { LibraryCondition, ServerLibraryRow } from "./serverAlertRules";

export type BuiltInDefaultNotification = {
  description: string;
  conditions: LibraryCondition[];
  /** How long the conditions must hold before the event fires. */
  delaySeconds: number;
};

export const BUILT_IN_DEFAULT_NOTIFICATIONS: readonly BuiltInDefaultNotification[] = [
  {
    description: "Power Disconnected",
    conditions: [
      { field: "alarm", operator: "is", value: "powerCut", join: "or" },
      { field: "power", operator: "<", value: "5" }
    ],
    delaySeconds: 0
  },
  { description: "Power Reconnected", conditions: [{ field: "alarm", operator: "is", value: "powerRestored" }], delaySeconds: 0 },
  {
    description: "GPS signal loss",
    conditions: [
      { field: "alarm", operator: "is", value: "gpsAntennaCut", join: "or" },
      { field: "Satellites", operator: "<", value: "3" }
    ],
    delaySeconds: 120
  },
  { description: "GPS jamming", conditions: [{ field: "alarm", operator: "is", value: "jamming" }], delaySeconds: 0 },
  {
    // Engine running and vehicle moving, but the CAN bus reports no engine speed.
    description: "CAN loss detected",
    conditions: [
      { field: "ignition", operator: "is", value: "true", join: "and" },
      { field: "Speed", operator: ">", value: "10", join: "and" },
      { field: "rpm", operator: "=", value: "0" }
    ],
    delaySeconds: 60
  },
  { description: "Tamper detected", conditions: [{ field: "alarm", operator: "is", value: "tampering" }], delaySeconds: 0 },
  { description: "Asset Towed", conditions: [{ field: "alarm", operator: "is", value: "tow" }], delaySeconds: 0 },
  {
    description: "Panic Alert",
    conditions: [
      { field: "alarm", operator: "is", value: "sos", join: "or" },
      { field: "Panic Alert", operator: "is", value: "true" }
    ],
    delaySeconds: 0
  },
  // Harsh driving: the tracker's accelerometer raises the alarm at its own g-force thresholds;
  // Teltonika green-driving units also report the event type in io253 (1 accel, 2 brake, 3 corner).
  {
    description: "Harsh acceleration",
    conditions: [
      { field: "alarm", operator: "is", value: "hardAcceleration", join: "or" },
      { field: "io253", operator: "=", value: "1" }
    ],
    delaySeconds: 0
  },
  {
    description: "Harsh braking",
    conditions: [
      { field: "alarm", operator: "is", value: "hardBraking", join: "or" },
      { field: "io253", operator: "=", value: "2" }
    ],
    delaySeconds: 0
  },
  {
    description: "Harsh Cornering",
    conditions: [
      { field: "alarm", operator: "is", value: "hardCornering", join: "or" },
      { field: "io253", operator: "=", value: "3" }
    ],
    delaySeconds: 0
  },
  {
    description: "Excessive idle",
    conditions: [
      { field: "ignition", operator: "is", value: "true", join: "and" },
      { field: "motion", operator: "is", value: "false" }
    ],
    delaySeconds: 600
  },
  {
    // Moving with no ignition signal sensed: speed and distance are then taken from GPS alone.
    description: "Diagnostic: GPS velocity as speed fallback",
    conditions: [
      { field: "ignition", operator: "is", value: "false", join: "and" },
      { field: "Speed", operator: ">", value: "5" }
    ],
    delaySeconds: 60
  }
];

const key = (value: unknown) => String(value ?? "").trim().toLowerCase().replace(/\s+/g, " ");

/** Traccar's fuel events ("Fuel increase" is the earlier name of "Fuel raise"). */
const ALWAYS_ON_NATIVE_DEFAULTS = new Set(["fuel drop", "fuel raise", "fuel increase"]);

/**
 * The site library with every built-in default present, on, and carrying its fixed conditions
 * and delay. Whatever the user set on the row (message, recording, video, actions) is kept.
 */
export function withBuiltInDefaultNotifications<T extends ServerLibraryRow>(rows: T[]): T[] {
  // Fuel drop / Fuel raise are Traccar's own events: always on, nothing else to set.
  const out = rows.map((row) =>
    ALWAYS_ON_NATIVE_DEFAULTS.has(key(row.description)) && key(row.availability) !== "available"
      ? ({ ...row, availability: "Available" } as T)
      : row
  );
  for (const def of BUILT_IN_DEFAULT_NOTIFICATIONS) {
    const index = out.findIndex((row) => key(row.description) === key(def.description));
    const existing = index >= 0 ? out[index] : undefined;
    const parameters = (existing?.parameters ?? {}) as NonNullable<ServerLibraryRow["parameters"]>;
    const next = {
      ...(existing ?? {}),
      description: existing?.description || def.description,
      type: "Default",
      availability: "Available",
      parameters: {
        ...parameters,
        conditions: def.conditions.map((condition) => ({ ...condition })),
        returnValue: { param: "No return value", mode: "Maximum" },
        record: {
          ...(parameters.record ?? {}),
          delay: {
            hours: "0",
            minutes: String(Math.floor(def.delaySeconds / 60)),
            seconds: String(def.delaySeconds % 60)
          }
        }
      }
    } as T;
    if (index >= 0) out[index] = next;
    else out.push(next);
  }
  return out;
}
