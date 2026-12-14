/**
 * Walls between customers: two real accounts against the real worker and in-memory storage.
 * The VPS storage API is served from an in-memory SQLite database and KV map,
 * so nothing here reaches a real server.
 */
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import worker from "./worker";
import { RBAC_VPS_MIGRATION_MARKER_KEY, toPositionalSql } from "./shared/vpsWorkerStorage";
import { clearDemoAccessCache } from "./shared/demoAccess";
import { callDesk } from "./shared/centralSupport";

const DAY = 24 * 60 * 60 * 1000;
const START = Date.parse("2026-11-01T09:00:00.000Z");
const ORIGIN = "https://vps.test";
const API = "https://us.vivitelematics.ca";
const API_KEY = "test-api-key";

const sqlite = new Database(":memory:");
const kv = new Map<string, string>();
const hierarchies = new Map<string, unknown>();
const mail: Array<{ to: string; subject: string }> = [];
let failResend = false;
const traccarCalls: string[] = [];
const devices = [
  { id: 1, uniqueId: "imei-ada", name: "Ada truck" },
  { id: 2, uniqueId: "imei-bob", name: "Bob truck" }
];
const outside: Request[] = [];
const supportCalls: Array<{ key: string; agent: any; search: string }> = [];
kv.set(RBAC_VPS_MIGRATION_MARKER_KEY, "1");

function runSql(rawSql: string, rawParams: unknown[]) {
  const { sql, params } = toPositionalSql(rawSql, rawParams);
  const stmt = sqlite.prepare(sql);
  const values = params.map((value) => (typeof value === "boolean" ? (value ? 1 : 0) : value === undefined ? null : value));
  if (stmt.reader) return { results: stmt.all(...values), meta: { changes: 0 } };
  const info = stmt.run(...values);
  return { results: [], meta: { changes: info.changes, last_row_id: Number(info.lastInsertRowid) } };
}

function d1Shim() {
  return {
    prepare(sql: string) {
      let params: unknown[] = [];
      const s: any = {
        bind(...values: unknown[]) {
          params = values;
          return s;
        },
        async all() {
          return { success: true, ...runSql(sql, params) };
        },
        async first(column?: string) {
          const row = (runSql(sql, params).results as any[])[0] ?? null;
          return column && row ? row[column] ?? null : row;
        },
        async run() {
          return { success: true, ...runSql(sql, params) };
        },
        async raw() {
          return (runSql(sql, params).results as any[]).map((row) => Object.values(row));
        }
      };
      return s;
    },
    async batch(statements: any[]) {
      return Promise.all(statements.map((statement) => statement.all()));
    },
    async exec(sql: string) {
      sqlite.exec(sql);
      return { count: 1, duration: 0 };
    }
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = input instanceof Request ? input : new Request(String(input), init);
  const url = new URL(request.url);
  if (url.origin === ORIGIN) {
    const body: any = request.method === "POST" || request.method === "PUT" ? await request.json().catch(() => ({})) : {};
    try {
      switch (url.pathname) {
        case "/operational/sql":
          return json(runSql(body.sql, body.params ?? []));
        case "/operational/sql/batch":
          return json({ results: (body.statements ?? []).map((s: any) => runSql(s.sql, s.params ?? [])) });
        case "/operational/sql/exec":
          sqlite.exec(body.sql);
          return json({ count: 1, duration: 0 });
        case "/operational/kv": {
          if (request.method === "POST") {
            kv.set(String(body.key), String(body.value));
            return json({ ok: true });
          }
          const key = url.searchParams.get("key") ?? "";
          return json({ value: kv.has(key) ? kv.get(key) : null, encoding: "text" });
        }
        case "/operational/hierarchy": {
          const region = request.headers.get("x-vivi-region") || "us";
          if (request.method === "PUT") {
            hierarchies.set(region, body.hierarchy);
            return json({ stored: true });
          }
          return json({ hierarchy: hierarchies.get(region) ?? null });
        }
        case "/operational/support/tickets":
          supportCalls.push({
            key: request.headers.get("x-api-key") ?? "",
            agent: JSON.parse(Buffer.from(request.headers.get("x-vivi-support-agent") ?? "", "base64").toString("utf8") || "null"),
            search: url.search
          });
          return json({ tickets: [], total: 0, counts: {} });
        case "/d1/assets":
        case "/operational/assets":
          return json({
            assets: (sqlite.prepare("SELECT data FROM assets WHERE tenant_id = ?").all(request.headers.get("x-tenant-id") ?? "") as any[]).map((row) =>
              JSON.parse(row.data)
            )
          });
        case "/operational/kv/delete":
          kv.delete(String(body.key));
          return json({ ok: true });
        case "/operational/kv/list": {
          const prefix = url.searchParams.get("prefix") ?? "";
          return json({
            keys: [...kv.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })),
            list_complete: true,
            cursor: ""
          });
        }
      }
    } catch (error) {
      return json({ error: String((error as Error)?.message ?? error) }, 500);
    }
    return json({ error: "not found" }, 404);
  }
  if (url.hostname === "traccar.test") {
    traccarCalls.push(`${request.method} ${url.pathname}${url.search}`);
    if (url.pathname === "/api/devices") return json(devices);
    if (url.pathname === "/api/positions") return json(devices.map((d) => ({ id: d.id * 10, deviceId: d.id, latitude: d.id, longitude: 1 })));
    if (url.pathname.startsWith("/api/reports/")) return json(devices.map((d) => ({ deviceId: d.id, distance: 5 })));
    return json({ ok: true });
  }
  if (url.hostname === "ada.test" || url.hostname === "files.test") {
    outside.push(request.clone());
    return json(url.hostname === "ada.test" ? { ada: { reply: "Hello" } } : { staff: true });
  }
  if (url.hostname === "api.resend.com") {
    if (failResend) return json({ message: "resend down" }, 500);
    const body: any = await request.json().catch(() => ({}));
    mail.push({ to: String(body.to), subject: String(body.subject) });
    return json({ id: "mail" });
  }
  return json({ error: "offline" }, 503);
}

