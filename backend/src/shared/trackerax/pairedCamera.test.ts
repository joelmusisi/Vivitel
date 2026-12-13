import Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../../worker";
import { ServerAlertEngine } from "../../realtime/serverAlertEngine";
import { dispatchDeviceAlertEmailsForTraccarEvent } from "../deviceAlertDispatch";
import { buildScopedKvKey } from "../scopeIsolation";
import type { AlertVideoRequest } from "../userAlertDispatch";
import { planStreamaxCleanup } from "./cleanup";
import { clipStore, type Clip } from "./clips";
import { galleryClips, isKeptClip, isWantedClip } from "./clipViews";
import { isCameraSerial, pairedCamera, trackerClips, videoCameraOf, videoTelematicsOn } from "./pairedCamera";
import { API_KEY, TRACCAR_ORIGIN, runWorker, type OutgoingCall, type WorkerRunOptions } from "./workerTestSupport";

/** A tracker on Traccar with a Streamax camera beside it. */
const PLATFORM = "https://gps.trackerax.com";
const SERIAL = "0099001122";
const IMEI = "356307042441013";
const AT = Date.now() - 60_000;
const linked = { videoDeviceId: "42", videoDeviceSerial: SERIAL };
const truck = (extra = {}) => ({ id: "truck-1", registration: "ABC 123", imei: IMEI, site: "Depot", configGroup: "g", cameraSerial: SERIAL, driver: "Jane", channelCount: 3, ...extra });
const harsh = { description: "Harsh braking", availability: "Available", notificationVideo: { enabled: true, views: ["Road", "In Cab"] } };
/** Raised by Traccar itself; harsh braking is a rule of Vivi. */
const ignition = { ...harsh, description: "Ignition On" };
const binding = (on: boolean, cameraModel = "Streamax AD Plus") => ({ id: "b", name: "b", site: "Depot", deviceType: "FMB130", lines: [{ id: "video", connected: on, cameraModel }] });

describe("the Video Telematics switch and serial number", () => {
  it("reads the switch, not the old SP line, and wants at least 10 digits", () => {
    expect([videoTelematicsOn(binding(true)), videoTelematicsOn(binding(false)), videoTelematicsOn({ lines: [{ id: "sp", connected: true }] }), videoTelematicsOn(null)]).toEqual([true, false, false, false]);
    expect(["123456789", "1234567890", "00F10118FE", "12345 67890", ""].map((serial) => isCameraSerial(serial, "streamax"))).toEqual([false, true, true, false, false]);
    expect(["1234567890", "00F10118FE"].map((serial) => isCameraSerial(serial, "808"))).toEqual([true, false]);
  });

  it("finds the platform by the camera model of the switched-on line", () => {
    expect(videoCameraOf(binding(true))?.platform).toBe("streamax");
    expect(videoCameraOf(binding(true, "VIVI Vision A1+"))).toEqual({ model: "VIVI Vision A1+", platform: "808" });
    expect([videoCameraOf(binding(true, "")), videoCameraOf(binding(true, "FMB130")), videoCameraOf(binding(false))]).toEqual([null, null, null]);
  });

  it("ends the link when the serial number changed or the asset became a Streamax device", () => {
    expect(pairedCamera(truck(linked))?.platformDeviceId).toBe("42");
    expect(pairedCamera(truck({ ...linked, cameraSerial: "0099001133" }))).toBeNull();
    expect(pairedCamera(truck({ ...linked, devicePlatform: "streamax" }))).toBeNull();
  });

  it("keeps the camera in the platform clean-up", () => {
    const device = { platformDeviceId: "42", platformImei: SERIAL, name: "x", status: "", noGps: false };
    const plan = (asset: object) => planStreamaxCleanup({ devices: [device], tenants: [{ tenantId: "t", groups: [{ id: "g", name: "g", site: "Depot" }], assets: [asset as any] }] });
    expect(plan(truck(linked)).remove).toEqual([]);
    expect(plan(truck()).remove).toHaveLength(1);
  });
});

