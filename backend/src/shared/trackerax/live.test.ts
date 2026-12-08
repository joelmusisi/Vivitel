import { describe, expect, it } from "vitest";
import worker from "../../worker";
import { openStreamaxLive, readLiveTicket, rewriteLivePlaylist, signLiveTicket } from "./live";
import { API_KEY, runWorker, type OutgoingCall, type WorkerRunOptions } from "./workerTestSupport";

const PLATFORM = "https://gps.trackerax.com";
const KEY = "secret-account-key";
const ON = { TRACKERAX_ENABLED: "true", TRACKERAX_API_HASH: KEY };
const config = { baseUrl: `${PLATFORM}/api`, apiHash: KEY };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const asset = { id: "bus-1", registration: "BUS 1", imei: "00D203TEST", site: "Depot", devicePlatform: "streamax", platformDeviceId: "42", platformImei: "00D203TEST" };
const VIDEO = new Uint8Array([0x47, 0x40, 0x00, 0x10, 0xff, 0x00, 0x80]);
const PLAYLIST = [
  "#EXTM3U", "#EXT-X-TARGETDURATION:2", `#EXT-X-MAP:URI="${PLATFORM}/api/devices/42/live_stream_proxy/1/init.mp4?user_api_hash=${KEY}"`,
  "#EXTINF:2.0,", `${PLATFORM}/api/devices/42/live_stream_proxy/1/seg-7.ts?user_api_hash=${KEY}`, "#EXTINF:2.0,", `seg-8.ts?user_api_hash=${KEY}`, ""
].join("\n");

/** Simulated platform: accepts a start, delivers video on the second status check. */
const platform = (state: { deviceId?: number; start?: unknown; status?: (n: number) => unknown } = {}) => {
  let checks = 0;
  return (url: URL): Response | undefined => {
    if (url.origin !== PLATFORM) return undefined;
    const path = url.pathname.replace("/api/devices/42/", "");
    if (url.pathname === "/api/get_devices_light") return json({ data: [{ id: state.deviceId ?? 42, imei: "00D203TEST" }], pagination: {} });
    if (path === "live_stream_start") return json(state.start ?? { ok: true });
    if (path === "live_stream_stop") return json({ ok: true });
    if (path.startsWith("live_stream_status/")) return json((state.status ?? ((n) => ({ segments: n > 1 ? 1 : 0, nak: null })))(++checks));
    if (path === "live_stream_proxy/1/live.m3u8") return new Response(PLAYLIST, { headers: { "x-powered-by": "TrackeraX", "set-cookie": "a=b" } });
    if (path === "live_stream_proxy/1/seg-7.ts") return new Response(VIDEO);
    return json({ error: "TrackeraX" }, 404);
  };
};
const run = (options: Partial<WorkerRunOptions>) =>
  runWorker(worker, { path: "/camera/live/session", host: "us.vivitelematics.ca", headers: { "x-api-key": API_KEY, "x-tenant-id": "a:b:c" }, env: ON, assets: [{ ...asset }], upstream: platform(), ...options });
const open = (options: Partial<WorkerRunOptions> = {}) => run({ body: { assetId: "bus-1", channel: 1 }, ...options });
const platformCalls = (calls: OutgoingCall[]) => calls.filter((call) => call.url.startsWith(`${PLATFORM}/api/devices/`)).map((call) => new URL(call.url).pathname.split("/42/")[1]);
/** The player sends no sign-in header. */
const watch = (address: string, options: Partial<WorkerRunOptions> = {}) => run({ path: new URL(address).pathname, headers: {}, ...options });

