import { describe, expect, it } from "vitest";
import worker from "../../worker";
import { API_KEY, STORAGE_ORIGIN, TRACCAR_ORIGIN, runWorker, type OutgoingCall, type WorkerRunOptions } from "./workerTestSupport";

/** A change made in Vivi reaches the Streamax platform at once, once, and only for that asset's own device. */
const PLATFORM = "https://gps.trackerax.com";
const ID = "00D203TEST";
const ON = { TRACKERAX_ENABLED: "true", TRACKERAX_API_HASH: "secret-account-key", DEVICE_ROUTING_ENABLED: "true" };
const headers = { "x-api-key": API_KEY, "x-tenant-id": "a:b:c" };
const groups = [{ id: "g-streamax", name: "g", site: "Depot", deviceBinding: "b1" }, { id: "g-tracker", name: "t", site: "Depot", deviceBinding: "b2" }];
const bindings = [{ id: "b1", name: "b1", site: "Depot", deviceType: "Streamax AD Plus" }, { id: "b2", name: "b2", site: "Depot", deviceType: "FMB130" }];
const fresh = { id: "truck-1", registration: "ABC 123", imei: ID, site: "Depot", configGroup: "g-streamax", dealer: "D", organisation: "O", database: "B", hierarchyNamingVersion: "2" };
const link = { devicePlatform: "streamax", platformDeviceId: "9", platformImei: ID };

type Device = { id: number; imei: string; name: string; group_id?: number; plate_number?: string };

/** A platform that remembers its devices, so a second device would really show up. */
function platform(devices: Device[] = [], state: { down?: boolean; loseAddAnswer?: boolean } = {}) {
  const siteGroups: Array<{ id: number; title: string }> = [];
  const alerts: Array<Record<string, unknown>> = [{ id: 1, name: "VIVI:9:dms_phone", active: 1 }, { id: 2, name: "VIVI:10:dms_phone", active: 1 }];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const upstream = (url: URL, call: OutgoingCall) => {
    if (url.origin === TRACCAR_ORIGIN) return json([]);
    if (url.origin !== PLATFORM) return undefined;
    if (state.down) return json({}, 500);
    const path = url.pathname.replace("/api", "");
    const body = call.body ? JSON.parse(call.body) : {};
    if (path === "/get_devices_light") return json({ data: devices.filter((d) => d.imei.toLowerCase().includes(String(url.searchParams.get("s") ?? "").toLowerCase())), pagination: {} });
    if (path === "/devices_groups") return json({ data: siteGroups, pagination: { last_page: 1 } });
    // As the real platform: a group needs at least one device.
    if (path === "/devices_groups/store" && !body.devices?.length) return json({ status: 0, errors: { devices: ["required"] } }, 422);
    if (path === "/devices_groups/store") for (const d of devices) if (body.devices.includes(d.id)) d.group_id = siteGroups.length + 5;
    if (path === "/devices_groups/store") return json({ status: 1, id: siteGroups.push({ id: siteGroups.length + 5, title: body.title }) + 4 });
    if (path === "/add_device") {
      if (devices.some((d) => d.imei === body.imei)) return json({ status: 0 }, 400);
      devices.push({ ...body, id: 42 });
      return state.loseAddAnswer ? json({}, 504) : json({ status: 1, id: 42 });
    }
    if (path === "/edit_device" && !(body.imei && body.name && body.icon_id)) return json({ status: 0, errors: { icon_id: ["TrackeraX needs it"] } }, 422);
    if (path === "/edit_device") {
      Object.assign(devices.find((d) => String(d.id) === url.searchParams.get("device_id"))!, body);
      return json({ status: 1 });
    }
    if (path === "/edit_device_data") return json({ item: { icon_id: "8", tail_length: "5", ...devices.find((d) => String(d.id) === url.searchParams.get("device_id")), camera_channels: [1, 2] } });
    if (path === "/get_alerts") return json({ status: 1, items: { alerts } });
    if (path === "/change_active_alert") {
      alerts.find((a) => a.id === body.id)!.active = body.active;
      return json({ status: 1 });
    }
    return undefined;
  };
  return { devices, siteGroups, alerts, state, upstream };
}

