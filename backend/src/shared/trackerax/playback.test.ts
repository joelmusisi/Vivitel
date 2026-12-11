import { readFileSync } from "node:fs";
import Database from "better-sqlite3";
import { beforeEach, describe, expect, it } from "vitest";
import { clipSpeeds, clipStore, filmedAt, stampWindow, requestedClips, workOnClips, type ClipWork } from "./clips";
import { channelOfView } from "./devices";
import { resetStreamaxHistoryCaches } from "./history";
import { movieBuilder, movieResponse, pieceTimes, readPlaylist, recordPlayback } from "./playback";

const config = { baseUrl: "https://platform.test/api", apiHash: "secret-account-key" };
const NOW = Date.parse("2026-12-09T12:00:00Z");
const segment = (name: string) => new Uint8Array(readFileSync(`node_modules/mux.js/test/segments/${name}.ts`));
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
const input = { deviceId: "42", channel: 1, startTime: "2026-12-09 13:00:00", endTime: "2026-12-09 13:00:06", seconds: 6, mediaType: 0, streamType: 1, storageType: 0 };

type Camera = { live?: boolean; refuse?: boolean; nak?: boolean; silent?: boolean; broken?: boolean; /** Polls for which the last playback is still listed. */ stale?: number; staleEnded?: boolean };
const camera = (kind: Camera = {}) => {
  const asked: Array<[string, any]> = [];
  let lists = 0;
  const isStale = () => kind.stale !== undefined && lists <= kind.stale;
  const fetchImpl = async (address: string, init: RequestInit) => {
    const url = new URL(address);
    const path = url.pathname.replace("/api", "");
    const body = init.body ? JSON.parse(String(init.body)) : null;
    if (init.method === "POST") asked.push([path, body]);
    if (path === "/edit_setup_data") return json({ item: { utc_offset_minutes: 180, unit_of_distance: "km" } });
    if (path.endsWith("/recording_list_start")) return json({ ok: true, seq: 3 });
    if (path.endsWith("/recording_list")) return json({ fresh: true, seq: 3, received_at: "2026-12-09 15:00:00", items: [{ channel: 1, utc_start: "261209095500", utc_end: "261209100500", streamType: 1 }, { channel: 1, utc_start: "261209100000", utc_end: "261209100200", streamType: 1 }, { channel: 1, utc_start: "261209095957", utc_end: "261209095959", streamType: 1 }] });
    if (path.endsWith("/playback_start")) return json(kind.refuse ? { ok: false, error: "busy" } : { ok: true });
    if (path.endsWith("/playback_control")) return json({ ok: true });
    if (path.endsWith("/live_stream_status/1")) return json(url.searchParams.get("playback") ? { segments: kind.silent || kind.nak ? 0 : 1, nak: kind.nak ? 1 : null } : { active: Boolean(kind.live) });
    if (path.endsWith("/live.m3u8") && kind.stale !== undefined) {
      lists += 1;
      // The second time the old list looks different, though its pieces are the same.
      if (isStale()) return new Response(`#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:${lists}\n#EXTINF:6.0,\nseg_1.ts\n${kind.staleEnded ? "#EXT-X-ENDLIST\n" : ""}`);
    }
    if (path.endsWith("/live.m3u8") && kind.stale === undefined && !asked.some(([asking]) => asking.endsWith("/playback_start"))) return new Response("", { status: 404 });
    if (path.endsWith("/seg_1.ts") && isStale()) return new Response(segment("test-no-audio-segment"));
    if (path.endsWith("/live.m3u8")) return new Response("#EXTM3U\n#EXTINF:6.0,\nhttps://x/api/seg_1.ts?user_api_hash=secret-account-key\n");
    if (path.endsWith("/seg_1.ts")) return kind.broken ? new Response("", { status: 500 }) : new Response(segment("test-segment"));
    throw new Error(`Not expected: ${path}`);
  };
  return { asked, options: { fetchImpl, pollMs: 1, firstMs: kind.stale === undefined ? 60 : 600, quietMs: 60 } };
};

