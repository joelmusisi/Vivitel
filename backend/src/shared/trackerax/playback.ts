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
  /** Video before the wanted part: played, but not kept. */
  skipSeconds?: number;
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
export type PlaybackResult = { parts: Uint8Array[]; seconds: number; sound: boolean; /** Seconds between the start of the playback and the first stored picture. */ from: number } | { refused: string } | { busy: true };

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

/** First and last picture time of a piece, in seconds since the playback began. Null without pictures. */
export function pieceTimes(bytes: Uint8Array): { from: number; to: number } | null {
  let from = Infinity;
  let to = -Infinity;
  for (let at = 0; at + 188 <= bytes.length; at += 188) {
    if (bytes[at] !== 0x47 || !(bytes[at + 1] & 0x40)) continue;
    const pes = at + 4 + (bytes[at + 3] & 0x20 ? bytes[at + 4] + 1 : 0);
    if (bytes[pes] || bytes[pes + 1] || bytes[pes + 2] !== 1 || (bytes[pes + 3] & 0xf0) !== 0xe0 || !(bytes[pes + 7] & 0x80)) continue;
    const time = pes + 9;
    const ticks = ((bytes[time] >> 1) & 7) * 2 ** 30 + (bytes[time + 1] << 22) + ((bytes[time + 2] >> 1) << 15) + (bytes[time + 3] << 7) + (bytes[time + 4] >> 1);
    from = Math.min(from, ticks / 90_000);
    to = Math.max(to, ticks / 90_000);
  }
  return to >= from ? { from, to } : null;
}

/** Tells two pieces of video apart whatever they are called. */
function fingerprint(bytes: Uint8Array): string {
  let sum = 2166136261;
  const step = Math.max(1, Math.floor(bytes.length / 4096));
  for (let at = 0; at < bytes.length; at += step) sum = Math.imul(sum ^ bytes[at], 16777619);
  return `${bytes.length}:${sum >>> 0}`;
}

export async function recordPlayback(config: TrackeraxConfig, input: PlaybackInput, options: PlaybackOptions = {}): Promise<PlaybackResult> {
  const { deviceId, channel } = input;
  // Playing a recording can end the live view of the same camera: whoever is watching goes first.
  const live = record(await trackeraxDevice(config, deviceId, `live_stream_status/${channel}`, null, options).catch(() => null));
  if (live.active === true) return { busy: true };

  const readList = async () => new TextDecoder().decode(await trackeraxPlaybackFile(config, deviceId, channel, "live.m3u8", options).catch(() => new Uint8Array()));
  const readPiece = (file: string) => trackeraxPlaybackFile(config, deviceId, channel, file, options).catch(() => null);
  // The platform goes on listing the last playback of this camera until the new one arrives, and may use the same file
  // names again. Those pieces show another moment: storing them would put false footage under an event.
  const oldList = await readList();
  const old = new Set<string>();
  for (const piece of readPlaylist(oldList).pieces) {
    const bytes = await readPiece(piece.name);
    if (bytes) old.add(fingerprint(bytes));
  }

  const movie = movieBuilder();
  const announced = new Set<number>();
  const taken = new Set<string>();
  const skip = input.skipSeconds ?? 0;
  const firstMs = options.firstMs ?? 25_000;
  const quietMs = options.quietMs ?? 8_000;
  let seconds = 0;
  let missed = 0;
  /** How far the camera has played, and the time of its first picture. */
  let played = 0;
  let origin: number | null = null;
  let kept: number | null = null;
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
    while (Date.now() - began < (skip + input.seconds) * 2_000 + firstMs) {
      await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? (played < skip - 5 ? 1_000 : 500)));
      const status = taken.size ? { segments: 1 } : record(await trackeraxDevice(config, deviceId, `live_stream_status/${channel}`, null, options, { playback: 1 }).catch(() => null));
      if (status.nak && !taken.size) return { refused: "the camera refused to play it" };
      if (Number(status.segments) >= 1) {
        const playlist = await readList();
        const listed = playlist === oldList ? { pieces: [], ended: false } : readPlaylist(playlist);
        let fresh = taken.size > 0;
        let done = false;
        for (const piece of listed.pieces) {
          if (taken.has(piece.name)) continue;
          // Known to be of this playback, and well before the wanted seconds: not worth fetching.
          if (fresh && played + piece.seconds < skip - 4) {
            taken.add(piece.name);
            played += piece.seconds;
            newest = Date.now();
            continue;
          }
          const bytes = await readPiece(piece.name);
          if (bytes && old.has(fingerprint(bytes))) continue;
          // A piece of the last playback that is already gone says nothing about this one.
          if (!bytes && !fresh) continue;
          fresh = true;
          // Only the newest pieces are kept on the platform: one that is gone must not cost the rest.
          const times = bytes && pieceTimes(bytes);
          if (times) {
            // The clock starts at zero with the playback, also when the first pieces were already gone.
            origin ??= times.from < 5 ? 0 : times.from;
            // The stream's own clock is exact; the lengths in the list only tell about where to look.
            played = times.to - origin;
            done ||= played >= skip + input.seconds;
          } else played += piece.seconds;
          const wanted = times ? times.to - origin! > skip && times.from - origin! < skip + input.seconds : played > skip;
          if (wanted && bytes) {
            movie.add(bytes);
            for (const type of soundTypes(bytes)) announced.add(type);
            kept ??= times ? times.from - origin! : null;
          }
          else if (wanted) missed += piece.seconds;
          taken.add(piece.name);
          if (wanted && bytes) seconds += piece.seconds;
          newest = Date.now();
        }
        if ((listed.ended && fresh) || done) break;
      }
      if (Date.now() - newest > (taken.size ? quietMs : firstMs)) break;
    }
  } finally {
    // Also after an error: the camera must not go on sending over the vehicle's SIM.
    await trackeraxDevice(config, deviceId, "video/playback_control", { channel, control: 2 }, options).catch(() => undefined);
  }
  const parts = movie.parts();
  if (missed) console.warn(`Camera playback of ${deviceId}: ${missed.toFixed(1)} s of video were missed`);
  if (!parts.length) return { refused: taken.size ? "the recording has no H.264 picture at this time" : "no video arrived from the camera" };
  // Tells a camera that records no sound from one whose sound is in a form browsers cannot play.
  if (!movie.sound()) console.warn(`Camera playback of ${deviceId}, channel ${channel}: no sound; ${announced.size ? `announced as type ${[...announced].join(", ")}` : "the camera sent none"}`);
  return { parts, seconds, sound: movie.sound(), from: kept ?? skip };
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

