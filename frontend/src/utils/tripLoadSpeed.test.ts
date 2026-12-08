import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBriefCache, keepMsForPeriod } from "./briefCache";
import { loadCms808TimelineTripsForDevice, loadCms808TrackRange } from "./cms808";

let calls: string[];
let trackFails = false;
let store: Map<string, string>;
let trackDelayMs = 0;

beforeEach(() => {
  calls = [];
  trackFails = false;
  trackDelayMs = 0;
  store = new Map([["vivi.activeSite", "Karongo"], ["vivi.apiKey", "session-a"]]);
  const localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, String(v)), removeItem: (k: string) => void store.delete(k), key: () => null, length: 0 };
  vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage, sessionStorage: localStorage, location: { hostname: "za.vivitelematics.ca", origin: "https://za.vivitelematics.ca" } }));
  vi.stubGlobal("localStorage", localStorage);
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const track = String(url).includes("/cmsv6/track");
    calls.push(track ? "track" : "report");
    if (track) await new Promise((resolve) => setTimeout(resolve, trackDelayMs));
    if (track && trackFails) return new Response("{}", { status: 502 });
    return new Response(JSON.stringify(track ? { ok: true, tracks: [] } : { ok: true, detail: [{ vehiIdno: "P", begintime: "2026-11-03 08:00:00", endtime: "2026-11-03 09:00:00", mile: 42000 }] }), { status: 200 });
  }));
});
afterEach(() => vi.unstubAllGlobals());

const day = (n: number) => [new Date(2026, 10, n, 0, 0, 0), new Date(2026, 10, n, 23, 0, 0)] as const;

describe("808 trips load quickly", () => {
  it("hands over the trip report before the slow GPS track arrives", async () => {
    trackDelayMs = 60;
    const order: string[] = [];
    const result = await loadCms808TimelineTripsForDevice("100001", ...day(3), "P", (trips) => order.push(`report:${trips.length}`));
    order.push("finished");
    expect(order).toEqual(["report:1", "finished"]);
    expect(result.trips).toHaveLength(1);
  });

  it("does not ask again for a finished day, but does for another sign-in or site", async () => {
    await loadCms808TrackRange("100002", ...day(4));
    await loadCms808TrackRange("100002", ...day(4));
    expect(calls).toEqual(["track"]);
    store.set("vivi.apiKey", "session-b");
    store.set("vivi.apiKey:za", "session-b");
    await loadCms808TrackRange("100002", ...day(4));
    store.set("vivi.activeSite", "Other");
    await loadCms808TrackRange("100002", ...day(4));
    expect(calls).toHaveLength(3);
  });

  it("asks again after a failure", async () => {
    trackFails = true;
    await loadCms808TrackRange("100003", ...day(5));
    const failed = calls.length;
    trackFails = false;
    await loadCms808TrackRange("100003", ...day(5));
    expect(calls.length).toBe(failed + 1);
  });

  it("skips days that have not started", async () => {
    const from = new Date(Date.now() + 2 * 86_400_000);
    await loadCms808TrackRange("100004", from, new Date(from.getTime() + 3_600_000));
    expect(calls).toEqual([]);
  });
});

describe("brief cache", () => {
  it("shares a running request and keeps a live period for one minute only", async () => {
    const cache = createBriefCache<number>();
    const load = vi.fn(async () => ({ value: 7, keep: false }));
    expect(await Promise.all([cache("k", 1000, load), cache("k", 1000, load)])).toEqual([7, 7]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(keepMsForPeriod(Date.now() + 1000)).toBe(60_000);
    expect(keepMsForPeriod(Date.now() - 86_400_000)).toBe(600_000);
  });
});
