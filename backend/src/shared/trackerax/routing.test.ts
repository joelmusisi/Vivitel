import { describe, expect, it } from "vitest";
import worker from "../../worker";
import { API_KEY, STORAGE_ORIGIN, TRACCAR_ORIGIN, runWorker, type OutgoingCall, type WorkerRunOptions } from "./workerTestSupport";

/** Routing of new devices, through the real Worker with every outside server simulated. */
const PLATFORM = "https://gps.trackerax.com";
const ID = "00D203TEST";
const ON = { TRACKERAX_ENABLED: "true", TRACKERAX_API_HASH: "secret-account-key", DEVICE_ROUTING_ENABLED: "true" };
const OFF = { ...ON, DEVICE_ROUTING_ENABLED: "false" };
const headers = { "x-api-key": API_KEY, "x-tenant-id": "a:b:c" };
const US = "us.vivitelematics.ca";

const groups = ["streamax", "808", "tracker"].map((kind) => ({
  id: `g-${kind}`, name: kind, site: "Depot", deviceBinding: `b-${kind}`, notificationBinding: "n"
}));
const bindings = [
  { id: "b-streamax", name: "b-streamax", site: "Depot", deviceType: "Streamax AD Plus" },
  { id: "b-808", name: "b-808", site: "Depot", deviceType: "VIVI Vision A1" },
  { id: "b-tracker", name: "b-tracker", site: "Depot", deviceType: "FMB130" },
  { id: "n", name: "n", site: "Depot", monitoredEvents: [] },
  { id: "n", name: "n", site: "Harbour", monitoredEvents: ["Ai: Driver smoking"] }
];
const asset = (kind: string, extra = {}) => ({
  id: "truck-1", registration: "ABC 123", imei: ID, site: "Depot", configGroup: `g-${kind}`, dealer: "Dealer", organisation: "Org", database: "Base", hierarchyNamingVersion: "2", ...extra
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** Simulated Traccar and TrackeraX. */
const servers = (state: { alerts?: unknown; onTraccar?: boolean; onPlatform?: boolean; addStatus?: number; groups?: Record<string, unknown> } = {}) =>
  (url: URL, call: OutgoingCall) => {
    if (url.origin === TRACCAR_ORIGIN) {
      if (call.method !== "GET") return json({ id: 77, uniqueId: ID });
      return json(url.pathname === "/api/devices" && state.onTraccar ? [{ id: 77, uniqueId: ID, name: "ABC 123" }] : []);
    }
    if (url.origin !== PLATFORM) return undefined;
    const path = url.pathname.replace("/api", "");
    if (path === "/get_devices_light") return json({ data: state.onPlatform ? [{ id: 9, imei: ID, name: "ABC 123" }] : [], pagination: {} });
    if (path === "/get_alerts") return json({ status: 1, items: { alerts: state.alerts === undefined ? [] : state.alerts } });
    if (["/add_alert", "/edit_alert", "/change_active_alert"].includes(path)) return json({ status: 1 });
    if (path === "/edit_setup_data") return json({ item: { utc_offset_minutes: 180, unit_of_distance: "km" } });
    if (path === "/devices_groups") return json(state.groups ?? { pagination: { last_page: 1 } });
    if (path === "/edit_device_data") return json({ item: { name: "ABC 123", imei: ID } });
    if (path === "/edit_device") return json({ status: 1 });
    if (path === "/devices_groups/store") return json({ status: 1, id: 5 });
    if (path === "/add_device") return json(state.addStatus ? { status: 0, errors: {} } : { status: 1, id: 42 }, state.addStatus ?? 200);
    return undefined;
  };

const run = (options: Partial<WorkerRunOptions> & { path: string }) =>
  runWorker(worker, { host: US, headers, groups, bindings, env: ON, upstream: servers(), ...options });
const to = (calls: OutgoingCall[], origin: string) => calls.filter((call) => new URL(call.url).origin === origin);
/** Video alerts every camera gets are tested in clips.test.ts and left out here. */
const isCameraDefault = (call: OutgoingCall) => /"video_seconds_before":10/.test(call.body);
const writes = (calls: OutgoingCall[], origin: string) => to(calls, origin).filter((call) => call.method !== "GET" && !isCameraDefault(call));
const storedSave = (calls: OutgoingCall[]) =>
  writes(calls, STORAGE_ORIGIN).map((call) => new URL(call.url)).find((url) => url.pathname === "/d1/assets")!;

const commission = (kind: string, options: Partial<WorkerRunOptions> = {}, extra = {}) => {
  const stored = asset(kind, extra);
  return run({ path: "/device/push-settings", body: { imei: ID, payload: {} }, assets: [stored], ...options }).then((result) => ({ ...result, stored: stored as Record<string, unknown> }));
};

describe("saving an asset", () => {
  const save = (kind: string, options: Partial<WorkerRunOptions> = {}) => run({ path: "/d1/assets?deviceSync=1", body: asset(kind), ...options });

  it("does not create a Traccar device for a new Streamax or 808 device", async () => {
    for (const kind of ["streamax", "808"]) {
      const result = await save(kind);
      expect(result.status).toBe(200);
      expect([kind, storedSave(result.calls).searchParams.get("deviceSync")]).toEqual([kind, null]);
      expect(writes(result.calls, TRACCAR_ORIGIN)).toEqual([]);
    }
  });

  it("leaves ordinary trackers, existing devices and the switched-off state exactly as today", async () => {
    const cases = [
      await save("tracker"),
      await save("streamax", { upstream: servers({ onTraccar: true }) }),
      await save("streamax", { env: OFF }),
      await save("808", { env: {} })
    ];
    for (const result of cases) expect([result.status, storedSave(result.calls).search]).toEqual([200, "?deviceSync=1"]);
    for (const off of cases.slice(2)) expect(off.calls.every((call) => call.url.startsWith(STORAGE_ORIGIN))).toBe(true);
  });

  it("asks to try again instead of guessing when Traccar cannot answer", async () => {
    const result = await save("streamax", { upstream: () => json({}, 500) });
    expect(result.status).toBe(502);
    expect(storedSave(result.calls)).toBeUndefined();
  });
});

describe("commissioning", () => {
  it("creates a new Streamax device in its site's group and links it to the asset", async () => {
    const result = await commission("streamax");
    expect(result.body).toMatchObject({ queued: true, traccarRegistered: true });
    expect(result.body.traccarError).toBeUndefined();
    const [device, group] = writes(result.calls, PLATFORM).map((call) => JSON.parse(call.body));
    expect(group).toMatchObject({ title: "US / Dealer / Org / Base / Depot", devices: [42] });
    expect(device).toMatchObject({ imei: ID, name: "ABC 123", device_model: "Streamax AD Plus", has_camera: true, camera_channels: [1] });
    expect(result.stored).toMatchObject({ devicePlatform: "streamax", platformDeviceId: "42", platformImei: ID });
    expect(writes(result.calls, TRACCAR_ORIGIN)).toEqual([]);
    expect(result.raw).not.toMatch(/trackerax|secret-account-key/i);
  });

  it("reuses the site's group, and links a device that is already there instead of adding it again", async () => {
    const reused = await commission("streamax", { upstream: servers({ groups: { 0: { id: 8, title: "US / Dealer / Org / Base / Depot" }, pagination: { last_page: 1 } } }) });
    expect(writes(reused.calls, PLATFORM).map((call) => new URL(call.url).pathname)).toEqual(["/api/add_device"]);
    const linked = await commission("streamax", { upstream: servers({ onPlatform: true }) });
    expect(writes(linked.calls, PLATFORM).map((call) => new URL(call.url).pathname)).toEqual(["/api/devices_groups/store", "/api/edit_device"]);
    expect(linked.stored.platformDeviceId).toBe("9");
  });

  it("does nothing more when the device is already linked", async () => {
    const result = await commission("streamax", {}, { devicePlatform: "streamax", platformDeviceId: "42", platformImei: ID });
    expect(writes(result.calls, PLATFORM)).toEqual([]);
    expect(result.body.traccarRegistered).toBe(true);
  });

  it("reports a failure and never falls back to Traccar", async () => {
    for (const options of [{ upstream: servers({ addStatus: 400 }) }, { env: { ...ON, TRACKERAX_ENABLED: "false" } }, { env: { ...ON, TRACKERAX_API_HASH: "" } }]) {
      const result = await commission("streamax", options);
      expect(result.body.traccarRegistered).toBe(false);
      expect(result.body.traccarError).toMatch(/Streamax/);
      expect(writes(result.calls, TRACCAR_ORIGIN)).toEqual([]);
      expect(result.stored.devicePlatform).toBeUndefined();
    }
  });

  it("never sends VIVI Vision (808) devices to the Streamax platform or Traccar", async () => {
    const result = await commission("808");
    expect(to(result.calls, PLATFORM)).toEqual([]);
    expect(writes(result.calls, TRACCAR_ORIGIN)).toEqual([]);
    // No 808 login in this test: the problem is reported and the asset is left unmarked.
    expect(result.body.traccarError).toMatch(/CMSV6/);
    expect(result.stored.standaloneMode).toBeUndefined();
  });

  it("registers a VIVI Vision device on 808 and marks the asset so Vivi reads it from there", async () => {
    const serial = "020262202629";
    const stored: Record<string, unknown> = asset("808", { imei: serial });
    const result = await run({
      path: "/device/push-settings",
      body: { imei: serial, payload: {} },
      assets: [stored],
      env: { ...ON, CMSV6_ACCOUNT: "account", CMSV6_PASSWORD: "password", CMSV6_BASE_URL: "https://cms.test" },
      upstream: (url, call) => {
        if (url.origin === TRACCAR_ORIGIN) return servers()(url, call);
        if (/login/i.test(url.pathname)) return json({ result: 0, jsession: "session" });
        return json({ result: 0, vehicles: [{ nm: "ABC 123", id: "1", dl: [{ id: serial }] }] });
      }
    });
    expect(result.body).toEqual({ queued: true, id: "queue-1", traccarRegistered: true });
    expect(stored).toMatchObject({ standaloneMode: "yes", cameraSerial: serial, devicePlatform: "808" });
    expect(to(result.calls, PLATFORM)).toEqual([]);
    expect(writes(result.calls, TRACCAR_ORIGIN)).toEqual([]);
  });

  it("passes existing devices, ordinary trackers and the switched-off state on untouched", async () => {
    for (const result of [
      await commission("streamax", { upstream: servers({ onTraccar: true }) }),
      await commission("tracker"),
      await commission("streamax", { env: OFF }),
      await commission("808", { env: {} })
    ]) {
      expect([result.status, result.body]).toEqual([200, { queued: true, id: "queue-1" }]);
      expect(writes(result.calls, TRACCAR_ORIGIN)).toEqual([]);
      expect(to(result.calls, PLATFORM)).toEqual([]);
      expect(result.stored.devicePlatform).toBeUndefined();
    }
  });

  it("refuses an immobilizer request for a Streamax device, linked or not", async () => {
    const body = { imei: ID, payload: { viviImmobilizer: { action: "cutOff" } } };
    const linked = { devicePlatform: "streamax", platformDeviceId: "42", platformImei: ID };
    for (const result of [await commission("streamax", { body }), await commission("streamax", { body }, linked), await commission("streamax", { body, env: OFF }, linked)]) {
      expect(result.status).toBe(400);
      expect(result.body.error).toContain("immobilizer");
    }
    expect((await commission("tracker", { body })).body).toEqual({ queued: true, id: "queue-1" });
    const stillOnTraccar = await commission("streamax", { body, upstream: servers({ onTraccar: true }) });
    expect(stillOnTraccar.body).toEqual({ queued: true, id: "queue-1" });
  });

  it("does not create a Traccar device through the wake-up call", async () => {
    const wake = (extra: object, env: Record<string, unknown> = ON) => run({ path: "/device/kick-avl", body: { imei: ID }, assets: [asset("streamax", extra)], env });
    const routed = await wake({ devicePlatform: "streamax" });
    expect(routed.body).toMatchObject({ queued: false, skipped: true });
    expect(to(routed.calls, TRACCAR_ORIGIN)).toEqual([]);
    expect(writes((await wake({})).calls, TRACCAR_ORIGIN).length).toBeGreaterThan(0);
  });
});

describe("compiling a notification binding", () => {
  const linked = { devicePlatform: "streamax", platformDeviceId: "42", platformImei: ID };
  const compile = (events: string[], state: { alerts?: unknown } = {}, options: Partial<WorkerRunOptions> = {}, kind = "streamax") =>
    commission(kind, { bindings: bindings.map((row) => (row.id === "n" && row.site === "Depot" ? { ...row, monitoredEvents: events } : row)), upstream: servers(state), ...options }, kind === "streamax" ? linked : {});
  const allChanges = (calls: OutgoingCall[]) => to(calls, PLATFORM).filter((call) => call.method !== "GET").map((call) => [new URL(call.url).pathname.replace("/api/", ""), JSON.parse(call.body)] as [string, any]);
  const changes = (calls: OutgoingCall[]) => allChanges(calls).filter(([, body]) => body.video_seconds_before !== 10);

  it("adds one alert per event, for this device only, and lets Vivi do the telling", async () => {
    const result = await compile(["Ai: Driver fatigue - eye closing", "Ai: Driver fatigue - yawning", "Mobile phone use"]);
    expect(result.status).toBe(200);
    const video = { download_video: 1, media_type: "photo_video", video_seconds_before: 10, video_seconds_after: 10 };
    expect(allChanges(result.calls).slice(0, 2)).toEqual([
      ["add_alert", { name: "VIVI:42:dms_drowsy", type: "dms_drowsy", active: 1, devices: [42], ...video }],
      ["add_alert", { name: "VIVI:42:dms_phone", type: "dms_phone", active: 1, devices: [42], ...video }]
    ]);
    const all = allChanges(result.calls);
    expect(all.filter(([path, body]) => path !== "add_alert" || body.devices.join() !== "42" || "notifications" in body)).toEqual([]);
    expect(new Set(all.map(([, body]) => body.name)).size).toBe(all.length);
  });

  it("switches off what was removed, back on what returned, and leaves everything else alone", async () => {
    const alerts = [
      { id: 1, name: "VIVI:42:ignition", active: 1 },
      { id: 2, name: "VIVI:42:video_occlusion", active: 1 },
      { id: 3, name: "VIVI:42:video_storage_fault", active: 0 },
      { id: 4, name: "VIVI:421:video_occlusion", active: 1 },
      { id: 5, name: "Made by hand", active: 1 }
    ];
    const result = await compile(["Ignition On", "Ai: Storage exception"], { alerts });
    expect(changes(result.calls)).toEqual([["change_active_alert", { id: 2, active: 0 }], ["change_active_alert", { id: 3, active: 1 }]]);
    expect(changes((await compile(["Ignition On"], { alerts: [alerts[0]] })).calls)).toEqual([]);
  });

  it("names the events this platform cannot raise instead of guessing a limit", async () => {
    const result = await compile(["Over Speeding (excessive)", "Excessive idle", "* Panic Alert Cancelled", "Ai: Lens covered"]);
    expect(result.body.notificationsNotApplied).toEqual(["Over Speeding (excessive)", "Excessive idle", "* Panic Alert Cancelled"]);
    expect(changes(result.calls).map(([, alert]) => alert.type)).toEqual(["video_occlusion"]);
  });

  it("fails the compile when the alerts cannot be read or written", async () => {
    const unreadable = await compile(["Mobile phone use"], { alerts: "broken" });
    expect([unreadable.status, changes(unreadable.calls)]).toEqual([502, []]);
    expect(unreadable.raw).not.toMatch(/trackerax/i);
  });

  it("touches nothing for other devices or while switched off", async () => {
    for (const result of [await compile(["Mobile phone use"], {}, {}, "tracker"), await compile(["Mobile phone use"], {}, { env: OFF })]) {
      expect([result.status, to(result.calls, PLATFORM)]).toEqual([200, []]);
    }
  });
});

describe("positions", () => {
  const linked = { devicePlatform: "streamax", platformDeviceId: "42", platformImei: ID };
  const map = (extra = {}) => (url: URL) =>
    url.origin === PLATFORM
      ? json([{ id: 5, title: "x", items: [{ id: 42, timestamp: 1796700000, lat: -25.9, lng: 32.5, speed: 40, distance_unit_hour: "kph", address: "-", device_data: { imei: ID }, ...extra }] }])
      : undefined;
  const refresh = async (assets: Record<string, unknown>[], options: Partial<WorkerRunOptions> = {}) =>
    ({ ...(await run({ path: "/", scheduled: true, assets, upstream: map(), ...options })), asset: assets[0] });

  it("writes a newer position onto the linked asset", async () => {
    const result = await refresh([asset("streamax", linked)]);
    expect(result.asset).toMatchObject({ lat: -25.9, lng: 32.5, speed: 40, movement: "moving", lastSeen: new Date(1796700000_000).toISOString() });
  });

  it("ignores older positions, missing fixes and a different unit", async () => {
    const untouched = [
      await refresh([asset("streamax", { ...linked, lastSeen: "2030-01-01T00:00:00.000Z" })]),
      await refresh([asset("streamax", linked)], { upstream: map({ lat: 0, lng: 0 }) }),
      await refresh([asset("streamax", linked)], { upstream: map({ device_data: { imei: "OTHER" } }) }),
      await refresh([asset("streamax", { ...linked, imei: "REFITTED" })]),
      // The platform may hide the identifier: the one stored at commissioning still has to match.
      await refresh([asset("streamax", { ...linked, imei: "REFITTED" })], { upstream: map({ device_data: { imei: null } }) })
    ];
    for (const result of untouched) expect(result.asset.lat).toBeUndefined();
  });

  it("makes no outside request while off, or while nothing is linked", async () => {
    expect(to((await refresh([asset("streamax", linked)], { env: { TRACKERAX_API_HASH: "x" } })).calls, PLATFORM)).toEqual([]);
    expect(to((await refresh([asset("tracker")])).calls, PLATFORM)).toEqual([]);
  });
});
