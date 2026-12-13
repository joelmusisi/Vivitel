import { placeDevice } from "../devicePlatform";
import { paired808DeviceId, PAIRED_808 } from "../cmsv6/standalone";
import { requestedClips, type Clip } from "./clips";
import { STREAMAX_PLATFORM } from "./positions";
import { libraryVideo } from "./settings";

/**
 * A vehicle with a tracker and a camera. "Video Telematics" in the mobile device binding switches this on, the camera
 * model chosen there says which platform the camera belongs on, and the asset's camera serial number which camera it is.
 * With a Streamax camera, the tracker raises the notifications and Vivi fetches the video of that moment.
 */
type Row = Record<string, unknown>;

const text = (value: unknown) => String(value ?? "").trim();

/** Set by the server only: all customers share one platform account, so a browser may never choose the device. */
export const VIDEO_FIELDS = ["videoPlatform", "videoDeviceId", "videoDeviceSerial", "videoSync"] as const;
export const NO_VIDEO_LINK = { videoPlatform: "", videoDeviceId: "", videoDeviceSerial: "", videoSync: "" };

/** Not the old "sp" line: bindings where that one happened to be on must not start asking for a camera. */
export const VIDEO_LINE_ID = "video";

const videoLine = (binding: Row | null | undefined): Row | undefined =>
  (Array.isArray(binding?.lines) ? (binding!.lines as Row[]) : []).find((line) => text(line?.id).toLowerCase() === VIDEO_LINE_ID && line.connected === true);

/** "Video Telematics" of a mobile device binding. */
export const videoTelematicsOn = (binding: Row | null | undefined): boolean => Boolean(videoLine(binding));

export type PairedPlatform = "streamax" | typeof PAIRED_808;

/** The camera model chosen on the Video Telematics line and the platform it belongs on, or null while none is chosen. */
export function videoCameraOf(binding: Row | null | undefined): { model: string; platform: PairedPlatform } | null {
  const model = text(videoLine(binding)?.cameraModel);
  const platform = placeDevice(model, "")?.platform;
  return platform === "trackerax" ? { model, platform: "streamax" } : platform === "cms808" ? { model, platform: PAIRED_808 } : null;
}

export const MODEL_NEEDED = "Choose the camera model on the Video Telematics line of the device binding first.";

/** 808 cameras are known by a number only; a Streamax serial number may have letters. */
export const isCameraSerial = (value: unknown, platform: PairedPlatform) => (platform === PAIRED_808 ? /^\d{10,}$/ : /^[a-z0-9]{10,}$/i).test(text(value));
export const SERIAL_NEEDED = "Video Telematics is on for this vehicle: enter the camera serial number (at least 10 digits).";

/** The camera is already linked on this platform, under the serial number the asset has now. */
export const linkedOn = (asset: Row, platform: PairedPlatform) =>
  platform === PAIRED_808 ? Boolean(paired808DeviceId(asset)) : text(asset.videoPlatform) !== PAIRED_808 && Boolean(pairedCamera(asset));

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
