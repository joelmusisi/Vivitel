import { beforeEach, describe, expect, it, vi } from "vitest";

const sent: Array<[string, Record<string, unknown>]> = [];
vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api")>()),
  requestCameraClips: async (body: Record<string, unknown>) => void sent.push(["streamax", body]),
  callCmsv6: async (path: string, init: RequestInit) => {
    sent.push([path, JSON.parse(String(init.body))]);
    return { ok: true };
  }
}));
import { canonicalizeAssetRecord } from "./api";
import { requestAssetVideo } from "./cameraClips";

const from = new Date("2026-12-09T09:00:00Z");
const minutes = (count: number) => new Date(from.getTime() + count * 60_000);
beforeEach(() => void (sent.length = 0));

describe("requesting a video", () => {
  it("asks a Streamax camera for the chosen time, views and size", async () => {
    await requestAssetVideo({ id: "truck-1", devicePlatform: "streamax" }, { from, to: minutes(2), views: ["Road", "Driver"], smallFile: true });
    expect(sent).toEqual([["streamax", { assetId: "truck-1", from: "2026-12-09T09:00:00.000Z", to: "2026-12-09T09:02:00.000Z", views: ["Road", "Driver"], quality: "small" }]]);
  });

  it("asks an 808 camera once per view, in the clock that platform uses", async () => {
    await requestAssetVideo({ standaloneMode: "Yes", cameraSerial: "020262202629" }, { from, to: minutes(2), views: ["Road", "In Cab"] });
    expect(sent.map(([, body]) => [body.devIdno, body.chn, body.fbtm, body.len])).toEqual([
      ["020262202629", 0, "2026-12-09 12:00:00", 120],
      ["020262202629", 1, "2026-12-09 12:00:00", 120]
    ]);
  });

  it("says what is wrong instead of sending", async () => {
    const camera = { id: "truck-1", devicePlatform: "streamax" };
    await expect(requestAssetVideo(camera, { from, to: minutes(2), views: [] })).rejects.toThrow("at least one video view");
    await expect(requestAssetVideo(camera, { from, to: from, views: ["Road"] })).rejects.toThrow("end time after");
    await expect(requestAssetVideo(camera, { from, to: new Date(minutes(2).getTime() + 1), views: ["Road"] })).rejects.toThrow("at most 2 minutes");
    await expect(requestAssetVideo({ imei: "356307042441013" }, { from, to: minutes(2), views: ["Road"] })).rejects.toThrow("no camera");
    expect(sent).toEqual([]);
  });
});

it("gives a linked Streamax asset its history number, and drops it once unlinked", () => {
  const linked = canonicalizeAssetRecord<Record<string, unknown>>({ imei: "00D203TEST", devicePlatform: "streamax", platformDeviceId: "42" });
  expect(linked.traccarDeviceId).toBe(1_900_000_042);
  expect(canonicalizeAssetRecord<Record<string, unknown>>({ ...linked, devicePlatform: "traccar" }).traccarDeviceId).toBeUndefined();
  expect(canonicalizeAssetRecord<Record<string, unknown>>({ traccarDeviceId: 7 }).traccarDeviceId).toBe(7);
});
