import { zonedParts } from "./zonedClock";

const MINUTE = 60 * 1000;

/** Label spacings the ruler may use, in minutes; the first that gives at most 9 labels wins. */
const LABEL_STEPS_MINUTES = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440, 2880, 4320, 7200, 10080];
const MAX_LABELS = 9;

export type TimelineScaleLabel = {
  pct: number;
  atMs: number;
  label: string;
  /** Midnight / Midday (or a date on day-long steps): drawn bold. */
  named: boolean;
  midnight: boolean;
};

export type TimelineScaleTick = { pct: number; level: "label" | "mid" | "minor" };

export type TimelineScale = {
  labels: TimelineScaleLabel[];
  ticks: TimelineScaleTick[];
  stepMs: number;
};

const pad2 = (value: number) => String(value).padStart(2, "0");

/** Wall-clock offset of the zone at an instant (ms to add to UTC to get the zone's clock). */
function zoneOffsetMs(atMs: number, timeZone: string): number {
  const p = zonedParts(atMs, timeZone);
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((wall - atMs) / MINUTE) * MINUTE;
}

export function timelineLabelStepMs(spanMs: number): number {
  const minutes = LABEL_STEPS_MINUTES.find((step) => spanMs / (step * MINUTE) <= MAX_LABELS)
    ?? LABEL_STEPS_MINUTES[LABEL_STEPS_MINUTES.length - 1];
  return minutes * MINUTE;
}

/**
 * Hour labels and ruler ticks for a window, aligned to the site's wall clock: "15:00, 18:00,
 * Midnight, 03:00 …" rather than evenly spaced from whatever minute the window starts at.
 */
export function buildTimelineScale(windowStart: number, windowEnd: number, timeZone: string): TimelineScale {
  const span = windowEnd - windowStart;
  if (!(span > 0)) return { labels: [], ticks: [], stepMs: 0 };
  const stepMs = timelineLabelStepMs(span);
  const offset = zoneOffsetMs(windowStart, timeZone);
  const pctOf = (ms: number) => ((ms - windowStart) / span) * 100;
  const firstAligned = (step: number) => Math.ceil((windowStart + offset) / step) * step - offset;

  const labels: TimelineScaleLabel[] = [];
  for (let ms = firstAligned(stepMs); ms <= windowEnd; ms += stepMs) {
    const p = zonedParts(ms, timeZone);
    const midnight = p.hour === 0 && p.minute === 0;
    const midday = p.hour === 12 && p.minute === 0;
    let label = `${pad2(p.hour)}:${pad2(p.minute)}`;
    let named = false;
    if (stepMs >= 24 * 60 * MINUTE) {
      label = `${pad2(p.day)}/${pad2(p.month)}`;
      named = midnight;
    } else if (midnight) {
      label = "Midnight";
      named = true;
    } else if (midday) {
      label = "Midday";
      named = true;
    }
    labels.push({ pct: pctOf(ms), atMs: ms, label, named, midnight });
  }

  const minorMs = stepMs / 6;
  const midMs = stepMs / 3;
  const ticks: TimelineScaleTick[] = [];
  for (let ms = firstAligned(minorMs); ms <= windowEnd; ms += minorMs) {
    const wall = Math.round(ms + offset);
    const level = wall % stepMs === 0 ? "label" : wall % midMs === 0 ? "mid" : "minor";
    ticks.push({ pct: pctOf(ms), level });
  }
  return { labels, ticks, stepMs };
}
