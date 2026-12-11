import { beforeEach, describe, expect, it } from "vitest";
import { VIVITEL_TRIP_RULES } from "../traccarTrips";
import { ensureStreamaxGeofences, parseArea } from "./geofences";
import { fromAccountTime, resetStreamaxHistoryCaches, streamaxHistoryId, streamaxTrips, toAccountTime, parseHistory } from "./history";
import { answerStreamaxHistory, answerStreamaxProxy, type StreamaxProxyDeps } from "./proxy";
import { desiredStreamaxSettings, monitoredNames, readSettingsState } from "./settings";

const config = { baseUrl: "https://platform.test/api", apiHash: "secret-account-key" };
const FROM = "2026-12-01T06:00:00.000Z";
const TO = "2026-12-01T08:00:00.000Z";
const truck = { id: "truck-1", site: "Depot", registration: "UA 1", assetDescription: "Truck One", imei: "00D203TEST", platformDeviceId: "42", devicePlatform: "streamax" };
const id = streamaxHistoryId(42);

/** The account's clock is three hours ahead of UTC. */
const point = (minute: number, speed: number, lat: number) => ({
  id: 1000 + minute, device_id: 42, raw_time: toAccountTime(Date.parse(FROM) + minute * 60_000, { offsetMinutes: 180, kphPerUnit: 1 }), speed, latitude: lat, longitude: 32.5,
  other_arr: [`ignition: ${speed > 0}`]
});

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
let asked: URL[] = [];
const platform = async (address: string) => {
  const url = new URL(address);
  asked.push(url);
  if (url.pathname.endsWith("/edit_setup_data")) return json({ item: { utc_offset_minutes: 180, unit_of_distance: "km" } });
  if (url.pathname.endsWith("/get_history")) {
    const drive = Array.from({ length: 31 }, (_, i) => point(i + 10, 60, 0.3 + i * 0.01));
    return json({ items: [{ status: 2, items: [point(0, 0, 0.3), point(5, 0, 0.3)] }, { status: 1, items: drive }, { status: 2, items: [point(50, 0, 0.6), point(80, 0, 0.6)] }] });
  }
  if (url.pathname.endsWith("/get_events")) return json({ items: { last_page: 1, data: [
    { id: 7, device_id: 42, type: "overspeed", time: "2026-12-01 09:20:00", name: "Overspeed", latitude: 0.4, longitude: 32.5, speed: 91 },
    { id: 8, device_id: 99, type: "overspeed", time: "2026-12-01 09:20:00", name: "Another customer" }
  ] } });
  return new Response("{}", { status: 404 });
};
const deps = (over: Partial<StreamaxProxyDeps> = {}): StreamaxProxyDeps => ({
  config, linkedAssets: async () => [truck], stillLinked: async () => true, tripRules: async () => VIVITEL_TRIP_RULES, settings: async () => readSettingsState(null),
  options: { fetchImpl: platform as any }, ...over
});
const ask = (path: string, over?: Partial<StreamaxProxyDeps>) => answerStreamaxProxy(deps(over), { method: "GET", path }) as Promise<any>;
const period = `from=${FROM}&to=${TO}`;

beforeEach(() => {
  asked = [];
  resetStreamaxHistoryCaches();
});

