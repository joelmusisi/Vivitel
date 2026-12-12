import { CAMERA_EVENTS, streamaxAlertType, type StreamaxAlertSpec } from "./alerts";
import type { CameraViews } from "./devices";
import type { Clip } from "./clips";

/** Where a camera looks: at the people in the vehicle (in-cab and DMS cameras), or at the road. */
export type ClipView = "cabin" | "road";

/** What an event of the camera itself is about. Null for anything a server works out: ignition, speed, zones, idling. */
export function cameraEventView(type: string): ClipView | null {
  if (!(type in CAMERA_EVENTS)) return null;
  return /^dms_|^sos$|passenger/.test(type) ? "cabin" : "road";
}

/** The same for the notification a clip is listed under. */
export const viewOfNames = (names: string[]): ClipView | null =>
  names.map((name) => cameraEventView(streamaxAlertType(name) ?? "")).find(Boolean) ?? null;

/** What this camera channel looks at. Cameras are wired road, cabin, driver unless the platform names the channels. */
export function viewOfChannel(channel: number, views?: CameraViews): ClipView {
  const role = views?.roles[channel];
  if (role) return /cabin|driver/.test(role) ? "cabin" : "road";
  return channel === 2 || channel === 3 ? "cabin" : "road";
}

/** Videos Vivi goes and gets: what the camera or the tracker beside it noticed, and what a person asked for. */
export const isWantedClip = (clip: Pick<Clip, "origin" | "names">) => clip.origin === "request" || clip.origin === "tracker" || (clip.origin === "event" && viewOfNames(clip.names) !== null);

/** Files Vivi copies: those, and files the camera sent around one of its events. The rest stays where it is. */
export const isKeptClip = (clip: Pick<Clip, "origin" | "names" | "kind" | "channel">, photoNames: string[]) => {
  if (clip.origin !== "camera") return isWantedClip(clip);
  if (clip.kind === "image" && photoNames.includes(clip.names[0])) return true;
  const view = viewOfNames(clip.names);
  return view !== null && Boolean(clip.channel) && viewOfChannel(clip.channel!) === view;
};

/**
 * Cameras upload video only for what they noticed themselves, from the side it is about. Also applied to alerts that
 * were compiled before this, so that nobody has to compile every vehicle again to stop the other uploads.
 */
export function deviceVideoOnly(specs: StreamaxAlertSpec[], channelCount: unknown): StreamaxAlertSpec[] {
  return specs.map((spec) => {
    if (!spec.video) return spec;
    const view = cameraEventView(spec.type);
    const { video, ...silent } = spec;
    if (!view) return silent;
    // Without a channel the platform already sends the camera that saw it.
    if (video.channel === undefined || (video.channel > 0 && viewOfChannel(video.channel) === view)) return spec;
    return { ...spec, video: { ...video, channel: view === "road" ? 1 : Math.min(3, Math.max(1, Number(channelCount) || 3)) } };
  });
}

/**
 * A file the camera sent by itself belongs to an event only when its recording starts around it. Files of minutes
 * before or after show another moment, and would put for example "phone use" under a driver who did nothing.
 */
export const startsAtEvent = (fileMs: number, eventMs: number) => fileMs >= eventMs - 30_000 && fileMs <= eventMs + 5_000;

/**
 * The clips people see: events the camera itself raised, each from the camera that looks at it, videos of the
 * notifications of a tracker in the same vehicle, and requested videos.
 * Nothing is deleted: what is left out stays stored. `photoNames` are photos with a name of their own.
 */
export function galleryClips(clips: Clip[], photoNames: string[] = []): Clip[] {
  const events = new Map<string, Clip[]>();
  for (const clip of clips) if (clip.origin === "event") events.set(clip.platformDeviceId, [...(events.get(clip.platformDeviceId) ?? []), clip]);
  return clips.filter((clip) => {
    if (clip.origin === "request" || clip.origin === "tracker") return true;
    if (clip.origin === "rule") return false;
    if (clip.origin === "camera" && clip.kind === "image" && photoNames.includes(clip.names[0])) return true;
    const wanted = viewOfNames(clip.names);
    if (!wanted) return false;
    const seen = clip.view ?? (clip.channel ? viewOfChannel(clip.channel) : null);
    if (clip.origin === "event") return seen === null ? clip.kind === "image" : seen === wanted;
    return seen === wanted && (events.get(clip.platformDeviceId) ?? []).some((event) => startsAtEvent(clip.atMs, event.atMs) && event.names.some((name) => clip.names.includes(name)));
  });
}
