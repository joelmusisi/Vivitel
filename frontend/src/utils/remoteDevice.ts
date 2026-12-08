/**
 * How Vivi can reach a camera for remote actions:
 * - "808": the camera server takes commands such as restart.
 * - "streamax": its server has video commands only, no restart and no settings.
 * - "vivi": the VIVI camera app collects saved settings, and has no restart.
 */
export type RemoteDeviceKind = "808" | "streamax" | "vivi";

const text = (value: unknown) => String(value ?? "").trim();

export const remoteDeviceKind = (row: Record<string, unknown>, cms808Server: boolean): RemoteDeviceKind => {
  const platform = text(row.devicePlatform).toLowerCase();
  if (platform === "streamax") return "streamax";
  const standaloneAsset = text(row.standaloneMode).toLowerCase() === "yes" && !text(row.cameraId);
  return cms808Server || platform === "808" || /^cms808:/i.test(text(row.id)) || standaloneAsset ? "808" : "vivi";
};

/** The ID the 808 server knows the camera by. Table cells show "-" for an empty value. */
export const remoteDeviceId = (row: { cameraSerial?: string; deviceId?: string }) =>
  [row.cameraSerial, row.deviceId].map((value) => text(value).replace(/^cms808:/i, "")).find((value) => value && value !== "-") ?? "";
