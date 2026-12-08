import { describe, expect, it } from "vitest";
import worker from "../../worker";
import { runWorker } from "./workerTestSupport";

/**
 * Existing data forwarding must answer exactly as it did before TrackeraX was added.
 * These expectations were recorded on Release v2.56.25, before any TrackeraX code existed.
 */

const IMEI = "862000000000001";

const post = (path: string, body: unknown, headers: Record<string, string>, imeiTenants: string[] = [], assets: Record<string, unknown>[] = []) =>
  runWorker(worker, {
    path,
    body,
    headers,
    imeiTenants,
    assets,
    host: path.startsWith("/ingest/gpsiot") ? "uk.vivitelematics.ca" : "api.vivitelematics.ca"
  });

describe("existing forwarding endpoints are unchanged", () => {
  const position = { id: 7, deviceId: 42, latitude: 0.31, longitude: 32.58, speed: 10 };
  const device = { id: 42, uniqueId: IMEI, name: "Truck" };

  it("Traccar position forwarding", async () => {
    const result = await post("/ingest/traccar", { position, device }, { "x-webhook-secret": "hook-secret" });
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ stored: true, kind: "traccar-forward", positions: 1, events: 0 });
    expect(result.bridge).toMatchInlineSnapshot(`
      [
        "https://traccar-bridge/forward",
      ]
    `);
  });

  it("Traccar forwarding still needs its secret", async () => {
    const result = await post("/ingest/traccar", { position, device }, { "x-webhook-secret": "wrong" });
    expect(result.status).toBe(401);
    expect(result.bridge).toEqual([]);
  });

  it("older Traccar webhook with one owner for the IMEI", async () => {
    const result = await post("/ingest/traccar", { ...position, uniqueId: IMEI }, { "x-webhook-secret": "hook-secret" }, ["a:b:c"], [{ id: "truck", imei: IMEI }]);
    const { at: _at, ...body } = result.body;
    expect({ status: result.status, body }).toMatchInlineSnapshot(`
      {
        "body": {
          "id": "862000000000001",
          "imei": "862000000000001",
          "persistedToD1": false,
          "stored": true,
          "tenantId": "a:b:c",
        },
        "status": 200,
      }
    `);
  });

  it("an IMEI owned twice is refused (so a vehicle must stay one asset, whatever its platform)", async () => {
    const result = await post("/ingest/traccar", { ...position, uniqueId: IMEI }, { "x-webhook-secret": "hook-secret" }, ["a:b:c", "x:y:z"]);
    expect(result.status).toBe(400);
    expect(JSON.stringify(result.body)).toContain("Multiple tenant matches for IMEI");
  });

  it("GPS IoT forwarding", async () => {
    const result = await post(
      "/ingest/gpsiot",
      [{ ImeiNumber: IMEI, Lat: 51.5, Lon: -0.12, Speed: 20 }],
      { authorization: "Bearer gps-token" },
      ["region:uk:a:b:c"]
    );
    const { at: _at, ...body } = result.body;
    expect({ status: result.status, body }).toMatchInlineSnapshot(`
      {
        "body": {
          "cached": 1,
          "count": 1,
          "kind": "gpsiot-forward",
          "stored": true,
          "tenantId": "region:uk:a:b:c",
        },
        "status": 200,
      }
    `);
  });

  it("GPS IoT forwarding still needs its token", async () => {
    expect((await post("/ingest/gpsiot", [], { authorization: "Bearer nope" })).status).toBe(401);
  });

  it("generic telemetry and camera health", async () => {
    const telemetry = await post("/ingest/telemetry", { latitude: 1, longitude: 2 }, { "x-api-key": "test-key", "x-tenant-id": "a:b:c" });
    const health = await post("/ingest/camera-health", { id: "cam-1", status: "online" }, { "x-api-key": "test-key", "x-tenant-id": "a:b:c" });
    expect({
      telemetry: { status: telemetry.status, keys: Object.keys(telemetry.body).sort(), tenantId: telemetry.body.tenantId },
      health: { status: health.status, keys: Object.keys(health.body).sort() }
    }).toMatchInlineSnapshot(`
      {
        "health": {
          "keys": [
            "id",
            "stored",
            "tenantId",
          ],
          "status": 200,
        },
        "telemetry": {
          "keys": [
            "at",
            "id",
            "persistedToD1",
            "stored",
            "tenantId",
          ],
          "status": 200,
          "tenantId": "a:b:c",
        },
      }
    `);
  });
});
