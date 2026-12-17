export type AssetDotStatus = "online" | "warning" | "stale" | "offline";

export type FleetStatusKey = "moving" | "stopped" | "idle" | "offline";

/** One label and colour per vehicle status, used by every screen. `ink` is the readable text shade on `tint`. */
export const FLEET_STATUS: Record<FleetStatusKey, { label: string; color: string; ink: string; tint: string }> = {
  moving: { label: "Moving", color: "#22A447", ink: "#166B2E", tint: "#E5F6EA" },
  stopped: { label: "Stopped", color: "#DC3B3B", ink: "#A82323", tint: "#FDECEC" },
  idle: { label: "Idle", color: "#F0A31A", ink: "#855000", tint: "#FFF4DC" },
  offline: { label: "Offline", color: "#7A8699", ink: "#4A566A", tint: "#EBEFF4" }
};

const STALE_MINUTES = 30;
const MOVING_ABOVE_KPH = 5;

const parseTimestampMs = (value: unknown): number => {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 1e12 ? value : value * 1000;
  }
  const raw = String(value ?? "").trim();
  if (!raw) return Number.NaN;
  // Older records store dd/mm/yyyy hh:mm[:ss] in UTC.
  const dmy = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  if (dmy) {
    const [, day, month, year, hour = "0", minute = "0", second = "0"] = dmy;
    return Date.UTC(+year, +month - 1, +day, +hour, +minute, +second);
  }
  const direct = Date.parse(raw);
  return Number.isNaN(direct) ? Number.NaN : direct;
};

const DOT_STATUS: Record<AssetDotStatus, FleetStatusKey> = {
  online: "moving",
  warning: "stopped",
  stale: "idle",
  offline: "offline"
};

export const fleetStatusOf = (status: AssetDotStatus): FleetStatusKey => DOT_STATUS[status];

export const assetDotStatusLabel = (status: AssetDotStatus): string => FLEET_STATUS[DOT_STATUS[status]].label;

export const assetDotStatusColor = (status: AssetDotStatus): string => FLEET_STATUS[DOT_STATUS[status]].color;

/** Same rules as the website's frontend/src/utils/assetStatus.ts, so counts agree on both. */
export const resolveAssetDotStatus = (asset: Record<string, unknown>): AssetDotStatus => {
  const availability = String(asset.availabilityStatus ?? asset.availability ?? "").trim().toLowerCase();
  if (availability && availability !== "available" && availability !== "online") return "offline";

  const seen = [asset.lastSeen ?? asset.last_seen, asset.lastPosition, asset.telemetryAtMs]
    .map(parseTimestampMs)
    .filter(Number.isFinite);
  if (seen.length === 0) return "offline";
  if (Date.now() - Math.max(...seen) > STALE_MINUTES * 60_000) return "stale";

  return parseFloat(String(asset.speedKph ?? asset.speed ?? "")) > MOVING_ABOVE_KPH ? "online" : "warning";
};
