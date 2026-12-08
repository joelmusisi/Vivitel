import { afterEach, describe, expect, it, vi } from "vitest";
import {
  authorizeOperationalRequest,
  createOperationalVpsGuard,
  pinOperationalTenant,
  readRawOperationalTenant,
  type OperationalActor
} from "./operationalProxyAuth";
import { isOperationalD1Path, proxyOperationalRequestToVps } from "./vpsOperationalProxy";

const SERVICE_KEY = "worker-service-key";
const SESSION = "session-token-tenant-a";
const env = { VPS_ORIGIN: "https://vps.example", API_KEY: SERVICE_KEY };

const unauthorized = () => new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });
const forbidden = () => new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 });
const badRequest = (message: string) => new Response(JSON.stringify({ error: message }), { status: 400 });

/** A Worker-like gate: valid session for tenant A only; service key = platform admin. */
async function gate(request: Request) {
  const url = new URL(request.url);
  const key = String(request.headers.get("x-api-key") ?? "").trim();
  const raw = readRawOperationalTenant(request, url);
  const resolveActor = vi.fn(async (tenantId: string): Promise<OperationalActor | null> => {
    if (key === SERVICE_KEY) return { isAdmin: true };
    if (key === SESSION) return !tenantId || tenantId === "tenant-a" ? { isAdmin: false } : null;
    return null;
  });
  const result = await authorizeOperationalRequest({
    authenticate: async () => (key === SERVICE_KEY || key === SESSION ? null : unauthorized()),
    resolveActor,
    storageTenantId: raw,
    rawTenantId: raw,
    forbidden,
    badRequest
  });
  return { result, resolveActor, url };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("operational proxy caller checks", () => {
  it.each(["GET", "HEAD", "POST", "DELETE"])("refuses %s without credentials (401)", async (method) => {
    const { result, resolveActor } = await gate(
      new Request("https://api.example/d1/assets?tenant=west-africa", { method })
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(401);
    expect(resolveActor).not.toHaveBeenCalled();
  });

  it("refuses an invalid key (401)", async () => {
    const { result } = await gate(
      new Request("https://api.example/d1/bindings?tenant=tenant-a", { headers: { "x-api-key": "guess" } })
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(401);
  });

  it("refuses a valid tenant-A session asking for ?tenant=B (403)", async () => {
    const { result } = await gate(
      new Request("https://api.example/d1/assets?tenant=tenant-b", { headers: { "x-api-key": SESSION } })
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(403);
  });

  it("refuses a tenant-A session naming B in the header even with ?tenant=A (403)", async () => {
    const { result } = await gate(
      new Request("https://api.example/d1/assets?tenant=tenant-a", {
        headers: { "x-api-key": SESSION, "x-tenant-id": "tenant-b" }
      })
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(403);
  });

  it("refuses a non-admin session that names no tenant (400)", async () => {
    const { result } = await gate(new Request("https://api.example/d1/assets", { headers: { "x-api-key": SESSION } }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(400);
  });

  it("lets a tenant-A session read tenant A", async () => {
    const { result } = await gate(
      new Request("https://api.example/d1/assets?tenant=tenant-a", { headers: { "x-api-key": SESSION } })
    );
    expect(result).toEqual({ ok: true, tenantId: "tenant-a" });
  });

  it("lets the platform service key read any tenant, or none", async () => {
    const any = await gate(
      new Request("https://api.example/d1/assets?tenant=tenant-b", { headers: { "x-api-key": SERVICE_KEY } })
    );
    expect(any.result).toEqual({ ok: true, tenantId: "tenant-b" });
    const none = await gate(new Request("https://api.example/d1/assets", { headers: { "x-api-key": SERVICE_KEY } }));
    expect(none.result).toEqual({ ok: true, tenantId: "" });
  });
});

describe("tenant pinning", () => {
  it("rewrites ?tenant= to the checked tenant and keeps other params", () => {
    const url = new URL("https://api.example/d1/bindings?type=notifications&tenant=tenant-b");
    expect(pinOperationalTenant(url, "tenant-a")).toBe("?type=notifications&tenant=tenant-a");
  });

  it("leaves the query alone when there is no checked tenant", () => {
    const url = new URL("https://api.example/d1/assets?x=1");
    expect(pinOperationalTenant(url, "")).toBe("?x=1");
  });
});

describe("VPS proxy service key", () => {
  const forwarded = () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };

  it("never adds the service key for a caller who sent none", async () => {
    const fetchMock = forwarded();
    await proxyOperationalRequestToVps(new Request("https://api.example/d1/assets?tenant=west-africa"), env);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Headers).get("x-api-key")).toBeNull();
  });

  it("forwards the caller's own key unchanged when the Worker did not vouch for them", async () => {
    const fetchMock = forwarded();
    await proxyOperationalRequestToVps(
      new Request("https://api.example/d1/assets", { headers: { "x-api-key": "not-valid" } }),
      env,
      { useServiceKey: false }
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Headers).get("x-api-key")).toBe("not-valid");
  });

  it("swaps in the service key and pins the checked tenant once authorised", async () => {
    const fetchMock = forwarded();
    const request = new Request("https://api.example/d1/assets?tenant=tenant-b", {
      headers: { "x-api-key": SESSION, "x-tenant-id": " ", authorization: "Bearer x" }
    });
    const url = new URL(request.url);
    await proxyOperationalRequestToVps(request, env, {
      useServiceKey: true,
      tenantId: "tenant-a",
      search: pinOperationalTenant(url, "tenant-a")
    });
    const [target, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Headers;
    expect(target).toBe("https://vps.example/d1/assets?tenant=tenant-a");
    expect(headers.get("x-api-key")).toBe(SERVICE_KEY);
    expect(headers.get("x-tenant-id")).toBe("tenant-a");
    expect(headers.get("authorization")).toBeNull();
  });
});

describe("VPS operational guard", () => {
  const run = (method: string, path: string, keyOk: boolean) => {
    const next = vi.fn();
    const json = vi.fn();
    const status = vi.fn(() => ({ json }));
    const requireKey = vi.fn(() => keyOk);
    createOperationalVpsGuard(isOperationalD1Path, requireKey)({ method, path }, { status }, next);
    return { next, status, requireKey };
  };

  it.each(["GET", "HEAD", "POST", "DELETE"])("answers %s /d1/assets without the key with 401", (method) => {
    const { next, status } = run(method, "/d1/assets", false);
    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(401);
  });

  it("lets the Worker's service key through", () => {
    const { next, status } = run("GET", "/d1/bindings", true);
    expect(next).toHaveBeenCalled();
    expect(status).not.toHaveBeenCalled();
  });

  it.each(["/health/ready", "/device/pending-settings", "/operational/hierarchy", "/ingest/traccar-positions"])(
    "does not touch %s",
    (path) => {
      const { next, requireKey } = run("GET", path, false);
      expect(next).toHaveBeenCalled();
      expect(requireKey).not.toHaveBeenCalled();
    }
  );

  it("is mounted on the VPS before any route", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("../vps_server.ts", import.meta.url), "utf8");
    const mount = source.indexOf("app.use(createOperationalVpsGuard(isOperationalD1Path, requireApiKey));");
    expect(mount).toBeGreaterThan(0);
    expect(mount).toBeLessThan(source.indexOf("registerRootRoute({ app });"));
    expect(source.slice(0, mount)).not.toMatch(/app\.(get|post|put|delete|all)\("\/d1\//);
  });
});

describe("public routes stay outside the operational gate", () => {
  it.each([
    "/health",
    "/health/live",
    "/health/ready",
    "/health/maintenance",
    "/share/live/abc123",
    "/device/settings",
    "/device/pending-settings",
    "/downloads/mitac-software",
    "/auth/login",
    "/d1/assets/import-traccar"
  ])("%s is not an operational proxy path", (path) => {
    expect(isOperationalD1Path(path)).toBe(false);
  });

  it.each(["/d1/assets", "/d1/bindings?type=x", "/d1/cameras/cam-1/channels", "/d1/warehouses"])(
    "%s is gated",
    (path) => {
      expect(isOperationalD1Path(path)).toBe(true);
    }
  );
});

describe("Worker wiring", () => {
  it("routes every operational method through the caller check before the service key", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("../worker.ts", import.meta.url), "utf8");
    const start = source.indexOf("if (isOperationalD1Path(url.pathname)) {");
    expect(start).toBeGreaterThan(0);
    const block = source.slice(start, start + 2000);
    expect(block).toContain("authorizeOperationalRequest(");
    // The asset hook reads and changes data too, so it also comes after the check.
    expect(block.indexOf("if (!access.ok) return access.response;")).toBeLessThan(block.indexOf("planAssetChange("));
    expect(block).toContain("if (!access.ok) return access.response;");
    expect(block).not.toMatch(/useServiceKey:\s*!/);
    expect(block.indexOf("authorizeOperationalRequest(")).toBeLessThan(block.indexOf("proxyOperationalRequestToVps("));
    // No other caller may derive the service key from a failed check.
    expect(source).not.toMatch(/useServiceKey:\s*!/);
  });

  it("checks tenant rights before opening a realtime socket", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("../worker.ts", import.meta.url), "utf8");
    const start = source.indexOf('if (wsPath === "/ws" || wsPath === "/stream/ws" || wsPath === "/realtime/ws") {');
    const block = source.slice(start, start + 6000);
    const check = block.indexOf("readOperationalAccess(authedRequest, env, tenantId)");
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(block.indexOf('headers.set("x-api-key", apiKey)'));
  });

  it.each(['case "/support/chat": {', 'case "/support/chat/end": {', 'if (url.pathname.startsWith("/kv/")) {'])(
    "requires a signed-in caller first in %s",
    async (marker) => {
      const { readFileSync } = await import("node:fs");
      const source = readFileSync(new URL("../worker.ts", import.meta.url), "utf8");
      const start = source.indexOf(marker);
      expect(start).toBeGreaterThan(0);
      const head = source.slice(start, start + 400);
      expect(head).toMatch(/await requireApiKey\(request, env\);\s*\n\s*if \(\w+\) return \w+;/);
      expect(head.indexOf("requireApiKey")).toBeLessThan(head.indexOf("getTenantId") < 0 ? Infinity : head.indexOf("getTenantId"));
    }
  );

  it("keeps public share links on their own token-scoped route", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("../worker.ts", import.meta.url), "utf8");
    const start = source.indexOf('if (url.pathname.startsWith("/share/live/")) {');
    const block = source.slice(start, start + 800);
    expect(block).toContain("share:live:${token}");
    expect(block).not.toContain("requireApiKey");
  });
});
