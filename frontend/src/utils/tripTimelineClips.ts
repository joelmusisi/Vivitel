import type { CameraClipItem } from "./cameraClips";

/** Clips of one camera this close together are one recording (its channels and photos). */
export const SAME_MOMENT_MS = 5_000;

/** One notification occurrence with what the camera saved for it: videos and photos, all channels. */
export type ClipMoment = {
  key: string;
  atMs: number;
  deviceId: string;
  /** Notification names the clips belong to. */
  names: string[];
  clips: CameraClipItem[];
};

const CHANNEL_NAMES: Record<number, string> = { 1: "Road", 2: "In Cab", 3: "Driver", 4: "External L", 5: "External R" };

/** "Road", "In Cab", "Driver" … for a camera channel (numbered from 1). */
export function clipChannelName(channel: number | undefined, index: number): string {
  if (channel === undefined) return `Clip ${index + 1}`;
  return CHANNEL_NAMES[channel] ?? `CH ${channel}`;
}

/** Groups clips into recordings: same camera, within SAME_MOMENT_MS of the first clip of the group. */
export function groupClipMoments(clips: CameraClipItem[]): ClipMoment[] {
  const sorted = clips
    .filter((clip) => Number.isFinite(clip.atMs))
    .slice()
    .sort((a, b) => a.atMs - b.atMs);
  const moments: ClipMoment[] = [];
  for (const clip of sorted) {
    const open = moments.find(
      (moment) => moment.deviceId === clip.deviceId && clip.atMs - moment.atMs <= SAME_MOMENT_MS
    );
    const names = clip.names?.length ? clip.names : clip.requested ? [] : [clip.alarmType];
    if (open) {
      open.clips.push(clip);
      for (const name of names) if (!open.names.includes(name)) open.names.push(name);
      continue;
    }
    moments.push({ key: `${clip.deviceId}|${clip.atMs}`, atMs: clip.atMs, deviceId: clip.deviceId, names: [...names], clips: [clip] });
  }
  return moments;
}

/**
 * Moments that would sit on top of each other on a row (closer than `minGapPct` of the window)
 * share one icon; the icon then lists their times.
 */
export function clusterMomentsForRow(
  moments: ClipMoment[],
  windowStart: number,
  windowEnd: number,
  minGapPct = 3.5
): Array<{ leftPct: number; moments: ClipMoment[] }> {
  const span = windowEnd - windowStart;
  if (!(span > 0)) return [];
  const clusters: Array<{ leftPct: number; moments: ClipMoment[] }> = [];
  for (const moment of moments.slice().sort((a, b) => a.atMs - b.atMs)) {
    if (moment.atMs < windowStart || moment.atMs > windowEnd) continue;
    const pct = ((moment.atMs - windowStart) / span) * 100;
    const last = clusters[clusters.length - 1];
    if (last && pct - last.leftPct < minGapPct) {
      last.moments.push(moment);
      continue;
    }
    clusters.push({ leftPct: pct, moments: [moment] });
  }
  return clusters;
}

/** The clips of a moment to show side by side: one per channel, videos before photos, by channel. */
export function momentPanes(moment: ClipMoment): Array<{ channel: number | undefined; video?: CameraClipItem; photo?: CameraClipItem }> {
  const byChannel = new Map<string, { channel: number | undefined; video?: CameraClipItem; photo?: CameraClipItem }>();
  moment.clips.forEach((clip, index) => {
    const key = clip.channel !== undefined ? `ch${clip.channel}` : `clip${index}`;
    const pane = byChannel.get(key) ?? { channel: clip.channel };
    if (clip.mediaKind === "video") {
      // A ready video wins over a failed or waiting one of the same channel.
      if (!pane.video || (pane.video.failed && !clip.failed)) pane.video = clip;
    } else if (!pane.photo && clip.url) {
      pane.photo = clip;
    }
    byChannel.set(key, pane);
  });
  // Numbered channels: the usual Road / In Cab / Driver views are all shown, empty ones dark.
  const panes = Array.from(byChannel.values());
  if (panes.length > 0 && panes.every((pane) => pane.channel !== undefined)) {
    for (let channel = 1; channel <= 3; channel += 1) {
      if (!byChannel.has(`ch${channel}`)) panes.push({ channel });
    }
  }
  return panes.sort((a, b) => (a.channel ?? 99) - (b.channel ?? 99));
}