describe("Streamax history", () => {
  it("reads times in the account's clock", () => {
    const setup = { offsetMinutes: 180, kphPerUnit: 1 };
    expect(new Date(fromAccountTime("2026-12-01 09:00:00", setup)).toISOString()).toBe(FROM);
    expect(new Date(fromAccountTime("01-12-2026 09:00:00", setup)).toISOString()).toBe(FROM);
    expect(fromAccountTime("soon", setup)).toBeNaN();
  });

  it("finds a camera whose identifier has letters", async () => {
    expect((await ask("/api/devices?uniqueId=00d203test")).body).toMatchObject([{ id, name: "UA 1", uniqueId: "00D203TEST" }]);
  });

  it("gives the route in UTC and knots, and the drive as a trip", async () => {
    const route = (await ask(`/api/reports/route?deviceId=${id}&${period}`)).body;
    expect(route[0]).toMatchObject({ deviceId: id, fixTime: FROM, attributes: { ignition: false } });
    expect(route.find((row: any) => row.speed > 0).speed).toBeCloseTo(60 / 1.852, 1);
    const trips = (await ask(`/api/reports/trips?deviceId=${id}&${period}`)).body;
    expect(trips).toHaveLength(1);
    expect(trips[0]).toMatchObject({ deviceId: id, deviceName: "UA 1" });
    // Route and trips of one period are one question to the platform.
    expect(asked.filter((url) => url.pathname.endsWith("/get_history"))).toHaveLength(1);
  });

  it("builds trips from movement and the platform's odometer when ignition is on only a few positions", () => {
    const setup = { offsetMinutes: 180, kphPerUnit: 1 };
    // As T418 DVY on 11 Dec: ignition on a handful of positions, the odometer (metres) on all of them.
    const row = (minute: number, speed: number, lat: number, odometer: number, extra: string[] = []) => ({
      id: 5000 + minute, device_id: 42, raw_time: toAccountTime(Date.parse(FROM) + minute * 60_000, setup), speed, latitude: lat, longitude: 32.5,
      other_arr: [`totaldistance: ${odometer}`, ...extra]
    });
    const drive = Array.from({ length: 21 }, (_, i) => row(10 + i, 50, 0.3 + i * 0.005, 1000 + i * 600));
    const items = [row(0, 0, 0.3, 1000, ["ignition: false"]), ...drive, row(40, 0, 0.4, 13000), row(60, 0, 0.4, 13000, ["ignition: false"])];
    const points = parseHistory({ items: [{ status: 1, items }] }, "42", setup);
    const trips = streamaxTrips(points, "Truck One", VIVITEL_TRIP_RULES);
    expect(trips).toHaveLength(1);
    expect(trips[0].distance).toBe(12000);
  });

  it("takes positions under the platform's internal number of this device, and of no other", () => {
    const setup = { offsetMinutes: 180, kphPerUnit: 1 } as any;
    const row = (device_id: number, minute: string) => ({ id: 1, device_id, raw_time: `2026-12-11 19:${minute}:00`, speed: 57, latitude: -6, longitude: 35 });
    const body = (id: number) => ({ device: { id, traccar_device_id: 4111 }, items: [{ status: 1, items: [row(4111, "56"), row(4094, "57")] }] });
    expect(parseHistory(body(4105), "4105", setup).map((point) => point.fixTime)).toEqual(["2026-12-11T16:56:00.000Z"]);
    expect(parseHistory(body(4094), "4105", setup)).toEqual([]);
  });

  it("lists only this camera's events", async () => {
    const events = (await ask(`/api/reports/events?deviceId=${id}&type=deviceOverspeed&${period}`)).body;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ deviceId: id, eventTime: "2026-12-01T06:20:00.000Z", attributes: { speedKph: 91 } });
  });
});