describe("Streamax live video through Vivi", () => {
  it("starts the camera, waits for video, then plays playlist and video from a Vivi address", async () => {
    const session = await open();
    expect(session.body).toMatchObject({ ok: true, available: true });
    expect(platformCalls(session.calls)).toEqual(["live_stream_start", "live_stream_status/1", "live_stream_status/1"]);
    expect(JSON.parse(session.calls.find((call) => call.url.includes("live_stream_start"))!.body)).toEqual({ channel: 1, quality: "sd", media_type: 1 });
    expect(session.body.streamUrl).toMatch(/^https:\/\/us\.vivitelematics\.ca\/camera\/streamax\/[^/]+\/live\.m3u8$/);
    expect(session.raw).not.toMatch(/trackerax|secret-account-key/i);

    const playlist = await watch(session.body.streamUrl);
    expect(playlist.status).toBe(200);
    expect(playlist.raw).toContain("\nseg-7.ts\n");
    expect(playlist.raw).toContain("\nseg-8.ts\n");
    expect(playlist.raw).toContain('URI="init.mp4"');
    expect(playlist.raw).not.toMatch(/trackerax|secret-account-key|https?:/i);

    const piece = await watch(new URL("seg-7.ts", session.body.streamUrl).toString());
    expect(piece.status).toBe(200);
    expect(piece.raw).toBe(new TextDecoder().decode(VIDEO));
  });

  it("opens no camera when the stored link is not this vehicle's device", async () => {
    const session = await open({ upstream: platform({ deviceId: 43 }) });
    expect(session.body).toMatchObject({ available: false, streamUrl: null });
    expect(platformCalls(session.calls)).toEqual([]);
  });

  it("stores nothing for a live session", async () => {
    const session = await open();
    expect(session.kv.size).toBe(0);
    expect(session.calls.filter((call) => /INSERT|UPDATE|DELETE/i.test(call.body)).filter((call) => !/CREATE|migration/i.test(call.body))).toEqual([]);
  });

  it("refuses strangers, changed or expired addresses, and other files or devices", async () => {
    expect((await open({ headers: { "x-tenant-id": "a:b:c" } })).status).toBe(401);
    const { streamUrl } = (await open()).body;
    const [, ticket] = /streamax\/([^/]+)\//.exec(streamUrl)!;
    const forged = [
      streamUrl.replace(ticket, `${ticket.slice(0, -2)}AA`),
      streamUrl.replace(ticket, `${btoa(JSON.stringify(["43", 1, Date.now() + 1e6])).replace(/=+$/, "")}.${ticket.split(".")[1]}`),
      streamUrl.replace("live.m3u8", "secret.txt"),
      streamUrl.replace("live.m3u8", "..%2F..%2Fdestroy_device")
    ];
    for (const address of forged) {
      const result = await watch(address);
      expect([address.slice(-30), result.status]).toEqual([address.slice(-30), 404]);
      expect(platformCalls(result.calls)).toEqual([]);
    }
    expect((await watch(streamUrl, { env: {} })).status).toBe(404);
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("k"), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
    const old = await signLiveTicket(key, { deviceId: "42", channel: 1, expiresAt: 1000 });
    expect(await readLiveTicket(key, old, 999)).toEqual({ deviceId: "42", channel: 1, expiresAt: 1000 });
    expect(await readLiveTicket(key, old, 1001)).toBeNull();
  });

  it("says why there is no picture, and stops a camera that sends nothing", async () => {
    const refused = await open({ upstream: platform({ start: { ok: false, error: "TrackeraX offline" } }) });
    expect(refused.body).toMatchObject({ available: false, streamUrl: null });
    expect(refused.body.message).toMatch(/online/);
    const rejected = await open({ upstream: platform({ status: () => ({ segments: 0, nak: { result: 1 } }) }) });
    expect(rejected.body.message).toMatch(/refused this channel/);

    const paths: string[] = [];
    const silent = openStreamaxLive(config, { deviceId: "42", channel: 2 }, {
      waitMs: 20, pollMs: 5,
      fetchImpl: async (url) => {
        paths.push(new URL(url).pathname.split("/42/")[1]);
        return json(url.includes("status") ? { segments: 0 } : { ok: true });
      }
    });
    await expect(silent).rejects.toThrow("No video arrived");
    expect(paths.at(-1)).toBe("live_stream_stop");
  });

  it("leaves every other camera to the existing live video code", async () => {
    const others = [{ ...asset, devicePlatform: undefined }, { ...asset, devicePlatform: "808" }, { ...asset, imei: "REFITTED" }];
    for (const other of others) expect(platformCalls((await open({ assets: [other] })).calls)).toEqual([]);
    expect(platformCalls((await open({ env: { TRACKERAX_API_HASH: KEY } })).calls)).toEqual([]);
  });

  it("refuses a playlist it cannot clean", () => {
    expect(() => rewriteLivePlaylist("<html>")).toThrow();
    expect(() => rewriteLivePlaylist(`#EXTM3U\n${PLATFORM}/api/?user_api_hash=${KEY}`)).toThrow();
  });
});
