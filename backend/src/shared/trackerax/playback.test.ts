import { readFileSync } from "node:fs";
import Database from "better-sqlite3";
import { beforeEach, describe, expect, it } from "vitest";
import { clipStore, filmedAt, requestedClips, workOnClips, type ClipWork } from "./clips";
import { channelOfView } from "./devices";
import { resetStreamaxHistoryCaches } from "./history";
import { movieBuilder, movieResponse, readPlaylist, recordPlayback } from "./playback";

const config = { baseUrl: "https://platform.test/api", apiHash: "secret-account-key" };
const NOW = Date.parse("2026-12-09T12:00:00Z");
const segment = (name: string) => new Uint8Array(readFileSync(`node_modules/mux.js/test/segments/${name}.ts`));
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
const input = { deviceId: "42", channel: 1, startTime: "2026-12-09 13:00:00", endTime: "2026-12-09 13:00:06", seconds: 6, mediaType: 0, streamType: 1, storageType: 0 };

type Camera = { live?: boolean; refuse?: boolean; nak?: boolean; silent?: boolean; broken?: boolean };
const camera = (kind: Camera = {}) => {
  const asked: Array<[string, any]> = [];
  const fetchImpl = async (address: string, init: RequestInit) => {
    const url = new URL(address);
    const path = url.pathname.replace("/api", "");
    const body = init.body ? JSON.parse(String(init.body)) : null;
    if (init.method === "POST") asked.push([path, body]);
    if (path === "/edit_setup_data") return json({ item: { utc_offset_minutes: 180, unit_of_distance: "km" } });
    if (path.endsWith("/recording_list_start")) return json({ ok: true, seq: 3 });
    if (path.endsWith("/recording_list")) return json({ fresh: true, seq: 3, received_at: "2026-12-09 15:00:00", items: [{ channel: 1, utc_start: "261209095500", utc_end: "261209100500", streamType: 1 }] });
    if (path.endsWith("/playback_start")) return json(kind.refuse ? { ok: false, error: "busy" } : { ok: true });
    if (path.endsWith("/playback_control")) return json({ ok: true });
    if (path.endsWith("/live_stream_status/1")) return json(url.searchParams.get("playback") ? { segments: kind.silent || kind.nak ? 0 : 1, nak: kind.nak ? 1 : null } : { active: Boolean(kind.live) });
    if (path.endsWith("/live.m3u8")) return new Response("#EXTM3U\n#EXTINF:6.0,\nhttps://x/api/seg_1.ts?user_api_hash=secret-account-key\n");
    if (path.endsWith("/seg_1.ts")) return kind.broken ? new Response("", { status: 500 }) : new Response(segment("test-segment"));
    throw new Error(`Not expected: ${path}`);
  };
  return { asked, options: { fetchImpl, pollMs: 1, firstMs: 30, quietMs: 30 } };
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
    expect(started(made)[0][1]).toMatchObject({ start_time: "2026-12-09 13:00:00", end_time: "2026-12-09 13:00:06", stream_type: 1 });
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

  it("waits while another run has the same camera playing", async () => {
    await store().put({ ...clip, id: "request:g2:2", playingUntilMs: NOW + 60_000, nextTryMs: NOW + 60_000 });
    const made = camera();
    await run(made);
    expect(made.asked).toEqual([]);
  });

  it("replaces the platform's compressed copy of an event, which stays visible until then", async () => {
    const event = { ...clip, id: "event:9", origin: "event" as const, status: "ready" as const, atMs: NOW - 2 * 3_600_000, path: "/events/9/attachment", fromMs: undefined, toMs: undefined };
    await store().put({ ...clip, status: "failed" });
    await store().put(event);
    await run(camera({ refuse: true }));
    expect(await store().get("event:9")).toMatchObject({ status: "ready", failures: 1, path: "/events/9/attachment" });
    const made = camera();
    await run(made, { now: NOW + 3_600_000 });
    expect(started(made)[0][1]).toMatchObject({ start_time: "2026-12-09 12:59:57", end_time: "2026-12-09 13:00:03" });
    expect(await store().get("event:9")).toMatchObject({ status: "saved", sound: true });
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
