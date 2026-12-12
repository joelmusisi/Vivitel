import { callCmsv6, fetchJson, requestCameraClips } from "./api";
import { hasStreamaxCamera } from "./streamaxChannel";
import { isCms808Server } from "./regionServers";
import { cms808FormatDateTime, cmsv6StandaloneDeviceId, type Cms808EvidenceItem } from "./cms808";

const text = (value: unknown) => String(value ?? "").trim();

type ClipRow = {
  id: string; imei: string; cameraSerial: string; registration: string; description: string; site: string; driver: string;
  at: string; names: string[]; kind: "video" | "image"; channel: number | null; origin: string; location?: string; status: "ready" | "pending" | "failed"; error: string; url: string;
};

/** A saved camera video. `names` are all notifications it belongs to; a requested one belongs to none. */
export type CameraClipItem = Cms808EvidenceItem & { names?: string[]; requested?: boolean; failed?: boolean };

/** Whether two saved clips are of the same notification: a driver event never borrows the road video of another one. */
export const sameEvent = (one: CameraClipItem, other: CameraClipItem) =>
  !one.names || !other.names || one.names.some((name) => other.names!.includes(name));

/** Videos and photos of Streamax cameras that Vivi saved, and the requests still on their way. */
export async function loadCameraClips(from: Date, to: Date): Promise<CameraClipItem[]> {
  const result = await fetchJson<{ clips?: ClipRow[] }>(`/api/camera-clips?${new URLSearchParams({ from: from.toISOString(), to: to.toISOString() })}`);
  if (!result) throw new Error("The saved videos could not be loaded.");
  return (result.clips ?? []).map((clip) => {
    const state = clip.status === "pending" ? " - waiting for the camera" : clip.status === "failed" ? ` - ${clip.error || "not available"}` : "";
    return {
      id: `clip:${clip.id}`,
      plate: clip.registration || clip.description,
      deviceId: clip.cameraSerial || clip.imei,
      at: clip.at,
      atMs: Date.parse(clip.at),
      url: clip.url,
      alarmType: `${clip.names[0] ?? "Camera video"}${state}`,
      names: clip.names,
      requested: clip.origin === "request",
      failed: clip.status === "failed",
      site: clip.site,
      driver: clip.driver || "Unknown",
      vehicleLabel: [clip.registration, clip.description].filter(Boolean).join(" - "),
      location: clip.location ?? "",
      mediaKind: clip.kind,
      ...(clip.channel ? { channel: clip.channel } : {})
    };
  });
}

export const MAX_VIDEO_REQUEST_MS = 2 * 60_000;

export type VideoRequest = { from: Date; to: Date; views: string[]; smallFile?: boolean; /** Camera channel from 1, where the page lets people choose it. 808 cameras only. */ channel?: number };

const CMSV6_CHANNELS: Record<string, number> = { Road: 0, "In Cab": 1, Driver: 2 };

/** Asks the asset's camera for the chosen time and views. Throws the reason when it cannot. */
export async function requestAssetVideo(asset: Record<string, unknown> | null, request: VideoRequest): Promise<void> {
  if (!asset) throw new Error("Choose an asset first.");
  if (!request.views.length) throw new Error("Choose at least one video view.");
  const length = request.to.getTime() - request.from.getTime();
  if (!(length > 0)) throw new Error("Choose an end time after the start time.");
  if (length > MAX_VIDEO_REQUEST_MS) throw new Error("Choose at most 2 minutes of video.");
  if (hasStreamaxCamera(asset)) {
    await requestCameraClips({
      assetId: asset.id,
      from: request.from.toISOString(),
      to: request.to.toISOString(),
      views: request.views,
      quality: request.smallFile ? "small" : "best"
    });
    return;
  }
  // On the 808 server every vehicle is an 808 camera.
  const device = cmsv6StandaloneDeviceId(asset) || (isCms808Server() ? (text(asset.cameraSerial) || text(asset.imei)).replace(/^cms808:/i, "") : "");
  if (!device) throw new Error("This asset has no camera that can send recordings.");
  const [from, to] = [cms808FormatDateTime(request.from), cms808FormatDateTime(request.to)];
  for (const view of request.views) {
    const channel = request.channel ? request.channel - 1 : CMSV6_CHANNELS[view] ?? 0;
    const result = await callCmsv6<{ ok?: boolean; error?: string; message?: string }>("/cmsv6/video/download", {
      method: "POST",
      body: JSON.stringify({ did: device, devIdno: device, fbtm: from, fetm: to, sbtm: from, setm: to, chn: channel, vtp: 0, len: Math.ceil(length / 1000), dtp: 0 })
    });
    if (!result || result.ok === false) throw new Error(result?.error || result?.message || "The video request was not accepted.");
  }
}