describe("who may read it", () => {
  it("answers nothing for a camera outside the caller's database or sites", async () => {
    expect((await ask(`/api/reports/route?deviceId=${streamaxHistoryId(99)}&${period}`)).body).toEqual([]);
    expect((await ask(`/api/reports/route?deviceId=${id}&${period}`, { linkedAssets: async () => [] })).body).toEqual([]);
    expect(await answerStreamaxHistory(deps({ linkedAssets: async () => [] }), "route", new URLSearchParams(`deviceId=${id}&${period}`))).toBeNull();
    expect(asked).toEqual([]);
  });

  it("answers nothing once the device belongs to someone else on the platform", async () => {
    expect((await ask(`/api/reports/route?deviceId=${id}&${period}`, { stillLinked: async () => false })).body).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("leaves requests about other devices to Traccar, and sends it only its own ids", async () => {
    expect(await ask(`/api/reports/route?deviceId=7&${period}`)).toBeNull();
    const mixed = await ask(`/api/reports/route?deviceId=7&deviceId=${id}&${period}`);
    expect(new URLSearchParams(mixed.path.split("?")[1]).getAll("deviceId")).toEqual(["7"]);
    expect(mixed.rows.length).toBeGreaterThan(0);
  });
});

describe("settings from Vivi", () => {
  const source = (binding: object) => ({ groups: [], notificationBindings: [{ site: "Depot", monitoredEvents: ["Ignition On"], ...binding }] });

  it("follows the assets chosen on an alert, as the page saves them", () => {
    expect(monitoredNames(truck, source({ selectedAssets: ["Truck One - UA 1"] }))).toEqual(["Ignition On"]);
    expect(monitoredNames(truck, source({ selectedAssets: ["Truck Two - UA 2"] }))).toEqual([]);
    expect(monitoredNames(truck, source({ site: "Other site", selectedAssets: ["Truck One - UA 1"] }))).toEqual([]);
  });

  it("never takes a binding that names no asset: it belongs to another configuration group", () => {
    for (const binding of [{}, { selectedAssets: [] }, { selectedAssets: [""] }, { sendFor: "Drivers" }]) expect(monitoredNames(truck, source(binding))).toEqual([]);
  });

  it("never watches a location of another database or site", () => {
    const location = (geofenceId: number, tenant: string, site: string) => ({ id: geofenceId, name: "Yard", area: "CIRCLE (0.3 32.5, 100)", attributes: { viviTenantId: tenant, viviSite: site } });
    const alert = { type: "geofenceEnter", description: "Yard entered", attributes: { viviLocationAlertId: "a1", viviTenantId: "a:b:c", viviSite: "Depot", viviConfig: JSON.stringify({ parameters: { selectedLocations: ["Yard"] } }) } };
    const attached = [{ site: "Depot", selectedAssets: ["Truck One - UA 1"], monitoredEvents: ["Yard entered"] }];
    const wanted = (geofences: object[], notificationBindings: object[] = attached) => desiredStreamaxSettings(truck, {
      tenantId: "a:b:c", groups: [], notificationBindings, locationBindings: [], library: [], traccarNotifications: [alert], traccarGeofences: geofences, kphPerUnit: 1
    }).areas.map((area) => area.id);
    expect(wanted([location(1, "x:y:z", "Depot"), location(2, "a:b:c", "Other site"), location(3, "a:b:c", "Depot")])).toEqual([3]);
    expect(wanted([location(1, "x:y:z", "Depot")])).toEqual([]);
    // A location alert of the site that is not attached to this vehicle never reaches its camera.
    expect(wanted([location(3, "a:b:c", "Depot")], [])).toEqual([]);
  });

  it("draws a location once and again only when it changed", async () => {
    expect(parseArea("POLYGON ((0 0, 0 1, 1 1, 0 0))")).toMatchObject({ type: "polygon", polygon: [{}, {}, {}] });
    expect(parseArea("LINESTRING (0 0, 1 1)")).toBeNull();
    const calls: string[] = [];
    const options = { fetchImpl: (async (address: string) => {
      const path = new URL(address).pathname.replace("/api", "");
      calls.push(path);
      return json(path === "/get_geofences" ? { items: { geofences: [] }, status: 1 } : { item: { id: 5 }, status: 1 });
    }) as any };
    const area = { id: 3, name: "Yard", area: "CIRCLE (0.3 32.5, 100)" };
    const first = await ensureStreamaxGeofences(config, [area], {}, options);
    expect([first.ids.get(3), calls]).toEqual([5, ["/get_geofences", "/add_geofence"]]);
    await ensureStreamaxGeofences(config, [area], first.known, options);
    expect(calls).toHaveLength(2);
  });
});