describe("one movie from the pieces of a stream", () => {
  const boxes = (bytes: Uint8Array) => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const find = (type: string) => [...Array(bytes.length - 4).keys()].find((at) => String.fromCharCode(...bytes.subarray(at, at + 4)) === type)! - 4;
    return { view, find };
  };

  it("starts with its header, and says how long it is", () => {
    const movie = movieBuilder();
    movie.add(segment("test-segment"));
    const [header, ...rest] = movie.parts();
    expect(rest.length).toBeGreaterThan(0);
    expect(String.fromCharCode(...header.subarray(4, 8))).toBe("ftyp");
    const { view, find } = boxes(header);
    const at = find("mvhd");
    const seconds = view.getUint32(at + 24) / view.getUint32(at + 20);
    expect(seconds).toBeGreaterThan(1);
    expect(seconds).toBeLessThan(20);
  });

  it("keeps the picture when the camera announces sound but sends none", () => {
    const movie = movieBuilder();
    movie.add(segment("test-no-audio-segment"));
    expect(movie.parts().length).toBeGreaterThan(1);
  });

  it("is empty without a picture", () => {
    expect(movieBuilder().parts()).toEqual([]);
    const movie = movieBuilder();
    movie.add(new Uint8Array(1880));
    expect(movie.parts()).toEqual([]);
  });

  it("is stored with its exact size", async () => {
    const movie = movieBuilder();
    movie.add(segment("test-segment"));
    const file = movieResponse(movie.parts());
    expect(String((await file.clone().arrayBuffer()).byteLength)).toBe(file.headers.get("content-length"));
    expect(file.headers.get("content-type")).toBe("video/mp4");
  });

  it("reads a playlist without its addresses", () => {
    expect(readPlaylist("#EXTM3U\n#EXTINF:2.5,\nhttps://x/a/s1.ts?k=1\n#EXTINF:2,\ns2.ts\n#EXT-X-ENDLIST")).toEqual({ pieces: [{ name: "s1.ts", seconds: 2.5 }, { name: "s2.ts", seconds: 2 }], ended: true });
  });
});

