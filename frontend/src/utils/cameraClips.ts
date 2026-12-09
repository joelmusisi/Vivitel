import { callCmsv6, fetchJson } from "./api";
import { cms808FormatDateTime, cmsv6StandaloneDeviceId, type Cms808EvidenceItem } from "./cms808";

const text = (value: unknown) => String(value ?? "").trim();

type ClipRow = {
  id: string; imei: string; cameraSerial: string; registration: string; description: string; site: string; driver: string;
  at: string; names: string[]; kind: "video" | "image"; channel: number | null; origin: string; status: "ready" | "pending" | "failed"; error: string; url: string;
};

/** A saved camera video. `names` are all notifications it belongs to; a requested one belongs to none. */
export type CameraClipItem = Cms808EvidenceItem & { names?: string[]; requested?: boolean };

/** Videos and photos of Streamax cameras that Vivi saved, and the requests still on their way. */
export async function loadCameraClips(from: Date, to: Date): Promise<CameraClipItem[]> {
  const result = await fetchJson<{ clips?: ClipRow[] }>(`/api/camera-clips?${new URLSearchParams({ from: from.toISOString(), to: to.toISOString() })}`);
  return (result?.clips ?? []).map((clip) => {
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
      site: clip.site,
      driver: clip.driver || "Unknown",
      vehicleLabel: [clip.registration, clip.description].filter(Boolean).join(" - "),
      location: "",
      mediaKind: clip.kind,
      ...(clip.channel ? { channel: clip.channel } : {})
    };
  });
}

export type VideoRequest = { from: Date; to: Date; views: string[]; smallFile?: boolean };

const CMSV6_CHANNELS: Record<string, number> = { Road: 0, "In Cab": 1, Driver: 2 };

/** Asks the asset's camera for the chosen time and views. Throws the reason when it cannot. */
export async function requestAssetVideo(asset: Record<string, unknown> | null, request: VideoRequest): Promise<void> {
  if (!asset) throw new Error("Choose an asset first.");
  if (!request.views.length) throw new Error("Choose at least one video view.");
  const length = request.to.getTime() - request.from.getTime();
  if (!(length > 0)) throw new Error("Choose an end time after the start time.");
  if (length > 10 * 60_000) throw new Error("Choose at most 10 minutes of video.");
  if (asset.devicePlatform === "streamax") {
    const result = await fetchJson<{ ok?: boolean; error?: string }>("/api/camera-clips/request", {
      method: "POST",
      body: JSON.stringify({ assetId: asset.id, from: request.from.toISOString(), to: request.to.toISOString(), views: request.views, quality: request.smallFile ? "small" : "best" })
    });
    if (!result?.ok) throw new Error(result?.error || "The video request was not accepted.");
    return;
  }
  const device = cmsv6StandaloneDeviceId(asset);
  if (!device) throw new Error("This asset has no camera that can send recordings.");
  const [from, to] = [cms808FormatDateTime(request.from), cms808FormatDateTime(request.to)];
  for (const view of request.views) {
    const result = await callCmsv6<{ ok?: boolean; error?: string; message?: string }>("/cmsv6/video/download", {
      method: "POST",
      body: JSON.stringify({ did: device, devIdno: device, fbtm: from, fetm: to, sbtm: from, setm: to, chn: CMSV6_CHANNELS[view] ?? 0, vtp: 0, len: Math.ceil(length / 1000), dtp: 0 })
    });
    if (!result || result.ok === false) throw new Error(result?.error || result?.message || "The video request was not accepted.");
  }
}