type Platform = ReturnType<typeof platform>;
const run = (server: Platform, options: Partial<WorkerRunOptions> & { path: string }) =>
  runWorker(worker, { host: "us.vivitelematics.ca", headers, groups, bindings, env: ON, upstream: server.upstream, ...options });
const save = (server: Platform, assets: Record<string, unknown>[], body: Record<string, unknown>, options: Partial<WorkerRunOptions> = {}) =>
  run(server, { path: "/d1/assets?deviceSync=1", body, assets, storeNewAssets: true, ...options });
const changes = (calls: OutgoingCall[], origin: string) => calls.filter((call) => new URL(call.url).origin === origin && call.method !== "GET");

describe("saving", () => {
  it("adds a new asset to its site's group at once, and the same save again changes nothing more", async () => {
    const server = platform();
    const assets: Record<string, unknown>[] = [];
    const first = await save(server, assets, fresh);
    expect(first.body).toMatchObject({ stored: true, traccarSynced: true, asset: { platformDeviceId: "42" } });
    await save(server, assets, fresh);
    await save(server, assets, { ...fresh, imei: ID.toLowerCase() });
    expect(server.devices).toHaveLength(1);
    expect(server.siteGroups).toEqual([{ id: 5, title: "US / D / O / B / Depot" }]);
    expect(server.devices[0].group_id).toBe(5);
    expect(assets).toHaveLength(1);
    expect(assets[0]).toMatchObject({ devicePlatform: "streamax", platformDeviceId: "42", platformSync: "" });
    expect(changes(first.calls, TRACCAR_ORIGIN)).toEqual([]);
    expect(first.raw).not.toMatch(/trackerax|secret-account-key/i);
  });

  it("links the device that is already on the platform and brings its name and group up to date", async () => {
    const server = platform([{ id: 9, imei: ID, name: "Trial 2" }, { id: 10, imei: "865800000000001", name: "Other" }]);
    const assets: Record<string, unknown>[] = [];
    await save(server, assets, { ...fresh, channelCount: 3, standaloneMode: "yes", hasCamera: false });
    expect(server.devices).toHaveLength(2);
    expect(server.devices[0]).toMatchObject({ id: 9, name: "ABC 123", plate_number: "ABC 123", group_id: 5 });
    expect(server.devices[0].imei).toBe(ID);
    expect(server.devices[1]).toEqual({ id: 10, imei: "865800000000001", name: "Other" });
    expect(assets[0]).toMatchObject({ platformDeviceId: "9", hasCamera: "yes", channelCount: 2, standaloneMode: "no" });
  });

  it("sends an edited name and site, also when the asset has no Streamax group any more", async () => {
    const server = platform([{ id: 9, imei: ID, name: "ABC 123" }]);
    const assets = [{ ...fresh, ...link }];
    const result = await save(server, assets, { ...fresh, registration: "NEW 9", site: "Harbour", configGroup: "g-tracker" });
    expect(server.devices).toEqual([expect.objectContaining({ id: 9, name: "NEW 9", plate_number: "NEW 9", group_id: 5 })]);
    expect(server.siteGroups[0].title).toBe("US / D / O / B / Harbour");
    expect(changes(result.calls, TRACCAR_ORIGIN)).toEqual([]);
    expect(changes(result.calls, STORAGE_ORIGIN).some((call) => call.url.includes("/d1/assets") && call.url.includes("deviceSync"))).toBe(false);
  });

  it("finds the device when the platform added it but its answer was lost", async () => {
    const server = platform([], { loseAddAnswer: true });
    const result = await save(server, [], fresh);
    expect(result.body.traccarSynced).toBe(true);
    expect(server.devices).toHaveLength(1);
  });

  it("moves the link when another device is fitted, and lets the old one go", async () => {
    const server = platform([{ id: 9, imei: ID, name: "ABC 123", group_id: 5 }]);
    const assets = [{ ...fresh, ...link }];
    await save(server, assets, { ...fresh, imei: "00D203NEXT" });
    expect(assets[0]).toMatchObject({ platformDeviceId: "42", platformImei: "00D203NEXT" });
    expect(server.devices.find((d) => d.id === 9)?.group_id).toBe(0);
  });
});