describe("playing a recording", () => {
  const stops = (asked: Array<[string, any]>) => asked.filter(([path]) => path.endsWith("/playback_control")).map(([, body]) => body);

  it("takes the pieces and stops the camera", async () => {
    const { asked, options } = camera();
    expect(await recordPlayback(config, input, options)).toMatchObject({ seconds: 6, parts: expect.any(Array) });
    expect(asked[0]).toEqual(["/devices/42/video/playback_start", { channel: 1, start_time: input.startTime, end_time: input.endTime, media_type: 0, stream_type: 1, storage_type: 0 }]);
    expect(stops(asked)).toEqual([{ channel: 1, control: 2 }]);
  });

  it("never takes pieces of the last playback, even under the same name", async () => {
    const alone = (await recordPlayback(config, input, camera().options)) as any;
    for (const staleEnded of [false, true]) {
      const result = (await recordPlayback(config, input, camera({ stale: 4, staleEnded }).options)) as any;
      expect(result.seconds).toBe(6);
      expect(result.parts.map((part: Uint8Array) => part.length)).toEqual(alone.parts.map((part: Uint8Array) => part.length));
    }
    expect(await recordPlayback(config, input, camera({ stale: 1e9 }).options)).toHaveProperty("refused");
  });

  it("keeps only the wanted seconds of a file the camera plays from its start", async () => {
    // Four pieces of 8.9 seconds, one after the other.
    const later = (ticks: number) => {
      const bytes = segment("test-segment");
      const move = (at: number) => {
        const time = ((bytes[at] >> 1) & 7) * 2 ** 30 + (bytes[at + 1] << 22) + ((bytes[at + 2] >> 1) << 15) + (bytes[at + 3] << 7) + (bytes[at + 4] >> 1) + ticks;
        bytes.set([(bytes[at] & 0xf1) | ((Math.floor(time / 2 ** 30) & 7) << 1), (time >> 22) & 255, (((time >> 15) & 127) << 1) | 1, (time >> 7) & 255, ((time & 127) << 1) | 1], at);
      };
      for (let at = 0; at + 188 <= bytes.length; at += 188) {
        const pes = at + 4 + (bytes[at + 3] & 0x20 ? bytes[at + 4] + 1 : 0);
        if (!(bytes[at + 1] & 0x40) || bytes[pes] || bytes[pes + 1] || bytes[pes + 2] !== 1) continue;
        if (bytes[pes + 7] & 0x80) move(pes + 9);
        if (bytes[pes + 7] & 0x40) move(pes + 14);
      }
      return bytes;
    };
    const pieces = [0, 1, 2, 3].map((index) => later(index * 804_000));
    const base = camera();
    let asked = 0;
    const fetched: string[] = [];
    const fetchImpl = async (address: string, init: RequestInit) => {
      const file = new URL(address).pathname.split("/").pop()!;
      if (file === "live.m3u8") {
        if (!base.asked.length) return new Response("", { status: 404 });
        asked = Math.min(4, asked + 1);
        return new Response(`#EXTM3U\n${pieces.slice(0, asked).map((_piece, index) => `#EXTINF:8.9,\n${index}.ts`).join("\n")}\n`);
      }
      if (/^\d\.ts$/.test(file)) return fetched.push(file), new Response(pieces[Number(file[0])].slice());
      return base.options.fetchImpl(address, init);
    };
    const result = (await recordPlayback(config, { ...input, skipSeconds: 21, seconds: 6 }, { ...base.options, fetchImpl })) as any;
    // The third piece runs from 19.3 to 28.2 seconds: the only one with the wanted 21 to 27.
    expect(result.from).toBeCloseTo(pieceTimes(pieces[2])!.from, 1);
    expect(result.seconds).toBeCloseTo(8.9);
    expect(fetched).toEqual(["0.ts", "1.ts", "2.ts"]);
    expect(stops(base.asked)).toHaveLength(1);
  });

  it("leaves a camera alone that somebody is watching live", async () => {
    const { asked, options } = camera({ live: true });
    expect(await recordPlayback(config, input, options)).toEqual({ busy: true });
    expect(asked).toEqual([]);
  });

  it("stops the camera however it ends", async () => {
    for (const kind of [{ refuse: true }, { nak: true }, { silent: true }]) {
      const { asked, options } = camera(kind);
      expect(await recordPlayback(config, input, options)).toHaveProperty("refused");
      expect(stops(asked)).toHaveLength(1);
    }
    const { asked, options } = camera({ broken: true });
    expect(await recordPlayback(config, input, options)).toHaveProperty("refused");
    expect(stops(asked)).toHaveLength(1);
  });
});

describe("a clip in the gallery", () => {
  let sqlite: InstanceType<typeof Database>;
  const statement = (sql: string, params: unknown[] = []): any => ({
    bind: (...values: unknown[]) => statement(sql, values),
    run: async () => void sqlite.prepare(sql).run(...params),
    all: async () => ({ results: sqlite.prepare(sql).all(...params) })
  });
  const store = () => clipStore({ prepare: (sql: string) => statement(sql) }, "a:b:c");
  const [clip] = requestedClips({ tenantId: "a:b:c", asset: { id: "truck-1", platformDeviceId: "42" }, channels: [1], fromMs: Date.parse("2026-12-09T10:00:00Z"), toMs: Date.parse("2026-12-09T10:00:06Z"), group: "g1", origin: "request", names: ["Requested video"], now: NOW });
  const run = (made: ReturnType<typeof camera>, extra: Partial<ClipWork> = {}) =>
    workOnClips({
      config, now: NOW, pollMs: 1, waitMs: 20, owns: () => true, options: made.options, playback: made.options,
      save: async (_clip, file) => ({ storageKey: "k", size: (await file.arrayBuffer()).byteLength, contentType: "video/mp4" }),
      ...extra
    }, store());
  const started = (made: ReturnType<typeof camera>) => made.asked.filter(([path]) => path.endsWith("/playback_start"));

  beforeEach(async () => {
    sqlite = new Database(":memory:");
    resetStreamaxHistoryCaches();
    await store().put(clip);
  });

  it("is played, stored and shown, without asking for the whole file", async () => {
    const made = camera();
    expect((await run(made)).map((row) => row.status)).toEqual(["saved"]);
    expect(made.asked.some(([path]) => path.endsWith("file_download_start"))).toBe(false);
    // The recording that starts last before the wanted seconds, from its start, and a little past them.
    expect(started(made)[0][1]).toMatchObject({ start_time: "2026-12-09 13:00:00", end_time: "2026-12-09 13:00:08", stream_type: 1 });
    const saved = (await store().get(clip.id))!;
    expect(saved).toMatchObject({ status: "saved", storageKey: "k", contentType: "video/mp4" });
    expect(saved.playingUntilMs).toBeUndefined();
  });

  it("is filmed by the camera that has the wanted view on this vehicle", async () => {
    const two = { channels: [1, 2], roles: {} };
    expect([1, 2, 3].map((wanted) => channelOfView(wanted, two))).toEqual([1, 2, 2]);
    expect(channelOfView(3, { channels: [1, 2, 4], roles: { 1: "front", 2: "driver", 4: "cabin" } })).toBe(2);
    expect(channelOfView(3, { channels: [1, 2, 3], roles: {} })).toBe(3);
    expect([channelOfView(3, undefined), channelOfView(3, { channels: [], roles: {} })]).toEqual([3, 3]);

    const made = camera();
    await store().put({ ...clip, channel: 5 });
    await run(made, { views: new Map([["42", two]]) });
    expect(made.asked).toEqual([]);
    expect(await store().get(clip.id)).toMatchObject({ status: "failed", error: "This vehicle has no such camera view." });
  });

  it("goes on with the next moment when the camera has no recording of one", async () => {
    await store().put({ ...clip, id: "event:20", origin: "event", atMs: NOW - 60_000 });
    await store().put({ ...clip, id: "event:21", origin: "event", atMs: clip.fromMs! + 3_000 });
    await store().put({ ...clip, status: "failed" });
    await run(camera());
    expect((await store().get("event:20"))!).toMatchObject({ status: "waiting", emptyAnswers: 1 });
    expect((await store().get("event:21"))!.status).toBe("saved");
  });

  it("waits while another run has the same camera playing", async () => {
    await store().put({ ...clip, id: "request:g2:2", playingUntilMs: NOW + 60_000, nextTryMs: NOW + 60_000 });
    const made = camera();
    await run(made);
    expect(made.asked).toEqual([]);
  });

  it("replaces the platform's compressed copy of an event, which stays visible until then", async () => {
    const event = { ...clip, id: "event:9", origin: "event" as const, status: "ready" as const, atMs: NOW - 2 * 3_600_000 + 3_000, path: "/events/9/attachment", fromMs: undefined, toMs: undefined };
    await store().put({ ...clip, status: "failed" });
    await store().put(event);
    await run(camera({ refuse: true }));
    expect(await store().get("event:9")).toMatchObject({ status: "ready", failures: 1, path: "/events/9/attachment" });
    const made = camera();
    await run(made, { now: NOW + 3_600_000 });
    const saved = (await store().get("event:9"))!;
    expect(saved).toMatchObject({ status: "saved", sound: true });
    // The sample video starts at 1.5 seconds on its own clock.
    expect(saved.filmedFromMs! - Date.parse("2026-12-09T10:00:00Z")).toBeGreaterThan(0);
    expect(saved.filmedFromMs! - Date.parse("2026-12-09T10:00:00Z")).toBeLessThan(2_000);
    expect(stampWindow(saved).fromMs).toBe(saved.filmedFromMs);
  });

  it("knows the time and speed to stamp on the picture", () => {
    expect(stampWindow({ ...clip, origin: "event", atMs: NOW })).toEqual({ fromMs: NOW - 3_000, toMs: NOW + 3_000 });
    expect(stampWindow(clip)).toEqual({ fromMs: clip.atMs, toMs: clip.atMs + 6_000 });
    const point = (seconds: number, kph: number) => ({ fixTime: new Date(NOW + seconds * 1000).toISOString(), speed: kph / 1.852 });
    expect(clipSpeeds([point(4, 60), point(-10, 52), point(500, 10)], NOW, NOW + 6_000)).toEqual([{ at: -10, kph: 52 }, { at: 4, kph: 60 }]);
  });

  it("is not stored when it is the video of another event", async () => {
    await run(camera());
    const other = { ...clip, id: "request:g3:1", fromMs: clip.fromMs! + 60_000, toMs: clip.toMs! + 60_000 };
    await store().put(other);
    await run(camera());
    expect(await store().get(other.id)).toMatchObject({ status: "waiting", failures: 1 });
  });

  it("knows when a recording was filmed from its name", () => {
    const setup = { offsetMinutes: 180 } as any;
    const iso = (name: string) => new Date(filmedAt(name, setup)).toISOString();
    expect(iso("X/CH1_20261211134821_20261211135027_tx.mp4")).toBe("2026-12-11T13:48:21.000Z");
    expect(iso("X/CH1_20261211134821_20261211135027_tx_clip_164921_6s.mp4")).toBe("2026-12-11T13:49:21.000Z");
    expect(iso("CH1_20261211205950_20261211210150_tx_clip_000010_6s.mp4")).toBe("2026-12-11T21:00:10.000Z");
    expect(filmedAt("ch1_20261005170711.mp4", setup)).toBeNaN();
  });

  it("gives up after a few tries when the video cannot be stored", async () => {
    const save = async () => { throw new Error("storage is full"); };
    for (let round = 0; round < 8; round += 1) await run(camera(), { save, now: NOW + round * 3_600_000 });
    expect(await store().get(clip.id)).toMatchObject({ status: "failed", failures: 6 });
  });

  it("is tried later when somebody is watching live, without counting as a failure", async () => {
    await run(camera({ live: true }));
    const waiting = (await store().get(clip.id))!;
    expect(waiting).toMatchObject({ status: "waiting", nextTryMs: NOW + 300_000 });
    expect(waiting.failures).toBeUndefined();
  });
});
