/**
 * Which hub serves a region's live WebSocket (`/ws`, `/stream/ws`, `/realtime/ws`).
 *
 * `REALTIME_WS_VPS_REGIONS` (Worker var):
 *   "*" or "all"        → every region on the VPS hub (the Worker forwards the upgrade)
 *   "za,uk"             → only those regions on the VPS hub, the rest on the Durable Object
 *   "" / "none" / "off" → every region on the Durable Object hub (full rollback)
 *   unset               → "*": the Worker has forwarded every socket to the VPS since 2026-10-22,
 *                         so a deploy without the var keeps production as it is.
 *
 * A region on the VPS hub still falls back to the Durable Object when the VPS upgrade fails.
 */

export type RealtimeHubTarget = "vps" | "do";

export function realtimeHubForRegion(flag: string | undefined, region: string | undefined): RealtimeHubTarget {
  if (flag === undefined || flag === null) return "vps";
  const raw = String(flag).trim().toLowerCase();
  if (!raw || raw === "none" || raw === "off" || raw === "false") return "do";
  const regions = raw
    .split(/[\s,]+/)
    .map((value) => value.trim())
    .filter(Boolean);
  if (regions.includes("*") || regions.includes("all")) return "vps";
  return regions.includes(String(region ?? "").trim().toLowerCase()) ? "vps" : "do";
}

/** A Worker-verified user id; placeholders ("__admin__", "__session__") are not tied to one user. */
export function isVerifiedRealtimeUser(userId: unknown): boolean {
  const id = String(userId ?? "").trim();
  return Boolean(id) && !id.startsWith("__");
}
