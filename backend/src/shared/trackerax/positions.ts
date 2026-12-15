import { isDrivingFix } from "../lastTrip";
import type { TrackeraxLiveDevice } from "./devices";

/** Marks an asset whose device is on the Streamax platform. */
export const STREAMAX_PLATFORM = "streamax";

/** Link fields only Vivi's server may set: a client could otherwise point its asset at another customer's device. */
export const PLATFORM_FIELDS = ["devicePlatform", "platformDeviceId", "platformImei", "platformSync"] as const;

export const isLinkedToStreamax = (asset: Record<string, unknown> | null | undefined) =>
  text(asset?.devicePlatform) === STREAMAX_PLATFORM && Boolean(text(asset?.platformDeviceId));

const text = (value: unknown) => String(value ?? "").trim();

/**
 * The asset fields a newer Streamax position changes, or null when there is nothing new. Only the linked
 * device counts, and its identifier must still match: a re-fitted vehicle never shows another unit's position.
 */
export function streamaxPositionPatch(asset: Record<string, unknown>, devices: Map<string, TrackeraxLiveDevice>) {
  if (text(asset.devicePlatform) !== STREAMAX_PLATFORM) return null;
  const device = devices.get(text(asset.platformDeviceId));
  const imei = text(asset.imei);
  if (!device || !imei || imei !== text(asset.platformImei)) return null;
  if (device.platformImei && device.platformImei.toLowerCase() !== imei.toLowerCase()) return null;
  const { positionAt, latitude, longitude, speedKph } = device;
  if (!positionAt || latitude === null || longitude === null) return null;
  const shown = Math.max(Date.parse(text(asset.lastSeen)) || 0, Date.parse(text(asset.lastPosition)) || 0);
  if (Date.parse(positionAt) <= shown) return null;
  return {
    id: text(asset.id),
    imei,
    lastSeen: positionAt,
    lastPosition: positionAt,
    ...(isDrivingFix({ speed: speedKph }) ? { lastTrip: positionAt } : {}),
    lat: latitude,
    lng: longitude,
    lon: longitude,
    gps: `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`,
    ...(speedKph === null ? {} : { speed: speedKph, movement: speedKph > 5 ? "moving" : "stationary" }),
    ...(device.address ? { lastLocation: device.address, location: device.address, locationName: device.address } : {})
  };
}
