import Database from "better-sqlite3";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../../worker";
import { CAMERA_EVENTS } from "./alerts";
import { clipStore, collectCameraFiles, collectEventClips, loadGalleryEventIds, readClipTicket, readVideoAccess, requestedClips, signClipTicket, takeTripStartSnaps, TRIP_SNAP_NAME, workOnClips, type Clip, type ClipWork, type TripState } from "./clips";
import { deviceVideoOnly, galleryClips } from "./clipViews";
import { trackeraxMediaPath } from "./client";
import type { LinkedTenantAsset } from "./eventAlerts";
import { resetStreamaxHistoryCaches, type StreamaxEvent } from "./history";
import { desiredStreamaxSettings, readSettingsState, viewChannels, type SettingsSource } from "./settings";
import { API_KEY, runWorker } from "./workerTestSupport";

const config = { baseUrl: "https://platform.test/api", apiHash: "secret-account-key" };
const NOW = Date.parse("2026-12-09T12:00:00Z");
const minutes = (count: number) => count * 60_000;

let sqlite: InstanceType<typeof Database>;
const db = () => {
  const statement = (sql: string, params: unknown[] = []): any => ({
    bind: (...values: unknown[]) => statement(sql, values),
    run: async () => void sqlite.prepare(sql).run(...params),
    all: async () => ({ results: sqlite.prepare(sql).all(...params) })
  });
  return { prepare: (sql: string) => statement(sql) };
};
const store = (tenantId = "a:b:c") => clipStore(db(), tenantId);
const everything = (tenantId = "a:b:c") => store(tenantId).between(0, NOW * 2);

const source = (library: object[] = [], monitoredEvents: string[] = []): SettingsSource => ({
  tenantId: "a:b:c", groups: [], locationBindings: [], traccarNotifications: [], traccarGeofences: [], kphPerUnit: 1,
  notificationBindings: [{ id: "n", name: "n", site: "Depot", selectedAssets: ["ABC 123"], monitoredEvents }], library: library as any
});
const asset = { id: "truck-1", site: "Depot", registration: "ABC 123", imei: "X1", platformDeviceId: "42", platformImei: "X1", devicePlatform: "streamax", channelCount: 3 };

const owner = (tenantId = "a:b:c", library: object[] = []): LinkedTenantAsset => {
  const settings = readSettingsState(null);
  settings.devices["42"] = { signature: "", specs: desiredStreamaxSettings(asset, source(library, Object.values(CAMERA_EVENTS))).specs, notApplied: [] };
  return { tenantId, env: {} as any, asset, settings };
};
const event = (id: number, type: string, agoMinutes: number, hasClip: boolean): StreamaxEvent => ({
  id, type, platformDeviceId: "42", alertName: `VIVI:42:${type}`, alertType: type, title: "", timeMs: NOW - minutes(agoMinutes), latitude: null, longitude: null,
  speedKph: null, course: null, address: "", geofenceId: 0, geofenceName: "", hasClip
});
const collect = (events: StreamaxEvent[], who = owner()) => collectEventClips(events, new Map([["42", who]]), (entry) => store(entry.tenantId), NOW);

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
type Answers = Record<string, (url: URL, body: any) => unknown>;
const work = (answers: Answers, asked: Array<[string, any]> = [], extra: Partial<ClipWork> = {}): ClipWork => ({
  config, now: NOW, pollMs: 1, waitMs: 20, owns: () => true,
  save: async (clip, file) => ({ storageKey: `camera-clips/${clip.id}`, size: (await file.arrayBuffer()).byteLength, contentType: file.headers.get("content-type")! }),
  options: {
    fetchImpl: async (address, init) => {
      const url = new URL(address);
      const path = url.pathname.replace("/api", "");
      const body = init.body ? JSON.parse(String(init.body)) : null;
      if (init.method === "POST") asked.push([path, body]);
      if (path === "/edit_setup_data") return json({ item: { utc_offset_minutes: 180, unit_of_distance: "km" } });
      const answer = answers[path]?.(url, body);
      return answer instanceof Response ? answer : answer === undefined ? new Response("{}", { status: 404 }) : json(answer);
    }
  },
  ...extra
});
const mp4 = (size = 10) => new Response(new Uint8Array(size), { headers: { "content-type": "video/mp4" } });

