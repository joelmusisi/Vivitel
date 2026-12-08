import { describe, expect, it } from "vitest";
import worker from "../worker";
import { buildDevicePlatformReport, type ResolveBinding } from "./devicePlatformReport";
import { API_KEY, STORAGE_ORIGIN, runWorker } from "./trackerax/workerTestSupport";

const groups = [
  { id: "g-ad", name: "Buses", site: "Depot", deviceBinding: "ad" },
  { id: "g-808", name: "Cameras", site: "Depot", deviceBinding: "cam" },
  { id: "g-fmb", name: "Trucks", site: "Depot", deviceBinding: "fmb" },
  { id: "g-fmb-2", name: "Trucks", site: "Harbour", deviceBinding: "ad-harbour" },
  { id: "g-a1", name: "Dashcams", site: "Depot", deviceBinding: "a1" },
  { id: "g-none", name: "Empty", site: "Depot" },
  { id: "g-blank", name: "Blank", site: "Depot", deviceBinding: "blank" },
  { id: "g-lost", name: "Lost", site: "Depot", deviceBinding: "gone" }
];
const bindings = [
  { id: "ad", name: "AD", site: "Depot", deviceType: "AD Plus 2.0" },
  { id: "cam", name: "Cam", site: "Depot", deviceType: "MR700" },
  { id: "fmb", name: "FMB", site: "Depot", deviceType: "FMB130" },
  { id: "ad-harbour", name: "AD H", site: "Harbour", deviceType: "Streamax" },
  { id: "a1", name: "A1", site: "Depot", deviceType: "VIVI Vision A1+" },
  { id: "blank", name: "Blank", site: "Depot", deviceType: "" }
];
const assets = [
  { id: "bus", registration: "BUS 1", site: "Depot", configGroup: "g-ad", imei: "1" },
  { id: "cam", registration: "CAM 1", site: "Depot", configGroup: "g-808", standaloneMode: "yes" },
  { id: "truck", registration: "TRK 1", site: "Depot", configGroup: "Trucks", imei: "2" },
  { id: "harbour", registration: "HBR 1", site: "Harbour", configGroup: "Trucks", imei: "3" },
  { id: "dash", registration: "DSH 1", site: "Depot", configGroup: "g-a1", imei: "8" },
  { id: "empty", site: "Depot", configGroup: "g-none", imei: "4" },
  { id: "blank", site: "Depot", configGroup: "g-blank", imei: "5" },
  { id: "lost", site: "Depot", configGroup: "g-lost", imei: "6" },
  { id: "stray", site: "Elsewhere", configGroup: "Trucks", imei: "7" }
];
const resolveBinding: ResolveBinding = (rows, ref, site) => rows.find((row) => row.id === ref && row.site === site) ?? null;
const report = (region: string) => buildDevicePlatformReport({ region, assets, groups, deviceBindings: bindings, resolveBinding });
const brief = (region: string) =>
  Object.fromEntries(
    report(region).assets.map((row) => [row.assetId, [row.category, row.connectionToday, row.connection, row.result]])
  );

describe("device platform report", () => {
  it("follows each asset to its own site's binding", () => {
    expect(brief("us")).toEqual({
      bus: ["Streamax Devices", "VIVI", "Streamax", "different"],
      cam: ["808 Devices", "808", "808", "same"],
      truck: ["Tracking Devices", "VIVI", "VIVI", "same"],
      harbour: ["Streamax Devices", "VIVI", "Streamax", "different"],
      dash: ["VIVI Vision Devices", "VIVI", "808", "different"],
      empty: ["", "VIVI", "", "undecided"],
      blank: ["", "VIVI", "", "undecided"],
      lost: ["", "VIVI", "", "undecided"],
      stray: ["", "VIVI", "", "undecided"]
    });
  });

  it("puts ordinary trackers under GPS IoT on the UK and ZA servers", () => {
    expect(brief("uk")).toMatchObject({
      truck: ["GPS IoT Devices", "GPS IoT", "GPS IoT", "same"],
      dash: ["VIVI Vision Devices", "GPS IoT", "808", "different"],
      bus: ["Streamax Devices", "GPS IoT", "Streamax", "different"]
    });
    expect(brief("za").truck).toEqual(["GPS IoT Devices", "808", "GPS IoT", "different"]);
  });

  it("lists every category with the device types under it", () => {
    expect(report("uk").categories).toEqual([
      { category: "Streamax Devices", assets: 2, deviceTypes: [{ deviceType: "AD Plus 2.0", assets: 1 }, { deviceType: "Streamax", assets: 1 }] },
      { category: "VIVI Vision Devices", assets: 1, deviceTypes: [{ deviceType: "VIVI Vision A1+", assets: 1 }] },
      { category: "808 Devices", assets: 1, deviceTypes: [{ deviceType: "MR700", assets: 1 }] },
      { category: "GPS IoT Devices", assets: 1, deviceTypes: [{ deviceType: "FMB130", assets: 1 }] },
      { category: "Tracking Devices", assets: 0, deviceTypes: [] }
    ]);
  });

  it("only reads, for administrators, through the real Worker", async () => {
    const run = (headers: Record<string, string>, options = {}) =>
      runWorker(worker, { path: "/api/device-platforms", host: "us.vivitelematics.ca", headers, assets, groups, bindings, ...options });
    const admin = { "x-api-key": API_KEY, "x-tenant-id": "a:b:c" };
    const result = await run(admin);
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ showOnly: true, total: 9, same: 2, different: 3, undecided: 4 });
    expect(result.raw).not.toMatch(/trackerax|traccar/i);
    expect(new Set(result.calls.map((call) => new URL(call.url).origin))).toEqual(new Set([STORAGE_ORIGIN]));
    const d1 = result.calls.filter((call) => new URL(call.url).pathname.startsWith("/d1/"));
    expect(d1.map((call) => call.method)).toEqual(["GET", "GET", "GET"]);

    expect((await run({})).status).toBe(401);
    expect((await run({ "x-api-key": API_KEY })).status).toBe(400);
    expect((await run(admin, { body: {} })).status).toBe(405);
    // A storage fault must not look like "no assets".
    expect((await run(admin, { storageDown: true })).status).toBe(502);
  });
});
