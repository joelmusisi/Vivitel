import { timingSafeEqual } from "node:crypto";
import type { Express } from "express";
import { parseForwardedTraccarPosition, type TraccarPositionStore } from "../../shared/traccarPositionStore";
import { computeTraccarTrips, VIVITEL_TRIP_RULES, type StoredTraccarPosition, type TripRules } from "../../shared/traccarTrips";

/** Longest window one request may read; History presets go up to a month. */
const MAX_RANGE_MS = 62 * 86_400_000;
const MAX_DEVICES = 60;

export function hasForwardKey(expected: string, provided: string): boolean {
  if (!expected || !provided) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  return a.length === b.length && timingSafeEqual(a, b);
}

function readRange(query: Record<string, unknown>): { ids: number[]; fromMs: number; toMs: number } | string {
  const rawIds = ([] as unknown[]).concat(query.deviceId ?? []);
  const ids = Array.from(new Set(rawIds.map((v) => Math.trunc(Number(v))).filter((v) => Number.isFinite(v) && v > 0)));
  const fromMs = Date.parse(String(query.from ?? ""));
  const toMs = Date.parse(String(query.to ?? ""));
  if (!ids.length) return "deviceId is required.";
  if (ids.length > MAX_DEVICES) return `At most ${MAX_DEVICES} devices per request.`;
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) return "from and to must be ISO times with to > from.";
  if (toMs - fromMs > MAX_RANGE_MS) return "Range is limited to 62 days.";
  return { ids, fromMs, toMs };
}

const toRoutePoint = (p: StoredTraccarPosition) => ({
  deviceId: p.deviceId,
  fixTime: new Date(p.fixMs).toISOString(),
  latitude: p.lat,
  longitude: p.lon,
  speed: p.speed,
  course: p.course ?? 0,
  address: p.address ?? null,
  attributes: {
    ...(typeof p.motion === "boolean" ? { motion: p.motion } : {}),
    ...(typeof p.ignition === "boolean" ? { ignition: p.ignition } : {}),
    ...(p.totalDistance != null ? { totalDistance: p.totalDistance } : {})
  }
});