const env: any = {
  VPS_ORIGIN: ORIGIN,
  TRACCAR_BASE_URL: "http://traccar.test",
  TRACCAR_TOKEN: "t",
  API_KEY,
  ADMIN_EMAIL: "root@vivi.test",
  ADMIN_PASSWORD: "root-password",
  DEMO_SUPPORT_NOTIFY_EMAILS: "care@vivi.test",
  RESEND_API_KEY: "re_test",
  MAIL_FROM: "noreply@vivi.test",
  APP_BASE_URL: API,
  ADA_CORE_URL: "https://ada.test",
  ADA_APP_KEY: "ada-test-key",
  CENTRAL_SUPPORT_SECRET: "isolated-central-support-secret-0123456789",
  CENTRAL_SUPPORT_AGENTS: "root@vivi.test,ada@client.test",
  CENTRAL_SUPPORT_URLS: "files=https://files.test,bwena=https://offline.test",
  VIVI_D1: d1Shim(),
  ViviTEL: {}
};

const pending: Promise<unknown>[] = [];
const ctx: any = {
  waitUntil: (promise: Promise<unknown>) => pending.push(Promise.resolve(promise).catch(() => undefined)),
  passThroughOnException: () => undefined
};

async function settle() {
  while (pending.length) await Promise.all(pending.splice(0));
}