beforeEach(() => {
  sqlite = new Database(":memory:");
  resetStreamaxHistoryCaches();
});

describe("which events are filmed", () => {
  const specs = (library: object[] = [], monitored: string[] = []) => new Map(desiredStreamaxSettings(asset, source(library, monitored)).specs.map((spec) => [spec.key, spec]));

  it("films only the camera events attached to the vehicle, 3 seconds either side", () => {
    expect([...specs().keys()]).toEqual([]);
    const all = specs([], Object.values(CAMERA_EVENTS));
    for (const type of ["adas_ldw", "accident", "dms_phone", "adas_road_sign_overrun", "dms_seatbelt"]) {
      expect(all.get(type)).toMatchObject({ video: { before: 3, after: 3 } });
    }
    expect([...specs([], ["VIVI Seatbelt"]).keys()]).toEqual(["dms_seatbelt"]);
  });

  it("follows the library: off for a switched-off camera alarm, with the view chosen, and always 3 seconds either side", () => {
    const row = (enabled: boolean, extra = {}) => ({ description: "VIVI Smoking", availability: "Available", notificationVideo: { enabled, beforeSeconds: 5, afterSeconds: 20, ...extra } });
    expect(specs([row(false)], ["VIVI Smoking"]).get("dms_smoking")?.video).toBeUndefined();
    expect(specs([row(true)]).has("dms_smoking")).toBe(false);
    expect(specs([row(true)], ["VIVI Smoking"]).get("dms_smoking")!.video).toEqual({ before: 3, after: 3 });
    expect(specs([row(true, { views: ["Driver"] })], ["VIVI Smoking"]).get("dms_smoking")!).toMatchObject({ video: { before: 3, after: 3, channel: 3 } });
    expect(specs([row(true, { views: ["Driver", "Road"] })], ["VIVI Smoking"]).get("dms_smoking")!.video!.channel).toBe(3);
    expect(specs([row(true, { views: ["Road"] })], ["VIVI Smoking"]).get("dms_smoking")!.video!.channel).toBe(3);
    const ignition = { description: "Ignition On", availability: "Available", notificationVideo: { enabled: true, beforeSeconds: 3, afterSeconds: 3, views: ["Road"] } };
    // Worked out by a server: the camera uploads nothing for it.
    expect(specs([ignition], ["Ignition On"]).get("ignition")!.video).toBeUndefined();
    expect(specs([{ ...ignition, notificationVideo: { enabled: false } }], ["Ignition On"]).get("ignition")!.video).toBeUndefined();
  });

  it("opens the camera behind each view", () => {
    expect(viewChannels(["Driver", "Road", "In Cab"], 3)).toEqual([1, 2, 3]);
    expect(viewChannels(["In Cab", "Driver"], 2)).toEqual([2]);
    expect(viewChannels(["Nothing"], 3)).toEqual([]);
  });
});

describe("clips of events", () => {
  it("lists them once, and fetches those that never arrived", async () => {
    const events = [event(1, "adas_ldw", 5, true), event(2, "dms_phone", 600, false), event(3, "accident", 5, false), event(4, "adas_ldw", 60 * 24 * 9, false), event(5, "ignition", 600, false)];
    expect(await collect(events)).toEqual({ found: 1, recovering: 1 });
    expect(await collect(events)).toEqual({ found: 0, recovering: 0 });
    const clips = new Map((await everything()).map((clip) => [clip.id, clip]));
    expect(clips.get("event:1")).toMatchObject({ status: "ready", names: ["VIVI Lane Departure Warning"], path: "/events/1/attachment", assetId: "truck-1" });
    expect(clips.get("event:2")).toMatchObject({ status: "waiting", channel: 3, fromMs: NOW - minutes(600) - 3_000, toMs: NOW - minutes(600) + 3_000 });
    expect(await collect([event(2, "dms_phone", 600, true)])).toEqual({ found: 1, recovering: 0 });
  });

  it("never shows a camera's past with one customer to the next", async () => {
    await collect([event(1, "adas_ldw", 50, true)], owner("x:y:z"));
    await collect([event(1, "adas_ldw", 50, true), event(2, "adas_ldw", 60, true), event(3, "adas_ldw", 5, true)]);
    expect((await everything()).map((clip) => clip.id)).toEqual(["event:3"]);
    expect((await everything("x:y:z")).map((clip) => clip.id)).toEqual(["event:1"]);
  });

  it("asks the platform to repeat the upload before using the camera's card", async () => {
    await collect([event(2, "dms_phone", 600, false)]);
    const asked: Array<[string, any]> = [];
    await workOnClips(work({ "/events/video_retry": () => ({ status: 1, ok: 1 }) }, asked), store());
    expect(asked).toEqual([["/events/video_retry", { id: 2 }]]);
    expect(await everything()).toMatchObject([{ status: "waiting", retried: true, nextTryMs: NOW + minutes(60) }]);
  });
});

