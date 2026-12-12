/**
 * Which mobile device an asset's configuration group expects.
 *
 * Asset → configuration group → device binding → "Mobile device type". That device type decides
 * how the asset is fitted: a tracker (identified by IMEI, with an optional camera beside it) or a
 * standalone camera (identified by its camera serial / device ID).
 */

type GroupLike = { id?: unknown; name?: unknown; site?: unknown; deviceBinding?: unknown };
type DeviceBindingLike = { id?: unknown; name?: unknown; site?: unknown; deviceType?: unknown; lines?: unknown };

const text = (value: unknown) => String(value ?? "").trim();
const key = (value: unknown) => text(value).toLowerCase();
const siteKey = (value: unknown) => key(value).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

/** Device types that are cameras with their own GPS (no separate tracker). */
const STANDALONE_CAMERA_PATTERN = /standalone|\bcamera\b|\bdvr\b|mdvr|\bmr ?700\b|cms ?808|vivicam|vivi ?vision/i;

export function isStandaloneCameraDeviceType(deviceType: unknown): boolean {
  const name = text(deviceType);
  // "Standalone" makes Vivi read an asset from 808. Streamax cameras have their own platform.
  return Boolean(name) && !/streamax/i.test(name) && STANDALONE_CAMERA_PATTERN.test(name);
}

const matchesRef = (row: { id?: unknown; name?: unknown }, ref: string) =>
  key(row.id) === ref || key(row.name) === ref;

const sameSite = (rowSite: unknown, site: string) => !site || !text(rowSite) || siteKey(rowSite) === siteKey(site);

/** The configuration group record for an asset's group reference (id or name), on the asset's site. */
export function findConfigurationGroup<T extends GroupLike>(groups: T[], groupRef: unknown, site = ""): T | null {
  const ref = key(groupRef);
  if (!ref) return null;
  const matches = groups.filter((group) => matchesRef(group, ref));
  return matches.find((group) => sameSite(group.site, site)) ?? matches[0] ?? null;
}

/** "Mobile device type" of the device binding the configuration group points to ("" when none). */
export function deviceTypeForConfigurationGroup(
  groups: GroupLike[],
  deviceBindings: DeviceBindingLike[],
  groupRef: unknown,
  site = ""
): string {
  return text(bindingForConfigurationGroup(groups, deviceBindings, groupRef, site)?.deviceType);
}

/** What the binding says is fitted besides the tracker; the asset then needs the serial number of each. */
export function fittedWithDevice(
  groups: GroupLike[],
  deviceBindings: DeviceBindingLike[],
  groupRef: unknown,
  site = ""
): { videoTelematics: boolean; bluetooth: boolean } {
  const lines = bindingForConfigurationGroup(groups, deviceBindings, groupRef, site)?.lines;
  const on = (id: string) =>
    Array.isArray(lines) && lines.some((line) => key((line as { id?: unknown })?.id) === id && (line as { connected?: unknown }).connected === true);
  return { videoTelematics: on("video"), bluetooth: on("bt") };
}

export const isStreamaxSerial = (value: unknown) => /^[a-z0-9]{10,}$/i.test(text(value));

/** The first serial number that is missing or wrong on the Mobile device page, with what to say about it. */
export function fittedSerialProblem(
  fitted: { videoTelematics: boolean; bluetooth: boolean },
  serials: { streamax: unknown; bluetooth: unknown }
): { field: "cameraSerial" | "bluetoothSerial"; error: string } | null {
  if (fitted.videoTelematics && !isStreamaxSerial(serials.streamax)) {
    return {
      field: "cameraSerial",
      error: text(serials.streamax) ? "The Streamax serial number needs at least 10 digits." : "Video Telematics is on: enter the Streamax serial number."
    };
  }
  if (fitted.bluetooth && !text(serials.bluetooth)) {
    return { field: "bluetoothSerial", error: "Bluetooth is on: enter the Bluetooth device serial number." };
  }
  return null;
}

function bindingForConfigurationGroup(
  groups: GroupLike[],
  deviceBindings: DeviceBindingLike[],
  groupRef: unknown,
  site: string
): DeviceBindingLike | null {
  const group = findConfigurationGroup(groups, groupRef, site);
  const bindingRef = key(group?.deviceBinding);
  if (!bindingRef) return null;
  const matches = deviceBindings.filter((binding) => matchesRef(binding, bindingRef));
  return matches.find((row) => sameSite(row.site, site || text(group?.site))) ?? matches[0] ?? null;
}
