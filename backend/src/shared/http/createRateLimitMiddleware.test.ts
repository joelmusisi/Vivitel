import { describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import {
  clientIpForRateLimit,
  createRateLimitMiddleware,
  hasServiceKey,
} from "./createRateLimitMiddleware";

const SERVICE_KEY = "worker-service-key";

function fakeReq(opts: {
  peer?: string;
  headers?: Record<string, string>;
  path?: string;
  method?: string;
}): Request {
  return {
    socket: { remoteAddress: opts.peer ?? "127.0.0.1" },
    headers: Object.fromEntries(Object.entries(opts.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])),
    path: opts.path ?? "/operational/users",
    baseUrl: "",
    method: opts.method ?? "GET",
  } as unknown as Request;
}

function fakeRes() {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    headers: {} as Record<string, string>,
    setHeader(name: string, value: string) {
      res.headers[name] = value;
    },
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(body: unknown) {
      res.body = body;
      return res;
    },
  };
  return res;
}

/** Runs `count` requests through the limiter and returns how many got 429. */
function run(mw: ReturnType<typeof createRateLimitMiddleware>, reqFor: (i: number) => Request, count: number) {
  let limited = 0;
  for (let i = 0; i < count; i += 1) {
    const res = fakeRes();
    const next = vi.fn();
    mw(reqFor(i), res as unknown as Response, next);
    if (res.statusCode === 429) limited += 1;
    else expect(next).toHaveBeenCalled();
  }
  return limited;
}

describe("clientIpForRateLimit", () => {
  it("uses CF-Connecting-IP behind the loopback reverse proxy, not Caddy's edge X-Forwarded-For", () => {
    const req = fakeReq({
      peer: "127.0.0.1",
      headers: { "cf-connecting-ip": "203.0.113.7", "x-forwarded-for": "172.70.1.1" },
    });
    expect(clientIpForRateLimit(req)).toBe("203.0.113.7");
  });

  it("falls back to X-Forwarded-For behind loopback when Cloudflare sent no client header", () => {
    const req = fakeReq({ peer: "::ffff:127.0.0.1", headers: { "x-forwarded-for": "198.51.100.4, 172.70.1.1" } });
    expect(clientIpForRateLimit(req)).toBe("198.51.100.4");
  });

  it("ignores proxy headers from a direct (non-loopback) caller", () => {
    const req = fakeReq({
      peer: "198.51.100.9",
      headers: { "cf-connecting-ip": "1.2.3.4", "x-forwarded-for": "5.6.7.8" },
    });
    expect(clientIpForRateLimit(req)).toBe("198.51.100.9");
  });
});

describe("hasServiceKey", () => {
  it("accepts the service key in x-api-key or as a bearer token", () => {
    expect(hasServiceKey(fakeReq({ headers: { "x-api-key": SERVICE_KEY } }), [SERVICE_KEY])).toBe(true);
    expect(hasServiceKey(fakeReq({ headers: { authorization: `Bearer ${SERVICE_KEY}` } }), ["", SERVICE_KEY])).toBe(true);
  });

  it("rejects missing, wrong or prefix keys, and never matches an unset key", () => {
    expect(hasServiceKey(fakeReq({}), [SERVICE_KEY])).toBe(false);
    expect(hasServiceKey(fakeReq({ headers: { "x-api-key": "nope" } }), [SERVICE_KEY])).toBe(false);
    expect(hasServiceKey(fakeReq({ headers: { "x-api-key": "worker" } }), [SERVICE_KEY])).toBe(false);
    expect(hasServiceKey(fakeReq({ headers: { "x-api-key": "" } }), ["", ""])).toBe(false);
  });
});

describe("createRateLimitMiddleware", () => {
  it("gives each real client behind Cloudflare its own bucket", () => {
    const mw = createRateLimitMiddleware({ windowMs: 60_000, max: 5 });
    // Ten users share one Cloudflare edge (X-Forwarded-For) but have distinct CF-Connecting-IP.
    const limited = run(
      mw,
      (i) => fakeReq({ headers: { "cf-connecting-ip": `203.0.113.${i}`, "x-forwarded-for": "172.70.1.1" } }),
      10
    );
    expect(limited).toBe(0);
  });

  it("still limits one abusive anonymous client", () => {
    const onLimited = vi.fn();
    const mw = createRateLimitMiddleware({ windowMs: 60_000, max: 5, onLimited });
    const limited = run(mw, () => fakeReq({ headers: { "cf-connecting-ip": "203.0.113.50" } }), 8);
    expect(limited).toBe(3);
    expect(onLimited).toHaveBeenCalledTimes(3);
  });

  it("does not limit Worker service-key traffic when skipped, but limits a wrong key from the same address", () => {
    const mw = createRateLimitMiddleware({
      windowMs: 60_000,
      max: 5,
      skip: (req) => hasServiceKey(req, [SERVICE_KEY]),
    });
    const workerAddress = { "cf-connecting-ip": "2a06:98c0:3600::103" };
    expect(run(mw, () => fakeReq({ headers: { ...workerAddress, "x-api-key": SERVICE_KEY } }), 50)).toBe(0);
    expect(run(mw, () => fakeReq({ headers: { ...workerAddress, "x-api-key": "guess" } }), 8)).toBe(3);
  });

  it("sets Retry-After and the rate_limit_exceeded body on 429", () => {
    const mw = createRateLimitMiddleware({ windowMs: 30_000, max: 1 });
    const req = fakeReq({ peer: "198.51.100.1" });
    mw(req, fakeRes() as unknown as Response, vi.fn());
    const res = fakeRes();
    mw(req, res as unknown as Response, vi.fn());
    expect(res.statusCode).toBe(429);
    expect(res.body).toMatchObject({ error: "rate_limit_exceeded" });
    expect(Number(res.headers["Retry-After"])).toBeGreaterThan(0);
  });
});