describe("many events in a day", () => {
  it("fetches every one of them, newest first, with the seconds an older queue entry had cut to three either side", async () => {
    const events = Array.from({ length: 30 }, (_, index) => event(index + 1, "adas_ldw", 600 + index, false));
    expect((await collect(events)).recovering).toBe(30);
    const [queued] = await everything();
    await store().put({ ...queued, fromMs: queued.atMs - 10_000, toMs: queued.atMs + 10_000 });
    const asked: Array<[string, any]> = [];
    for (let run = 0; run < 6; run += 1) await workOnClips(work({ "/events/video_retry": () => ({ status: 1, ok: 1 }) }, asked, { now: NOW + minutes(2 * run) }), store());
    expect(asked.map(([, body]) => body.id)).toEqual(events.map((row) => row.id));
    expect((await everything()).every((clip) => clip.toMs! - clip.fromMs! === 6_000)).toBe(true);
  });
});

describe("files the camera uploaded by itself", () => {
  const file = (name: string, created_at: string, extra = {}) => ({ name, file: `X1/${name}`, type: "video", playable: true, created_at, url: `/api/devices/42/media/file/${name.replace(/\W/g, "")}`, ...extra });

  it("lists only those of an event the camera raised, and not a second time", async () => {
    await collect([event(1, "adas_ldw", 5, true)]);
    const answers: Answers = { "/devices/42/media": () => ({ data: [file("ch1_a.mp4", "2026-12-09 14:54:50"), file("ch2_b.mp4", "2026-12-09 10:00:00"), file("x.pdf", "2026-12-09 10:00:00", { type: "document" })], pagination: { last_page: 1 } }) };
    expect(await collectCameraFiles(config, owner(), store(), NOW, work(answers).options)).toBe(0);
    const own = (await everything()).filter((clip) => clip.origin === "camera");
    expect(own.map((clip) => [clip.status, clip.channel, new Date(clip.atMs).toISOString()])).toEqual([["duplicate", 1, "2026-12-09T11:54:50.000Z"]]);
  });
});

