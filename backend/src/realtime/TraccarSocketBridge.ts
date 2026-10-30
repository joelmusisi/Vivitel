/**
 * Singleton Durable Object that opens one Traccar session + /api/socket
 * and fans live.positions into per-tenant ViviRealtimeHub instances.
 */

import {
  fetchTraccarLivePayload,
  traccarFetch,
  type RealtimeEnv
} from "./realtimeSources";
import { normalizeTraccarForwardPayload } from "./traccarForward";
import { buildTraccarLivePayload, type TraccarLivePayload } from "./traccarLivePayload";
import { resolveVpsOrigin } from "../shared/vpsOperationalProxy";

const BRIDGE_NAME = "__traccar_socket_bridge__";
const RECONNECT_ALARM_MS = 15_000;
const INTEREST_TTL_MS = 5 * 60_000;
const EVENT_RING_MAX = 200;
/** Recent positions kept per device for Device Health (about 20 min at a 30 s report rate). */
const HISTORY_MAX = 40;
/** Forwarded positions arrive one at a time; push the fleet snapshot at most this often. */
const FORWARD_FANOUT_MS = 2_000;
/** A position from a device not in the device map reloads the devices at most this often. */
const UNKNOWN_DEVICE_REFRESH_MS = 60_000;
/** History recording: socket positions go to the VPS store in batches (memory only here). */
const HISTORY_FLUSH_AT = 500;
const HISTORY_BATCH_MAX = 5_000;
/** If the VPS is down, keep at most this many positions waiting (oldest dropped first). */
const HISTORY_BUFFER_CAP = 20_000;

type HistorySource = "socket" | "forward" | "http";
type HistoryEntry = Record<string, any> & { __receivedAt: string; __source: HistorySource };

type BridgeEnv = RealtimeEnv & {
  REALTIME_HUB?: DurableObjectNamespace;
  TRACCAR_SOCKET_BRIDGE?: DurableObjectNamespace;
  /** "false" stops sending socket positions to the VPS history store. */
  TRACCAR_HISTORY_RECORDING?: string;
};

type HistoryPoint = {
  deviceId: number;
  fixTime: string;
  latitude: number;
  longitude: number;
  speed: number;
  course: number;
  valid?: boolean;
  address?: string | null;
  attributes: Record<string, unknown>;
};

type InterestMap = Record<string, number>;

const normalizeBase = (raw: string) =>
  String(raw ?? "")
    .trim()
    .replace(/\/$/, "")
    .replace(/\/api$/i, "");

const pickSetCookie = (headers: Headers): string => {
  const anyHeaders = headers as Headers & { getAll?: (name: string) => string[] };
  const all =
    typeof anyHeaders.getAll === "function"
      ? anyHeaders.getAll("set-cookie")
      : [headers.get("set-cookie") ?? ""];
  return all
    .flatMap((value) => String(value ?? "").split(/,(?=[^;]+?=)/))
    .map((part) => String(part ?? "").split(";")[0]?.trim())
    .filter(Boolean)
    .join("; ");
};

