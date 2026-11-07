import { describe, expect, it } from "vitest";
import { CMSV6_HEALTH_PROTOCOL, standaloneCameraHealthRows } from "./cmsv6DeviceHealth";

const setHost = (hostname: string) => {
  const store = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, String(value)),
    removeItem: (key: string) => void store.delete(key),
    clear: () => store.clear()
  };
  (globalThis as any).window = { localStorage, location: { hostname } };
  (globalThis as any).localStorage = localStorage;
};

const now = Date.parse("2026-11-06T08:00:00Z");
const assets = [
  { id: "c1", imei: "", cameraSerial: "052040000933", standaloneMode: "yes", site: "Riham Demo", registration: "UBA 001", lastSeen: "2026-11-06T07:58:00Z", lat: 0.35, lng: 32.58, speed: 40 },
  { id: "c2", imei: "", cameraSerial: "053020001022", standaloneMode: "yes", site: "Riham Demo", lastSeen: "2026-11-06T06:00:00Z" },
  { id: "c3", imei: "", cameraSerial: "052049999997", standaloneMode: "yes", site: "Riham Demo" },
  { id: "t1", imei: "350000000000001", site: "Riham Demo" }
];

describe("Device Health rows for standalone CMSV6 cameras", () => {
  it("off ZA: lists each camera by device id with its last CMSV6 fix", () => {
    setHost("us.vivitelematics.ca");
    const rows = standaloneCameraHealthRows(assets, (asset) => String(asset.site), now);
    expect(rows.map((row) => row.imei)).toEqual(["052040000933", "052049999997", "053020001022"]);
    const first = rows[0];
    expect(first).toMatchObject({ source: "cmsv6", onAsset: true, site: "Riham Demo" });
    expect(first.device).toMatchObject({ status: "online", name: "UBA 001", lastUpdate: "2026-11-06T07:58:00.000Z" });
    expect(first.position).toMatchObject({ protocol: CMSV6_HEALTH_PROTOCOL, valid: true, latitude: 0.35 });
    expect(rows[2].device.status).toBe("offline");
    expect(rows[1].device.status).toBe("unknown");
    expect(rows[1].position).toBeNull();
    expect(JSON.stringify(rows)).not.toMatch(/traccar/i);
  });

  it("on ZA: no CMSV6 rows (the ZA page is unchanged)", () => {
    setHost("za.vivitelematics.ca");
    expect(standaloneCameraHealthRows(assets, () => "", now)).toEqual([]);
  });
});