describe("only videos the camera triggers itself", () => {
  const base = { tenantId: "a:b:c", assetId: "truck-1", platformDeviceId: "42", status: "saved", updatedMs: NOW, createdMs: NOW, kind: "video" } as const;
  const clip = (id: string, origin: Clip["origin"], name: string, channel: number | undefined, seconds = 0): Clip => ({ ...base, id, origin, names: [name], channel, atMs: NOW + seconds * 1000 });

  it("shows driver events from the cabin, road events from the road, and nothing a server made", () => {
    const shown = galleryClips([
      clip("phone-dms", "event", "VIVI Phone Distraction", 3), clip("phone-cabin", "event", "VIVI Phone Distraction", 2), clip("phone-road", "event", "VIVI Phone Distraction", 1),
      clip("lane-road", "event", "VIVI Lane Departure Warning", 1), clip("lane-dms", "event", "VIVI Lane Departure Warning", 3),
      clip("ignition", "event", "Ignition On", 1), clip("rule", "rule", "VIVI Phone Distraction", 3), clip("asked", "request", "Requested video", 1),
      clip("file-at-event", "camera", "VIVI Phone Distraction", 3, -3), clip("file-minutes-before", "camera", "VIVI Phone Distraction", 3, -90),
      clip("file-unknown-view", "camera", "VIVI Phone Distraction", undefined), clip("recording", "camera", "Camera recording", 3)
    ]);
    expect(shown.map((row) => row.id)).toEqual(["phone-dms", "phone-cabin", "lane-road", "asked", "file-at-event"]);
  });

  it("goes by the wiring of the vehicle where it is known", () => {
    expect(galleryClips([{ ...clip("a", "event", "VIVI Smoking", 1), view: "cabin" }, { ...clip("b", "event", "VIVI Smoking", 2), view: "road" }]).map((row) => row.id)).toEqual(["a"]);
  });

  it("takes video off alerts compiled before, and turns the camera to the right side", () => {
    const spec = (type: string, channel?: number) => ({ key: type, type, fields: {}, names: [type], video: { before: 3, after: 3, ...(channel === undefined ? {} : { channel }) } });
    const [ignition, phone, all, cabin, lane] = deviceVideoOnly([spec("ignition", 1), spec("dms_phone", 1), spec("dms_smoking", 0), spec("dms_seatbelt", 2), spec("adas_ldw", 3)], 3);
    expect(ignition).toEqual({ key: "ignition", type: "ignition", fields: {}, names: ["ignition"] });
    expect([phone, all, cabin, lane].map((row) => row.video!.channel)).toEqual([3, 3, 2, 1]);
    expect(deviceVideoOnly([spec("dms_phone")], 3)[0].video!.channel).toBeUndefined();
  });

  it("asks no camera for a video a rule queued before", async () => {
    await store().put({ ...clip("rule:x:1", "rule", "Speeding", 1), status: "waiting", fromMs: NOW - 3000, toMs: NOW + 3000 });
    const asked: Array<[string, any]> = [];
    await workOnClips(work({}, asked), store());
    expect(asked).toEqual([]);
    expect((await everything())[0].status).toBe("failed");
  });

  it("fetches the driver camera when the platform was sent the road for a driver event", async () => {
    const who = owner();
    who.settings.devices["42"].specs = who.settings.devices["42"].specs.map((spec) => (spec.type === "dms_phone" ? { ...spec, video: { before: 3, after: 3, channel: 1 } } : spec));
    await collect([event(1, "dms_phone", 600, true)], who);
    expect((await everything())[0]).toMatchObject({ status: "waiting", channel: 3 });
  });
});

describe("what the account may do with video", () => {
  const all = { view: true, edit: true };
  const read = (body: object) => readVideoAccess(config, work({ "/get_user_data": () => body }).options);

  it("names each right that is missing, and knows nothing when the account cannot be read", async () => {
    expect(await read({ permissions: { video: all, camera: all, events: all, cameras_module: all }, cameras_module: true, days_left: null })).toEqual({ mayDownload: true, problems: [] });
    expect(await read({ permissions: { video: { view: true, edit: false }, camera: all, events: all }, cameras_module: false, days_left: 0 })).toEqual({
      mayDownload: false,
      problems: ["no right video.edit", "no right cameras_module.view", "the cameras module is off", "the account has expired"]
    });
    expect(await read({ permissions: {} })).toBeNull();
    expect(await readVideoAccess(config, work({}).options)).toBeNull();
  });

  it("does not ask cameras for videos the platform would refuse, and keeps them for later", async () => {
    await collect([event(1, "adas_ldw", 600, false)]);
    const asked: Array<[string, any]> = [];
    await workOnClips(work({}, asked, { mayDownload: false }), store());
    expect(asked).toEqual([]);
    expect((await everything())[0]).toMatchObject({ status: "waiting" });
  });
});

