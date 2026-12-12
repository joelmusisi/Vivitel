import type { Cms808EvidenceItem } from "./cms808";
import { showToast } from "./toast";
import { loadVideoStamp, stampVideo, type VideoStamp } from "./videoStamp";

type SavedClip = Pick<Cms808EvidenceItem, "url" | "plate" | "deviceId" | "atMs" | "mediaKind">;

export function clipFileName(clip: SavedClip, label: string): string {
  const safe = (value: unknown) => String(value ?? "").trim().replace(/[^A-Za-z0-9_-]+/g, "");
  const name = [safe(clip.plate) || safe(clip.deviceId) || "camera", safe(label) || "clip", clip.atMs || Date.now()].join("-");
  return `${name}${clip.mediaKind === "image" ? ".jpg" : ".mp4"}`;
}

/** Saves exactly this clip, with registration, speed and time written on a video. False when it could not. */
export async function saveClip(
  clip: SavedClip,
  label: string,
  stampInput: Pick<VideoStamp, "registration" | "timeZone" | "zoneName">
): Promise<boolean> {
  const isImage = clip.mediaKind === "image";
  try {
    // Fetched into the page and saved from there: the browser never opens the camera server.
    const response = await fetch(clip.url.split("#")[0]);
    if (!response.ok) throw new Error("download failed");
    let file = await response.blob();
    // An error page or an empty answer must not be saved under the name of a video.
    if (!file.size || /^(text\/|application\/json)/i.test(file.type)) throw new Error("not a clip");
    const stamp = isImage ? null : await loadVideoStamp(clip.url, stampInput);
    if (stamp) {
      showToast("Writing the registration, speed and time on the video…", "info");
      file = await stampVideo(file, stamp).catch(() => {
        showToast("This browser could not write on the video. It is saved without the stamp.", "info");
        return file;
      });
    }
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
