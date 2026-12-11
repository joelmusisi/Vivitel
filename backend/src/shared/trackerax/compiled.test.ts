import { describe, expect, it } from "vitest";
import worker from "../../worker";
import { compiledSettingsKey, settingsStateKey } from "./settings";
import { API_KEY, STORAGE_ORIGIN, TRACCAR_ORIGIN, runWorker, type OutgoingCall } from "./workerTestSupport";

/** Only what a user compiled to a camera is on it, through the real Worker and its scheduled job. */
const PLATFORM = "https://gps.trackerax.com";
const ID = "00D203TEST";
const env = { TRACKERAX_ENABLED: "true", TRACKERAX_API_HASH: "secret-account-key", DEVICE_ROUTING_ENABLED: "true" };
const asset = { id: "truck-1", registration: "ABC 123", imei: ID, site: "Depot", configGroup: "g1", devicePlatform: "streamax", platformDeviceId: "42", platformImei: ID, dealer: "D", organisation: "O", database: "B", hierarchyNamingVersion: "2" };
const bindingsWith = (events: string[]) => [
  { id: "d", name: "d", site: "Depot", deviceType: "Streamax AD Plus" },
  { id: "n1", name: "n1", site: "Depot", monitoredEvents: events },
  // Another group's binding on the same site, as the bindings page saves it: without assets.
  { id: "n2", name: "n2", site: "Depot", monitoredEvents: ["VIVI Seatbelt"] }
];

function setup(groupExtra: object = {}, alerts: Array<Record<string, unknown>> = []) {
  const stored: Record<string, string> = {};
  const json = (body: unknown) => new Response(JSON.stringify(body));
  const upstream = (url: URL, call: OutgoingCall) => {
    if (url.origin === TRACCAR_ORIGIN) return json([]);
    if (url.origin !== PLATFORM) return undefined;
    const path = url.pathname.replace("/api", "");
    const body = call.body ? JSON.parse(call.body) : {};
    if (path === "/get_alerts") return json({ status: 1, items: { alerts } });
    if (path === "/add_alert") alerts.push({ id: alerts.length + 1, ...body });
    if (path === "/edit_alert") Object.assign(alerts.find((alert) => alert.id === body.id)!, body);
    if (path === "/change_active_alert") alerts.find((alert) => alert.id === body.id)!.active = body.active;
    if (path === "/edit_setup_data") return json({ item: { utc_offset_minutes: 0, unit_of_distance: "km" } });
    if (path === "/get_devices_light") return json({ data: [{ id: 42, imei: ID, name: "ABC 123" }], pagination: {} });
    return json({ status: 1, items: { data: [] }, pagination: { last_page: 1 } });
  };
  const run = async (events: string[], options: object) => {
    const result = await runWorker(worker, {
      path: "/", host: "us.vivitelematics.ca", headers: { "x-api-key": API_KEY, "x-tenant-id": "a:b:c" }, env, assets: [{ ...asset }], upstream, storedValues: stored,
      bindings: bindingsWith(events), groups: [{ id: "g1", name: "g1", site: "Depot", deviceBinding: "d", notificationBinding: "n1", ...groupExtra }], ...options
    });
    for (const call of result.calls) {
      const url = new URL(call.url);
      if (url.origin !== STORAGE_ORIGIN || url.pathname !== "/operational/kv" || !call.body) continue;
      const { key, value } = JSON.parse(call.body);
      stored[key] = value;
    }
    return result;
  };
  return {
    alerts, stored,
    active: () => alerts.filter((alert) => Number(alert.active) === 1).map((alert) => alert.name),
    compile: (events: string[], payload: object = {}) => run(events, { path: "/device/push-settings", body: { imei: ID, payload } }),
    scheduled: (events: string[]) => run(events, { scheduled: true })
  };
}
const stateKey = (stored: Record<string, string>) => Object.keys(stored).find((key) => key.endsWith(settingsStateKey("a:b:c")));

describe("only what was compiled", () => {
  it("sends nothing to a camera nobody compiled, and switches off what it was given before", async () => {
    const camera = setup({}, [{ id: 1, name: "VIVI:42:dms_seatbelt", active: 1 }, { id: 2, name: "Made by hand", active: 1 }]);
    await camera.scheduled(["VIVI Smoking"]);
    expect(camera.active()).toEqual(["Made by hand"]);
    expect(camera.alerts).toHaveLength(2);
  });

  it("puts the group's own binding on the camera, and an edit of it only with the next compile", async () => {
    const camera = setup();
    expect((await camera.compile(["VIVI Smoking"])).status).toBe(200);
    expect(camera.active()).toEqual(["VIVI:42:dms_smoking"]);
    expect(Object.keys(camera.stored).some((key) => key.endsWith(compiledSettingsKey("a:b:c", "42")))).toBe(true);
    expect(stateKey(camera.stored)).toBeTruthy();

    await camera.scheduled(["VIVI Smoking", "VIVI Phone Distraction"]);
    expect(camera.active()).toEqual(["VIVI:42:dms_smoking"]);
    await camera.compile(["VIVI Phone Distraction"]);
    await camera.scheduled(["VIVI Phone Distraction"]);
    expect(camera.active()).toEqual(["VIVI:42:dms_phone"]);
  });

  it("keeps the alerts of a camera whose compile was accepted before these records existed", async () => {
    const camera = setup({ compileAcceptance: { assets: [{ imei: ID, accepted: true }] } });
    await camera.scheduled(["VIVI Smoking"]);
    await camera.scheduled(["VIVI Smoking", "VIVI Phone Distraction"]);
    expect(camera.active()).toEqual(["VIVI:42:dms_smoking"]);
    const refused = setup({ compileAcceptance: { assets: [{ imei: ID, accepted: false }, { imei: "OTHER", accepted: true }] } });
    await refused.scheduled(["VIVI Smoking"]);
    expect(refused.active()).toEqual([]);
  });

  it("does not take starting the intercom for a compile", async () => {
    const camera = setup();
    await camera.compile(["VIVI Smoking"], { intercom: { enabled: true } });
    expect(camera.active()).toEqual([]);
  });
});
