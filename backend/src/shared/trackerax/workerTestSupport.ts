/**
 * Runs the real Worker in tests with a fake storage server. Nothing here reaches the network:
 * every outgoing request is recorded, and only the fake storage host gives a useful answer.
 */

export const STORAGE_ORIGIN = "https://storage.test";
export const TRACCAR_ORIGIN = "http://traccar.test";
export const API_KEY = "test-key";

export type OutgoingCall = { url: string; method: string; body: string };

export type WorkerRunOptions = {
  path: string;
  method?: string;
  /** Regional host the browser is on. */
  host?: string;
  headers?: Record<string, string>;
  body?: unknown;
  env?: Record<string, unknown>;
  /** Tenants that already own the looked-up IMEI. */
  imeiTenants?: string[];
  /** Assets stored for the request's tenant. */
  assets?: Record<string, unknown>[];
  groups?: Record<string, unknown>[];
  /** Device bindings. */
  bindings?: Record<string, unknown>[];
  /** Keeps assets that are saved for the first time. */
  storeNewAssets?: boolean;
  /** Makes the storage server fail for assets, groups and bindings. */
  storageDown?: boolean;
  /** Answers for hosts other than storage (TrackeraX). */
  upstream?: (url: URL, call: OutgoingCall) => Response | Promise<Response> | undefined;
  /** Answers SQL from a test database; undefined keeps the built-in answers. */
  sqlRows?: (sql: string, params: unknown[]) => unknown[] | undefined;
  /** Dealers, databases and sites. */
  hierarchy?: unknown;
  /** Stored values the Worker finds at the start, for example a signed-in session. */
  storedValues?: Record<string, string>;
  /** Runs the scheduled job instead of a request. */
  scheduled?: boolean;
};

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export async function runWorker(worker: any, options: WorkerRunOptions) {
  const calls: OutgoingCall[] = [];
  const bridge: string[] = [];
  const kv = new Map<string, string>(Object.entries(options.storedValues ?? {}));
  const imeiTenants = options.imeiTenants ?? [];

  const assets = options.assets ?? [];

  const sqlResult = (statement: any) => {
    const sql = String(statement?.sql ?? "");
    const own = options.sqlRows?.(sql, statement?.params ?? []);
    if (own) return { success: true, meta: { changes: 0 }, results: own };
    const results = /SELECT DISTINCT tenant_id AS tenantId FROM assets WHERE data LIKE '%"platformSync":"pending"%'/i.test(sql)
      ? assets.some((asset) => asset.platformSync === "pending") ? [{ tenantId: "a:b:c" }] : []
      : /SELECT DISTINCT tenant_id AS tenantId FROM assets WHERE data LIKE '%"devicePlatform"/i.test(sql)
      ? assets.some((asset) => asset.devicePlatform === "streamax") ? [{ tenantId: "a:b:c" }] : []
      : /SELECT tenant_id FROM assets WHERE data LIKE/i.test(sql)
      ? imeiTenants.map((tenant_id) => ({ tenant_id }))
      : /SELECT .*data.* FROM assets/i.test(sql)
        ? assets.map((asset) => ({ id: asset.id, data: JSON.stringify(asset) }))
        : [];
    return { success: true, meta: { changes: 0 }, results };
  };

  const storage = (url: URL, body: any) => {
    if (url.pathname === "/operational/kv" && body) {
      kv.set(String(body.key), String(body.value));
      return jsonResponse({ ok: true });
    }
    if (url.pathname === "/operational/kv") return jsonResponse({ value: kv.get(url.searchParams.get("key") ?? "") ?? null });
    if (url.pathname === "/operational/kv/list") return jsonResponse({ keys: [], list_complete: true, cursor: "" });
    if (url.pathname === "/operational/hierarchy" && options.hierarchy && !body) return jsonResponse({ hierarchy: options.hierarchy });
    if (url.pathname.startsWith("/operational/sql")) {
      if (Array.isArray(body?.statements)) return jsonResponse({ results: body.statements.map(sqlResult) });
      return jsonResponse({ ...sqlResult(body), count: 0, duration: 0 });
    }
    if (options.storageDown && url.pathname.startsWith("/d1/")) return jsonResponse({ error: "down" }, 503);
    if (url.pathname === "/d1/assets" && body) {
      const stored = assets.find((asset) => asset.id === body.id);
      if (stored) Object.assign(stored, body);
      else if (options.storeNewAssets) assets.push(body);
      return jsonResponse({ stored: true, id: body.id, asset: stored ?? body });
    }
    if (url.pathname === "/d1/configuration-groups") {
      return jsonResponse({ groups: options.groups ?? [] });
    }
    if (url.pathname === "/d1/bindings") {
      const notifications = url.searchParams.get("type") === "notifications";
      return jsonResponse({ bindings: (options.bindings ?? []).filter((binding) => Array.isArray(binding.monitoredEvents) === notifications) });
    }
    if (url.pathname.startsWith("/d1/")) return jsonResponse({ assets });
    if (url.pathname === "/operational/realtime/state") return jsonResponse(body ? { stored: true } : { value: null });
    if (url.pathname === "/device/push-settings") return jsonResponse({ queued: true, id: "queue-1" });
    return body ? jsonResponse({ ok: true }) : jsonResponse({ error: "not found" }, 404);
  };

  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = new URL(String(input?.url ?? input));
    const text = init?.body ? await new Response(init.body).text() : "";
    const call = { url: url.toString(), method: String(init?.method ?? input?.method ?? "GET"), body: text };
    calls.push(call);
    if (url.origin === STORAGE_ORIGIN) return storage(url, text ? JSON.parse(text) : null);
    return (await options.upstream?.(url, call)) ?? jsonResponse({ error: "offline" }, 503);
  }) as typeof fetch;

  const pending: Promise<unknown>[] = [];
  const host = options.host ?? "api.vivitelematics.ca";
  const method = options.method ?? (options.body === undefined ? "GET" : "POST");
  try {
    const env = {
        API_KEY,
        VPS_ORIGIN: STORAGE_ORIGIN,
        TRACCAR_WEBHOOK_SECRET: "hook-secret",
        GPSIOT_FORWARD_TOKEN: "gps-token",
        TRACCAR_BASE_URL: TRACCAR_ORIGIN,
        TRACCAR_TOKEN: "traccar-token",
        DEFAULT_TENANT_ID: "west-africa",
        ViviTEL: {},
        VIVI_D1: {
          prepare: () => {
            throw new Error("Tests never use Cloudflare D1.");
          }
        },
        TRACCAR_SOCKET_BRIDGE: {
          idFromName: (name: string) => name,
          get: () => ({
            fetch: async (request: any) => {
              bridge.push(String(request?.url ?? request));
              return jsonResponse({ ok: true });
            }
          })
        },
        ...(options.env ?? {})
      };
    const ctx = { waitUntil: (work: Promise<unknown>) => void pending.push(Promise.resolve(work).catch(() => undefined)), passThroughOnException() {} };
    if (options.scheduled) {
      await worker.scheduled({}, env, ctx);
      await Promise.all(pending);
      return { status: 0, body: null as any, raw: "", calls, bridge, kv };
    }
    const response: Response = await worker.fetch(
      new Request(`https://${host}${options.path}`, {
        method,
        headers: { "content-type": "application/json", origin: `https://${host}`, ...(options.headers ?? {}) },
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) })
      }),
      env,
      ctx
    );
    const raw = await response.text();
    await Promise.all(pending);
    let body: any = raw;
    try {
      body = JSON.parse(raw);
    } catch {
      // Empty or plain-text answer.
    }
    return { status: response.status, body, raw, calls, bridge, kv };
  } finally {
    globalThis.fetch = realFetch;
  }
}
