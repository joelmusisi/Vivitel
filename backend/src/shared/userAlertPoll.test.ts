import { afterEach, describe, expect, it, vi } from "vitest";
import { pollTraccarUserAlertsForAllTenants, type UserAlertDispatchEnv } from "./userAlertDispatch";

const memoryKv = () => {
  const store = new Map<string, string>();
  return {
    store,
    kv: {
      get: async (key: string) => store.get(key) ?? null,
      put: async (key: string, value: string) => {
        store.set(key, value);
      },
      delete: async (key: string) => {
        store.delete(key);
      },
      list: async () => ({ keys: [], list_complete: true })
    } as unknown as KVNamespace
  };
};

const assetsByTenant: Record<string, Array<Record<string, unknown>>> = {
  "tenant-a": [
    { registration: "UA 590EC", imei: "111" },
    { registration: "UA 427EC", traccarDeviceId: 12 }
  ],
  "tenant-b": [{ registration: "UB 001", imei: "333" }]
};

const d1 = {
  prepare: (sql: string) => ({
    bind: (tenantId: string) => ({
      all: async () => ({
        results: (assetsByTenant[tenantId] ?? []).map((asset) => ({ data: JSON.stringify(asset) }))
      })
    }),
    all: async () =>
      sql.includes("DISTINCT tenant_id")
        ? { results: Object.keys(assetsByTenant).map((tenantId) => ({ tenantId })) }
        : { results: [] }
  })
} as unknown as D1Database;

describe("pollTraccarUserAlertsForAllTenants", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("asks Traccar for events of each tenant's own devices only", async () => {
    const requested: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        requested.push(url);
        const path = new URL(url).pathname;
        const body =
          path === "/api/devices"
            ? [
                { id: 11, uniqueId: "111", name: "UA 590EC" },
                { id: 12, uniqueId: "222", name: "UA 427EC" },
                { id: 33, uniqueId: "333", name: "UB 001" }
              ]
            : [];
        return new Response(JSON.stringify(body), { status: 200 });
      })
    );
    const { kv } = memoryKv();
    const env = {
      ViviTEL: kv,
      VIVI_D1: d1,
      TRACCAR_BASE_URL: "https://traccar.test"
    } as unknown as UserAlertDispatchEnv;

    await pollTraccarUserAlertsForAllTenants(env, kv);

    const eventRequests = requested
      .filter((url) => url.includes("/api/reports/events"))
      .map((url) => new URL(url).searchParams.getAll("deviceId").sort());
    expect(eventRequests).toEqual([["11", "12"], ["33"]]);
  });
});
