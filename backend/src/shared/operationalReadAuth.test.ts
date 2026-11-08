import express from "express";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { proxyOperationalRequestToVps } from "./vpsOperationalProxy";
import { registerSupportChatRoutes } from "../domains/device/presentation/registerSupportChatRoutes";
import { registerDeviceConfigurationRoutes } from "../presentation/config/registerDeviceConfigurationRoutes";
import { registerPatBindingsKvRoutes } from "../presentation/storage/registerPatBindingsKvRoutes";

/**
 * Operational rows are tenant data: a request without valid credentials must never read
 * them, neither through the Worker proxy nor straight from the VPS.
 */

describe("Worker → VPS proxy credentials", () => {
  const env = { VPS_ORIGIN: "https://vps.example", API_KEY: "service-key" } as any;

  afterEach(() => vi.unstubAllGlobals());

  const capture = () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    return () => (fetchMock.mock.calls[0][1] as RequestInit).headers as Headers;
  };

  it("does not add the service key to a request that arrived without credentials", async () => {
    const headers = capture();
    await proxyOperationalRequestToVps(new Request("https://api.example/d1/assets?tenant=t1"), env);
    expect(headers().get("x-api-key")).toBeNull();
  });

  it("adds the service key only when the Worker has authorised the caller", async () => {
    const headers = capture();
    await proxyOperationalRequestToVps(
      new Request("https://api.example/d1/assets?tenant=t1", { headers: { "x-api-key": "user-session", authorization: "Bearer x" } }),
      env,
      { useServiceKey: true }
    );
    expect(headers().get("x-api-key")).toBe("service-key");
    expect(headers().get("authorization")).toBeNull();
  });
});

describe("VPS read routes refuse requests without a key", () => {
  const servers: Array<{ close: () => void }> = [];
  afterEach(() => servers.splice(0).forEach((s) => s.close()));

  const touched: string[] = [];
  // Any database access before the key check fails the test.
  const db = new Proxy({}, { get: (_t, prop) => { touched.push(String(prop)); throw new Error("db touched"); } });
  const denyAll = () => false;

  const start = async () => {
    const app = express();
    app.use(express.json());
    registerSupportChatRoutes({ app, db, generateId: () => "id", requireApiKey: denyAll });
    registerDeviceConfigurationRoutes({
      app,
      db,
      requireApiKey: denyAll,
      valkeyGet: async () => { touched.push("valkey"); return null; },
      valkeySet: async () => undefined,
      valkeyDel: async () => undefined,
      parseStoredJson: (v: any) => v
    } as any);
    registerPatBindingsKvRoutes({
      app,
      db,
      Database: null,
      requireApiKey: denyAll,
      cryptoRandom: () => "id",
      loadBindingsFromDb: () => { touched.push("bindings"); return []; },
      persistBindingToDb: () => undefined,
      deleteBindingFromDb: () => undefined,
      purgeBindingsForTenant: () => 0,
      readTenant: () => ({ raw: "t1", tenant: "t1" }),
      inMemoryKv: {}
    } as any);
    const server = app.listen(0);
    servers.push(server);
    await new Promise((resolve) => server.once("listening", resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };

  it.each([
    ["GET", "/d1/bindings?tenant=t1"],
    ["GET", "/d1/configuration-groups?tenant=t1"],
    ["GET", "/d1/device-reporting-settings?tenant=t1"],
    ["GET", "/pat"],
    ["GET", "/support/chat?id=c1"],
    ["GET", "/support/chat/inbox?tenant=t1"],
    ["POST", "/support/chat"],
    ["POST", "/support/chat/reply"],
    ["POST", "/support/chat/end"]
  ])("%s %s -> 401", async (method, path) => {
    const base = await start();
    touched.length = 0;
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: method === "POST" ? "{}" : undefined
    });
    expect(response.status).toBe(401);
    expect(touched).toEqual([]);
  });
});
