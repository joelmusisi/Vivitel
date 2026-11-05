import express from "express";
import type { AddressInfo } from "node:net";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { registerMaintenanceRoutes } from "./registerMaintenanceRoutes";

const servers: Array<{ close: () => void }> = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

const start = async (db: any) => {
  const app = express();
  app.use(express.json());
  registerMaintenanceRoutes({ app, db, requireApiKey: (req) => req.header("x-api-key") === "svc" });
  const server = app.listen(0);
  servers.push(server);
  await new Promise((resolve) => server.once("listening", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

const freshDb = () => {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE kv_store (k TEXT, tenant_id TEXT, data TEXT, updated_at TEXT, PRIMARY KEY (k, tenant_id))");
  db.prepare("INSERT INTO kv_store VALUES (?, ?, ?, ?)").run("libraries:notification:site-1", "tenant-a", "[1,2,3]", "2026-01-01");
  return db;
};

describe("VPS maintenance routes", () => {
  it("public read is off by default; writes need the service key", async () => {
    const base = await start(freshDb());
    expect(await (await fetch(`${base}/health/maintenance`)).json()).toMatchObject({ active: false });
    const denied = await fetch(`${base}/system/maintenance`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ active: true })
    });
    expect(denied.status).toBe(401);
    expect((await (await fetch(`${base}/health/maintenance`)).json()).active).toBe(false);
  });

  it("turns the notice on and off without touching other rows", async () => {
    const db = freshDb();
    const base = await start(db);
    const post = (body: unknown) =>
      fetch(`${base}/system/maintenance`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": "svc" },
        body: JSON.stringify(body)
      });

    expect((await post({ active: "yes" })).status).toBe(400);
    expect((await post({ active: true, module: "vps-api" })).status).toBe(200);
    const on = await (await fetch(`${base}/health/maintenance`)).json();
    expect(on.active).toBe(true);
    expect(on).not.toHaveProperty("module");

    expect((await post({ active: false })).status).toBe(200);
    expect((await (await fetch(`${base}/health/maintenance`)).json()).active).toBe(false);

    const rows = db.prepare("SELECT k, tenant_id, data FROM kv_store ORDER BY k").all();
    expect(rows).toEqual([
      { k: "libraries:notification:site-1", tenant_id: "tenant-a", data: "[1,2,3]" },
      expect.objectContaining({ k: "system:maintenance:v1", tenant_id: "__system__" })
    ]);
  });

  it("reads as off when the store is broken", async () => {
    const base = await start({ prepare: () => { throw new Error("SQLITE_BUSY"); } });
    const response = await fetch(`${base}/health/maintenance`);
    expect(response.status).toBe(200);
    expect((await response.json()).active).toBe(false);
  });
});