describe("videos of the tracker's notifications", () => {
  const clips = trackerClips({ tenantId: "t", camera: pairedCamera(truck(linked))!, name: "Harsh braking", row: harsh, atMs: AT, location: "Main St", driver: "Jane" });

  it("asks one per chosen view, for that instant, under the notification's name", () => {
    expect(clips.map((clip) => [clip.channel, clip.fromMs, clip.toMs, clip.atMs, clip.names, clip.location, clip.driver, clip.platformDeviceId])).toEqual(
      [1, 2].map((channel) => [channel, AT - 3000, AT + 3000, AT, ["Harsh braking"], "Main St", "Jane", "42"])
    );
    expect(trackerClips({ tenantId: "t", camera: truck(linked), name: "Harsh braking", row: { ...harsh, notificationVideo: { enabled: false } }, atMs: AT })).toEqual([]);
  });

  it("are fetched, kept and shown, unlike the videos old server rules made", () => {
    expect(clips.every((clip) => isWantedClip(clip) && isKeptClip(clip, []))).toBe(true);
    expect(galleryClips([...clips, { ...clips[0], id: "old", origin: "rule" } as Clip])).toEqual(clips);
  });
});

describe("notifications that record video", () => {
  const asked: AlertVideoRequest[] = [];
  beforeEach(() => void (asked.length = 0));
  const env = (asset: object, library: object[], notifications: object[]) =>
    ({
      ViviTEL: { get: async (key: string) => (key === buildScopedKvKey("libraries:notification", "d:o:b", "Depot") ? JSON.stringify({ items: library }) : null), put: async () => undefined, delete: async () => undefined },
      VIVI_D1: {
        prepare: (sql: string) => {
          const results = /FROM assets/.test(sql) ? [{ id: "truck-1", tenantId: "d:o:b", data: JSON.stringify(asset) }] : /FROM bindings/.test(sql) ? notifications.map((row) => ({ data: JSON.stringify(row) })) : [];
          const statement: any = { bind: () => statement, all: async () => ({ results }), run: async () => ({}) };
          return statement;
        }
      },
      TRACCAR_BASE_URL: TRACCAR_ORIGIN,
      recordAlertVideo: async (alert: AlertVideoRequest) => void asked.push(alert)
    }) as any;

  it("asks for it when a rule on the tracker's positions fires, also when nobody is told", async () => {
    const rule = { ...harsh, description: "Too fast", parameters: { conditions: [{ field: "Speed", operator: ">", value: "80" }] } };
    const fire = async (asset: object) => {
      const engine = new ServerAlertEngine(env(asset, [rule], [{ site: "Depot", monitoredEvents: ["Too fast"] }]), { routeStorage: false });
      const position = { deviceId: 7, fixTime: new Date(AT).toISOString(), speed: 60, latitude: 1, longitude: 32, attributes: {} };
      expect(await engine.hasRulesFor({ uniqueId: IMEI })).toBe(Boolean((asset as any).videoDeviceId));
      await engine.onPosition(position, { uniqueId: IMEI });
      await engine.onPosition({ ...position, fixTime: new Date(AT + 10_000).toISOString() }, { uniqueId: IMEI });
    };
    await fire(truck());
    expect(asked).toEqual([]);
    await fire(truck(linked));
    expect(asked).toMatchObject([{ name: "Too fast", atMs: AT, position: { latitude: 1, longitude: 32 } }]);
  });

  it("asks for it when Traccar raises the event itself", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      const path = new URL(url).pathname;
      return new Response(JSON.stringify(path === "/api/devices" ? [{ id: 7, uniqueId: IMEI }] : path === "/api/positions" ? [{ latitude: 1, longitude: 32, address: "Main St" }] : []));
    });
    const send = (monitoredEvents: string[], asset = truck(linked)) =>
      dispatchDeviceAlertEmailsForTraccarEvent(env(asset, [ignition], [{ site: "Depot", monitoredEvents }]), {
        tenantId: "d:o:b", rules: [], traccarEvent: { id: 5, type: "ignitionOn", eventTime: new Date(AT).toISOString(), deviceId: 7, positionId: 9, attributes: {} }
      });
    try {
      await send(["Something else"]);
      await send(["Ignition On"], truck());
      expect(asked).toEqual([]);
      await send(["Ignition On"]);
      expect(asked).toMatchObject([{ name: "Ignition On", atMs: AT, position: { address: "Main St" } }]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("through the Worker", () => {
  const env = { TRACKERAX_ENABLED: "true", TRACKERAX_API_HASH: "secret-account-key", DEVICE_ROUTING_ENABLED: "true" };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const upstream = (present = false, down = false) => (url: URL, call: OutgoingCall) => {
    if (url.origin === TRACCAR_ORIGIN) return json([]);
    if (url.origin !== PLATFORM) return undefined;
    if (down) return json({}, 500);
    const path = url.pathname.replace("/api", "");
    if (path === "/get_devices_light") return json({ data: present ? [{ id: 42, imei: SERIAL, name: "ABC 123" }] : [], pagination: {} });
    if (path === "/devices_groups") return json({ pagination: { last_page: 1 } });
    if (path === "/devices_groups/store") return json({ status: 1, id: 5 });
    if (path === "/add_device") return json({ status: 1, id: 42 });
    if (path === "/edit_device_data") return json({ item: { name: "ABC 123", imei: SERIAL, camera_channels: [1, 2, 3] } });
    if (path === "/edit_device") return json({ status: 1 });
    return call.method === "POST" ? json({ status: 1 }) : undefined;
  };
  const run = (options: Partial<WorkerRunOptions> & { path: string }, on = true, model?: string) =>
    runWorker(worker, {
      host: "us.vivitelematics.ca", headers: { "x-api-key": API_KEY, "x-tenant-id": "a:b:c" }, env, upstream: upstream(),
      groups: [{ id: "g", name: "g", site: "Depot", deviceBinding: "b", notificationBinding: "n" }], bindings: [binding(on, model)], ...options
    });
  const platformWrites = (calls: OutgoingCall[]) => calls.filter((call) => call.url.startsWith(PLATFORM) && call.method !== "GET").map((call) => [new URL(call.url).pathname.replace("/api/", ""), JSON.parse(call.body)]);
  const save = (stored: object[], body: object, on = true, extra = {}, model?: string) => run({ path: "/d1/assets?deviceSync=1", assets: stored as any, body, ...extra }, on, model);

  it("links the camera by its serial number and leaves the tracker on Traccar", async () => {
    const stored = [truck()];
    const result = await save(stored, truck({ videoDeviceId: "666" }));
    expect(result.body.videoTelematicsError).toBeUndefined();
    expect(stored[0]).toMatchObject({ imei: IMEI, ...linked, hasCamera: "yes", channelCount: 3 });
    expect((stored[0] as any).devicePlatform).toBeUndefined();
    expect(platformWrites(result.calls)).toContainEqual(["add_device", expect.objectContaining({ imei: SERIAL, name: "ABC 123", has_camera: true })]);
    const toStorage = result.calls.find((call) => call.method === "POST" && call.url.includes("/d1/assets"))!;
    expect(toStorage.url).toContain("deviceSync=1");
    expect(toStorage.body).not.toContain("666");
  });

  it("puts an 808 camera model on 808, never on TrackeraX, and leaves the tracker on Traccar", async () => {
    const CMS = "https://cms.example.com";
    const withCms = {
      env: { ...env, CMSV6_ACCOUNT: "account", CMSV6_PASSWORD: "test", CMSV6_BASE_URL: CMS },
      upstream: (url: URL, call: OutgoingCall) =>
        url.origin !== CMS ? upstream(true)(url, call)
          : json(/queryUserVehicle/.test(url.pathname) ? { result: 0, vehicles: [], companys: [{ id: 1, nm: "Vivi", pId: 0 }] } : { result: 0, jsession: "s", JSESSIONID: "s" })
    };
    const stored = [truck(linked)];
    const result = await save(stored, truck(), true, withCms, "VIVI Vision A1");
    expect(result.body.videoTelematicsError).toBeUndefined();
    expect(stored[0]).toMatchObject({ imei: IMEI, videoPlatform: "808", videoDeviceId: "", videoDeviceSerial: SERIAL, cameraModel: "VIVI Vision A1" });
    expect((stored[0] as any).standaloneMode).not.toBe("yes");
    const added = result.calls.filter((call) => /addVehicle/.test(call.url + call.body));
    expect(added).toHaveLength(1);
    expect(decodeURIComponent(added[0].url + added[0].body)).toContain(SERIAL);
    // It left TrackeraX, where it was before the model was changed, and was not added there.
    expect(platformWrites(result.calls)).toEqual([["edit_device", expect.objectContaining({ group_id: 0 })]]);
  });

  it("sends the camera nowhere until its model is chosen", async () => {
    const result = await save([truck()], truck(), true, {}, "");
    expect(result.body.videoTelematicsError).toMatch(/camera model/);
    expect(platformWrites(result.calls)).toEqual([]);
  });

  it("says what is wrong, and tries again later when the platform is down", async () => {
    expect((await save([truck()], truck({ cameraSerial: "123" }))).body.videoTelematicsError).toMatch(/at least 10/);
    const stored = [truck()];
    expect((await save(stored, truck(), true, { upstream: upstream(false, true) })).body.videoTelematicsError).toMatch(/try again by itself/);
    expect((stored[0] as any).videoSync).toBe("pending");
  });

  it("refuses a camera that films for another vehicle", async () => {
    const result = await save([truck(), truck({ id: "truck-2", imei: "1" })], truck());
    expect(result.body.videoTelematicsError).toMatch(/already used/);
    expect(platformWrites(result.calls)).toEqual([]);
  });

  it("does nothing with the switch off, and lets the camera go when it is switched off", async () => {
    expect(platformWrites((await save([truck()], truck(), false)).calls)).toEqual([]);
    const stored = [truck(linked)];
    const result = await save(stored, truck(), false, { upstream: upstream(true) });
    expect(stored[0]).toMatchObject({ videoDeviceId: "", videoDeviceSerial: "" });
    expect(platformWrites(result.calls)).toContainEqual(["edit_device", expect.objectContaining({ group_id: 0 })]);
  });

  it("stops a compile until the serial number is there", async () => {
    const compile = (asset: object) => run({ path: "/device/push-settings", body: { imei: IMEI, payload: {} }, assets: [asset as any] });
    expect(await compile(truck({ cameraSerial: "" }))).toMatchObject({ status: 400, body: { error: expect.stringMatching(/serial number/) } });
    expect((await compile(truck())).status).toBe(200);
    expect((await compile(truck(linked))).status).toBe(200);
  });

  it("queues the video once for an event Traccar sends, and lists it with driver and place", async () => {
    const sqlite = new Database(":memory:");
    const sqlRows = (sql: string, params: unknown[]) => {
      if (/FROM configuration_groups/.test(sql)) return [{ data: JSON.stringify({ id: "g", name: "g", site: "Depot", deviceBinding: "b" }) }];
      if (/FROM bindings/.test(sql) && params.includes("devices")) return [{ data: JSON.stringify(binding(true)) }];
      if (/FROM bindings/.test(sql)) return [{ data: JSON.stringify({ id: "n", name: "n", site: "Depot", monitoredEvents: ["Ignition On"] }) }];
      if (/SELECT id FROM assets/.test(sql)) return [{ id: "truck-1" }];
      if (!/camera_clips/.test(sql)) return undefined;
      const statement = sqlite.prepare(sql);
      return statement.reader ? statement.all(...params) : (statement.run(...params), []);
    };
    const traccar = (url: URL, call: OutgoingCall) =>
      url.origin === TRACCAR_ORIGIN
        ? json(url.pathname === "/api/devices" ? [{ id: 7, uniqueId: IMEI }] : url.pathname === "/api/positions" ? [{ latitude: 1, longitude: 32, address: "Main St" }] : [])
        : upstream(true)(url, call);
    const library = JSON.stringify({ items: [ignition] });
    const storedValues = { [`region:us:${buildScopedKvKey("libraries:notification", "a:b:c", "Depot")}`]: library };
    const event = { id: 5, type: "ignitionOn", eventTime: new Date(AT).toISOString(), deviceId: 7, positionId: 9, attributes: {} };
    const assets = [truck(linked)];
    const send = (id: number) => run({ path: "/ingest/traccar", headers: { "x-api-key": API_KEY, "x-tenant-id": "a:b:c", "x-webhook-secret": "hook-secret" }, body: { ...event, id }, assets, sqlRows, storedValues, upstream: traccar, imeiTenants: ["a:b:c"] });
    expect((await send(5)).status).toBe(200);
    await send(6);
    const db = { prepare: (sql: string) => { const make = (params: unknown[]): any => ({ bind: (...next: unknown[]) => make(next), all: async () => ({ results: sqlite.prepare(sql).all(...params) }), run: async () => void sqlite.prepare(sql).run(...params) }); return make([]); } };
    const queued = await clipStore(db, "a:b:c").pending();
    expect(queued.map((clip) => [clip.channel, clip.names[0], clip.location, clip.driver, clip.status])).toEqual([1, 2].map((channel) => [channel, "Ignition On", "Main St", "Jane", "waiting"]));
    for (const clip of queued) await clipStore(db, "a:b:c").put({ ...clip, status: "saved", storageKey: "k" });
    const period = `from=${new Date(AT - 60_000).toISOString()}&to=${new Date(AT + 60_000).toISOString()}`;
    const listed = await run({ path: `/api/camera-clips?${period}`, assets, sqlRows });
    expect(listed.body.clips).toMatchObject([1, 2].map((channel) => ({ registration: "ABC 123", names: ["Ignition On"], driver: "Jane", location: "Main St", channel })));
  });
});
