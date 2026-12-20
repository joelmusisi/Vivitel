import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import bodyParser from "body-parser";
import express from "express";
import { describe, expect, it } from "vitest";
import { createAssetPositionSync } from "../../shared/assetPositionSync";
import { createTraccarPositionStore } from "../../shared/traccarPositionStore";
import { registerTraccarHistoryRoutes } from "./registerTraccarHistoryRoutes";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

function openDb() {
  const db = new DatabaseSync(":memory:") as any;
  db.transaction = (fn: any) => fn;
  return db;
}

describe("Traccar position routes keep vehicle records current", () => {
  it("updates the vehicle from positions the API passes on in batches", async () => {
    const assets = openDb();
    assets.exec("CREATE TABLE assets (id TEXT, tenant_id TEXT, data TEXT, updated_at TEXT, PRIMARY KEY (id, tenant_id))");
    assets.prepare("INSERT INTO assets VALUES ('a', 't', ?, '')").run(JSON.stringify({ traccarDeviceId: 7, lastSeen: "2026-12-17T20:37:00Z" }));
    const positionsDb = openDb();
    const store = createTraccarPositionStore(function () { return positionsDb; } as any, ":memory:");
    const sync = createAssetPositionSync(assets);

    const app = express();
    app.use(bodyParser.json());
    registerTraccarHistoryRoutes({
      app,
      store,
      requireApiKey: (req: any) => req.header("x-api-key") === "k",
      forwardKey: "",
      onPositions: (positions) => sync.add(positions)
    });
    const server = app.listen(0);
    try {
      const { port } = server.address() as AddressInfo;
      const fixTime = new Date(Date.now() - 60_000).toISOString();
      const response = await fetch(`http://127.0.0.1:${port}/ingest/traccar-positions`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": "k" },
        body: JSON.stringify({ positions: [{ deviceId: 7, fixTime, latitude: 0.3, longitude: 32.5, speed: 20, attributes: { ignition: true } }] })
      });
      expect(await response.json()).toMatchObject({ ok: true, added: 1 });
      expect(sync.flush()).toBe(1);
      const data = JSON.parse(assets.prepare("SELECT data FROM assets").get().data);
      expect(data.lastSeen).toBe(fixTime);
      expect(data.lastTrip).toBe(data.lastSeen);
    } finally {
      server.close();
    }
  });
});
