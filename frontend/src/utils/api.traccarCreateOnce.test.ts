import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTraccarNotification, getTraccarComputedAttributes, getTraccarNotifications } from "./api";

describe("Traccar items are never created twice", () => {
  beforeEach(() => {
    const storage = { getItem: (key: string) => (key === "vivi.tenantId" ? "d:o:db" : null), setItem: () => undefined, removeItem: () => undefined };
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", { localStorage: storage, sessionStorage: storage, location: { hostname: "us.vivitelematics.ca", origin: "https://us.vivitelematics.ca" }, dispatchEvent: () => true });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("does not repeat a create whose answer was lost", async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    vi.stubGlobal("fetch", fetchMock);
    const result = await createTraccarNotification({ type: "alarm", description: "Speed Mulu" } as any);
    expect(result.ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("tells a list that could not be read from an empty one", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "no" }), { status: 400 })));
    await expect(getTraccarNotifications({ strict: true })).rejects.toThrow(/could not be read/);
    await expect(getTraccarComputedAttributes({ strict: true })).rejects.toThrow(/could not be read/);
    expect(await getTraccarNotifications()).toEqual([]);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("[]")));
    expect(await getTraccarNotifications({ strict: true })).toEqual([]);
  });
});