const WAIT_FOR_SOUND_PIECES = 4;

/** The kinds of sound a piece announces, by their number in the stream. 15 is AAC, the only one browsers play from it. */
export function soundTypes(bytes: Uint8Array): number[] {
  const tables = new Set<number>();
  const types = new Set<number>();
  for (let at = 0; at + 188 <= bytes.length; at += 188) {
    if (bytes[at] !== 0x47 || !(bytes[at + 1] & 0x40)) continue;
    const pid = ((bytes[at + 1] & 0x1f) << 8) | bytes[at + 2];
    if (pid !== 0 && !tables.has(pid)) continue;
    let table = at + 4 + (bytes[at + 3] & 0x20 ? bytes[at + 4] + 1 : 0);
    table += bytes[table] + 1;
    const end = Math.min(at + 188, table + 3 + (((bytes[table + 1] & 0x0f) << 8) | bytes[table + 2]) - 4);
    if (pid === 0) for (let row = table + 8; row + 4 <= end; row += 4) tables.add(((bytes[row + 2] & 0x1f) << 8) | bytes[row + 3]);
    else for (let row = table + 12 + (((bytes[table + 10] & 0x0f) << 8) | bytes[table + 11]); row + 5 <= end; row += 5 + (((bytes[row + 3] & 0x0f) << 8) | bytes[row + 4])) {
      // Pictures: MPEG, H.264, H.265.
      if (![1, 2, 0x10, 0x1b, 0x24].includes(bytes[row])) types.add(bytes[row]);
    }
  }
  return [...types];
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
  const convert = (...pieces: Uint8Array[]) => {
    for (const piece of pieces) muxer.push(piece);
    muxer.flush();
  };
  let sound = false;
  /** Pieces of the start that had a picture but no sound yet. */
  let early: Uint8Array[] = [];
  /** A camera can announce sound and send none; the converter then waits for it forever. The picture alone will do. */
  const withoutSound = () => {
    if (init || !early.length) return;
    muxer = converter(false);
    for (const piece of early) convert(piece);
    early = [];
  };
  return {
    /** Known after `parts`. */
    sound: () => sound,
    add(piece: Uint8Array) {
      if (init) return convert(piece);
      // Sound often starts a moment after the picture: giving up on it at the first piece made the whole video silent.
      early.push(piece);
      muxer = converter(true);
      convert(...early);
      if (init) early = [];
      else if (early.length >= WAIT_FOR_SOUND_PIECES) withoutSound();
    },
    parts(): Uint8Array[] {
      withoutSound();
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
