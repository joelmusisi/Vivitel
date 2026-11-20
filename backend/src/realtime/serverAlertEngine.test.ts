import { beforeEach, describe, expect, it, vi } from "vitest";

const dispatch = vi.fn(async () => ({ dispatched: true, emailed: 1 }));
vi.mock("../shared/deviceAlertDispatch", () => ({ dispatchDeviceAlertEmailsForTraccarEvent: dispatch }));

const { ServerAlertEngine } = await import("./serverAlertEngine");
const { buildScopedKvKey } = await import("../shared/scopeIsolation");

const TENANT = "dealer:org:db";
const SITE = "Mmulu Company";
const IMEI = "356307042441013";

const kvWith = (entries: Record<string, string>) =>
  ({ get: async (key: string) => entries[key] ?? null, put: async () => undefined }) as unknown as KVNamespace;

const d1With = (tables: { assets: Array<Record<string, unknown>>; bindings: Array<Record<string, unknown>> }) =>
  ({
    prepare: (sql: string) => {
      const rows = /FROM assets/.test(sql)
        ? tables.assets.map((asset) => ({ tenantId: TENANT, data: JSON.stringify(asset) }))
        : tables.bindings.map((binding) => ({ data: JSON.stringify(binding) }));
      const statement = { all: async () => ({ results: rows }), bind: () => statement };
      return statement;
    }
  }) as unknown as D1Database;

const overSpeed = {
  description: "Mulu Over Speeding",
  availability: "Available",
  parameters: {
    conditions: [{ field: "Speed", operator: ">", value: "80" }],
    active: { enabled: true, userAlerts: { email: true, inApp: true } }
  }
};

const engineFor = (library: unknown[], bindings: Array<Record<string, unknown>>) =>
  new ServerAlertEngine(
    {
      ViviTEL: kvWith({
        [buildScopedKvKey("libraries:notification", TENANT, SITE)]: JSON.stringify({ items: library })
      }),
      VIVI_D1: d1With({ assets: [{ imei: IMEI, site: SITE, assetDescription: "SHACKMAN UA 432EC" }], bindings })
    },
    { routeStorage: false }
  );

const watching = [{ site: SITE, monitoredEvents: ["Mulu Over Speeding"], emailRecipients: [{ id: "u1", name: "Ops", email: "ops@example.com" }] }];

// Recent fixes: saved episode state older than 7 days is dropped, so a fixed date goes stale.
const BASE_MS = Date.now() - 10 * 60_000;
const at = (second: number, speedKph: number) => ({
  deviceId: 7,
  fixTime: new Date(BASE_MS + second * 1000).toISOString(),
  speed: speedKph / 1.852,
  attributes: {}
});

