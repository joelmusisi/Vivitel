import { timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

type Bucket = { count: number; resetAt: number };

export type ExpressRateLimitOptions = {
  windowMs: number;
  max: number;
  keyFn?: (req: Request) => string;
  skip?: (req: Request) => boolean;
  message?: string;
  onLimited?: () => void;
};

const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

export function isLoopbackAddress(address: string | undefined | null): boolean {
  const value = String(address ?? "").trim();
  return LOOPBACK_ADDRESSES.has(value) || value.startsWith("127.") || value.startsWith("::ffff:127.");
}

function firstHeaderValue(req: Request, name: string): string {
  const raw = req.headers[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return String(value ?? "").split(",")[0]?.trim() ?? "";
}

/**
 * The address a request really came from, for rate limiting.
 *
 * Production runs Cloudflare → Caddy (loopback) → Express. Caddy replaces X-Forwarded-For with the
 * Cloudflare edge it saw, so that header names a handful of shared edge IPs, not the caller. Only when
 * the socket peer is loopback (our own reverse proxy) are proxy headers trusted: CF-Connecting-IP first
 * (set by Cloudflare, and ufw only lets Cloudflare reach 443), then X-Real-IP / X-Forwarded-For. A
 * direct (non-loopback) caller is keyed by its socket address, so it cannot pick its own bucket.
 */
export function clientIpForRateLimit(req: Request): string {
  const peer = String(req.socket?.remoteAddress ?? "").trim();
  if (isLoopbackAddress(peer)) {
    const proxied =
      firstHeaderValue(req, "cf-connecting-ip")
      || firstHeaderValue(req, "x-real-ip")
      || firstHeaderValue(req, "x-forwarded-for");
    if (proxied) return proxied;
  }
  return peer || "unknown";
}

function defaultKey(req: Request): string {
  return `${clientIpForRateLimit(req)}:${req.method}:${req.baseUrl || req.path}`;
}

function readPresentedKey(req: Request): string {
  const header = String(req.headers["x-api-key"] ?? "").trim();
  if (header) return header;
  const auth = String(req.headers.authorization ?? "").trim();
  const match = auth.match(/^Bearer\s+(.+)$/i);
  return match ? String(match[1] ?? "").trim() : "";
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * True when the request carries one of the service keys (the Cloudflare Worker's API_KEY).
 * The Worker relays every signed-in user's storage, RBAC, presence and support-ticket calls, all of
 * which reach the VPS from Cloudflare's few egress addresses; limiting them like one anonymous client
 * makes the whole platform fail with 429 once a busy minute crosses the per-client cap. The Worker
 * applies its own per-user checks, so trusted service calls bypass the anonymous limiter.
 */
export function hasServiceKey(req: Request, serviceKeys: readonly string[]): boolean {
  const presented = readPresentedKey(req);
  if (!presented) return false;
  return serviceKeys.some((key) => {
    const clean = String(key ?? "").trim();
    return clean.length > 0 && safeEqual(presented, clean);
  });
}

/**
 * Lightweight in-memory fixed-window rate limiter for the VPS Express server.
 * Returns HTTP 429 with a Retry-After header when the window is exceeded.
 */
export function createRateLimitMiddleware(options: ExpressRateLimitOptions) {
  const {
    windowMs,
    max,
    keyFn = defaultKey,
    skip,
    message = "Too many requests. Please retry shortly.",
    onLimited,
  } = options;
  const buckets = new Map<string, Bucket>();

  const pruneExpired = (now: number) => {
    if (buckets.size < 5000) return;
    for (const [key, bucket] of buckets) {
      if (now >= bucket.resetAt) buckets.delete(key);
    }
  };

  return (req: Request, res: Response, next: NextFunction): void => {
    if (skip?.(req)) {
      next();
      return;
    }
    const now = Date.now();
    pruneExpired(now);
    const key = keyFn(req);
    let bucket = buckets.get(key);
    if (!bucket || now >= bucket.resetAt) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > max) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      onLimited?.();
      res.setHeader("Retry-After", String(retryAfterSec));
      res.status(429).json({
        error: "rate_limit_exceeded",
        message,
        retryAfterSec,
      });
      return;
    }
    next();
  };
}
