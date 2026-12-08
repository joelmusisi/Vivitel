export type ClockParts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

const formatters = new Map<string, Intl.DateTimeFormat>();

const formatterFor = (timeZone: string) => {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
};

/** Wall clock of an instant in a time zone. */
export function zonedParts(ms: number, timeZone: string): ClockParts {
  const parts = Object.fromEntries(formatterFor(timeZone).formatToParts(new Date(ms)).map((part) => [part.type, Number(part.value)]));
  return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour, minute: parts.minute, second: parts.second };
}

const zoneOffsetMs = (ms: number, timeZone: string) => {
  const p = zonedParts(ms, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
};

/** A time picked as browser wall clock (date picker / Date math), re-read as the same wall clock in a time zone. */
export function localWallClockToZone(ms: number, timeZone: string): number {
  const wall = ms - new Date(ms).getTimezoneOffset() * 60_000;
  // Twice, so a pick next to a daylight-saving change uses the offset that applies at the result.
  const guess = wall - zoneOffsetMs(wall, timeZone);
  return wall - zoneOffsetMs(guess, timeZone);
}
