import { afterEach, describe, expect, it, vi } from "vitest";
import { dispatchDeviceAlertEmailsForTraccarEvent } from "./deviceAlertDispatch";
import { alertSelectionAllows } from "./siteNotificationScope";
import { sendStreamaxEventAlerts } from "./trackerax/eventAlerts";
import { readSettingsState } from "./trackerax/settings";

const sent: string[] = [];
vi.mock("./alertEmailDelivery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./alertEmailDelivery")>()),
  createRecipientEmailResolver: () => async (person: { email?: string }) => String(person.email ?? ""),
  sendAlertEmailOnce: vi.fn(async (_env: unknown, input: { to: string }) => {
    sent.push(input.to);
    return "sent";
  })
}));
vi.mock("./alertMapImage", () => ({ buildAlertMapAttachment: async () => null }));

const asset = { id: "truck-1", imei: "356307042441013", site: "Depot", assetDescription: "Shacman", registration: "UA 432EC", driverName: "Jane" };
const library = { items: [{ description: "Ignition On", availability: "Available", parameters: { active: { enabled: true } } }] };

const envWith = (binding: object) => {
  const bindings = [{ site: "Depot", monitoredEvents: ["Ignition On"], emailRecipients: [{ id: "contact-1", email: "owner@example.com" }], ...binding }];
  return {
    TRACCAR_BASE_URL: "https://traccar.test",
    ViviTEL: { get: async (key: string) => (/libraries:notification/.test(key) ? JSON.stringify(library) : null), put: async () => undefined },
    VIVI_D1: {
      prepare: (sql: string) => {
        const rows = (/FROM assets/.test(sql) ? [asset] : bindings).map((row) => ({ data: JSON.stringify(row) }));
        const statement = { all: async () => ({ results: rows }), bind: () => statement };
        return statement;
      }
    }
  } as any;
};
const ignitionOn = (binding: object) => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify(/devices/.test(url) ? [{ id: 7, uniqueId: asset.imei, name: "UA 432EC" }] : []))));
  return dispatchDeviceAlertEmailsForTraccarEvent(envWith(binding), {
    tenantId: "a:b:c", rules: [], traccarEvent: { id: 1, type: "ignitionOn", eventTime: new Date().toISOString(), deviceId: 7, attributes: {} }
  });
};

afterEach(() => {
  sent.length = 0;
  vi.unstubAllGlobals();
});

describe("alerts limited to chosen assets", () => {
  it("emails for an asset chosen on the alert page, which saves description and registration", async () => {
    await ignitionOn({ selectedAssets: ["Shacman - UA 432EC"] });
    expect(sent).toEqual(["owner@example.com"]);
  });

  it("stays silent for an asset that was not chosen", async () => {
    await ignitionOn({ selectedAssets: ["Shacman - UA 999XX"] });
    expect(sent).toEqual([]);
  });

  it("finds the asset by older names and after its description changed", () => {
    for (const name of ["Shacman", "ua 432ec", "Old name - UA 432EC"]) expect(alertSelectionAllows({ selectedAssets: [name] }, asset, "Jane")).toBe(true);
    expect(alertSelectionAllows({ selectedAssets: ["Other"] }, asset, "Jane")).toBe(false);
  });

  it("uses the list that 'Send alert for' names", () => {
    const both = { selectedAssets: ["Shacman - UA 432EC"], selectedDrivers: ["John"] };
    expect(alertSelectionAllows({ ...both, sendFor: "Assets" }, asset, "Jane")).toBe(true);
    expect(alertSelectionAllows({ ...both, sendFor: "Drivers" }, asset, "Jane")).toBe(false);
    expect(alertSelectionAllows({ ...both, sendFor: "Assets with drivers" }, asset, "Jane")).toBe(false);
    expect(alertSelectionAllows({ selectedAssets: ["Other"], selectedDrivers: ["Jane"], sendFor: "Drivers" }, asset, "Jane")).toBe(true);
  });
});

describe("events of a Streamax camera", () => {
  const now = Date.now();
  const event = (id: number, device = "42") => ({
    id, platformDeviceId: device, type: "ignition_on", alertName: "VIVI:42:ignition_on", alertType: "ignition_on", title: "", timeMs: now - 60_000, latitude: null, longitude: null,
    speedKph: null, course: null, address: "", geofenceId: 0, geofenceName: "", hasClip: false
  });
  const owners = () => {
    const settings = readSettingsState(null);
    settings.devices["42"] = { signature: "", notApplied: [], specs: [{ key: "ignition_on", type: "ignition_on", fields: {}, names: ["Ignition On"] }] as any };
    return new Map([["42", { tenantId: "a:b:c", env: envWith({ selectedAssets: ["Shacman - UA 432EC"] }), asset, settings }]]);
  };

  it("emails each event once, and never one of another customer's device", async () => {
    const first = await sendStreamaxEventAlerts([event(10), event(11, "99")], owners(), null, now);
    expect(first).toMatchObject({ sent: 1, cursor: { id: 11, retry: [] } });
    await sendStreamaxEventAlerts([event(10)], owners(), first.cursor, now);
    expect(sent).toEqual(["owner@example.com"]);
  });
});
