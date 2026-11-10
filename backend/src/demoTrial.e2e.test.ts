/**
 * End-to-end demo trial: runs the real worker against in-memory storage.
 * The VPS storage API is served from an in-memory SQLite database and KV map,
 * so nothing here reaches a real server.
 */
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import worker from "./worker";
import { RBAC_VPS_MIGRATION_MARKER_KEY, toPositionalSql } from "./shared/vpsWorkerStorage";
import { clearDemoAccessCache } from "./shared/demoAccess";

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
  API_KEY,
  ADMIN_EMAIL: "root@vivi.test",
  ADMIN_PASSWORD: "root-password",
  DEMO_SUPPORT_NOTIFY_EMAILS: "care@vivi.test",
  RESEND_API_KEY: "re_test",
  MAIL_FROM: "noreply@vivi.test",
  APP_BASE_URL: API,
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

async function call(path: string, options: { method?: string; body?: unknown; key?: string } = {}) {
  const request = new Request(`${API}${path}`, {
    method: options.method ?? (options.body ? "POST" : "GET"),
    headers: {
      "content-type": "application/json",
      "cf-connecting-ip": "203.0.113.7",
      ...(options.key ? { "x-api-key": options.key } : {})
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
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubGlobal("fetch", fakeFetch);
  at(START);
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("demo trial end to end", { timeout: 120_000 }, () => {
  let tokenA = "";
  let sharedTenant = "";

  it("signs up a demo account and starts the 14 days at signup", async () => {
    const created = await signup("ada@client.test", "Ada");
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect(created.body.message).toContain("14 days have started");
    const record = JSON.parse(kv.get(`vivi:demo-access:${userId("ada@client.test")}`)!);
    expect(record.startedAt).toBe(new Date(START).toISOString());
    expect(Date.parse(record.expiresAt) - START).toBe(14 * DAY);
    // Welcome mail and the support notice go out at signup, before any sign-in.
    expect(mail.filter((m) => m.to === "ada@client.test")).toHaveLength(1);
    expect(mail.filter((m) => m.to === "care@vivi.test" && m.subject.includes("ada@client.test"))).toHaveLength(1);
    expect(JSON.parse(kv.get(`vivi:demo-access:${userId("ada@client.test")}`)!).clientEmailSentAt).toBeTruthy();
    // Cy signs up the same day and never signs in, but still gets the mail.
    expect((await signup("cy@client.test", "Cy")).status).toBe(200);
    expect(mail.some((m) => m.to === "cy@client.test")).toBe(true);
    expect(mail.some((m) => m.to === "care@vivi.test" && m.subject.includes("cy@client.test"))).toBe(true);
  });

  it("retries onboarding mail that failed at signup on the next cron sweep", async () => {
    failResend = true;
    expect((await signup("eve@client.test", "Eve")).status).toBe(200);
    expect(mail.some((m) => m.to === "eve@client.test")).toBe(false);
    failResend = false;
    // Past the claim window, the sweep (first two minutes of every ten) sends it.
    at(START + 10 * 60 * 1000);
    await worker.scheduled({} as any, { ...env }, ctx);
    await settle();
    expect(mail.filter((m) => m.to === "eve@client.test")).toHaveLength(1);
    expect(mail.filter((m) => m.to === "care@vivi.test" && m.subject.includes("eve@client.test"))).toHaveLength(1);
    // Nothing is sent twice.
    await worker.scheduled({} as any, { ...env }, ctx);
    await settle();
    await login("ada@client.test");
    expect(mail.filter((m) => m.to === "eve@client.test")).toHaveLength(1);
    expect(mail.filter((m) => m.to === "ada@client.test")).toHaveLength(1);
    at(START);
  });

  it("locks an account after 3 wrong passwords; a password reset unlocks it", async () => {
    expect((await signup("lock@client.test", "Lena")).status).toBe(200);
    const wrong = () => call("/auth/login", { body: { email: "lock@client.test", password: "Wrong-pass-999" } });
    const first = await wrong();
    expect(first.status).toBe(401);
    expect(first.body.error).toContain("2 attempts left");
    expect((await wrong()).body.error).toContain("1 attempt left");
    const third = await wrong();
    expect(third.status).toBe(423);
    expect(third.body.error).toContain("support@vivitelematics.com");
    // Locked: even the right password is refused.
    const right = await call("/auth/login", { body: { email: "lock@client.test", password: "Trial-pass-123" } });
    expect(right.status).toBe(423);
    // Lock is global: the key carries no regional prefix.
    expect(kv.has("auth:login-lock:lock@client.test")).toBe(true);

    // Reset the password through the normal flow, then sign in.
    expect((await call("/auth/forgot-password", { body: { email: "lock@client.test" } })).status).toBe(200);
    const row = sqlite.prepare("SELECT token FROM auth_reset_tokens WHERE lower(email) = ? ORDER BY created_at DESC").get("lock@client.test") as any;
    expect(row?.token).toBeTruthy();
    const reset = await call("/auth/reset-password", { body: { token: row.token, password: "New-pass-456" } });
    expect(reset.status, JSON.stringify(reset.body)).toBe(200);
    expect(kv.has("auth:login-lock:lock@client.test")).toBe(false);
    const after = await call("/auth/login", { body: { email: "lock@client.test", password: "New-pass-456" } });
    expect(after.status, JSON.stringify(after.body)).toBe(200);
  });

  it("refuses demo@ addresses for a trial", async () => {
    const created = await signup("demo@client.test", "Demo");
    expect(created.status).toBe(400);
  });

  it("shows the countdown and the shared Demo site while the trial runs", async () => {
    at(START + 3 * DAY);
    const signedIn = await login("ada@client.test");
    expect(signedIn.status, JSON.stringify(signedIn.body)).toBe(200);
    tokenA = signedIn.body.token;
    const me = await call("/auth/me", { key: tokenA });
    expect(me.status, JSON.stringify(me.body)).toBe(200);
    expect(me.body.demo).toMatchObject({ active: true, expired: false, activated: false, daysRemaining: 11 });
    expect(me.body.demo.sharedDemo).not.toBeNull();
    sharedTenant = me.body.demo.sharedDemo.tenantId;
    expect(me.body.allowedTenants).toContain(sharedTenant);
    expect(mail.some((m) => m.to === "ada@client.test")).toBe(true);
  });

  it("keeps Support Centre email tickets away from trial accounts", async () => {
    const denied = await call("/support/tickets?status=open", { key: tokenA });
    expect(denied.status).toBe(401);
    expect(supportCalls).toHaveLength(0);
    const asAdmin = await call("/support/tickets?status=open", { key: API_KEY });
    expect(asAdmin.status, JSON.stringify(asAdmin.body)).toBe(200);
    // The app reads this cross-origin (us. → api.), so the proxied response must carry CORS.
    expect(asAdmin.headers.get("access-control-allow-origin")).toBe("*");
    expect(supportCalls).toHaveLength(1);
    expect(supportCalls[0].key).toBe(API_KEY);
    expect(supportCalls[0].agent).toMatchObject({ id: "admin" });
    expect(supportCalls[0].search).toBe("?status=open");
  });

  it("keeps live chat and the staff check to the support / admin team", async () => {
    const trial = await call("/support/desk-access", { key: tokenA });
    expect(trial.status).toBe(200);
    expect(trial.body).toMatchObject({ staff: false });
    const chat = await call("/support/chat", { key: tokenA, body: { message: "hello" } });
    expect(chat.status).toBe(403);
    const inbox = await call("/support/chat/inbox", { key: tokenA });
    expect(inbox.status).toBe(403);
    const anonymous = await call("/support/desk-access");
    expect(anonymous.status).toBe(401);
    const admin = await call("/support/desk-access", { key: API_KEY });
    expect(admin.body).toMatchObject({ staff: true, agent: { id: "admin" } });
  });

  it("only assigns tickets to people with Own Support or Admin rights", async () => {
    const bad = await call("/support/tickets/t-1", { method: "PATCH", key: API_KEY, body: { assigneeId: userId("ada@client.test") } });
    expect(bad.status).toBe(400);
    expect(String(bad.body.error)).toContain("Own Support or Admin");
  });

  it("lets the platform admin login take a ticket as 'admin'", async () => {
    supportCalls.length = 0;
    const res = await call("/support/tickets", { key: API_KEY });
    expect(res.status).toBe(200);
    // The identity the page uses for "Handled by you" matches what tickets record.
    const me = await call("/support/desk-access", { key: API_KEY });
    expect(me.body.agent.id).toBe("admin");
  });

  it("does not let a trial activate itself or another trial", async () => {
    const self = await call("/auth/demo-activate", { key: tokenA, body: { userId: userId("ada@client.test") } });
    expect(self.status).toBe(403);
    await signup("bob@client.test", "Bob");
    const bobToken = (await login("bob@client.test")).body.token;
    // Even an Admin role on the trial's own database does not count.
    const bobId = userId("bob@client.test");
    const bobTenant = JSON.parse(kv.get(`vivi:demo-access:${bobId}`)!).personalTenantId;
    const adminRole = sqlite
      .prepare("SELECT id FROM rbac_roles WHERE tenant_id = ? AND lower(name) = 'admin'")
      .get(bobTenant) as any;
    expect(adminRole?.id).toBeTruthy();
    sqlite
      .prepare("INSERT OR REPLACE INTO rbac_user_roles (tenant_id, user_id, role_id) VALUES (?, ?, ?)")
      .run(bobTenant, bobId, adminRole.id);
    const other = await call("/auth/demo-activate", { key: bobToken, body: { userId: userId("ada@client.test") } });
    expect(other.status).toBe(401);
    expect(status("ada@client.test")).toBe("active");
    expect(JSON.parse(kv.get(`vivi:demo-access:${userId("ada@client.test")}`)!).activatedAt).toBeNull();
  });

  it("suspends an unactivated trial after day 14, even one that never signed in", async () => {
    at(Date.parse("2026-11-15T09:10:00.000Z"));
    // The old session stops working at once.
    const me = await call("/auth/me", { key: tokenA });
    expect(me.status).toBe(401);
    // The cron sweep suspends every expired trial.
    await worker.scheduled({} as any, { ...env }, ctx);
    await settle();
    expect(status("ada@client.test")).toBe("suspended");
    expect(status("cy@client.test")).toBe("suspended");
    expect(tenantsOf(userId("ada@client.test"))).not.toContain(sharedTenant);
    const denied = await login("ada@client.test");
    expect(denied.status).toBe(403);
    expect(String(denied.body.error)).toContain("14-day demo has ended");
  });

  it("an admin activates the expired account: it signs in again without the shared Demo site", async () => {
    const activated = await call("/auth/demo-activate", { key: API_KEY, body: { userId: userId("ada@client.test") } });
    expect(activated.status, JSON.stringify(activated.body)).toBe(200);
    expect(activated.body.demo).toMatchObject({ activated: true, sharedDemo: null });
    expect(status("ada@client.test")).toBe("active");
    const signedIn = await login("ada@client.test");
    expect(signedIn.status).toBe(200);
    const me = await call("/auth/me", { key: signedIn.body.token });
    expect(me.body.demo).toMatchObject({ activated: true, sharedDemo: null });
    expect(me.body.allowedTenants).not.toContain(sharedTenant);
  });

  it("activation inside the 14 days removes the shared Demo site at once; a manual re-add stays", async () => {
    await signup("dee@client.test", "Dee");
    const deeToken = (await login("dee@client.test")).body.token;
    const before = await call("/auth/me", { key: deeToken });
    expect(before.body.demo.sharedDemo?.tenantId).toBe(sharedTenant);
    expect(before.body.allowedTenants).toContain(sharedTenant);

    const activated = await call("/auth/demo-activate", { key: API_KEY, body: { userId: userId("dee@client.test") } });
    expect(activated.status).toBe(200);
    const deeId = userId("dee@client.test");
    expect(tenantsOf(deeId)).not.toContain(sharedTenant);
    const after = await call("/auth/me", { key: deeToken });
    expect(after.body.demo).toMatchObject({ activated: true, sharedDemo: null });
    expect(after.body.allowedTenants).not.toContain(sharedTenant);

    // Support adds the Demo site back on purpose: it is not taken away again.
    sqlite
      .prepare("INSERT OR IGNORE INTO rbac_user_tenants (tenant_id, user_id, created_at) VALUES (?, ?, ?)")
      .run(sharedTenant, deeId, new Date().toISOString());
    await call("/auth/me", { key: deeToken });
    await worker.scheduled({} as any, { ...env }, ctx);
    await settle();
    expect(tenantsOf(deeId)).toContain(sharedTenant);
  });
});