describe("the platform's camera gallery", () => {
  it("names every event it holds a video or photo for, over its pages, and nothing when it cannot be read", async () => {
    const pages: Record<string, object> = {
      "1": { items: [{ id: 11, has_video: true }, { id: 12, has_video: false, photos: 2 }, { id: 13, has_video: false, photos: 0 }], last_page: 2 },
      "2": { items: [{ id: 14, has_video: 1 }], last_page: 2 }
    };
    const answers: Answers = { "/cameras/events": (url) => pages[url.searchParams.get("page")!] };
    expect([...(await loadGalleryEventIds(config, work(answers).options))].sort()).toEqual(["11", "12", "14"]);
    const off: Answers = { "/cameras/events": () => { throw new Error("module disabled"); } };
    expect((await loadGalleryEventIds(config, work(off).options)).size).toBe(0);
  });

  it("turns a waiting event clip into one fetched from the platform", async () => {
    await collect([event(1, "adas_ldw", 600, false)]);
    expect((await everything())[0]).toMatchObject({ id: "event:1", status: "waiting" });
    await collect([{ ...event(1, "adas_ldw", 600, false), hasClip: true }]);
    expect((await everything())[0]).toMatchObject({ id: "event:1", status: "ready", path: "/events/1/attachment" });
  });
});

describe("trip start driver snap", () => {
  it("asks the driver camera for a photo when a vehicle moves off after a stop, and shows it under its own name", async () => {
    const trips: TripState = {};
    const calls: Array<[string, number]> = [];
    const take = async (deviceId: string, channel: number) => (calls.push([deviceId, channel]), { ok: true });
    const at = (offset: number, speed: number): LinkedTenantAsset => ({ ...owner(), asset: { ...asset, speed, lastPosition: new Date(NOW + minutes(offset)).toISOString() } });
    const run = (offset: number, speed: number) => takeTripStartSnaps(config, [at(offset, speed)], () => store(), trips, NOW + minutes(offset), take);
    expect(await run(0, 0)).toEqual([]);
    expect(await run(6, 0)).toEqual([]);
    expect(await run(8, 40)).toEqual(["42"]);
    expect(await run(10, 45)).toEqual([]);
    // A short stop at a junction is not a new trip.
    expect([await run(12, 0), await run(14, 30)]).toEqual([[], []]);
    expect(calls).toEqual([["42", 3]]);

    const photo = (name: string, created_at: string) => ({ name, file: `X1/${name}`, type: "image", created_at, url: `/api/devices/42/media/file/${name.replace(/\W/g, "")}` });
    const answers: Answers = { "/devices/42/media": () => ({ data: [photo("ch3_a.jpg", "2026-12-09 15:09:00"), photo("ch3_b.jpg", "2026-12-09 16:00:00")], pagination: { last_page: 1 } }) };
    expect(await collectCameraFiles(config, owner(), store(), NOW + minutes(70), work(answers).options)).toBe(1);
    const shown = (await everything()).filter((clip) => clip.origin === "camera").sort((a, b) => a.atMs - b.atMs);
    expect(shown.map((clip) => [clip.status, clip.names[0]])).toEqual([["ready", TRIP_SNAP_NAME]]);
  });

  it("asks nothing of a camera that refuses, and says why", async () => {
    const trips: TripState = { "42": { moving: false, sinceMs: NOW - minutes(30) } };
    const moving = { ...owner(), asset: { ...asset, speed: 40, lastPosition: new Date(NOW).toISOString() } };
    expect(await takeTripStartSnaps(config, [moving], () => store(), trips, NOW, async () => ({ ok: false, error: "device offline" }))).toEqual([]);
    expect((await everything()).length).toBe(0);
  });
});