export function registerTraccarHistoryRoutes(deps: {
  app: Express;
  store: TraccarPositionStore;
  requireApiKey: (req: any, res: any) => boolean;
  forwardKey: string;
  /** Told of every position after it is stored, from Traccar's own posts and from the API's batches. */
  onPositions?: (positions: StoredTraccarPosition[]) => void;
  /** Trip rules from the asset's device binding (arming / standing delay, ignition wiring). */
  resolveTripRules?: (tenant: string, deviceId: number, imei: string) => TripRules & { source?: string; bindingName?: string };
}): void {
  const { app, store, requireApiKey, forwardKey, resolveTripRules, onPositions } = deps;
  // Per-process ingest counters so a silent forwarding setup can be diagnosed from /status.
  const ingest = { accepted: 0, badKey: 0, badRequest: 0, failed: 0, lastAt: null as string | null, lastReject: null as null | { at: string; reason: string; userAgent: string } };
  const reject = (reason: string, req: any) => {
    ingest.lastReject = { at: new Date().toISOString(), reason, userAgent: String(req.header("user-agent") ?? "").slice(0, 120) };
  };

  // Traccar position forwarding (forward.type=url): one GET per position, key in the query.
  app.get("/ingest/traccar-position", (req, res) => {
    if (!forwardKey) return res.status(503).json({ error: "TRACCAR_FORWARD_KEY is not configured." });
    if (!hasForwardKey(forwardKey, String(req.query.k ?? ""))) {
      ingest.badKey += 1;
      reject("bad key", req);
      return res.status(401).json({ error: "Unauthorized" });
    }
    const query = { ...(req.query as Record<string, unknown>) };
    if (String(query.address ?? "") === "null") delete query.address;
    const position = parseForwardedTraccarPosition(query);
    if (!position) {
      ingest.badRequest += 1;
      reject(`bad request: ${Object.keys(query).filter((k) => k !== "k").join(",")}`, req);
      return res.status(400).json({ error: "Missing deviceId, fixTime, lat or lon." });
    }
    try {
      store.insert([position]);
      onPositions?.([position]);
      ingest.accepted += 1;
      ingest.lastAt = new Date().toISOString();
      return res.status(200).json({ ok: true });
    } catch (err: any) {
      ingest.failed += 1;
      reject(`store error: ${String(err?.message ?? err).slice(0, 80)}`, req);
      // 5xx makes Traccar retry when forward.retry is enabled.
      return res.status(503).json({ ok: false, error: String(err?.message ?? err) });
    }
  });

  // Backfill / gap repair: batches of Traccar route points.
  app.post("/ingest/traccar-positions", (req, res) => {
    if (!requireApiKey(req, res)) return res.status(401).json({ error: "Unauthorized" });
    const points = Array.isArray(req.body?.positions) ? req.body.positions : [];
    if (points.length > 50_000) return res.status(413).json({ error: "At most 50000 positions per batch." });
    const parsed: StoredTraccarPosition[] = [];
    for (const raw of points) {
      const attrs = (raw?.attributes ?? {}) as Record<string, unknown>;
      const position = parseForwardedTraccarPosition({
        deviceId: raw?.deviceId,
        fixTime: raw?.fixTime ?? raw?.deviceTime,
        lat: raw?.latitude,
        lon: raw?.longitude,
        speed: raw?.speed,
        course: raw?.course,
        valid: raw?.valid,
        address: raw?.address ?? "",
        attributes: JSON.stringify(attrs)
      });
      if (position) parsed.push(position);
    }
    try {
      const added = store.insert(parsed);
      // Most positions arrive here, passed on by the API; vehicle records must follow them too.
      onPositions?.(parsed);
      return res.json({ ok: true, received: points.length, added });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: String(err?.message ?? err) });
    }
  });

  app.get("/history/traccar/trips", (req, res) => {
    if (!requireApiKey(req, res)) return res.status(401).json({ error: "Unauthorized" });
    const range = readRange(req.query as Record<string, unknown>);
    if (typeof range === "string") return res.status(400).json({ error: range });
    const tenant = String(req.header("x-tenant-id") ?? req.query.tenant ?? "").trim();
    // Optional asset=<deviceId>:<imei> pairs for assets saved without a Traccar device id.
    const imeiById = new Map<number, string>();
    for (const pair of ([] as unknown[]).concat(req.query.asset ?? [])) {
      const [id, imei] = String(pair).split(":");
      if (Number(id) > 0 && imei) imeiById.set(Number(id), imei.trim());
    }
    const rulesById: Record<string, unknown> = {};
    const trips = range.ids.flatMap((id) => {
      const rules: TripRules & { source?: string; bindingName?: string } = resolveTripRules
        ? resolveTripRules(tenant, id, imeiById.get(id) ?? "")
        : VIVITEL_TRIP_RULES;
      rulesById[String(id)] = {
        ignitionOffSeconds: rules.ignitionOffMs / 1000,
        stationarySeconds: rules.stationaryMs / 1000,
        useIgnition: rules.useIgnition,
        source: rules.source ?? "default",
        ...(rules.bindingName ? { binding: rules.bindingName } : {})
      };
      return computeTraccarTrips(store.readRange(id, range.fromMs, range.toMs), rules);
    });
    return res.json({ ok: true, trips, coverage: store.coverage(range.ids), rules: rulesById });
  });

  app.get("/history/traccar/route", (req, res) => {
    if (!requireApiKey(req, res)) return res.status(401).json({ error: "Unauthorized" });
    const range = readRange(req.query as Record<string, unknown>);
    if (typeof range === "string") return res.status(400).json({ error: range });
    const positions = range.ids.flatMap((id) => store.readRange(id, range.fromMs, range.toMs).map(toRoutePoint));
    return res.json({ ok: true, positions, coverage: store.coverage(range.ids) });
  });

  app.get("/history/traccar/status", (req, res) => {
    if (!requireApiKey(req, res)) return res.status(401).json({ error: "Unauthorized" });
    const stats = store.stats();
    return res.json({ ok: true, ...stats, lastFix: stats.lastFixMs ? new Date(stats.lastFixMs).toISOString() : null, ingest, pid: process.pid });
  });
}
