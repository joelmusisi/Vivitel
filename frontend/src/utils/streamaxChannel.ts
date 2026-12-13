/**
 * The camera channel behind a live video button. Streamax cameras are wired road, cabin, driver (DMS), whatever order
 * the asset lists its views in. Every other camera keeps the button's own position.
 */
const STREAMAX_CHANNEL_BY_LABEL: Record<string, number> = {
  forward: 1,
  roadcam: 1,
  adas: 1,
  incab: 2,
  dms: 3
};

export const liveChannelFor = (streamax: boolean, position: number, label: string) =>
  (streamax && STREAMAX_CHANNEL_BY_LABEL[label.toLowerCase().replace(/[^a-z0-9]+/g, "")]) || position;

/** The 808 camera beside a tracker (Video Telematics), or "". */
export const paired808Camera = (asset: Record<string, unknown>) => {
  const serial = String(asset.cameraSerial ?? "").trim();
  return asset.videoPlatform === "808" && serial === String(asset.videoDeviceSerial ?? "").trim() ? serial : "";
};

/** The asset is a Streamax camera, or a tracker with one beside it (Video Telematics). */
export const hasStreamaxCamera = (asset: Record<string, unknown>) =>
  String(asset.devicePlatform ?? "").trim() === "streamax" ||
  (Boolean(String(asset.videoDeviceId ?? "").trim()) &&
    String(asset.videoDeviceSerial ?? "").trim().toLowerCase() === String(asset.cameraSerial ?? "").trim().toLowerCase());
