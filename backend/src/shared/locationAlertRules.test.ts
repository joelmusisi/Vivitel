import { afterEach, describe, expect, it, vi } from "vitest";
import { eventSpeedLimitKph, locationRulesForEvent, readLocationAlertScope } from "./locationAlertRules";

const sent: Array<{ to: string; subject: string }> = [];
vi.mock("./alertEmailDelivery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./alertEmailDelivery")>()),
  isAlertTooOldToEmail: () => false,
  createRecipientEmailResolver: () => async (person: { email?: string }) => String(person.email ?? ""),
  sendAlertEmailOnce: vi.fn(async (_env: unknown, input: { to: string; subject: string }) => {
    sent.push({ to: input.to, subject: input.subject });
    return { sent: true };
  })
}));
vi.mock("./alertMapImage", () => ({ buildAlertMapAttachment: async () => null }));

const TENANT = "dealer:org:db";
const SITE = "Mmulu Company";

const overSpeedAlert = (description: string, extra: Record<string, unknown> = {}) => ({
  traccarType: "deviceOverspeed",
  description,
  delivery: { email: true, inApp: false, sms: false },
  locationAlert: true,
  tenantId: TENANT,
  deviceIds: [7],
  selectedLocations: ["mulu depot"],
  speedKph: 60,
  ...extra
});

describe("locationRulesForEvent", () => {
  const event = { tenantId: TENANT, deviceId: 7, type: "deviceOverspeed", geofenceId: 4, geofenceName: "Mulu Depot", attributes: { speed: 40 } };

  it("keeps a location alert for its device, location and speed", () => {
    expect(locationRulesForEvent([overSpeedAlert("OVER SPEEDING SERVER SIDE")], event)).toHaveLength(1);
  });

  it("drops it for another device, tenant, location, or a speed below the alert's", () => {
    const rule = overSpeedAlert("OVER SPEEDING SERVER SIDE");
    expect(locationRulesForEvent([rule], { ...event, deviceId: 8 })).toEqual([]);
    expect(locationRulesForEvent([rule], { ...event, tenantId: "dealer:org:other" })).toEqual([]);
    expect(locationRulesForEvent([rule], { ...event, geofenceId: 0, geofenceName: "" })).toEqual([]);
    expect(locationRulesForEvent([rule], { ...event, attributes: { speed: 20 } })).toEqual([]);
  });

  it("never filters library rules", () => {
    const library = { traccarType: "deviceOverspeed", description: "Over speeding" };
    expect(locationRulesForEvent([library], { ...event, deviceId: 99 })).toEqual([library]);
  });

  it("reads the scope Location Alerts stores on the Traccar notification", () => {
    expect(
      readLocationAlertScope({ viviLocationAlertId: "la-1", viviTenantId: TENANT, viviSite: SITE, viviDeviceIds: "7,9", viviSpeedKph: 60 })
    ).toEqual({ locationAlert: true, tenantId: TENANT, site: SITE, deviceIds: [7, 9], speedKph: 60 });
    expect(readLocationAlertScope({ viviLibraryId: "notification:1" })).toEqual({});
  });
});

describe("location alert email", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    sent.length = 0;
  });

  it("emails a location over-speed alert even with a second location alert of the same type on the site", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const path = new URL(url).pathname;
        const body =
          path === "/api/devices"
            ? [{ id: 7, uniqueId: "356307042441013", name: "UA 432EC" }]
            : path === "/api/geofences"
              ? [{ id: 4, name: "Mulu Depot" }, { id: 5, name: "Kampala Road" }]
              : path === "/api/positions"
                ? [{ deviceId: 7, latitude: 0.3, longitude: 32.5, speed: 40 }]
                : [];
        return new Response(JSON.stringify(body), { status: 200 });
      })
    );
    const bindings = [
      {
        name: "Location alert: OVER SPEEDING SERVER SIDE",
        site: SITE,
        monitoredEvents: ["OVER SPEEDING SERVER SIDE"],
        emailRecipients: [{ id: "u1", name: "Owner", email: "owner@example.com" }]
      },
      {
        name: "Location alert: Location Speed Monitoring",
        site: SITE,
        monitoredEvents: ["Location Speed Monitoring"],
        emailRecipients: [{ id: "u2", name: "Ops", email: "ops@example.com" }]
      }
    ];
    const asset = { imei: "356307042441013", site: SITE, assetDescription: "SHACKMAN UA 432EC" };
    const env = {
      TRACCAR_BASE_URL: "https://traccar.test",
      ViviTEL: { get: async () => null, put: async () => undefined } as unknown as KVNamespace,
      VIVI_D1: {
        prepare: (sql: string) => {
          const rows = /FROM assets/.test(sql)
            ? [{ data: JSON.stringify(asset) }]
            : bindings.map((binding) => ({ data: JSON.stringify(binding) }));
          const statement = { all: async () => ({ results: rows }), bind: () => statement };
          return statement;
        }
      } as unknown as D1Database
    };
    const { dispatchDeviceAlertEmailsForTraccarEvent } = await import("./deviceAlertDispatch");
    const result = await dispatchDeviceAlertEmailsForTraccarEvent(env as any, {
      tenantId: TENANT,
      traccarEvent: {
        id: 501,
        type: "deviceOverspeed",
        eventTime: new Date().toISOString(),
        deviceId: 7,
        geofenceId: 4,
        attributes: { speed: 40 }
      } as any,
      rules: [
        overSpeedAlert("OVER SPEEDING SERVER SIDE"),
        // Same type and device, but set on another location: must not send.
        overSpeedAlert("Location Speed Monitoring", { selectedLocations: ["kampala road"] })
      ] as any
    });
    expect(result.dispatched).toBe(true);
    expect(sent.map((item) => item.to)).toEqual(["owner@example.com"]);
  });
});

describe("the speed limit shown with an event", () => {
  const row = { parameters: { conditions: [{ field: "Road speed", operator: ">", value: "80" }] } };
  it("is the zone's limit in km/h, else the limit of the library event", () => {
    expect(eventSpeedLimitKph({ speedLimit: 43.1976 })).toBe(80);
    expect(eventSpeedLimitKph({ speedLimit: 10.79913606911447 }, row)).toBe(20);
    expect(eventSpeedLimitKph({}, row)).toBe(80);
    expect(eventSpeedLimitKph({}, { parameters: { conditions: [{ field: "Speed", operator: "<", value: "5" }] } })).toBeUndefined();
    expect(eventSpeedLimitKph({})).toBeUndefined();
  });
});
