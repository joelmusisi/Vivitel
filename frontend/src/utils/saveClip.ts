import type { Cms808EvidenceItem } from "./cms808";
import { showToast } from "./toast";

type SavedClip = Pick<Cms808EvidenceItem, "url" | "plate" | "deviceId" | "atMs" | "mediaKind">;

export function clipFileName(clip: SavedClip, label: string): string {
  const safe = (value: unknown) => String(value ?? "").trim().replace(/[^A-Za-z0-9_-]+/g, "");
  const name = [safe(clip.plate) || safe(clip.deviceId) || "camera", safe(label) || "clip", clip.atMs || Date.now()].join("-");
  return `${name}${clip.mediaKind === "image" ? ".jpg" : ".mp4"}`;
}

/** Saves exactly this clip, as the camera made it. False when it could not. */
export async function saveClip(clip: SavedClip, label: string): Promise<boolean> {
  try {
    // Fetched into the page and saved from there: the browser never opens the camera server.
    const response = await fetch(clip.url.split("#")[0]);
    if (!response.ok) throw new Error("download failed");
    const file = await response.blob();
    // An error page or an empty answer must not be saved under the name of a video.
    if (!file.size || /^(text\/|application\/json)/i.test(file.type)) throw new Error("not a clip");
    const href = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = href;
    link.download = clipFileName(clip, label);
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(href), 10_000);
    return true;
  } catch {
    // Opening the clip's own address would take the user to the camera server.
    showToast(`${label || "This clip"} could not be downloaded. Try again in a moment.`, "error");
    return false;
  }
}
