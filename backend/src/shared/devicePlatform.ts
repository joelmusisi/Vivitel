/**
 * Where a device belongs, from the "Mobile device type" in its device binding.
 *
 * Category (what people see) and platform (where its data goes) are separate on purpose: VIVI Vision
 * units are cameras by name but are not Streamax hardware, so they must never reach TrackeraX.
 *
 *   Streamax Devices     → TrackeraX, on every server
 *   808 Devices          → CMS 808, on every server
 *   VIVI Vision Devices  → CMS 808, on every server
 *   GPS IoT / Tracking   → the server's own tracker platform: GPS IoT on UK and ZA, Traccar elsewhere
 *
 * Used by the show-only report. Commissioning does not call this until the routing is released.
 */
export type DevicePlatform = "trackerax" | "cms808" | "gpsiot" | "traccar";

export const DEVICE_CATEGORIES = [
  "Streamax Devices",
  "VIVI Vision Devices",
  "808 Devices",
  "GPS IoT Devices",
  "Tracking Devices"
] as const;
export type DeviceCategory = (typeof DEVICE_CATEGORIES)[number];

/** Connection names people see. They never name the platform behind Streamax. */
export const PLATFORM_LABEL: Record<DevicePlatform, string> = {
  trackerax: "Streamax",
  cms808: "808",
  gpsiot: "GPS IoT",
  traccar: "VIVI"
};

/** Recognised by brand, or by a model name listed here when the brand is left out. */
const STREAMAX = [/\bstreamax\b/i, /^ad[\s-]?plus\b/i];

/** Models already handled as 808 devices elsewhere in Vivi. */
const CMS_808 = [/\bcms[\s-]?808\b/i, /\bjt\s?\/?\s?t?[\s-]?808\b/i, /\bmr[\s-]?700\b/i, /\bvc[\s-]?400\b/i, /\bmdvr\b/i];

/** VIVI Vision A1, A1+ and similar: 808 units with their own category. Not Streamax hardware. */
const VIVI_VISION = /\bvivi\s?vision\b/i;

const GPS_IOT_REGIONS = new Set(["uk", "za"]);

export type DevicePlacement = { category: DeviceCategory; platform: DevicePlatform };

/** Null when no device type is chosen: an undecided device must not be sent anywhere. */
export function placeDevice(deviceType: unknown, region: string): DevicePlacement | null {
  const name = String(deviceType ?? "").trim();
  if (!name) return null;
  // Streamax before 808: "Streamax MDVR" is a Streamax unit, not a generic 808 recorder.
  if (STREAMAX.some((pattern) => pattern.test(name))) return { category: "Streamax Devices", platform: "trackerax" };
  if (CMS_808.some((pattern) => pattern.test(name))) return { category: "808 Devices", platform: "cms808" };
  if (VIVI_VISION.test(name)) return { category: "VIVI Vision Devices", platform: "cms808" };
  return GPS_IOT_REGIONS.has(String(region ?? "").trim().toLowerCase())
    ? { category: "GPS IoT Devices", platform: "gpsiot" }
    : { category: "Tracking Devices", platform: "traccar" };
}
