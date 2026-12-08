import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import worker from "../../worker";
import { API_KEY, STORAGE_ORIGIN, runWorker, type WorkerRunOptions } from "./workerTestSupport";

const KEY = "secret-account-key";
const ON = { TRACKERAX_ENABLED: "true", TRACKERAX_API_HASH: KEY };
const HOSTS = ["us", "za", "ent", "ae", "uk"].map((id) => `${id}.vivitelematics.ca`);
const devices = { data: [{ id: 3, name: "Bus", imei: "789832", status: "online" }], pagination: { current_page: 1, total: 1 } };
const upstream = (url: URL) => (url.hostname === "gps.trackerax.com" ? new Response(JSON.stringify(devices)) : undefined);
const run = (options: Partial<WorkerRunOptions>) =>
  runWorker(worker, { path: "/api/streamax/devices", headers: { "x-api-key": API_KEY }, upstream, ...options });
const outside = (calls: { url: string }[]) =>
  [...new Set(calls.map((call) => new URL(call.url).origin))].filter((origin) => origin !== STORAGE_ORIGIN);

describe("/api/streamax in the real Worker", () => {
  it("is closed on every server while switched off, even with a key saved", async () => {
    for (const host of HOSTS) {
      for (const value of [undefined, "false"]) {
        const result = await run({ host, env: { TRACKERAX_API_HASH: KEY, TRACKERAX_ENABLED: value } });
        expect([host, result.status, outside(result.calls)]).toEqual([host, 404, []]);
      }
    }
  });

  it("works the same on every regional server once on, calling TrackeraX only", async () => {
    for (const host of HOSTS) {
      const result = await run({ host, env: ON });
      expect([host, result.status]).toEqual([host, 200]);
      expect(result.body.devices[0]).toMatchObject({ platformDeviceId: "3", platformImei: "789832" });
      expect(result.raw).not.toContain(KEY);
      expect(outside(result.calls)).toEqual(["https://gps.trackerax.com"]);
      expect(result.bridge).toEqual([]);
    }
  });

  it("uses an address every regional server already passes to the backend", () => {
    const routes = readFileSync(new URL("../../../wrangler.toml", import.meta.url), "utf8");
    for (const host of HOSTS) expect(routes).toContain(`pattern = "${host}/api/*"`);
  });

  it("refuses strangers and writes before calling TrackeraX", async () => {
    const stranger = await run({ env: ON, headers: {} });
    const write = await run({ env: ON, body: {} });
    expect([stranger.status, write.status]).toEqual([401, 405]);
    expect([...outside(stranger.calls), ...outside(write.calls)]).toEqual([]);
  });

  it("never names the platform to the browser", async () => {
    const failing = (status: number, body: string) => () => new Response(body, { status });
    const answers = [
      await run({ env: ON }),
      await run({ env: ON, path: "/api/streamax/status" }),
      await run({ env: ON, path: "/api/streamax/unknown" }),
      await run({ env: ON, body: {} }),
      await run({ env: { TRACKERAX_ENABLED: "true" } }),
      await run({ env: {} })
    ];
    for (const [status, body] of [[401, "{}"], [429, "{}"], [500, "TrackeraX"], [200, "TrackeraX"], [200, '{"status":0}'], [200, "{}"]] as const) {
      answers.push(await run({ env: ON, upstream: failing(status, body) }));
    }
    for (const answer of answers) expect(answer.raw.toLowerCase()).not.toContain("trackerax");
  });

  it("is not mentioned anywhere in the website source", () => {
    const root = fileURLToPath(new URL("../../../../frontend/", import.meta.url));
    const mentions = ["src", "public"].flatMap((folder) =>
      readdirSync(`${root}${folder}`, { recursive: true, encoding: "utf8" })
        .filter((file) => /trackerax/i.test(file) || (/\.(tsx?|css|json|html|js)$/.test(file) && /trackerax/i.test(readFileSync(`${root}${folder}/${file}`, "utf8"))))
    );
    expect(mentions).toEqual([]);
    expect(readFileSync(`${root}index.html`, "utf8")).not.toMatch(/trackerax/i);
  }, 60_000);
});