describe("failures", () => {
  it("keeps the save, says so, and repeats the change until the platform is back", async () => {
    const server = platform([], { down: true });
    const assets: Record<string, unknown>[] = [];
    const result = await save(server, assets, fresh);
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ stored: true, traccarSynced: false, traccarSyncQueued: true });
    expect(result.body.traccarError).toMatch(/try again by itself/);
    expect(assets[0].platformSync).toBe("pending");
    expect(changes(result.calls, TRACCAR_ORIGIN)).toEqual([]);

    await run(server, { path: "/", scheduled: true, assets });
    expect(assets[0].platformSync).toBe("pending");
    server.state.down = false;
    await run(server, { path: "/", scheduled: true, assets });
    await run(server, { path: "/", scheduled: true, assets });
    expect(server.devices).toHaveLength(1);
    expect(assets[0]).toMatchObject({ platformDeviceId: "42", platformSync: "" });
  });
});

describe("a refused change", () => {
  it("names the refused field and nothing else", async () => {
    const server = platform();
    const upstream = (url: URL, call: OutgoingCall) =>
      url.pathname === "/api/devices_groups/store" ? new Response(JSON.stringify({ status: 0, errors: { title: ["TrackeraX: too long"] } }), { status: 422 }) : server.upstream(url, call);
    const result = await save({ ...server, upstream } as Platform, [], fresh);
    expect(result.body.traccarError).toContain("did not accept: title.");
    expect(result.raw).not.toMatch(/trackerax|too long/i);
  });
});

describe("deleting", () => {
  const remove = (server: Platform, assets: Record<string, unknown>[], query = "id=truck-1") =>
    run(server, { path: `/d1/assets?${query}&deviceSync=1`, method: "DELETE", assets });

  it("takes the device out of the site group, switches off its alerts and never deletes it", async () => {
    const server = platform([{ id: 9, imei: ID, name: "ABC 123", group_id: 5 }, { id: 10, imei: "x", name: "Other", group_id: 6 }]);
    const result = await remove(server, [{ ...fresh, ...link }]);
    expect(result.status).toBe(200);
    expect(server.devices.map((d) => d.group_id)).toEqual([0, 6]);
    expect(server.alerts.map((a) => a.active)).toEqual([0, 1]);
    expect(result.calls.some((call) => /destroy|delete/.test(new URL(call.url).pathname))).toBe(false);
  });

  it("still deletes in Vivi when the platform is down, and leaves other assets alone", async () => {
    expect((await remove(platform([], { down: true }), [{ ...fresh, ...link }])).status).toBe(200);
    const other = await remove(platform(), [{ ...fresh, configGroup: "g-tracker" }]);
    expect(other.calls.some((call) => call.url.startsWith(PLATFORM))).toBe(false);
    expect(other.calls.some((call) => call.method === "DELETE" && call.url.includes("deviceSync=1"))).toBe(true);
  });
});

describe("separation", () => {
  it("ignores a link sent by the browser, with and without an edit", async () => {
    for (const path of ["/d1/assets?deviceSync=1", "/d1/assets"]) {
      const server = platform([{ id: 9, imei: ID, name: "ABC 123" }, { id: 10, imei: "OTHER", name: "Other customer" }]);
      const assets = [{ ...fresh, ...link }];
      await run(server, { path, assets, body: { ...fresh, platformDeviceId: "10", platformImei: ID, devicePlatform: "streamax" } });
      expect(assets[0].platformDeviceId).toBe("9");
      expect(server.devices[1]).toEqual({ id: 10, imei: "OTHER", name: "Other customer" });
    }
  });

  it("makes no platform call and changes no save while switched off", async () => {
    const result = await save(platform(), [], fresh, { env: { ...ON, DEVICE_ROUTING_ENABLED: "false" } });
    expect(result.calls.some((call) => call.url.startsWith(PLATFORM))).toBe(false);
    expect(changes(result.calls, STORAGE_ORIGIN).some((call) => call.url.includes("deviceSync=1") && call.body === JSON.stringify(fresh))).toBe(true);
  });
});
