import { describe, expect, it } from "vitest";
import { TRACKERAX_READ_PATHS, TRACKERAX_WRITE_PATHS, trackeraxEditDevice, trackeraxGet, trackeraxPost, type TrackeraxFetch } from "./client";
import { mapTrackeraxDevice, mapTrackeraxLiveDevice } from "./devices";
import { handleTrackeraxRequest } from "./handleRequest";
import { isTrackeraxEnabled, readTrackeraxConfig } from "./secrets";

const KEY = "secret-account-key";
const env = { TRACKERAX_ENABLED: "true", TRACKERAX_API_HASH: KEY };
const config = { baseUrl: "https://gps.trackerax.com/api", apiHash: KEY };
const answer =
  (body: unknown, status = 200): TrackeraxFetch =>
  async () =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), { status });

describe("settings", () => {
  it("is off unless it is switched on exactly", () => {
    for (const value of [undefined, "", "false", "0", "yes", "1"]) expect(isTrackeraxEnabled({ TRACKERAX_ENABLED: value })).toBe(false);
    expect(isTrackeraxEnabled({ TRACKERAX_ENABLED: " True " })).toBe(true);
  });

  it("needs the switch, a key and HTTPS", () => {
    expect(readTrackeraxConfig(env)).toEqual(config);
    expect(readTrackeraxConfig({ ...env, TRACKERAX_ENABLED: "false" })).toBeNull();
    expect(readTrackeraxConfig({ ...env, TRACKERAX_API_HASH: "" })).toBeNull();
    expect(readTrackeraxConfig({ ...env, TRACKERAX_BASE_URL: "http://gps.trackerax.com/api" })).toBeNull();
  });
});

describe("client", () => {
  it("only knows read calls and refuses anything else", async () => {
    expect(TRACKERAX_READ_PATHS.every((path) => path.startsWith("/get_") || ["/devices_groups", "/edit_device_data", "/edit_setup_data", "/cameras/events", "/events/video_queue"].includes(path))).toBe(true);
    expect(TRACKERAX_WRITE_PATHS).toEqual(["/add_device", "/devices_groups/store", "/add_alert", "/edit_alert", "/change_active_alert", "/add_geofence", "/edit_geofence", "/events/video_retry"]);
    let called = false;
    const fetchImpl: TrackeraxFetch = async () => {
      called = true;
      return new Response("{}");
    };
    await expect(trackeraxGet(config, "/destroy_device" as any, { device_id: 1 }, { fetchImpl })).rejects.toThrow("not allowed");
    await expect(trackeraxPost(config, "/edit_device" as any, { id: 1 }, { fetchImpl })).rejects.toThrow("not allowed");
    await expect(trackeraxEditDevice(config, "1/../2", { name: "x" }, { fetchImpl })).rejects.toThrow("not allowed");
    expect(called).toBe(false);
  });

  it("sends a GET that never follows a redirect", async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    await trackeraxGet(config, "/get_devices_light", { page: 2 }, {
      fetchImpl: async (url, init) => {
        seen = { url, init };
        return new Response("{}");
      }
    });
    const url = new URL(seen!.url);
    expect(url.origin + url.pathname).toBe("https://gps.trackerax.com/api/get_devices_light");
    expect(url.searchParams.get("page")).toBe("2");
    expect(url.searchParams.get("user_api_hash")).toBe(KEY);
    expect(seen!.init).toMatchObject({ method: "GET", redirect: "manual" });
  });

  it("gives up on a slow server, including one that stalls halfway", async () => {
    const never: TrackeraxFetch = (_url, init) =>
      new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(new Error("aborted"))));
    await expect(trackeraxGet(config, "/get_devices_light", {}, { fetchImpl: never, timeoutMs: 20 })).rejects.toMatchObject({ status: 504 });

    const stalls: TrackeraxFetch = async (_url, init) =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("{"));
            init.signal!.addEventListener("abort", () => controller.error(new Error("aborted")));
          }
        })
      );
    await expect(trackeraxGet(config, "/get_devices_light", {}, { fetchImpl: stalls, timeoutMs: 20 })).rejects.toMatchObject({ status: 504 });
  });

  it("never shows the key, and never answers 401 (the browser would sign the user out)", async () => {
    const failures: TrackeraxFetch[] = [
      async (url) => {
        throw new Error(`failed to fetch ${url}`);
      },
      answer({ status: 0, error: KEY }, 401),
      answer({ error: KEY }, 500),
      answer(KEY, 302),
      answer(`<html>${KEY}</html>`),
      answer({ status: 0, errors: { key: KEY } }),
      answer({}, 429),
      answer({ unexpected: true })
    ];
    for (const fetchImpl of failures) {
      const result = await handleTrackeraxRequest({ method: "GET", pathname: "/api/streamax/devices", query: {}, env, fetchImpl });
      expect(result.status).toBeGreaterThanOrEqual(502);
      expect(JSON.stringify(result.body)).not.toContain(KEY);
    }
  });
});

describe("device mapping", () => {
  it("keeps TrackeraX identifiers out of the imei field", () => {
    const device = mapTrackeraxDevice({ id: 3, name: "Truck", imei: "789832", status: "online", no_gps: true })!;
    expect(device).toEqual({ platformDeviceId: "3", platformImei: "789832", name: "Truck", status: "online", noGps: true });
    // The forwarding lookup searches stored assets for this text, ignoring case.
    expect(JSON.stringify(device).toLowerCase()).not.toContain('"imei"');
  });

  it("maps the example from the TrackeraX documentation", () => {
    expect(
      mapTrackeraxLiveDevice({
        id: 3, name: "Device name", online: "offline", timestamp: 1461956486, speed: 0, lat: 55.922996, lng: 23.3466906,
        course: "0", address: "-", distance_unit_hour: "kph", device_data: { imei: "789832", plate_number: "" }
      })
    ).toEqual({
      platformDeviceId: "3", platformImei: "789832", name: "Device name", plate: "", status: "offline",
      positionAt: "2016-04-29T19:01:26.000Z", latitude: 55.922996, longitude: 23.3466906, speedKph: 0, course: 0, ignition: null, address: ""
    });
  });

  it("does not invent positions, times or speeds", () => {
    const never = mapTrackeraxLiveDevice({ id: 4, lat: 0, lng: 0, timestamp: 0, speed: null })!;
    expect(never).toMatchObject({ latitude: null, longitude: null, positionAt: null, speedKph: null });
    expect(mapTrackeraxLiveDevice({ id: 4, lat: null, lng: "" })).toMatchObject({ latitude: null, longitude: null });
    expect(mapTrackeraxLiveDevice({ id: 4, speed: 60, distance_unit_hour: "mph" })!.speedKph).toBe(96.6);
    expect(mapTrackeraxLiveDevice({ id: 4, speed: 60, distance_unit_hour: "furlongs" })!.speedKph).toBeNull();
    expect(mapTrackeraxLiveDevice({ name: "no id" })).toBeNull();
  });
});
