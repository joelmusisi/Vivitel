import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  PAGE_REFRESH_COOLDOWN_MS,
  formatSinceRefresh,
  getPageRefreshState,
  markPageDataLoaded,
  onPageRefresh,
  requestPageRefresh
} from "./pageRefresh";

beforeAll(() => {
  // Node test environment: a bare event target stands in for window.
  vi.stubGlobal("window", new EventTarget());
});
afterAll(() => vi.unstubAllGlobals());

describe("page data refresh", () => {
  it("shows the button only while a page listens, and reloads that page's data", () => {
    expect(getPageRefreshState().refreshable).toBe(0);
    const handler = vi.fn();
    const off = onPageRefresh(handler);
    expect(getPageRefreshState().refreshable).toBe(1);

    const t0 = 1_000_000;
    markPageDataLoaded(t0);
    expect(requestPageRefresh(t0 + 5_000)).toBe(false); // resting
    expect(handler).not.toHaveBeenCalled();
    expect(requestPageRefresh(t0 + PAGE_REFRESH_COOLDOWN_MS)).toBe(true); // 30 s later
    expect(handler).toHaveBeenCalledTimes(1);
    expect(getPageRefreshState().lastRefreshAt).toBe(t0 + PAGE_REFRESH_COOLDOWN_MS);
    // Rests again straight after use.
    expect(requestPageRefresh(t0 + PAGE_REFRESH_COOLDOWN_MS + 1_000)).toBe(false);

    off();
    expect(getPageRefreshState().refreshable).toBe(0);
    expect(requestPageRefresh(t0 + 10 * PAGE_REFRESH_COOLDOWN_MS)).toBe(true);
    expect(handler).toHaveBeenCalledTimes(1); // the closed page is not called
  });

  it("words the time since the last refresh", () => {
    const at = 0;
    expect(formatSinceRefresh(at, 5_000)).toBe("less than 30 seconds ago");
    expect(formatSinceRefresh(at, 45_000)).toBe("less than a minute ago");
    expect(formatSinceRefresh(at, 60_000)).toBe("1 minute ago");
    expect(formatSinceRefresh(at, 4 * 60_000 + 10_000)).toBe("4 minutes ago");
    expect(formatSinceRefresh(at, 2 * 3_600_000)).toBe("2 hours ago");
  });
});
