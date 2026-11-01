import express from "express";
import { createServer } from "http";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { attachVpsRealtimeHub } from "./VpsRealtimeHub";

describe("VPS realtime WebSocket hub", () => {
  let server: ReturnType<typeof createServer> | undefined;
  let client: WebSocket | undefined;

  afterEach(async () => {
    client?.close();
    if (server?.listening) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    client = undefined;
    server = undefined;
  });

  it("authenticates Worker-forwarded WebSockets and emits only the tenant's Traccar live data", async () => {
    const app = express();
    app.use(express.json());
    server = createServer(app);
    attachVpsRealtimeHub(server, app, {
      apiKey: "worker-secret",
      db: {
        // tenant-a owns Truck 7 only; Truck 8 belongs to another tenant on the shared Traccar.
        prepare: (sql: string) => ({
          all: (tenantId?: string) =>
            /FROM assets/.test(sql) && tenantId === "tenant-a"
              ? [{ data: JSON.stringify({ imei: "imei-7", site: "Depot", registration: "Truck 7" }) }]
              : [],
          get: () => undefined
        })
      },
      traccarFetch: vi.fn(async (path: string) => ({
        ok: true,
        status: 200,
        body:
          path === "/api/devices?all=true"
            ? [
                { id: 7, uniqueId: "imei-7", name: "Truck 7", status: "online" },
                { id: 8, uniqueId: "imei-8", name: "Other tenant truck", status: "online" }
              ]
            : [
                { deviceId: 7, latitude: -1.2, longitude: 36.8, speed: 4 },
                { deviceId: 8, latitude: 0.3, longitude: 32.5, speed: 9 }
              ]
      })),
      listSupportDeskAgents: () => []
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP listener.");

    client = new WebSocket(`ws://127.0.0.1:${address.port}/ws?tenant=tenant-a`, {
      headers: {
        "x-api-key": "worker-secret",
        "x-tenant-id": "tenant-a",
        "x-vivi-forwarded-by": "cloudflare-worker"
      }
    });
    const envelopes: Array<{ type: string; payload?: any }> = [];
    client.on("message", (data) => {
      const message = JSON.parse(data.toString());
      envelopes.push(message);
      if (message.type === "ready") client?.send(JSON.stringify({ type: "subscribe", channels: ["live"] }));
    });
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Timed out waiting for live data.")), 5_000);
      const check = setInterval(() => {
        if (envelopes.some((message) => message.type === "live.positions")) {
          clearTimeout(timeout);
          clearInterval(check);
          resolve();
        }
      }, 20);
      client!.once("error", reject);
    });
    const live = envelopes.find((message) => message.type === "live.positions");
    expect(live?.payload.live).toMatchObject([
      { deviceId: 7, imei: "imei-7", name: "Truck 7", position: { lat: -1.2, lng: 36.8 } }
    ]);
    // Another tenant's device on the same Traccar server is never sent.
    expect(live?.payload.live.some((row: any) => row.deviceId === 8)).toBe(false);
  });

  async function startHub(overrides: { traccarFetch?: any; db?: any } = {}) {
    const app = express();
    app.use(express.json());
    server = createServer(app);
    const traccarFetch =
      overrides.traccarFetch ??
      vi.fn(async (path: string) => ({
        ok: true,
        status: 200,
        body: path === "/api/devices?all=true" ? [{ id: 7, uniqueId: "imei-7", name: "Truck 7" }] : [{ deviceId: 7, latitude: 1, longitude: 2 }]
      }));
    const presenceWrites: string[] = [];
    attachVpsRealtimeHub(server, app, {
      apiKey: "worker-secret",
      db: overrides.db ?? {
        prepare: (sql: string) => ({
          all: (tenantId?: string) =>
            /FROM assets/.test(sql) && tenantId === "tenant-a" ? [{ data: JSON.stringify({ imei: "imei-7", site: "Depot" }) }] : [],
          get: () => undefined,
          run: (_tenant: string, key: string) => presenceWrites.push(key)
        })
      },
      traccarFetch,
      listSupportDeskAgents: () => []
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP listener.");
    return { port: address.port, traccarFetch, presenceWrites };
  }

  function connect(port: number, headers: Record<string, string>) {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    const envelopes: Array<{ type: string; payload?: any }> = [];
    socket.on("message", (data) => envelopes.push(JSON.parse(data.toString())));
    const waitFor = (type: string, count = 1) =>
      new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`Timed out waiting for ${type}.`)), 5_000);
        const check = setInterval(() => {
          if (envelopes.filter((message) => message.type === type).length >= count) {
            clearTimeout(timeout);
            clearInterval(check);
            resolve();
          }
        }, 10);
      });
    return { socket, envelopes, waitFor };
  }

  const workerHeaders = (userId: string) => ({
    "x-api-key": "worker-secret",
    "x-tenant-id": "tenant-a",
    "x-user-id": userId,
    "x-vivi-forwarded-by": "cloudflare-worker"
  });

  it("refuses upgrades that did not come through the Worker", async () => {
    const { port } = await startHub();
    const status = await new Promise<number>((resolve) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?tenant=tenant-a`, {
        headers: { "x-api-key": "worker-secret", "x-tenant-id": "tenant-a" }
      });
      socket.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      socket.on("open", () => resolve(101));
      socket.on("error", () => undefined);
    });
    expect(status).toBe(401);
  });

  it("never lets a verified user heartbeat as another agent", async () => {
    const { port, presenceWrites } = await startHub();
    const { socket, waitFor } = connect(port, workerHeaders("user-1"));
    client = socket;
    await waitFor("ready");
    socket.send(JSON.stringify({ type: "subscribe", channels: ["support"], userId: "someone-else" }));
    socket.send(JSON.stringify({ type: "support.heartbeat", agentId: "someone-else" }));
    await waitFor("support.heartbeat.ok");
    expect(presenceWrites).toContain("presence:user-1");
    expect(presenceWrites).not.toContain("presence:someone-else");
  });

  it("reads Traccar once for many sockets in the same tick", { timeout: 15_000 }, async () => {
    const { port, traccarFetch } = await startHub();
    const sockets = [connect(port, workerHeaders("user-1")), connect(port, workerHeaders("user-2")), connect(port, workerHeaders("user-3"))];
    try {
      await Promise.all(sockets.map(({ waitFor }) => waitFor("ready")));
      const positionReadCount = () => traccarFetch.mock.calls.filter(([path]: [string]) => path === "/api/positions").length;
      // The previous test may have left a warm shared payload: start from a fresh window.
      await new Promise((resolve) => setTimeout(resolve, 4_100));
      const before = positionReadCount();
      for (const { socket } of sockets) socket.send(JSON.stringify({ type: "subscribe", channels: ["live"], site: "Depot" }));
      await Promise.all(sockets.map(({ waitFor }) => waitFor("live.positions")));
      expect(positionReadCount() - before).toBe(1);
      for (const { envelopes } of sockets) {
        expect(envelopes.find((message) => message.type === "live.positions")?.payload.live).toHaveLength(1);
      }
    } finally {
      for (const { socket } of sockets) socket.close();
    }
  });
});