describe("server alert engine", () => {
  beforeEach(() => dispatch.mockClear());

  it("sends a custom alert once per episode when an alert on the site watches it", async () => {
    const engine = engineFor([overSpeed], watching);
    const device = { uniqueId: IMEI };
    await engine.onPosition(at(0, 60), device);
    await engine.onPosition(at(30, 95), device);
    await engine.onPosition(at(60, 100), device);
    await engine.onPosition(at(90, 40), device);
    await engine.onPosition(at(120, 90), device);

    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(dispatch.mock.calls[0][1]).toMatchObject({
      tenantId: TENANT,
      serverRule: true,
      notificationName: "Mulu Over Speeding",
      traccarEvent: { deviceId: 7, attributes: { alarm: "Mulu Over Speeding", speedKph: 95 } }
    });
  });

  it("sends nothing when the row's active message is off", async () => {
    const silent = { ...overSpeed, parameters: { ...overSpeed.parameters, active: { enabled: false } } };
    const engine = engineFor([silent], watching);
    await engine.onPosition(at(0, 120), { uniqueId: IMEI });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("does nothing when no alert with people added watches the rule", async () => {
    const engine = engineFor([overSpeed], [{ site: SITE, monitoredEvents: ["Mulu Over Speeding"] }]);
    await engine.onPosition(at(0, 120), { uniqueId: IMEI });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("leaves built-in events (ignition, geofence) to Traccar", async () => {
    const ignition = {
      description: "Ignition On",
      availability: "Available",
      parameters: { conditions: [{ field: "Ignition", operator: "is", value: "true" }] }
    };
    const engine = engineFor([ignition], [{ ...watching[0], monitoredEvents: ["Ignition On"] }]);
    await engine.onPosition({ ...at(0, 0), attributes: { ignition: true } }, { uniqueId: IMEI });
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe("cron runner", () => {
  beforeEach(() => dispatch.mockClear());

  it("keeps episode state between runs, fires once, and only writes when it changes", async () => {
    const { runServerAlertRules } = await import("./serverAlertEngine");
    const stored: Record<string, string> = {
      [buildScopedKvKey("libraries:notification", TENANT, SITE)]: JSON.stringify({ items: [overSpeed] })
    };
    let writes = 0;
    const env = {
      ViviTEL: {
        get: async (key: string) => stored[key] ?? null,
        put: async (key: string, value: string) => {
          writes += 1;
          stored[key] = value;
        }
      } as unknown as KVNamespace,
      VIVI_D1: d1With({ assets: [{ imei: IMEI, site: SITE }], bindings: watching })
    };
    const traccarAt = (second: number, speedKph: number) => async (path: string) =>
      path.startsWith("/api/devices")
        ? { ok: true, body: [{ id: 7, uniqueId: IMEI }] }
        : { ok: true, body: [at(second, speedKph)] };

    expect((await runServerAlertRules(env, traccarAt(0, 100))).fired).toBe(1);
    expect((await runServerAlertRules(env, traccarAt(120, 110))).fired).toBe(0);
    const writesAfterStillSpeeding = writes;
    expect((await runServerAlertRules(env, traccarAt(120, 110))).fired).toBe(0);
    expect(writes).toBe(writesAfterStillSpeeding);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("catches speeding that ended before the cron ran, from the device's fixes since the last run", async () => {
    const { runServerAlertRules } = await import("./serverAlertEngine");
    const stored: Record<string, string> = {
      [buildScopedKvKey("libraries:notification", TENANT, SITE)]: JSON.stringify({ items: [overSpeed] })
    };
    const env = {
      ViviTEL: {
        get: async (key: string) => stored[key] ?? null,
        put: async (key: string, value: string) => {
          stored[key] = value;
        }
      } as unknown as KVNamespace,
      VIVI_D1: d1With({ assets: [{ imei: IMEI, site: SITE }], bindings: watching })
    };
    // Latest fix is slow; the 95 km/h burst 40 s earlier is only in the history.
    const traccar = async (path: string) =>
      path.startsWith("/api/devices")
        ? { ok: true, body: [{ id: 7, uniqueId: IMEI }] }
        : path.includes("deviceId=7")
          ? { ok: true, body: [at(20, 95), at(40, 30), at(10, 50)] }
          : { ok: true, body: [at(60, 30)] };

    expect((await runServerAlertRules(env, traccar)).fired).toBe(1);
    // The next run sees the same window again and does not send twice.
    expect((await runServerAlertRules(env, traccar)).fired).toBe(0);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });
});

describe("buzzer / relay actions from rules", () => {
  beforeEach(() => dispatch.mockClear());

  it("sounds the buzzer after its delay, holds it while true, switches it off when cleared", async () => {
    const sent: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        sent.push(JSON.parse(String(init?.body ?? "{}"))?.attributes?.data);
        return new Response("{}", { status: 200 });
      })
    );
    const rule = {
      ...overSpeed,
      parameters: {
        ...overSpeed.parameters,
        actions: {
          buzzer: { enabled: true, delay: { hours: "0", minutes: "0", seconds: "30" }, duration: "Sound buzzer continuously when the condition is true" },
          relayOne: { enabled: true, delay: { hours: "0", minutes: "0", seconds: "0" }, duration: "Turn the relay drive on for 2 seconds" }
        }
      }
    };
    const rows: Record<string, unknown[]> = {
      assets: [{ imei: IMEI, site: SITE, configGroup: "Trucks" }],
      notifications: watching,
      devices: [{ name: "FMB", site: SITE, advancedSettings: { buzzerEnabled: true } }],
      configuration_groups: [{ name: "Trucks", site: SITE, deviceBinding: "FMB" }]
    };
    const db = {
      prepare: (sql: string) => {
        let args: unknown[] = [];
        const statement = {
          bind: (...values: unknown[]) => {
            args = values;
            return statement;
          },
          all: async () => {
            const key = /FROM assets/.test(sql) ? "assets" : /configuration_groups/.test(sql) ? "configuration_groups" : String(args[1]);
            const list = rows[key] ?? [];
            return { results: list.map((row) => (key === "assets" ? { tenantId: TENANT, data: JSON.stringify(row) } : { data: JSON.stringify(row) })) };
          }
        };
        return statement;
      }
    } as unknown as D1Database;
    const engine = new ServerAlertEngine(
      {
        ViviTEL: kvWith({ [buildScopedKvKey("libraries:notification", TENANT, SITE)]: JSON.stringify({ items: [rule] }) }),
        VIVI_D1: db,
        TRACCAR_BASE_URL: "https://traccar.test",
        TRACCAR_TOKEN: "t"
      } as any,
      { routeStorage: false }
    );
    const device = { uniqueId: IMEI };
    await engine.onPosition(at(0, 100), device);
    await engine.onPosition(at(20, 100), device);
    await engine.onPosition(at(40, 100), device);
    await engine.onPosition(at(50, 100), device);
    await engine.onPosition(at(60, 30), device);

    // Relay 1 is not allowed by this binding (no relay opt-in); the buzzer is.
    expect(sent).toEqual(["setdigout ?1", "setdigout ?0"]);
    vi.unstubAllGlobals();
  });

  it("a built-in default (Power Disconnected) drives the buzzer and both relays and sends the alert", async () => {
    const sent: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        sent.push(JSON.parse(String(init?.body ?? "{}"))?.attributes?.data);
        return new Response("{}", { status: 200 });
      })
    );
    // The stored row predates the default: unavailable, no conditions. Only the user's choices are kept.
    const stored = {
      description: "Power Disconnected",
      type: "System",
      availability: "Unavailable",
      parameters: {
        active: { enabled: true, userAlerts: { email: true, inApp: true } },
        actions: {
          buzzer: { enabled: true, duration: "Sound the buzzer for 5 seconds" },
          relayOne: { enabled: true, duration: "Turn the relay drive on for 2 seconds" },
          relayTwo: { enabled: true, delay: { hours: "0", minutes: "0", seconds: "30" }, duration: "Turn the relay drive on for 3 seconds" }
        }
      }
    };
    const rows: Record<string, unknown[]> = {
      assets: [{ imei: IMEI, site: SITE, configGroup: "Trucks" }],
      notifications: [{ site: SITE, monitoredEvents: ["Power Disconnected"], emailRecipients: [{ id: "u1", name: "Ops", email: "ops@example.com" }] }],
      devices: [{ name: "FMB", site: SITE, advancedSettings: { buzzerEnabled: true, relayAlertsEnabled: true } }],
      configuration_groups: [{ name: "Trucks", site: SITE, deviceBinding: "FMB" }]
    };
    const db = {
      prepare: (sql: string) => {
        let args: unknown[] = [];
        const statement = {
          bind: (...values: unknown[]) => {
            args = values;
            return statement;
          },
          all: async () => {
            const key = /FROM assets/.test(sql) ? "assets" : /configuration_groups/.test(sql) ? "configuration_groups" : String(args[1]);
            const list = rows[key] ?? [];
            return { results: list.map((row) => (key === "assets" ? { tenantId: TENANT, data: JSON.stringify(row) } : { data: JSON.stringify(row) })) };
          }
        };
        return statement;
      }
    } as unknown as D1Database;
    const engine = new ServerAlertEngine(
      {
        ViviTEL: kvWith({ [buildScopedKvKey("libraries:notification", TENANT, SITE)]: JSON.stringify({ items: [stored] }) }),
        VIVI_D1: db,
        TRACCAR_BASE_URL: "https://traccar.test",
        TRACCAR_TOKEN: "t"
      } as any,
      { routeStorage: false }
    );
    const device = { uniqueId: IMEI };
    const fix = (second: number, attributes: Record<string, unknown>) => ({
      deviceId: 7,
      fixTime: new Date(BASE_MS + second * 1000).toISOString(),
      speed: 0,
      attributes
    });
    expect(await engine.onPosition(fix(0, { power: 13.6 }), device)).toBe(0);
    expect(sent).toEqual([]);

    // Supply drops: alert sent once, buzzer and relay 1 at once, relay 2 after its 30 s delay.
    expect(await engine.onPosition(fix(10, { power: 0.2, alarm: "powerCut" }), device)).toBe(1);
    expect(sent).toEqual(["setdigout ?1 0 5", "setdigout 1? 2"]);
    await engine.onPosition(fix(45, { power: 0.2 }), device);
    expect(sent).toEqual(["setdigout ?1 0 5", "setdigout 1? 2", "setdigout ?1 0 3"]);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]?.[1]).toMatchObject({ notificationName: "Power Disconnected" });
    vi.unstubAllGlobals();
  });
});
