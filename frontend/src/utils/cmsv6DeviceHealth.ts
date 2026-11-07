import type { TraccarDevice } from "./api";
import { cmsv6StandaloneBypassesTraccar } from "./cms808";
import type { RawPosition } from "./deviceHealthStatus";

/**
 * Device Health Status rows for standalone CMSV6 cameras (off the ZA server). They are not on
 * the tracking server and usually have no IMEI, so each camera is listed by its CMSV6 device
 * id with the last fix VIVI stored from CMSV6 (API poll or forwarded JT/T 808).
 */

export const CMSV6_HEALTH_PROTOCOL = "JT/T 808 (CMSV6)";
/** A camera with a fix newer than this reads as online. */
const ONLINE_WITHIN_MS = 10 * 60 * 1000;

export type Cmsv6HealthRow = {
  imei: string;
  onAsset: true;
  site: string;
  source: "cmsv6";
  device: TraccarDevice;
  position: RawPosition | null;
};

const text = (value: unknown) => String(value ?? "").trim();

const num = (value: unknown): number | undefined => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed !== 0 ? parsed : undefined;
};

export function standaloneCameraId(asset: Record<string, unknown>): string {
  return text(asset.cameraSerial ?? asset.devIdno) || text(asset.imei) || text(asset.id).replace(/^cms808:/i, "");
}

function lastSeenMs(asset: Record<string, unknown>): number | null {
  const raw = text(asset.lastSeen ?? asset.lastUpdate);
  const ms = raw ? Date.parse(raw) : Number.NaN;
  return Number.isFinite(ms) ? ms : null;
}

export function standaloneCameraHealthRows(
  assets: Array<Record<string, unknown>>,
  resolveSite: (asset: Record<string, unknown>) => string,
  now = Date.now()
): Cmsv6HealthRow[] {
  const rows = new Map<string, Cmsv6HealthRow>();
  for (const asset of assets ?? []) {
    if (!asset || !cmsv6StandaloneBypassesTraccar(asset)) continue;
    const id = standaloneCameraId(asset);
    if (!id || rows.has(id)) continue;
    const seenMs = lastSeenMs(asset);
    const seenIso = seenMs === null ? undefined : new Date(seenMs).toISOString();
    const latitude = num(asset.lat ?? (asset.gps as any)?.lat);
    const longitude = num(asset.lng ?? asset.lon ?? (asset.gps as any)?.lng);
    const device: TraccarDevice = {
      id: 0,
      uniqueId: id,
      name: text(asset.registration ?? asset.assetDescription) || id,
      status: seenMs !== null && now - seenMs <= ONLINE_WITHIN_MS ? "online" : seenMs === null ? "unknown" : "offline",
      lastUpdate: seenIso
    };
    const position: RawPosition | null = seenIso
      ? {
          protocol: CMSV6_HEALTH_PROTOCOL,
          serverTime: seenIso,
          fixTime: seenIso,
          valid: latitude !== undefined && longitude !== undefined,
          latitude,
          longitude,
          speed: num(asset.speed),
          attributes: {}
        }
      : null;
    rows.set(id, { imei: id, onAsset: true, site: resolveSite(asset), source: "cmsv6", device, position });
  }
  return [...rows.values()].sort((a, b) => a.imei.localeCompare(b.imei));
}
