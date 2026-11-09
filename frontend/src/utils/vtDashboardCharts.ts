export type ChartPoint = { label: string; value: number };

const pad = (value: number) => String(value).padStart(2, "0");

/** Calendar day in the viewer's own time zone, matching the date range they picked. */
export const localDayKey = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/** Every day from `from` to `to` inclusive, keeping the most recent `maxDays`. */
export const listDayKeys = (from: string, to: string, maxDays = 366): string[] => {
  const start = new Date(`${from}T00:00:00`);
  const end = new Date(`${to}T00:00:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) return [];
  const days: string[] = [];
  for (const cursor = new Date(start); cursor <= end; cursor.setDate(cursor.getDate() + 1)) {
    days.push(localDayKey(cursor.getTime()));
  }
  return days.slice(-maxDays);
};

/** A whole-number axis with a round top, so counts never read as fractions. */
export const computeAxis = (values: number[]): { top: number; ticks: number[] } => {
  const max = Math.max(0, ...values);
  if (max === 0) return { top: 1, ticks: [0, 1] };
  const rough = max / 4;
  const magnitude = 10 ** Math.floor(Math.log10(Math.max(rough, 1)));
  const step = Math.max(1, ([1, 2, 5, 10].find((n) => n * magnitude >= rough) ?? 10) * magnitude);
  const top = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let tick = 0; tick <= top; tick += step) ticks.push(tick);
  return { top, ticks };
};

/**
 * Line and area paths on a 0-100 canvas. Each day sits in the middle of its slot, so the
 * last point never runs into the chart edge. The curve does not overshoot the real values.
 */
export const computeTrendGeometry = (
  values: number[],
  top: number
): { points: Array<{ x: number; y: number }>; line: string; area: string } => {
  const points = values.map((value, index) => ({
    x: ((index + 0.5) / values.length) * 100,
    y: 100 - (value / (top || 1)) * 100
  }));
  if (!points.length) return { points, line: "", area: "" };
  const fixed = (n: number) => n.toFixed(2);
  let line = `M ${fixed(points[0].x)} ${fixed(points[0].y)}`;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    const midX = fixed((a.x + b.x) / 2);
    line += ` C ${midX} ${fixed(a.y)}, ${midX} ${fixed(b.y)}, ${fixed(b.x)} ${fixed(b.y)}`;
  }
  const last = points[points.length - 1];
  return { points, line, area: `${line} L ${fixed(last.x)} 100 L ${fixed(points[0].x)} 100 Z` };
};

/** Indexes of the date labels to print, always including the first and last. */
export const pickTickIndexes = (count: number, maxLabels: number): number[] => {
  if (count <= maxLabels) return Array.from({ length: count }, (_, index) => index);
  const out = new Set<number>();
  for (let i = 0; i < maxLabels; i += 1) out.add(Math.round((i * (count - 1)) / (maxLabels - 1)));
  return [...out];
};

// Validated for colour-blind separation and 3:1 contrast against the navy cards.
export const RING_COLOURS = ["#3987e5", "#d95926", "#199e70", "#c98500", "#d55181", "#9085e9", "#e66767"];
export const RING_OTHER_COLOUR = "#64748b";

const hashLabel = (label: string): number => {
  let hash = 0;
  for (let i = 0; i < label.length; i += 1) hash = (hash * 31 + label.charCodeAt(i)) | 0;
  return Math.abs(hash);
};

export type BreakdownRow = ChartPoint & { pct: number; colour: string };

export type Breakdown = {
  total: number;
  rows: BreakdownRow[];
  /** Everything outside the top N, shown as one final "Other" row. */
  otherValue: number;
  gradient: string;
};

/** Ring slices and legend rows. A device keeps its colour when the ranking changes. */
export const buildBreakdown = (items: ChartPoint[], topN: number): Breakdown => {
  const positive = items.filter((item) => item.value > 0).sort((a, b) => b.value - a.value);
  const total = positive.reduce((sum, item) => sum + item.value, 0);
  const top = positive.slice(0, topN);
  const usedSlots = new Set<number>();
  const rows = top.map((item, index) => {
    let colour = RING_OTHER_COLOUR;
    if (index < RING_COLOURS.length) {
      let slot = hashLabel(item.label) % RING_COLOURS.length;
      while (usedSlots.has(slot)) slot = (slot + 1) % RING_COLOURS.length;
      usedSlots.add(slot);
      colour = RING_COLOURS[slot];
    }
    return { ...item, pct: total ? Math.round((item.value / total) * 100) : 0, colour };
  });
  const otherValue = total - top.reduce((sum, item) => sum + item.value, 0);

  const coloured = rows.slice(0, RING_COLOURS.length);
  const slices = coloured.map((row) => ({ value: row.value, colour: row.colour }));
  const remainder = total - coloured.reduce((sum, row) => sum + row.value, 0);
  if (remainder > 0) slices.push({ value: remainder, colour: RING_OTHER_COLOUR });

  // A small transparent gap keeps neighbouring slices apart; a lone slice needs none.
  const gap = slices.length > 1 ? 0.5 : 0;
  let cursor = 0;
  const stops = slices.map((slice) => {
    const start = cursor;
    cursor += (slice.value / (total || 1)) * 100;
    const end = Math.max(start, cursor - gap);
    return `${slice.colour} ${start.toFixed(2)}% ${end.toFixed(2)}%, transparent ${end.toFixed(2)}% ${cursor.toFixed(2)}%`;
  });
  return { total, rows, otherValue, gradient: stops.length ? `conic-gradient(${stops.join(", ")})` : "none" };
};

export const formatWorkHours = (hours: number): string =>
  hours < 1 ? `${Math.max(1, Math.round(hours * 60))} min` : `${hours.toFixed(1)} h`;

export const formatAgo = (ms: number, now: number): string => {
  const minutes = Math.floor(Math.max(0, now - ms) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
};