async function call(path: string, options: { method?: string; body?: unknown; key?: string; tenant?: string } = {}) {
  const request = new Request(`${API}${path}`, {
    method: options.method ?? (options.body ? "POST" : "GET"),
    headers: {
      "content-type": "application/json",
      "cf-connecting-ip": "203.0.113.7",
      ...(options.key ? { "x-api-key": options.key } : {}),
      ...(options.tenant ? { "x-tenant-id": options.tenant } : {})
    },
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  const response = await worker.fetch(request, { ...env }, ctx);
  await settle();
  const text = await response.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, body, headers: response.headers };
}

const at = (ms: number) => {
  vi.setSystemTime(new Date(ms));
  clearDemoAccessCache();
};

const status = (email: string) =>
  (sqlite.prepare("SELECT status FROM rbac_users WHERE lower(email) = ?").get(email) as any)?.status;
const userId = (email: string) =>
  (sqlite.prepare("SELECT id FROM rbac_users WHERE lower(email) = ?").get(email) as any)?.id as string;
const tenantsOf = (id: string) =>
  (sqlite.prepare("SELECT tenant_id AS t FROM rbac_user_tenants WHERE user_id = ?").all(id) as any[]).map((row) => String(row.t));

async function signup(email: string, name: string) {
  return call("/auth/demo-signup", {
    body: {
      name,
      email,
      password: "Trial-pass-123",
      organisation: `${name} Org`,
      dealer: `${name} Dealer`,
      database: `${name} DB`,
      site: `${name} Site`
    }
  });
}

async function login(email: string) {
  return call("/auth/login", { body: { email, password: "Trial-pass-123" } });
}

beforeAll(() => {
  sqlite.exec("CREATE TABLE IF NOT EXISTS assets (id TEXT, tenant_id TEXT, data TEXT, updated_at TEXT, PRIMARY KEY (tenant_id, id))");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubGlobal("fetch", fakeFetch);
  at(START);
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("walls between customers", { timeout: 120_000 }, () => {
  const people = {} as Record<"ada" | "bob", { key: string; tenant: string; email: string }>;
  const traccar = (who: "ada" | "bob", path: string, options: { method?: string; body?: unknown; tenant?: string } = {}) =>
    call(`/api/traccar/proxy?path=${encodeURIComponent(path)}`, { tenant: people[who].tenant, ...options, key: people[who].key });

  beforeAll(async () => {
    for (const name of ["ada", "bob"] as const) {
      const email = `${name}@client.test`;
      const created = await signup(email, name);
      expect(created.status, JSON.stringify(created.body)).toBe(200);
      const signedIn = await login(email);
      const me = await call("/auth/me", { key: signedIn.body.token });
      people[name] = { key: signedIn.body.token, tenant: String(me.body.demo.personalTenantId || tenantsOf(userId(email))[0]), email };
      sqlite
        .prepare("INSERT INTO assets (id, tenant_id, data, updated_at) VALUES (?, ?, ?, ?)")
        .run(`asset-${name}`, people[name].tenant, JSON.stringify({ id: `asset-${name}`, imei: `imei-${name}`, site: `${name} Site` }), "2026-11-01");
    }
    expect(people.ada.tenant).not.toBe(people.bob.tenant);
  });

  it("shows only the caller's own vehicles in lists, live data and reports", async () => {
    const live = await call("/api/traccar/live", { key: people.ada.key, tenant: people.ada.tenant });
    expect(live.body.live.map((row: any) => row.deviceId)).toEqual([1]);
    expect((await traccar("ada", "/devices")).body.map((d: any) => d.id)).toEqual([1]);
    expect((await traccar("ada", "/positions")).body.map((p: any) => p.deviceId)).toEqual([1]);
    expect((await traccar("ada", "/reports/summary?groupId=1")).body.map((r: any) => r.deviceId)).toEqual([1]);
    // The short cache for thinned routes must not hand one customer's group report to the next.
    for (const [who, id] of [["ada", 1], ["bob", 2], ["ada", 1]] as const) {
      const route = await traccar(who, "/reports/route?groupId=1&viviThin=100");
      expect(route.body.map((r: any) => r.deviceId), who).toEqual([id]);
    }
    expect((await traccar("ada", "/devices", { tenant: people.bob.tenant })).body).toEqual([]);
    expect((await traccar("ada", "/devices", { tenant: "" })).body.map((d: any) => d.id)).toEqual([1]);
    const admin = await call("/api/traccar/live", { key: API_KEY });
    expect(admin.body.live).toHaveLength(2);
  });

  it("refuses another customer's vehicle by id, and the platform's own sections", async () => {
    expect((await traccar("ada", "/reports/route?deviceId=1")).status).toBe(200);
    for (const path of ["/reports/route?deviceId=2", "/reports/route?deviceId=1&deviceId=2", "/users", "/devices/../users", "//users", "/session", "/devices?userId=1"]) {
      traccarCalls.length = 0;
      expect((await traccar("ada", path)).status, path).toBe(403);
      expect(traccarCalls.filter((c) => !c.includes("/api/devices?all=true")), path).toEqual([]);
    }
    expect((await traccar("ada", "/devices/2", { method: "PUT", body: { id: 2, name: "x" } })).status).toBe(403);
    expect((await traccar("ada", "/devices/1", { method: "PUT", body: { id: 2, name: "x" } })).status).toBe(403);
    expect((await traccar("ada", "/permissions", { method: "POST", body: { deviceId: 2, notificationId: 4 } })).status).toBe(403);
    expect((await traccar("ada", "/permissions", { method: "POST", body: { userId: 1, deviceId: 1 } })).status).toBe(403);
    expect((await traccar("ada", "/permissions", { method: "POST", body: { deviceId: 1, notificationId: 4 } })).status).toBe(200);
  });

  it("keeps personal access tokens with their owner", async () => {
    const made = await call("/pat", { key: people.bob.key, body: { description: "Bob's", username: people.ada.email } });
    const id = made.body.token.id;
    expect((await call("/pat", { key: people.bob.key })).body.tokens.map((t: any) => t.id)).toEqual([id]);
    expect((await call("/pat", { key: people.ada.key })).body.tokens).toEqual([]);
    expect((await call(`/pat/${id}/revoke`, { key: people.ada.key, method: "POST" })).status).toBe(404);
    expect((await call(`/pat/${id}/revoke`, { key: people.bob.key, method: "POST" })).status).toBe(200);
    expect((await call("/pat", { key: API_KEY })).body.tokens).toHaveLength(1);
  });

  it("shares and reads live links only inside the caller's database", async () => {
    const body = { assetId: "asset-bob" };
    expect((await call("/share/live", { key: people.ada.key, tenant: people.bob.tenant, body })).status).toBe(403);
    const own = await call("/share/live", { key: people.bob.key, tenant: people.bob.tenant, body });
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    const active = { assetIds: ["asset-bob"] };
    expect((await call("/share/live/active", { key: people.ada.key, tenant: people.bob.tenant, body: active })).status).toBe(403);
    const send = (key: string, shareUrl: string) => call("/share/live/email", { key, body: { to: "x@y.test", shareUrl } });
    expect((await send(people.ada.key, "https://evil.test/login")).status).toBe(400);
    expect((await send(people.ada.key, `${API}/share/live/${own.body.token}`)).status).toBe(400);
    expect((await send(people.bob.key, `${API}/share/live/${own.body.token}`)).status).toBe(200);
  });

  it("keeps jobs that touch every customer for platform administrators", async () => {
    for (const path of ["/admin/notification-sync/run", "/admin/device-sync/run", "/admin/region/migrate-za-karongo"]) {
      expect((await call(path, { key: people.ada.key, method: "POST" })).status, path).toBe(403);
    }
    expect((await call("/admin/traccar/repair-site-groups", { key: people.ada.key, tenant: people.bob.tenant, method: "POST" })).status).toBe(403);
    expect((await call("/device/push-settings", { key: people.ada.key, tenant: people.bob.tenant, body: { imei: "imei-bob" } })).status).toBe(403);
  });

  it("never reads another person's saved settings", async () => {
    const key = `/kv/${encodeURIComponent(`user-prefs:columns:${userId(people.bob.email)}`)}`;
    expect((await call(key, { key: people.ada.key, tenant: people.ada.tenant })).status).toBe(403);
  });

  it("asks Ada as the signed-in person, and keeps the key on the server", async () => {
    const body = { messages: [{ role: "user", content: "Hi" }] };
    expect((await call("/api/ada/chat", { body })).status).toBe(401);
    outside.length = 0;
    const said = await call("/api/ada/chat", { key: people.ada.key, body });
    expect(said.body.ada.reply).toBe("Hello");
    expect(outside[0].url).toBe("https://ada.test/ada-assistant/chat");
    expect(outside[0].headers.get("x-ada-user")).toBe(people.ada.email);
    expect(JSON.stringify(said)).not.toContain("ada-test-key");
  });

  it("opens Central Support for support staff only, from here and from the other apps", async () => {
    for (const path of ["/support/central/apps", "/support/central/apps/files/tickets"]) {
      expect((await call(path, { key: people.ada.key, tenant: people.ada.tenant })).status, path).toBe(403);
    }
    const mine = await call("/support/central/apps", { key: API_KEY });
    expect(mine.body.apps.map((app: any) => app.id)).toEqual(["vivitel", "files"]);

    /** The request Files would send, given to this worker. */
    const fromFiles = async (email: string, method = "GET", path = "tickets", body?: string, secret = env.CENTRAL_SUPPORT_SECRET) => {
      outside.length = 0;
      const link = { CENTRAL_SUPPORT_SECRET: secret, CENTRAL_SUPPORT_URLS: "vivitel=https://files.test" };
      await callDesk(link, "files", "vivitel", { email, name: "Agent" }, { method, path, body });
      const sent = outside[0];
      return worker.fetch(
        new Request(`${API}/support/central/desk/${path}`, { method, headers: sent.headers, body: method === "GET" ? undefined : await sent.text() }),
        { ...env },
        ctx
      );
    };
    supportCalls.length = 0;
    expect((await fromFiles("root@vivi.test")).status).toBe(200);
    expect(supportCalls[0].agent.email).toBe("root@vivi.test");
    expect((await fromFiles(people.ada.email)).status, "listed, but not support staff here").toBe(403);
    expect((await fromFiles(people.bob.email)).status).toBe(403);
    expect((await fromFiles("root@vivi.test", "GET", "tickets", undefined, "another-secret-another-secret-another")).status).toBe(403);
    expect((await fromFiles("root@vivi.test", "POST", "tickets/t1", '{"assigneeId":"nobody"}')).status).toBe(400);
    expect((await call("/support/central/desk/tickets", { key: API_KEY })).status).toBe(403);
    expect(supportCalls).toHaveLength(1);
  });
});
