import { type Cms808MileageRow, mapCms808AlarmTypeToVt } from "./cms808";

export type Cms808PerformanceRangeKey = "today" | "7d" | "30d";

/** Local day boundaries: Today, or the last 7 / 30 days including today. */
export function cms808PerformanceRange(key: Cms808PerformanceRangeKey, now = new Date()): { from: Date; to: Date } {
  const to = new Date(now);
  const from = new Date(now);
  from.setHours(0, 0, 0, 0);
  if (key === "7d") from.setDate(from.getDate() - 6);
  if (key === "30d") from.setDate(from.getDate() - 29);
  return { from, to };
}

export type Cms808MileageTotal = { km: number | null; source: "summary" | "trips" | "" };

/** The platform's mileage summary when it has distance; otherwise the sum of its trips. */
export function cms808MileageTotal(summary: Cms808MileageRow[], detail: Cms808MileageRow[]): Cms808MileageTotal {
  const summaryKm = summary.reduce((sum, row) => sum + Math.max(row.mileageKm, 0), 0);
  if (summaryKm > 0) return { km: summaryKm, source: "summary" };
  if (detail.length) {
    return { km: detail.reduce((sum, row) => sum + Math.max(row.mileageKm, row.platformMilesKm, 0), 0), source: "trips" };
  }
  return summary.length ? { km: 0, source: "summary" } : { km: null, source: "" };
}

/** Alarm types with their counts, most frequent first. */
export function cms808TopAlarms(rows: Record<string, unknown>[], limit = 3): Array<{ type: string; count: number }> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const type = mapCms808AlarmTypeToVt(row.armType ?? row.alarmType ?? row.atp ?? row.type ?? row.desc);
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([type, count]) => ({ type, count }))
    .sort((left, right) => right.count - left.count || left.type.localeCompare(right.type))
    .slice(0, limit);
}
