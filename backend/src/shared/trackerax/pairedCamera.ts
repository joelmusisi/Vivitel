import { requestedClips, type Clip } from "./clips";
import { STREAMAX_PLATFORM } from "./positions";
import { libraryVideo } from "./settings";

/**
 * A vehicle with a tracker and a Streamax camera. The tracker raises the notifications; Vivi then fetches the video of
 * that moment from the camera. "Video Telematics" in the mobile device binding switches this on, and the asset's
 * camera serial number says which camera it is.
 */
type Row = Record<string, unknown>;

const text = (value: unknown) => String(value ?? "").trim();

/** Set by the server only: all customers share one platform account, so a browser may never choose the device. */
export const VIDEO_FIELDS = ["videoDeviceId", "videoDeviceSerial", "videoSync"] as const;
export const NO_VIDEO_LINK = { videoDeviceId: "", videoDeviceSerial: "", videoSync: "" };

/** Not the old "sp" line: bindings where that one happened to be on must not start asking for a camera. */
export const VIDEO_LINE_ID = "video";

/** "Video Telematics" of a mobile device binding. */
export function videoTelematicsOn(binding: Row | null | undefined): boolean {
  const lines = Array.isArray(binding?.lines) ? (binding!.lines as Row[]) : [];
  return lines.some((line) => text(line?.id).toLowerCase() === VIDEO_LINE_ID && line.connected === true);
}

export const isStreamaxSerial = (value: unknown) => /^[a-z0-9]{10,}$/i.test(text(value));
export const SERIAL_NEEDED = "Video Telematics is on for this vehicle: enter the Streamax serial number (at least 10 digits).";

/** The asset as its camera sees it, or null while no camera is linked. A changed serial number ends the link. */
export function pairedCamera(asset: Row): (Row & { platformDeviceId: string }) | null {
  const deviceId = text(asset.videoDeviceId);
  if (!deviceId || asset.devicePlatform === STREAMAX_PLATFORM) return null;
  if (!text(asset.cameraSerial) || text(asset.videoDeviceSerial).toLowerCase() !== text(asset.cameraSerial).toLowerCase()) return null;
  return { ...asset, platformDeviceId: deviceId };
}

/** "Record video" of a notification in the library. */
export const recordsVideo = (row: unknown) => Boolean((row as { notificationVideo?: { enabled?: boolean } } | undefined)?.notificationVideo?.enabled);

const slug = (value: unknown) => text(value).toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 60);

/** The videos to fetch for one notification of the tracker: one per view chosen on it. None without "Record video". */
export function trackerClips(input: {
  tenantId: string;
  camera: Row;
  name: string;
  row: unknown;
  atMs: number;
  location?: string;
  driver?: string;
  now?: number;
}): Clip[] {
  const video = libraryVideo(input.row, input.camera.channelCount);
  if (!video || !text(input.name)) return [];
  return requestedClips({
    tenantId: input.tenantId,
    asset: input.camera,
    channels: video.channels.length ? video.channels : [1],
    fromMs: input.atMs - video.before * 1000,
    toMs: input.atMs + video.after * 1000,
    // The same event read twice is the same video.
    group: `${text(input.camera.platformDeviceId)}:${slug(input.name)}:${input.atMs}`,
    origin: "tracker",
    names: [text(input.name)],
    now: input.now
  }).map((clip) => ({
    ...clip,
    atMs: input.atMs,
    ...(input.location ? { location: input.location } : {}),
    ...(input.driver ? { driver: input.driver } : {})
  }));
}
