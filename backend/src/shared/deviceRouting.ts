import { placeDevice, type DevicePlatform } from "./devicePlatform";
import { deviceTypeForAsset, type ResolveBinding } from "./devicePlatformReport";

/**
 * Routes NEW devices by device type. Off unless DEVICE_ROUTING_ENABLED is "true".
 * Only Streamax and 808 are routed; every other device keeps the path its server already uses.
 */
export const isDeviceRoutingEnabled = (env: { DEVICE_ROUTING_ENABLED?: string }) =>
  String(env.DEVICE_ROUTING_ENABLED ?? "").trim().toLowerCase() === "true";

export type RoutedPlatform = Extract<DevicePlatform, "trackerax" | "cms808">;

export function routedPlatformForType(deviceType: unknown, region: string): RoutedPlatform | null {
  const platform = placeDevice(deviceType, region)?.platform;
  // ZA already handles its 808 fleet itself.
  if (platform === "cms808") return region === "za" ? null : "cms808";
  return platform === "trackerax" ? "trackerax" : null;
}

type Row = Record<string, unknown>;

export const routedPlatformForAsset = (input: {
  asset: Row;
  region: string;
  groups: Row[];
  deviceBindings: Row[];
  resolveBinding: ResolveBinding;
}) => routedPlatformForType(deviceTypeForAsset(input).deviceType, input.region);

type Fetched = { ok: boolean; status: number; body: unknown };

/** A device already on Traccar stays there. Throws when Traccar cannot say, so nothing is guessed. */
export async function isOnTraccar(traccarFetch: (path: string) => Promise<Fetched>, imei: string): Promise<boolean> {
  const has = (body: unknown) =>
    Array.isArray(body) && body.some((row) => String((row as Row)?.uniqueId ?? "").trim() === imei);
  const direct = await traccarFetch(`/api/devices?uniqueId=${encodeURIComponent(imei)}`);
  if (direct.ok) return has(direct.body);
  // Some Traccar versions answer 400/404 for an unknown id: confirm with the full list.
  const all = direct.status === 400 || direct.status === 404 ? await traccarFetch("/api/devices?all=true") : direct;
  if (!all.ok) throw new Error("Vivi could not check whether this device is already registered. Try again.");
  return has(all.body);
}
