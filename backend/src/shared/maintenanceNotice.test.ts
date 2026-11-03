import { beforeEach, describe, expect, it } from "vitest";
import {
  buildMaintenanceState,
  DEFAULT_MAINTENANCE_MESSAGE,
  INACTIVE_MAINTENANCE,
  MAX_MAINTENANCE_MINUTES,
  parseMaintenanceState,
  publicMaintenanceView
} from "./maintenanceNotice";
import { readMaintenanceForWorker, resetMaintenanceReadCacheForTests } from "./maintenanceWorkerRead";

const NOW = Date.parse("2026-11-04T10:00:00.000Z");

describe("maintenance flag state", () => {
  it("reads missing, malformed and inactive rows as off", () => {
    expect(parseMaintenanceState(null, NOW).active).toBe(false);
    expect(parseMaintenanceState("{not json", NOW).active).toBe(false);
    expect(parseMaintenanceState({ active: "yes", expiresAt: "2026-11-04T12:00:00Z" }, NOW).active).toBe(false);
  });

  it("drops an expired notice so a dead deploy cannot leave it up", () => {
    const raw = { active: true, expiresAt: "2026-11-04T09:59:59Z" };
    expect(parseMaintenanceState(raw, NOW).active).toBe(false);
    expect(parseMaintenanceState({ active: true }, NOW).active).toBe(false);
  });

  it("turns on with the default message and a capped expiry", () => {
    const on = buildMaintenanceState({ active: true, expiresInMinutes: 99_999 }, INACTIVE_MAINTENANCE, NOW);
    expect(on.active).toBe(true);
    expect(on.message).toBe(DEFAULT_MAINTENANCE_MESSAGE);
    expect(Date.parse(on.expiresAt!)).toBe(NOW + MAX_MAINTENANCE_MINUTES * 60_000);
    expect(parseMaintenanceState(JSON.stringify(on), NOW)).toEqual(on);
  });

  it("keeps the first startedAt across modules and clears on active:false", () => {
    const first = buildMaintenanceState({ active: true, module: "vps-api" }, INACTIVE_MAINTENANCE, NOW);
    const second = buildMaintenanceState({ active: true, module: "frontend" }, first, NOW + 600_000);
    expect(second.startedAt).toBe(first.startedAt);
    expect(second.module).toBe("frontend");
    const off = buildMaintenanceState({ active: false }, second, NOW + 900_000);
    expect(off.active).toBe(false);
  });

  it("public view hides deploy detail", () => {
    const on = buildMaintenanceState({ active: true, module: "worker-api" }, INACTIVE_MAINTENANCE, NOW);
    expect(publicMaintenanceView(on)).not.toHaveProperty("module");
    expect(publicMaintenanceView(INACTIVE_MAINTENANCE).message).toBe("");
  });
});

describe("Worker read of the flag", () => {
  const active = { active: true, message: "Updating", startedAt: null, expiresAt: "2026-11-04T12:00:00.000Z" };
  const memoryCache = () => {
    const rows = new Map<string, string>();
    return {
      rows,
      match: async (key: any) => (rows.has(String(key)) ? new Response(rows.get(String(key))) : undefined),
      put: async (key: any, response: Response) => {
        rows.set(String(key), await response.text());
      }
    };
  };

  beforeEach(() => resetMaintenanceReadCacheForTests());

  it("returns the VPS answer", async () => {
    const state = await readMaintenanceForWorker({
      vpsOrigin: "https://vps",
      fetchImpl: (async () => new Response(JSON.stringify(active))) as any,
      now: () => NOW
    });
    expect(state).toMatchObject({ active: true, message: "Updating", source: "vps" });
  });

  it("serves the last good answer while the VPS restarts", async () => {
    const cache = memoryCache();
    await readMaintenanceForWorker({
      vpsOrigin: "https://vps",
      fetchImpl: (async () => new Response(JSON.stringify(active))) as any,
      cache,
      now: () => NOW
    });
    resetMaintenanceReadCacheForTests(); // new isolate: only the colo cache survives
    const state = await readMaintenanceForWorker({
      vpsOrigin: "https://vps",
      fetchImpl: (async () => {
        throw new Error("connect ECONNREFUSED");
      }) as any,
      cache,
      now: () => NOW + 60_000
    });
    expect(state).toMatchObject({ active: true, source: "cache" });
  });

  it("never throws: no VPS, no cache reads as off", async () => {
    const state = await readMaintenanceForWorker({
      vpsOrigin: "https://vps",
      fetchImpl: (async () => new Response("bad gateway", { status: 502 })) as any,
      cache: null,
      now: () => NOW
    });
    expect(state).toMatchObject({ active: false, source: "unavailable" });
  });

  it("gives up on a hung VPS after the timeout", async () => {
    const state = await readMaintenanceForWorker({
      vpsOrigin: "https://vps",
      timeoutMs: 20,
      fetchImpl: ((_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))))) as any,
      now: () => NOW
    });
    expect(state.source).toBe("unavailable");
  });
});
