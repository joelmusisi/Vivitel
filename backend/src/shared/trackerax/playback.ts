import transmuxer from "mux.js/lib/mp4/transmuxer.js";
import { trackeraxDevice, trackeraxPlaybackFile, type TrackeraxCallOptions } from "./client";
import type { TrackeraxConfig } from "./secrets";

/**
 * Takes a few seconds out of a recording on the camera's card by playing them, the way a person would watch them.
 * The camera then sends only those seconds; a download makes it send the whole file around them, often over 100 MB.
 */
export type PlaybackInput = {
  deviceId: string;
  channel: number;
  /** In the clock of the platform account. */
  startTime: string;
  endTime: string;
  seconds: number;
  mediaType: number;
  streamType: number;
  storageType: number;
};
export type PlaybackOptions = TrackeraxCallOptions & {
  pollMs?: number;
  /** How long the first picture may take. */
  firstMs?: number;
  /** This long without a new piece means the recording is over. */
  quietMs?: number;
};
/** The parts of one MP4 file, or why there is none. */
export type PlaybackResult = { parts: Uint8Array[]; seconds: number; sound: boolean } | { refused: string } | { busy: true };

const record = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<string, unknown>;

/** Pieces of a playlist in order, with their length in seconds. */
export function readPlaylist(playlist: string): { pieces: Array<{ name: string; seconds: number }>; ended: boolean } {
  const pieces: Array<{ name: string; seconds: number }> = [];
  let seconds = 0;
  for (const line of playlist.split(/\r?\n/).map((row) => row.trim())) {
    if (line.startsWith("#EXTINF:")) seconds = Number.parseFloat(line.slice(8)) || 0;
    else if (line && !line.startsWith("#")) pieces.push({ name: line.split(/[?#]/)[0].split("/").pop() ?? "", seconds });
  }
  return { pieces, ended: /^#EXT-X-ENDLIST/m.test(playlist) };
}

export async function recordPlayback(config: TrackeraxConfig, input: PlaybackInput, options: PlaybackOptions = {}): Promise<PlaybackResult> {
  const { deviceId, channel } = input;
  // Playing a recording can end the live view of the same camera: whoever is watching goes first.
  const live = record(await trackeraxDevice(config, deviceId, `live_stream_status/${channel}`, null, options).catch(() => null));
  if (live.active === true) return { busy: true };

  const movie = movieBuilder();
  const taken = new Set<string>();
  const firstMs = options.firstMs ?? 25_000;
  const quietMs = options.quietMs ?? 8_000;
  let seconds = 0;
  let missed = 0;
  try {
    const began = Date.now();
    const started = record(
      await trackeraxDevice(config, deviceId, "video/playback_start", {
        channel,
        start_time: input.startTime,
        end_time: input.endTime,
        media_type: input.mediaType,
        stream_type: input.streamType,
        storage_type: input.storageType
      }, options)
    );
    if (started.ok === false) return { refused: String(started.error ?? started.message ?? "") || "no reason given" };

    let newest = began;
    while (Date.now() - began < input.seconds * 2_000 + firstMs) {
      await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 500));
      const status = taken.size ? { segments: 1 } : record(await trackeraxDevice(config, deviceId, `live_stream_status/${channel}`, null, options, { playback: 1 }).catch(() => null));
      if (status.nak && !taken.size) return { refused: "the camera refused to play it" };
      if (Number(status.segments) >= 1) {
        const playlist = await trackeraxPlaybackFile(config, deviceId, channel, "live.m3u8", options).catch(() => new Uint8Array());
        const listed = readPlaylist(new TextDecoder().decode(playlist));
        for (const piece of listed.pieces) {
          if (taken.has(piece.name)) continue;
          const bytes = await trackeraxPlaybackFile(config, deviceId, channel, piece.name, options).catch(() => null);
          // Only the newest pieces are kept on the platform: one that is gone must not cost the rest.
          if (bytes) movie.add(bytes);
          else missed += piece.seconds;
          taken.add(piece.name);
          if (bytes) seconds += piece.seconds;
          newest = Date.now();
        }
        if (listed.ended || seconds + missed >= input.seconds + 1) break;
      }
      if (Date.now() - newest > (taken.size ? quietMs : firstMs)) break;
    }
  } finally {
    // Also after an error: the camera must not go on sending over the vehicle's SIM.
    await trackeraxDevice(config, deviceId, "video/playback_control", { channel, control: 2 }, options).catch(() => undefined);
  }
  const parts = movie.parts();
  if (missed) console.warn(`Camera playback of ${deviceId}: ${missed.toFixed(1)} s of video were missed`);
  if (!parts.length) return { refused: taken.size ? "the camera sent no H.264 picture" : "no video arrived from the camera" };
  return { parts, seconds, sound: movie.sound() };
}

const at = (bytes: Uint8Array, offset: number) => ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
const put = (bytes: Uint8Array, offset: number, value: number) => new DataView(bytes.buffer, bytes.byteOffset).setUint32(offset, Math.round(value));
const name = (bytes: Uint8Array, offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));

/** Calls `found` for every box, and for those inside the boxes that hold others. */
function eachBox(bytes: Uint8Array, from: number, to: number, found: (type: string, start: number) => void) {
  for (let offset = from; offset + 8 <= to; ) {
    const size = at(bytes, offset);
    if (size < 8 || offset + size > to) return;
    const type = name(bytes, offset + 4);
    found(type, offset);
    if (["moov", "trak", "mdia", "moof", "traf"].includes(type)) eachBox(bytes, offset + 8, offset + size, found);
    offset += size;
  }
}

/**
 * Makes one MP4 that any browser plays and saves, from the pieces of a stream. Each piece is converted as it comes:
 * two minutes of video would not fit in memory twice. No parts when there was no H.264 picture.
 */
export function movieBuilder() {
  let init: Uint8Array | null = null;
  const body: Uint8Array[] = [];
  /** Where each track ends, in its own clock. */
  const ends = new Map<number, number>();
  const converter = (sound: boolean) => {
    const made = new transmuxer.Transmuxer({ remux: sound });
    made.on("data", (segment) => {
      if (sound || segment.type === "video") keep(segment);
    });
    return made;
  };
  const keep = (segment: { initSegment: Uint8Array; data: Uint8Array }) => {
    init ??= new Uint8Array(segment.initSegment);
    const data = new Uint8Array(segment.data);
    body.push(data);
    let track = 0;
    let start = 0;
    eachBox(data, 0, data.length, (type, box) => {
      if (type === "tfhd") track = at(data, box + 12);
      if (type === "tfdt") start = data[box + 8] === 1 ? at(data, box + 12) * 2 ** 32 + at(data, box + 16) : at(data, box + 12);
      if (type !== "trun") return;
      const flags = at(data, box + 8) & 0xffffff;
      const count = at(data, box + 12);
      const step = [0x100, 0x200, 0x400, 0x800].filter((flag) => flags & flag).length * 4;
      let offset = box + 16 + (flags & 1 ? 4 : 0) + (flags & 4 ? 4 : 0);
      for (let index = 0; flags & 0x100 && index < count; index += 1, offset += step) start += at(data, offset);
      ends.set(track, Math.max(ends.get(track) ?? 0, start));
    });
  };
  let muxer = converter(true);
  const convert = (piece: Uint8Array) => {
    muxer.push(piece);
    muxer.flush();
  };
  let sound = false;
  return {
    /** Known after `parts`. */
    sound: () => sound,
    add(piece: Uint8Array) {
      convert(piece);
      if (init) return;
      // A camera can announce sound and send none; the converter then waits for it forever. The picture alone will do.
      muxer = converter(false);
      convert(piece);
    },
    parts(): Uint8Array[] {
      if (!init || !body.length) return [];
      const header: Uint8Array = init;
      // The length goes into the header: without it a player shows the video as live.
      const longest = { picture: false, seconds: 0 };
      let track = 0;
      let trackBox = 0;
      let movieBox = 0;
      eachBox(header, 0, header.length, (type, box) => {
        if (type === "mvhd") movieBox = box;
        if (type === "tkhd") [track, trackBox] = [at(header, box + 20), box];
        if (type === "mdhd") {
          const seconds = (ends.get(track) ?? 0) / (at(header, box + 20) || 1);
          longest.seconds = Math.max(longest.seconds, seconds);
          put(header, box + 24, ends.get(track) ?? 0);
          put(header, trackBox + 28, seconds * at(header, movieBox + 20));
        }
        if (type === "hdlr" && name(header, box + 16) === "vide" && ends.get(track)) longest.picture = true;
        if (type === "hdlr" && name(header, box + 16) === "soun" && ends.get(track)) sound = true;
      });
      if (!longest.picture) return [];
      put(header, movieBox + 24, longest.seconds * at(header, movieBox + 20));
      return [header, ...body];
    }
  };
}

/** The MP4 as a file to store, without putting a second copy of it in memory. */
export function movieResponse(parts: Uint8Array[]): Response {
  const queue = [...parts];
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = queue.shift();
      if (next) controller.enqueue(next);
      else controller.close();
    }
  });
  return new Response(body, { headers: { "content-type": "video/mp4", "content-length": String(parts.reduce((sum, part) => sum + part.length, 0)) } });
}
