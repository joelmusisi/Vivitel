import { BUILT_IN_DEFAULT_NOTIFICATIONS } from "./builtInDefaultNotifications";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadSiteNotificationLibrary, type UserAlertDispatchEnv } from "./userAlertDispatch";

const TENANT = "3bd6377d:b146a53b:7360f722";
const SITE = "MMULU COMPANY";
const KEY = "libraries:notification:tenant:3bd6377d_b146a53b_7360f722:site:mmulu_company";

const envWith = (kvValue: string | null, vps = true): UserAlertDispatchEnv =>
  ({
    ViviTEL: { get: async (k: string) => (k === KEY ? kvValue : null) } as any,
    VIVI_D1: {} as any,
    ...(vps ? { VPS_ORIGIN: "https://vps.test", API_KEY: "svc" } : {})
  }) as UserAlertDispatchEnv;

afterEach(() => vi.unstubAllGlobals());

describe("site notification library for alerts", () => {
  it("reads the library where the app saves it (VPS realtime store)", async () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      seen.push(String(url));
      return new Response(
        JSON.stringify({ value: JSON.stringify({ items: [{ description: "80 KPh Speed Zone", availability: "Available" }] }) }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });
    // Worker KV is empty, exactly as in production: alerts used to see no library at all.
    const items = await loadSiteNotificationLibrary(envWith(null), TENANT, SITE);
    // The site's own rows come first; the built-in defaults are always appended.
    expect(items[0]).toEqual({ description: "80 KPh Speed Zone", availability: "Available" });
    expect(seen[0]).toContain("/operational/realtime/state?");
    expect(decodeURIComponent(seen[0])).toContain(`key=scoped-kv:${KEY}`);
  });

  it("falls back to worker KV when the VPS has no copy or is unreachable", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ value: null }), { status: 200 }));
    const old = JSON.stringify({ items: [{ description: "Old row", availability: "Available" }] });
    expect((await loadSiteNotificationLibrary(envWith(old), TENANT, SITE))[0]).toEqual({ description: "Old row", availability: "Available" });
    vi.stubGlobal("fetch", async () => {
      throw new Error("down");
    });
    // One stored row plus the built-in defaults, which every site library carries.
    const expected = 1 + BUILT_IN_DEFAULT_NOTIFICATIONS.length;
    expect(await loadSiteNotificationLibrary(envWith(old), TENANT, SITE)).toHaveLength(expected);
    expect(await loadSiteNotificationLibrary(envWith(old, false), TENANT, SITE)).toHaveLength(expected);
  });
});