describe("a video somebody asked for", () => {
  const request = (extra = {}) => requestedClips({ tenantId: "a:b:c", asset, channels: [1], fromMs: Date.parse("2026-12-09T10:00:00Z"), toMs: Date.parse("2026-12-09T10:02:00Z"), group: "g1", origin: "request", names: ["Requested video"], now: NOW, ...extra });
  const recording = (extra = {}) => ({ channel: 1, start: "261209125500", end: "261209130500", utc_start: "261209095500", utc_end: "261209100500", streamType: 1, mediaType: 0, storageType: 1, fileSize: 900, ...extra });
  const camera = (items: object[], downloads: () => object[] = () => []): Answers => {
    let seen = 0;
    return {
      "/devices/42/video/recording_list_start": () => ({ ok: true }),
      "/devices/42/video/recording_list": () => ({ fresh: true, received_at: `2026-12-09 15:00:0${Math.min(1, seen++)}`, items }),
      "/devices/42/video/file_download_start": () => ({ ok: true }),
      "/devices/42/video/downloads": () => ({ items: downloads() }),
      "/device_media/camera/file/7/abc": () => mp4()
    };
  };

  it("is cut from the camera's recording as chosen, fetched and saved", async () => {
    for (const clip of request()) await store().put(clip);
    const asked: Array<[string, any]> = [];
    await workOnClips(work(camera([recording({ streamType: 2 }), recording(), recording({ channel: 2 })]), asked), store());
    expect(asked[0][1]).toMatchObject({ channel: 1, start_time: "2026-12-09 12:59:00", end_time: "2026-12-09 13:03:00" });
    expect(asked[1]).toEqual(["/devices/42/video/file_download_start", {
      channel: 1, start_time: "2026-12-09 12:55:00", end_time: "2026-12-09 13:05:00", media_type: 0, stream_type: 1, storage_type: 1,
      utc_start: "261209095500", utc_end: "261209100500", file_size: 900, clip_start: "2026-12-09 13:00:00", clip_end: "2026-12-09 13:02:00"
    }]);
    expect(asked).toHaveLength(2);

    const done = { channel: 1, utc_start: "261209095500", status: "done", url: "https://platform.test/api/device_media/camera/file/7/abc?inline=1&user_api_hash=secret-account-key" };
    const ended = await workOnClips(work(camera([], () => [done]), [], { now: NOW + minutes(5) }), store());
    expect(ended.map((clip) => clip.group)).toContain("g1");
    const [clip] = await everything();
    expect(clip).toMatchObject({ status: "saved", size: 10, contentType: "video/mp4", path: "/device_media/camera/file/7/abc" });
    expect(JSON.stringify(clip)).not.toContain("secret-account-key");
  });

  it("reads the list of a camera that answers after the wait on the next run, without asking again", async () => {
    for (const clip of request()) await store().put(clip);
    const silent: Answers = {
      "/devices/42/video/recording_list_start": () => ({ ok: true, seq: 7 }),
      "/devices/42/video/recording_list": () => ({ fresh: true, seq: 6, received_at: "2026-12-09 14:00:00", items: [] })
    };
    const first: Array<[string, any]> = [];
    await workOnClips(work(silent, first), store());
    expect(first.map(([path]) => path)).toEqual(["/devices/42/video/recording_list_start"]);
    expect((await everything())[0]).toMatchObject({ status: "waiting", listAsked: { atMs: NOW, seq: 7 } });

    const late: Answers = {
      "/devices/42/video/recording_list": () => ({ fresh: true, seq: 7, received_at: "2026-12-09 15:01:00", items: [recording()] }),
      "/devices/42/video/file_download_start": () => ({ ok: true })
    };
    const second: Array<[string, any]> = [];
    await workOnClips(work(late, second, { now: NOW + minutes(3) }), store());
    expect(second.map(([path]) => path)).toEqual(["/devices/42/video/file_download_start"]);
    const [clip] = await everything();
    expect(clip.status).toBe("requested");
    expect(clip.listAsked).toBeUndefined();
  });

  it("takes the small recording when that was chosen", async () => {
    for (const clip of request({ smallFile: true })) await store().put(clip);
    const asked: Array<[string, any]> = [];
    await workOnClips(work(camera([recording(), recording({ streamType: 2 })]), asked), store());
    expect(asked.filter(([path]) => path.endsWith("file_download_start")).map(([, body]) => body.stream_type)).toEqual([2]);
  });

  it("waits for a camera that is offline, and says so when there is no recording", async () => {
    for (const clip of request()) await store().put(clip);
    await workOnClips(work({ ...camera([]), "/devices/42/video/recording_list_start": () => ({ ok: false, error: "offline" }) }), store());
    expect(await everything()).toMatchObject([{ status: "waiting", nextTryMs: NOW + minutes(10) }]);
    for (let round = 1; round <= 4; round += 1) await workOnClips(work(camera([]), [], { now: NOW + round * minutes(30) }), store());
    expect(await everything()).toMatchObject([{ status: "failed", error: "The camera has no recording of this time." }]);
  });

  it("never asks a camera that now belongs to somebody else", async () => {
    for (const clip of request()) await store().put(clip);
    const asked: Array<[string, any]> = [];
    await workOnClips(work(camera([recording()]), asked, { owns: () => false }), store());
    expect(asked).toEqual([]);
    expect(await everything()).toMatchObject([{ status: "failed" }]);
  });
});

