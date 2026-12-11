/** Weekdays as a notification stores them. */
export const EVENT_SCHEDULE_DAYS = [
  { key: "monday", label: "Mon" },
  { key: "tuesday", label: "Tue" },
  { key: "wednesday", label: "Wed" },
  { key: "thursday", label: "Thu" },
  { key: "friday", label: "Fri" },
  { key: "saturday", label: "Sat" },
  { key: "sunday", label: "Sun" }
] as const;

export type EventScheduleForm = { enabled: boolean; days: string[]; from: string; to: string };

/** The stored hours of a notification for the form; every day from 08:00 to 17:00, switched off, when it has none. */
export function readEventSchedule(stored: unknown): EventScheduleForm {
  const value = (stored && typeof stored === "object" ? stored : {}) as Partial<EventScheduleForm>;
  const days = EVENT_SCHEDULE_DAYS.map((day) => day.key as string);
  return {
    enabled: value.enabled === true,
    days: Array.isArray(value.days) ? days.filter((day) => value.days!.includes(day)) : days,
    from: value.from || "08:00",
    to: value.to || "17:00"
  };
}
