import { trackeraxGet, trackeraxPost, TrackeraxError, type TrackeraxCallOptions } from "./client";
import type { TrackeraxConfig } from "./secrets";

/**
 * Vivi locations as geofences on the Streamax platform. Vivi recognises its own by name (`VIVI:<location id>:…`)
 * and only adds or redraws them. A location removed in Vivi stays there unused: its alerts are switched off.
 */
export type Area = { id: number; name: string; area: string };

export type AreaShape =
  | { type: "circle"; center: { lat: number; lng: number }; radius: number }
  | { type: "polygon"; polygon: Array<{ lat: number; lng: number }> };

const validPoint = (point: { lat: number; lng: number }) => Math.abs(point.lat) <= 90 && Math.abs(point.lng) <= 180;

/** Traccar's text form, latitude first. Null for a shape the platform has no equal for (a line). */
export function parseArea(area: string): AreaShape | null {
  const text = String(area ?? "").trim();
  const circle = text.match(/^CIRCLE\s*\(\s*([-\d.]+)\s+([-\d.]+)\s*,\s*([\d.]+)\s*\)$/i);
  if (circle) {
    const center = { lat: Number(circle[1]), lng: Number(circle[2]) };
    const radius = Number(circle[3]);
    return validPoint(center) && radius > 0 ? { type: "circle", center, radius } : null;
  }
  const polygon = text.match(/^POLYGON\s*\(\s*\(([^()]+)\)\s*\)$/i);
  if (!polygon) return null;
  const points = polygon[1].split(",").map((pair) => {
    const [lat, lng] = pair.trim().split(/\s+/).map(Number);
    return { lat, lng };
  });
  const last = points[points.length - 1];
  if (points.length > 1 && last.lat === points[0].lat && last.lng === points[0].lng) points.pop();
  return points.length >= 3 && points.every(validPoint) ? { type: "polygon", polygon: points } : null;
}

export type KnownAreas = Record<string, { id: number; area: string; name: string }>;

const COLOR = "#0EA5E9";

/** Makes sure each location exists with its current shape. Answers the platform's id for each one it accepted. */
export async function ensureStreamaxGeofences(
  config: TrackeraxConfig,
  areas: Area[],
  known: KnownAreas,
  options?: TrackeraxCallOptions
): Promise<{ ids: Map<number, number>; known: KnownAreas }> {
  const ids = new Map<number, number>();
  const next: KnownAreas = { ...known };
  const current = areas.filter((area) => {
    const stored = known[String(area.id)];
    if (!stored || stored.area !== area.area || stored.name !== area.name) return true;
    ids.set(area.id, stored.id);
    return false;
  });
  if (!current.length) return { ids, known: next };

  const body = await trackeraxGet(config, "/get_geofences", {}, options);
  const listed = (body.items as { geofences?: unknown } | undefined)?.geofences;
  if (!Array.isArray(listed)) throw new TrackeraxError("The Streamax server sent an answer Vivi could not read.", 502);
  for (const area of current) {
    const shape = parseArea(area.area);
    if (!shape) continue;
    const prefix = `VIVI:${area.id}:`;
    const existing = (listed as Array<Record<string, unknown>>).find((row) => String(row.name ?? "").startsWith(prefix));
    const payload = { name: `${prefix}${area.name}`.slice(0, 120), active: 1, polygon_color: COLOR, ...shape };
    try {
      const answer = existing
        ? await trackeraxPost(config, "/edit_geofence", { id: Number(existing.id), ...payload }, options)
        : await trackeraxPost(config, "/add_geofence", payload, options);
      const id = Number(existing?.id ?? (answer.item as Record<string, unknown> | undefined)?.id);
      if (!(id > 0)) throw new TrackeraxError("The Streamax server did not confirm the new location.", 502);
      ids.set(area.id, id);
      next[String(area.id)] = { id, area: area.area, name: area.name };
    } catch (error) {
      if (!(error instanceof TrackeraxError) || !error.refused) throw error;
    }
  }
  return { ids, known: next };
}
