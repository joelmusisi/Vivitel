import { readFileSync, readdirSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOGIN_MAP_ROUTES } from "../data/loginMapRoutes";
import { callCmsv6, getCmsv6Vehicles, kickAvlSocket, login } from "./api";
import { measureRoute, pointAlong } from "./routeMotion";

let store: Map<string, string>;
const sent: Array<{ url: string; body: any }> = [];

const onServer = (host: string) => {
  const localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, String(value)),
    removeItem: (key: string) => void store.delete(key),
    key: () => null,
    length: 0
  };
  vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage, sessionStorage: localStorage, location: { hostname: host, origin: `https://${host}` } }));
  vi.stubGlobal("localStorage", localStorage);
};

beforeEach(() => {
  store = new Map();
  sent.length = 0;
  onServer("za.vivitelematics.ca");
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    sent.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }));
});
afterEach(() => vi.unstubAllGlobals());

const track = async () => {
  await callCmsv6("/cmsv6/track", { method: "POST", body: JSON.stringify({ devIdno: "1" }) });
  return sent[sent.length - 1].body.site;
};

describe("808 requests always name their site", () => {
  it("uses the site the ribbon shows while the saved site is still empty", async () => {
    store.set("vivi.selectedPath", "AFRICA / EAST AFRICA / Advanced Securities / Karongo");
    expect(await track()).toBe("Karongo");
    onServer("us.vivitelematics.ca");
    store.set("vivi.selectedPath", "A / B / C / Depot");
    expect(await track()).toBe("Depot");
    store.set("vivi.selectedPath", "Depot Two");
    store.set("vivi.selectedScope", "site");
    expect(await track()).toBe("Depot Two");
  });

  it("falls back to the one 808 site on ZA, and invents none elsewhere", async () => {
    expect(await track()).toBe("Karongo");
    onServer("us.vivitelematics.ca");
    expect(await track()).toBe("");
  });

  it("names the site for the vehicle list too", async () => {
    store.set("vivi.selectedPath", "AFRICA / EAST AFRICA / Advanced Securities / Karongo");
    await getCmsv6Vehicles();
    expect(sent[sent.length - 1].url).toContain("site=Karongo");
  });

  it("prefers the selected site", async () => {
    store.set("vivi.activeSite", "Chosen");
    store.set("vivi.selectedPath", "A / B / C / Other");
    expect(await track()).toBe("Chosen");
  });
});

describe("users stay inside Vivi", () => {
  const files = ["pages", "components"].flatMap((folder) =>
    readdirSync(new URL(`../${folder}/`, import.meta.url), { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".tsx") && !file.includes("marketing"))
      .map((file) => file.split(String.fromCharCode(92)).join("/"))
      .map((file) => [`${folder}/${file}`, readFileSync(new URL(`../${folder}/${file}`, import.meta.url), "utf8")] as const)
  );

  it("never sends a browser tab to a camera server", () => {
    for (const [file, source] of files) {
      expect([file, /opened\.location|\.href = clip\.url/.test(source)]).toEqual([file, false]);
    }
  });

  it("offers no whole-trip video on the trip timeline", () => {
    expect(files.find(([file]) => file === "pages/TripTimeline.tsx")?.[1]).not.toMatch(/whole trip video|open-url|PlaybackUrl/i);
  });

  it("runs every camera player without popups or page navigation", () => {
    const players = files.flatMap(([file, source]) => (source.match(/<iframe[\s\S]*?\/>/g) ?? []).map((tag) => [file, tag] as const)).filter(([file]) => !/LiveSharePublic|StreetView/.test(file));
    expect(players.length).toBeGreaterThanOrEqual(2);
    for (const [file, tag] of players) {
      expect([file, /sandbox=/.test(tag), /allow-popups|allow-top-navigation/.test(tag)]).toEqual([file, true, false]);
    }
  });

  it("publishes no API key with the website", () => {
    expect(readFileSync(new URL("../../.env.production", import.meta.url), "utf8")).toMatch(/^VITE_API_KEY=\s*$/m);
  });
});

describe("wake-up command", () => {
  const answer = (body: unknown) => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };

  it("treats a camera on another platform as fine, and never shows the server's raw answer", async () => {
    const fetchMock = answer({ queued: false, skipped: true, tenantId: "a:b:c", imei: "00F1012A32", command: "getinfo" });
    const result = await kickAvlSocket("00F1012A32");
    expect(result).toMatchObject({ queued: false, notNeeded: true });
    expect(result.error).not.toMatch(/[{}]|tenantId/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("still reports a real problem", async () => {
    answer({ queued: false, skipped: true, error: "Command refused" });
    expect(await kickAvlSocket("350612078052964")).toEqual({ queued: false, error: "Command refused" });
  });
});

describe("sign-in page", () => {
  it("says the password was not checked when Vivi cannot be reached", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }));
    const result = await login("a@example.com", "x");
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/password was not checked/);
  }, 20_000);

  it("drives vehicles along the road without jumps and turns them the right way", () => {
    const straight = measureRoute([[0, 0], [1, 0]]);
    expect(pointAlong(straight, 0.25)).toEqual({ point: [0.25, 0], heading: 0 });
    expect(pointAlong(straight, 1.25)).toEqual({ point: [0.75, 0], heading: 180 });
    for (const points of LOGIN_MAP_ROUTES) {
      const route = measureRoute(points);
      const step = route.length / 500;
      for (let d = 0; d < 2.2 * route.length; d += step) {
        const [a, b] = [pointAlong(route, d).point, pointAlong(route, d + step).point];
        expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeLessThan(step * 1.05);
      }
    }
  });
});