/** Errors are shown in Device Health; never echo Traccar tokens or passwords from URLs. */
const redactSecrets = (text: string) =>
  text.replace(/([?&](?:token|password|k)=)[^&\s"']+/gi, "$1***").replace(/(\/\/[^:/\s]+:)[^@/\s]+@/g, "$1***@");

export class TraccarSocketBridge implements DurableObject {
  private devices = new Map<number, any>();
  private positions = new Map<number, any>();
  private cookie = "";
  private socket: WebSocket | null = null;
  private connecting: Promise<void> | null = null;
  private lastPayload: TraccarLivePayload | null = null;
  private lastError = "";
  private interested: InterestMap = {};
  private recentEvents: any[] = [];
  private history = new Map<number, HistoryEntry[]>();
  private lastSocketAt = "";
  private lastForwardAt = "";
  private historyBuffer: HistoryPoint[] = [];
  private historyFlushing = false;
  private historyStats = { sent: 0, dropped: 0, failedFlushes: 0, lastSentAt: "", lastError: "" };
  private fanOutTimer: ReturnType<typeof setTimeout> | null = null;
  private unknownDeviceRefreshAt = 0;

  constructor(
    private readonly state: DurableObjectState,
    private readonly env: BridgeEnv
  ) {
    // In-memory only: no Durable Object storage reads or writes (alarms only). After a
    // restart the Traccar cookie comes back from a fresh login and tenant interest from
    // the realtime hubs, which re-register every few seconds. Old stored keys are left as is.
  }

  private async ensureAlarm(ms = RECONNECT_ALARM_MS) {
    const existing = await this.state.storage.getAlarm();
    if (existing == null) {
      await this.state.storage.setAlarm(Date.now() + ms);
    }
  }

  private buildPayload(source: TraccarLivePayload["source"] = "socket"): TraccarLivePayload {
    const payload = buildTraccarLivePayload(
      Array.from(this.devices.values()),
      Array.from(this.positions.values()),
      { source, degraded: this.socket == null }
    );
    // In memory only: this runs on every Traccar message and a storage write each time
    // was a billed Durable Object row write every few seconds.
    this.lastPayload = payload;
    return payload;
  }

  private async openSession(): Promise<boolean> {
    const base = normalizeBase(String(this.env.TRACCAR_BASE_URL ?? ""));
    if (!base) {
      this.lastError = "TRACCAR_BASE_URL not configured";
      return false;
    }

    const token = String(this.env.TRACCAR_TOKEN ?? "").trim();
    const user = String(this.env.TRACCAR_USERNAME ?? "").trim();
    const pass = String(this.env.TRACCAR_PASSWORD ?? "").trim();

    const attempts: Array<() => Promise<Response>> = [];
    if (token) {
      attempts.push(() =>
        fetch(`${base}/api/session?token=${encodeURIComponent(token)}`, {
          method: "GET",
          redirect: "manual"
        })
      );
    }
    if (user && pass) {
      attempts.push(() => {
        const body = new URLSearchParams({ email: user, password: pass });
        return fetch(`${base}/api/session`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded", Accept: "application/json" },
          body,
          redirect: "manual"
        });
      });
    }

    for (const attempt of attempts) {
      try {
        const resp = await attempt();
        const cookie = pickSetCookie(resp.headers);
        if (cookie) {
          this.cookie = cookie;
        }
        if (resp.ok || (resp.status >= 300 && resp.status < 400 && cookie)) {
          this.lastError = "";
          return Boolean(this.cookie);
        }
        this.lastError = `session HTTP ${resp.status}`;
      } catch (err: any) {
        this.lastError = redactSecrets(String(err?.message ?? err));
      }
    }
    return Boolean(this.cookie);
  }

  /** `missingOnly` adds devices the map lacks and never replaces newer socket positions. */
  private async seedFromHttp(options?: { missingOnly?: boolean }) {
    const seeded = await fetchTraccarLivePayload(this.env);
    if (!seeded.ok || !Array.isArray(seeded.live)) return;
    const missingOnly = Boolean(options?.missingOnly);
    // Reconstruct device/position maps from the HTTP live rows so socket deltas merge cleanly.
    for (const row of seeded.live) {
      const id = Number(row?.deviceId ?? 0);
      if (!Number.isFinite(id) || id <= 0) continue;
      if (missingOnly && this.devices.has(id)) continue;
      this.devices.set(id, {
        id,
        uniqueId: row.imei,
        name: row.name,
        status: row.status,
        lastUpdate: row.lastUpdate,
        attributes: row.fuelConfig ? { viviFuelComputeEnabled: row.fuelConfig.enabled } : undefined
      });
      if (row.position && !(missingOnly && this.positions.has(id))) {
        this.positions.set(id, {
          deviceId: id,
          latitude: row.position.lat,
          longitude: row.position.lng,
          speed: row.position.speed,
          course: row.position.course ?? row.position.heading,
          altitude: row.position.altitude,
          accuracy: row.position.accuracy,
          address: row.position.address,
          valid: row.position.valid,
          protocol: row.position.protocol,
          serverTime: row.position.serverTime,
          fixTime: row.position.fixTime,
          deviceTime: row.position.deviceTime,
          geofenceIds: row.position.geofenceIds,
          attributes: row.position.attributes
        });
      }
    }
    if (missingOnly) this.buildPayload("socket");
    else this.lastPayload = { ...seeded, source: "http" };
  }

  /** Latest position per device plus a short history for Device Health. */
  private recordPosition(position: any, source: HistorySource) {
    const id = Number(position?.deviceId ?? 0);
    if (!Number.isFinite(id) || id <= 0) return false;
    this.positions.set(id, position);
    if (!this.devices.has(id)) this.refreshForUnknownDevice();
    const list = this.history.get(id) ?? [];
    const key = (row: any) => String(row?.id ?? "") || `${row?.fixTime ?? ""}|${row?.serverTime ?? ""}`;
    const incomingKey = key(position);
    if (!list.some((row) => key(row) === incomingKey)) {
      list.push({ ...position, __receivedAt: new Date().toISOString(), __source: source });
      if (list.length > HISTORY_MAX) list.splice(0, list.length - HISTORY_MAX);
      this.history.set(id, list);
    }
    return true;
  }

  /**
   * The device map is seeded only while it is empty, so a device created later (for example
   * one just commissioned) would have positions but no live row. Reload it, throttled.
   */
  private refreshForUnknownDevice() {
    const now = Date.now();
    if (now - this.unknownDeviceRefreshAt < UNKNOWN_DEVICE_REFRESH_MS) return;
    this.unknownDeviceRefreshAt = now;
    void this.seedFromHttp({ missingOnly: true })
      .then(() => this.fanOutLive())
      .catch(() => {
        // best-effort; the next unknown position retries after the throttle window
      });
  }

  private scheduleFanOut() {
    if (this.fanOutTimer) return;
    this.fanOutTimer = setTimeout(() => {
      this.fanOutTimer = null;
      void this.fanOutLive();
    }, FORWARD_FANOUT_MS);
  }

  /**
   * Traccar HTTP forwarding (forward.url / event.forward.url with JSON). Fed by Traccar
   * as positions arrive, so live data keeps flowing without polling the Traccar API.
   */
  private applyForwarded(body: unknown): { positions: number; events: any[] } {
    const { devices, positions, events } = normalizeTraccarForwardPayload(body);
    for (const device of devices) {
      const id = Number(device?.id ?? 0);
      if (Number.isFinite(id) && id > 0) this.devices.set(id, { ...(this.devices.get(id) ?? {}), ...device });
    }
    let recorded = 0;
    for (const position of positions) {
      if (this.recordPosition(position, "forward")) recorded += 1;
    }
    if (events.length) this.recentEvents = [...this.recentEvents, ...events].slice(-EVENT_RING_MAX);
    if (recorded || events.length) this.lastForwardAt = new Date().toISOString();
    return { positions: recorded, events };
  }

  /** Pushed data is current: the socket is open or Traccar forwarded something recently. */
  private feedIsFresh(): boolean {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) return true;
    const forwardedMs = Date.parse(this.lastForwardAt);
    return Number.isFinite(forwardedMs) && Date.now() - forwardedMs < 2 * 60_000;
  }

  private resolveDeviceId(deviceIdRaw: string, imeiRaw: string): number {
    const direct = Number(deviceIdRaw);
    if (Number.isFinite(direct) && direct > 0) return direct;
    const imei = String(imeiRaw ?? "").trim();
    if (!imei) return 0;
    for (const [id, device] of this.devices) {
      if (String(device?.uniqueId ?? "").trim() === imei) return id;
    }
    return 0;
  }

  /** Cold start only: one Traccar read so the popup is not empty until the next report. */
  private async seedHistoryFromHttp(deviceId: number) {
    const to = new Date();
    const from = new Date(to.getTime() - 30 * 60_000);
    const query = new URLSearchParams({ deviceId: String(deviceId), from: from.toISOString(), to: to.toISOString() });
    const resp = await traccarFetch(this.env, `/api/positions?${query.toString()}`).catch(() => null);
    const rows = resp?.ok && Array.isArray(resp.body) ? (resp.body as any[]) : [];
    for (const row of rows.slice(-HISTORY_MAX)) this.recordPosition(row, "http");
  }

  private applySocketMessage(raw: string): { liveChanged: boolean; events: any[] } {
    let body: any = null;
    try {
      body = JSON.parse(raw);
    } catch {
      return { liveChanged: false, events: [] };
    }
    let liveChanged = false;
    const devices = Array.isArray(body?.devices) ? body.devices : [];
    const positions = Array.isArray(body?.positions) ? body.positions : [];
    const events = Array.isArray(body?.events) ? body.events : [];
    for (const device of devices) {
      const id = Number(device?.id ?? 0);
      if (!Number.isFinite(id) || id <= 0) continue;
      this.devices.set(id, { ...(this.devices.get(id) ?? {}), ...device });
      liveChanged = true;
    }
    for (const position of positions) {
      if (this.recordPosition(position, "socket")) liveChanged = true;
      this.bufferHistoryPoint(position);
    }
    if (this.historyBuffer.length >= HISTORY_FLUSH_AT) void this.flushHistory();
    if (positions.length || devices.length) this.lastSocketAt = new Date().toISOString();
    if (events.length) {
      this.recentEvents = [...this.recentEvents, ...events].slice(-EVENT_RING_MAX);
    }
    return { liveChanged, events };
  }

  private historyEnabled(): boolean {
    if (String(this.env.TRACCAR_HISTORY_RECORDING ?? "").trim().toLowerCase() === "false") return false;
    const key = String(this.env.API_KEY ?? this.env.API_KEY_PERMANENT ?? "").trim();
    return Boolean(key && resolveVpsOrigin(this.env));
  }

  private bufferHistoryPoint(position: any) {
    if (!this.historyEnabled()) return;
    const deviceId = Number(position?.deviceId);
    const latitude = Number(position?.latitude);
    const longitude = Number(position?.longitude);
    const fixTime = String(position?.fixTime ?? position?.deviceTime ?? "");
    if (!Number.isFinite(deviceId) || deviceId <= 0 || !fixTime) return;
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
    const attrs = (position?.attributes ?? {}) as Record<string, unknown>;
    // Only what trips need; keeps the in-memory buffer small.
    this.historyBuffer.push({
      deviceId,
      fixTime,
      latitude,
      longitude,
      speed: Number(position?.speed) || 0,
      course: Number(position?.course) || 0,
      valid: position?.valid,
      address: position?.address ?? null,
      attributes: {
        ...(attrs.motion !== undefined ? { motion: attrs.motion } : {}),
        ...(attrs.ignition !== undefined ? { ignition: attrs.ignition } : {}),
        ...(attrs.totalDistance !== undefined ? { totalDistance: attrs.totalDistance } : {})
      }
    });
    if (this.historyBuffer.length > HISTORY_BUFFER_CAP) {
      const overflow = this.historyBuffer.length - HISTORY_BUFFER_CAP;
      this.historyBuffer.splice(0, overflow);
      this.historyStats.dropped += overflow;
    }
  }

  /** POST buffered positions to the VPS store; on failure they stay queued for the next try. */
  private async flushHistory() {
    if (this.historyFlushing || !this.historyBuffer.length || !this.historyEnabled()) return;
    this.historyFlushing = true;
    const batch = this.historyBuffer.splice(0, HISTORY_BATCH_MAX);
    try {
      const resp = await fetch(`${resolveVpsOrigin(this.env)}/ingest/traccar-positions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": String(this.env.API_KEY ?? this.env.API_KEY_PERMANENT ?? "").trim(),
          "x-vivi-forwarded-by": "traccar-socket-bridge"
        },
        body: JSON.stringify({ positions: batch }),
        signal: AbortSignal.timeout(20_000)
      });
      if (!resp.ok) throw new Error(`VPS store HTTP ${resp.status}`);
      this.historyStats.sent += batch.length;
      this.historyStats.lastSentAt = new Date().toISOString();
      this.historyStats.lastError = "";
    } catch (err: any) {
      this.historyBuffer.unshift(...batch);
      this.historyStats.failedFlushes += 1;
      this.historyStats.lastError = redactSecrets(String(err?.message ?? err)).slice(0, 160);
    } finally {
      this.historyFlushing = false;
    }
  }

  private interestedTenants(): string[] {
    const now = Date.now();
    return Object.entries(this.interested)
      .filter(([, at]) => now - Number(at ?? 0) < INTEREST_TTL_MS)
      .map(([tenantId]) => tenantId);
  }

  private async fanOutLive() {
    const payload = this.buildPayload("socket");
    const tenants = this.interestedTenants();
    const ns = this.env.REALTIME_HUB;
    if (!tenants.length || !ns) return;
    await Promise.allSettled(
      tenants.map(async (tenantId) => {
        try {
          const stub = ns.get(ns.idFromName(tenantId));
          await stub.fetch(`https://realtime/notify/live?tenant=${encodeURIComponent(tenantId)}`, {
            method: "POST",
            headers: { "x-tenant-id": tenantId, "content-type": "application/json" },
            body: JSON.stringify(payload)
          });
        } catch {
          // best-effort
        }
      })
    );
  }

  private async fanOutEvents(events: any[]) {
    if (!events.length) return;
    const tenants = this.interestedTenants();
    const ns = this.env.REALTIME_HUB;
    if (!tenants.length || !ns) return;
    await Promise.allSettled(
      tenants.map(async (tenantId) => {
        try {
          const stub = ns.get(ns.idFromName(tenantId));
          await stub.fetch(`https://realtime/notify/streams?tenant=${encodeURIComponent(tenantId)}`, {
            method: "POST",
            headers: { "x-tenant-id": tenantId, "content-type": "application/json" },
            body: JSON.stringify({ events, alerts: [], tenantId })
          });
        } catch {
          // best-effort
        }
      })
    );
  }

  private async connectSocket(): Promise<void> {
    if (this.socket && (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) {
      return;
    }
    if (this.connecting) return this.connecting;

    this.connecting = (async () => {
      const base = normalizeBase(String(this.env.TRACCAR_BASE_URL ?? ""));
      if (!base) {
        this.lastError = "TRACCAR_BASE_URL not configured";
        return;
      }
      if (!this.cookie && !String(this.env.TRACCAR_TOKEN ?? "").trim()) {
        const ok = await this.openSession();
        if (!ok) return;
      }
      if (!this.devices.size) {
        await this.seedFromHttp();
      }

      const httpUrl = new URL(base.includes("://") ? base : `http://${base}`);
      // Workers open WebSockets with fetch() + Upgrade on an http(s):// URL; ws:// is rejected.
      // AsyncSocketServlet accepts ?token= (preferred) or session cookie.
      const token = String(this.env.TRACCAR_TOKEN ?? "").trim();
      const wsUrl = token
        ? `${httpUrl.protocol}//${httpUrl.host}/api/socket?token=${encodeURIComponent(token)}`
        : `${httpUrl.protocol}//${httpUrl.host}/api/socket`;

      try {
        const headers: Record<string, string> = {
          Upgrade: "websocket",
          Connection: "Upgrade",
          Origin: httpUrl.origin
        };
        if (this.cookie) headers.Cookie = this.cookie;
        const resp = await fetch(wsUrl, { headers });
        const socket = resp.webSocket;
        if (!socket) {
          this.lastError = `socket upgrade failed (${resp.status})`;
          // Cookie may be stale — clear and retry next alarm.
          if (resp.status === 401 || resp.status === 403) {
            this.cookie = "";
          }
          return;
        }
        socket.accept();
        this.socket = socket;
        this.lastError = "";

        socket.addEventListener("message", (event) => {
          const text = typeof event.data === "string" ? event.data : new TextDecoder().decode(event.data as ArrayBuffer);
          const applied = this.applySocketMessage(text);
          if (applied.liveChanged) void this.fanOutLive();
          if (applied.events.length) void this.fanOutEvents(applied.events);
        });
        socket.addEventListener("close", () => {
          this.socket = null;
          void this.ensureAlarm(3_000);
        });
        socket.addEventListener("error", () => {
          this.socket = null;
          this.lastError = "socket error";
          void this.ensureAlarm(3_000);
        });

        // Push current cache immediately after connect.
        void this.fanOutLive();
      } catch (err: any) {
        this.lastError = redactSecrets(String(err?.message ?? err));
        this.socket = null;
      }
    })().finally(() => {
      this.connecting = null;
    });

    return this.connecting;
  }

  private pruneInterest() {
    const now = Date.now();
    let changed = false;
    for (const [tenantId, at] of Object.entries(this.interested)) {
      if (now - Number(at ?? 0) >= INTEREST_TTL_MS) {
        delete this.interested[tenantId];
        changed = true;
      }
    }
    return changed;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (path.endsWith("/interest") || path === "/interest") {
      const tenantId = String(url.searchParams.get("tenant") ?? request.headers.get("x-tenant-id") ?? "").trim();
      if (!tenantId) {
        return new Response(JSON.stringify({ ok: false, error: "tenant required" }), {
          status: 400,
          headers: { "content-type": "application/json" }
        });
      }
      this.interested[tenantId] = Date.now();
      await this.connectSocket();
      await this.ensureAlarm();
      return new Response(JSON.stringify({ ok: true, tenantId, socket: Boolean(this.socket) }), {
        headers: { "content-type": "application/json" }
      });
    }

    // Cron wake-up: history recording keeps the socket open even with no Live viewers.
    if (path.endsWith("/keepalive") || path === "/keepalive") {
      if (this.historyEnabled()) {
        await this.connectSocket();
        await this.ensureAlarm();
        void this.flushHistory();
      }
      return new Response(
        JSON.stringify({ ok: true, socket: Boolean(this.socket), history: this.historyEnabled(), queued: this.historyBuffer.length }),
        { headers: { "content-type": "application/json" } }
      );
    }

    if (path.endsWith("/live") || path === "/live" || path === "/") {
      await this.connectSocket();
      await this.ensureAlarm();
      if (!this.lastPayload || !this.lastPayload.live?.length) {
        await this.seedFromHttp();
      }
      // Rebuild when forwarding updated positions since the last snapshot.
      const payload =
        this.lastForwardAt && (!this.lastPayload || String(this.lastPayload.at ?? "") < this.lastForwardAt)
          ? this.buildPayload("socket")
          : this.lastPayload ?? this.buildPayload(this.socket ? "socket" : "cache");
      return new Response(JSON.stringify({ ...payload, feedFresh: this.feedIsFresh() }), {
        headers: { "content-type": "application/json" }
      });
    }

    if ((path.endsWith("/forward") || path === "/forward") && request.method === "POST") {
      let body: unknown = null;
      try {
        body = await request.json();
      } catch {
        return new Response(JSON.stringify({ ok: false, error: "invalid json" }), {
          status: 400,
          headers: { "content-type": "application/json" }
        });
      }
      const applied = this.applyForwarded(body);
      if (applied.positions) this.scheduleFanOut();
      if (applied.events.length) void this.fanOutEvents(applied.events);
      return new Response(JSON.stringify({ ok: true, positions: applied.positions, events: applied.events.length }), {
        headers: { "content-type": "application/json" }
      });
    }

    if (path.endsWith("/telemetry") || path === "/telemetry") {
      const deviceId = this.resolveDeviceId(
        String(url.searchParams.get("deviceId") ?? ""),
        String(url.searchParams.get("imei") ?? "")
      );
      if (!deviceId) {
        return new Response(JSON.stringify({ ok: false, error: "device not found" }), {
          status: 404,
          headers: { "content-type": "application/json" }
        });
      }
      // Keep the push feed open while someone is watching.
      await this.connectSocket();
      await this.ensureAlarm();
      if (!(this.history.get(deviceId)?.length)) await this.seedHistoryFromHttp(deviceId);
      const history = [...(this.history.get(deviceId) ?? [])].reverse();
      const device = this.devices.get(deviceId) ?? null;
      return new Response(
        JSON.stringify({
          ok: true,
          deviceId,
          device: device
            ? {
                id: device.id,
                name: device.name,
                uniqueId: device.uniqueId,
                status: device.status,
                lastUpdate: device.lastUpdate,
                model: device.model,
                phone: device.phone
              }
            : null,
          history,
          feed: {
            socket: Boolean(this.socket),
            lastSocketAt: this.lastSocketAt || null,
            lastForwardAt: this.lastForwardAt || null,
            error: this.lastError || undefined,
            history: { enabled: this.historyEnabled(), queued: this.historyBuffer.length, ...this.historyStats }
          }
        }),
        { headers: { "content-type": "application/json", "cache-control": "no-store" } }
      );
    }

    if (path.endsWith("/status") || path === "/status") {
      return new Response(
        JSON.stringify({
          ok: true,
          socket: Boolean(this.socket),
          devices: this.devices.size,
          positions: this.positions.size,
          interested: Object.keys(this.interested).length,
          lastSocketAt: this.lastSocketAt || null,
          lastForwardAt: this.lastForwardAt || null,
          error: this.lastError || undefined,
          history: { enabled: this.historyEnabled(), queued: this.historyBuffer.length, ...this.historyStats }
        }),
        { headers: { "content-type": "application/json" } }
      );
    }

    return new Response(JSON.stringify({ ok: false, error: "not found" }), {
      status: 404,
      headers: { "content-type": "application/json" }
    });
  }

  async alarm(): Promise<void> {
    try {
      this.pruneInterest();
      await this.flushHistory();
      const hasInterest = Object.keys(this.interested).length > 0 || this.historyEnabled();
      if (!hasInterest) {
        try {
          this.socket?.close();
        } catch {
          // ignore
        }
        this.socket = null;
        return;
      }
      if (!this.socket) {
        await this.connectSocket();
      } else if (!this.devices.size) {
        await this.seedFromHttp();
        await this.fanOutLive();
      }
    } finally {
      if (Object.keys(this.interested).length > 0 || this.historyEnabled()) {
        await this.state.storage.setAlarm(Date.now() + RECONNECT_ALARM_MS);
      }
    }
  }
}