describe("addresses", () => {
  it("takes only camera files from the platform", () => {
    expect(trackeraxMediaPath("https://x/api/events/5/attachment?user_api_hash=k")).toBe("/events/5/attachment");
    for (const bad of ["/api/destroy_device", "/api/events/5/attachment/../../x", "/api/devices/4/media", "", null]) expect(trackeraxMediaPath(bad)).toBe("");
  });

  it("opens one clip of one customer until it expires", async () => {
    const key = await crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
    const ticket = await signClipTicket(key, "a:b:c", "event:1", NOW + 1000);
    expect(await readClipTicket(key, ticket, NOW)).toEqual({ tenantId: "a:b:c", clipId: "event:1" });
    expect(await readClipTicket(key, ticket, NOW + 2000)).toBeNull();
    expect(await readClipTicket(key, `x${ticket}`, NOW)).toBeNull();
  });
});

describe("through the Worker", () => {
  const env = { TRACKERAX_ENABLED: "true", TRACKERAX_API_HASH: "secret-account-key" };
  const sqlRows = (sql: string, params: unknown[]) => {
    if (!/camera_clips/.test(sql)) return undefined;
    const statement = sqlite.prepare(sql);
    return statement.reader ? statement.all(...params) : (statement.run(...params), []);
  };
  const run = (path: string, body?: unknown, tenant = "a:b:c", upstream?: any) =>
    runWorker(worker, { path, body, host: "us.vivitelematics.ca", headers: { "x-api-key": API_KEY, "x-tenant-id": tenant }, env, assets: [asset], sqlRows, upstream });
  const period = `from=${new Date(NOW - minutes(600)).toISOString()}&to=${new Date(NOW).toISOString()}`;

  it("lists and plays a clip without showing where it comes from", async () => {
    await collect([event(1, "adas_ldw", 5, true)]);
    const listed = await run(`/api/camera-clips?${period}`);
    expect(listed.body.clips).toMatchObject([{ registration: "ABC 123", site: "Depot", names: ["VIVI Lane Departure Warning"], status: "ready" }]);
    expect(listed.raw).not.toMatch(/trackerax|secret-account-key|attachment/i);
    const address = new URL(listed.body.clips[0].url);
    const upstream = (url: URL) => (url.pathname === "/api/events/1/attachment" ? mp4() : undefined);
    expect((await run(address.pathname, undefined, "", upstream)).status).toBe(200);
    expect((await run(`${address.pathname}x`, undefined, "", upstream)).status).toBe(404);
    expect((await run(`/api/camera-clips?${period}`, undefined, "x:y:z")).body.clips ?? []).toEqual([]);
  });

  it("stores a request with the time, views and quality chosen, and refuses what makes no sense", async () => {
    const ask = (extra: object) => run("/api/camera-clips/request", { assetId: "truck-1", from: "2026-01-02T10:00:00Z", to: "2026-01-02T10:02:00Z", views: ["Road", "Driver"], quality: "small", ...extra });
    expect((await ask({})).body).toEqual({ ok: true, requested: 2, views: 2 });
    expect((await ask({})).body).toEqual({ ok: true, requested: 0, views: 2 });
    const clips: Clip[] = await everything();
    expect(clips.map((clip) => [clip.channel, clip.smallFile, clip.toMs! - clip.fromMs!, clip.status]).sort()).toEqual([[1, true, 120_000, "waiting"], [3, true, 120_000, "waiting"]]);
    for (const bad of [{ views: [] }, { to: "2026-01-02T09:00:00Z" }, { to: "2026-01-02T11:00:00Z" }, { assetId: "other" }, { from: "2999-01-01T00:00:00Z", to: "2999-01-01T00:01:00Z" }]) {
      expect((await ask(bad)).status).toBeGreaterThanOrEqual(400);
    }
  });
});
