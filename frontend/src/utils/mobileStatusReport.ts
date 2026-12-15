import { getTraccarLive, type TraccarLiveRow } from "./api";
import { buildLiveIndex, enrichAssetWithLive, matchLiveRow } from "./homeLiveSnapshot";

/**
 * Current Mobile Status report: every vehicle in scope sorted into one status by its latest position,
 * shown as a pie chart, a legend whose rows open to list the vehicles, and a map.
 */

export type MobileStatusKey = "notMoving" | "moving" | "movingOld" | "noPosition";

export const MOBILE_STATUS_ORDER: MobileStatusKey[] = ["notMoving", "moving", "movingOld", "noPosition"];

export const MOBILE_STATUS_META: Record<MobileStatusKey, { label: string; color: string }> = {
  notMoving: { label: "Not Moving", color: "#2a78d6" },
  moving: { label: "Moving", color: "#1baf7a" },
  movingOld: { label: "Moving (position too old)", color: "#e34948" },
  noPosition: { label: "No position received", color: "#64748b" }
};

/** A "moving" fix older than this is not trusted as moving now. */
export const MOVING_FIX_MAX_AGE_MS = 15 * 60 * 1000;
const MOVING_KPH = 5;

export type MobileStatusVehicle = {
  name: string;
  site: string;
  imei: string;
  status: MobileStatusKey;
  speedKph: number | null;
  lastFix: string;
  lat: number | null;
  lng: number | null;
};

export type MobileStatusReport = {
  vehicles: MobileStatusVehicle[];
  counts: Record<MobileStatusKey, number>;
  total: number;
  generatedAt: string;
  /** The live feed gave nothing for a fleet that should have it, so saved positions are shown. */
  liveMissing: boolean;
};

const num = (value: unknown): number | null => {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

export function classifyMobileStatus(
  vehicle: { speedKph: number | null; fixMs: number | null; hasPosition: boolean },
  nowMs = Date.now()
): MobileStatusKey {
  if (!vehicle.hasPosition || vehicle.fixMs == null) return "noPosition";
  const moving = (vehicle.speedKph ?? 0) > MOVING_KPH;
  if (!moving) return "notMoving";
  return nowMs - vehicle.fixMs > MOVING_FIX_MAX_AGE_MS ? "movingOld" : "moving";
}

export function buildMobileStatusReport(
  assets: Array<Record<string, unknown>>,
  liveRows: TraccarLiveRow[],
  nowMs = Date.now()
): MobileStatusReport {
  const index = buildLiveIndex(liveRows);
  const counts: Record<MobileStatusKey, number> = { notMoving: 0, moving: 0, movingOld: 0, noPosition: 0 };
  const vehicles = assets.map((asset): MobileStatusVehicle => {
    const enriched = enrichAssetWithLive(asset, matchLiveRow(asset, index));
    const lat = num(enriched.lat);
    const lng = num(enriched.lng);
    const lastFix = String(enriched.lastSeen ?? enriched.lastPosition ?? "").trim();
    const parsed = lastFix ? Date.parse(lastFix) : Number.NaN;
    const fixMs = num(enriched.telemetryAtMs) ?? (Number.isFinite(parsed) ? parsed : null);
    const speedKph = num(enriched.speedKph ?? enriched.speed);
    const hasPosition = lat != null && lng != null && !(lat === 0 && lng === 0);
    const status = classifyMobileStatus({ speedKph, fixMs, hasPosition }, nowMs);
    counts[status] += 1;
    return {
      name: String(asset.registration ?? asset.assetDescription ?? asset.name ?? asset.imei ?? "").trim() || "Unnamed",
      site: String(asset.site ?? "").trim(),
      imei: String(asset.imei ?? "").trim(),
      status,
      speedKph,
      lastFix,
      lat: hasPosition ? lat : null,
      lng: hasPosition ? lng : null
    };
  });
  vehicles.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const expectsLive = assets.some((asset) => /^\d{14,17}$/.test(String(asset.imei ?? "").trim()));
  return {
    vehicles,
    counts,
    total: vehicles.length,
    generatedAt: new Date(nowMs).toISOString(),
    liveMissing: expectsLive && liveRows.length === 0
  };
}

export async function loadMobileStatusReport(assets: Array<Record<string, unknown>>): Promise<MobileStatusReport> {
  const live = await getTraccarLive().catch(() => [] as TraccarLiveRow[]);
  return buildMobileStatusReport(assets, Array.isArray(live) ? live : []);
}

export const isMobileStatusReportName = (name: string) => /current\s+mobile\s+status/i.test(name);

/** Pie slices as turns from 0 to 1; a status with no vehicles has no slice. */
export function mobileStatusSlices(counts: Record<MobileStatusKey, number>) {
  const total = MOBILE_STATUS_ORDER.reduce((sum, key) => sum + counts[key], 0);
  let from = 0;
  return MOBILE_STATUS_ORDER.filter((key) => counts[key] > 0).map((key) => {
    const slice = { key, count: counts[key], from, to: from + counts[key] / total };
    from = slice.to;
    return slice;
  });
}

export const MOBILE_STATUS_COLUMNS = ["Status", "Vehicle", "Site", "Speed (km/h)", "Last Position", "Latitude", "Longitude"];

/** One row per vehicle, grouped by status, for the downloads. */
export function mobileStatusTableRows(
  report: MobileStatusReport,
  formatTime: (value: string, site: string) => string
): string[][] {
  return MOBILE_STATUS_ORDER.flatMap((key) =>
    report.vehicles.filter((vehicle) => vehicle.status === key).map((vehicle) => [
      MOBILE_STATUS_META[key].label,
      vehicle.name,
      vehicle.site,
      vehicle.speedKph == null ? "" : String(Math.round(vehicle.speedKph)),
      formatTime(vehicle.lastFix, vehicle.site),
      vehicle.lat == null ? "" : vehicle.lat.toFixed(6),
      vehicle.lng == null ? "" : vehicle.lng.toFixed(6)
    ])
  );
}

/** The pie as a PNG for the PDF. */
export function mobileStatusPiePng(counts: Record<MobileStatusKey, number>): string {
  const size = 600;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  const c = size / 2;
  const slices = mobileStatusSlices(counts);
  const angle = (turn: number) => turn * 2 * Math.PI - Math.PI / 2;
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = slices.length > 1 ? 6 : 0.01;
  for (const slice of slices) {
    ctx.beginPath();
    ctx.moveTo(c, c);
    ctx.arc(c, c, c - 6, angle(slice.from), angle(slice.to));
    ctx.closePath();
    ctx.fillStyle = MOBILE_STATUS_META[slice.key].color;
    ctx.fill();
    ctx.stroke();
  }
  ctx.fillStyle = "#ffffff";
  ctx.font = "bold 44px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const slice of slices) {
    if (slice.to - slice.from < 0.05) continue;
    const mid = angle((slice.from + slice.to) / 2);
    const radius = slices.length > 1 ? c * 0.62 : 0;
    ctx.fillText(String(slice.count), c + radius * Math.cos(mid), c + radius * Math.sin(mid));
  }
  return canvas.toDataURL("image/png");
}