export async function registerTraccarLiveInterest(
  env: { TRACCAR_SOCKET_BRIDGE?: DurableObjectNamespace },
  tenantId: string
): Promise<void> {
  const tid = String(tenantId ?? "").trim();
  const ns = env.TRACCAR_SOCKET_BRIDGE;
  if (!tid || !ns) return;
  try {
    const stub = ns.get(ns.idFromName(BRIDGE_NAME));
    await stub.fetch(`https://traccar-bridge/interest?tenant=${encodeURIComponent(tid)}`, {
      method: "POST",
      headers: { "x-tenant-id": tid }
    });
  } catch {
    // best-effort
  }
}

/** Called from the cron so history recording reconnects after deploys and evictions. */
export async function keepTraccarBridgeAlive(env: { TRACCAR_SOCKET_BRIDGE?: DurableObjectNamespace }): Promise<void> {
  const ns = env.TRACCAR_SOCKET_BRIDGE;
  if (!ns) return;
  try {
    await ns.get(ns.idFromName(BRIDGE_NAME)).fetch("https://traccar-bridge/keepalive", { method: "POST" });
  } catch {
    // best-effort; the next cron run tries again
  }
}

export async function fetchTraccarLiveFromBridge(
  env: { TRACCAR_SOCKET_BRIDGE?: DurableObjectNamespace } & RealtimeEnv
): Promise<TraccarLivePayload | null> {
  const ns = env.TRACCAR_SOCKET_BRIDGE;
  if (!ns) return null;
  try {
    const stub = ns.get(ns.idFromName(BRIDGE_NAME));
    const res = await stub.fetch("https://traccar-bridge/live", { method: "GET" });
    if (!res.ok) return null;
    return (await res.json()) as TraccarLivePayload;
  } catch {
    return null;
  }
}

/** Hand a Traccar forwarding payload to the bridge (positions, devices, events). */
export async function forwardTraccarPayloadToBridge(
  env: { TRACCAR_SOCKET_BRIDGE?: DurableObjectNamespace },
  body: unknown
): Promise<{ ok: boolean; positions?: number; events?: number }> {
  const ns = env.TRACCAR_SOCKET_BRIDGE;
  if (!ns) return { ok: false };
  try {
    const stub = ns.get(ns.idFromName(BRIDGE_NAME));
    const res = await stub.fetch("https://traccar-bridge/forward", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    });
    if (!res.ok) return { ok: false };
    return (await res.json()) as { ok: boolean; positions?: number; events?: number };
  } catch {
    return { ok: false };
  }
}

/** Recent telemetry for one device from the push feed (Device Health). */
export async function readDeviceTelemetryFromBridge(
  env: { TRACCAR_SOCKET_BRIDGE?: DurableObjectNamespace },
  params: { deviceId?: string; imei?: string }
): Promise<{ status: number; body: unknown }> {
  const ns = env.TRACCAR_SOCKET_BRIDGE;
  if (!ns) return { status: 503, body: { ok: false, error: "Live telemetry bridge is not configured" } };
  const query = new URLSearchParams();
  if (params.deviceId) query.set("deviceId", params.deviceId);
  if (params.imei) query.set("imei", params.imei);
  try {
    const stub = ns.get(ns.idFromName(BRIDGE_NAME));
    const res = await stub.fetch(`https://traccar-bridge/telemetry?${query.toString()}`, { method: "GET" });
    return { status: res.status, body: await res.json() };
  } catch {
    return { status: 502, body: { ok: false, error: "Live telemetry bridge unavailable" } };
  }
}
