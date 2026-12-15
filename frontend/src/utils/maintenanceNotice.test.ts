import { describe, expect, it } from "vitest";
import { DEFAULT_MAINTENANCE_MESSAGE, FETCH_TIMEOUT_MS, fetchMaintenanceNotice, nextNoticeCheckMs, normalizeNotice, resolveNotice } from "./maintenanceNotice";

const NOW = Date.parse("2026-11-04T10:00:00.000Z");
const active = { active: true, message: "", expiresAt: "2026-11-04T11:00:00.000Z" };

describe("software-update notice", () => {
  it("shows the default message when the server sends none", () => {
    expect(normalizeNotice(active, NOW)).toEqual({
      active: true,
      message: DEFAULT_MAINTENANCE_MESSAGE,
      expiresAt: "2026-11-04T11:00:00.000Z"
    });
  });

  it("hides expired, malformed or inactive notices", () => {
    expect(normalizeNotice({ ...active, expiresAt: "2026-11-04T09:00:00Z" }, NOW).active).toBe(false);
    expect(normalizeNotice({ active: true }, NOW).active).toBe(false);
    expect(normalizeNotice("on", NOW).active).toBe(false);
    expect(normalizeNotice(null, NOW).active).toBe(false);
  });

  it("a fresh server answer wins over the remembered one", () => {
    expect(resolveNotice({ active: false }, active, NOW).active).toBe(false);
  });

  it("keeps an active notice up while the API is unreachable, until it expires", () => {
    expect(resolveNotice(null, active, NOW).active).toBe(true);
    expect(resolveNotice(null, active, Date.parse("2026-11-04T11:00:01Z")).active).toBe(false);
    expect(resolveNotice(null, null, NOW).active).toBe(false);
  });

  it("fetch failures resolve to no answer instead of throwing", async () => {
    const failing = (async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    await expect(fetchMaintenanceNotice(failing)).resolves.toBeNull();
    const down = (async () => new Response("", { status: 503 })) as unknown as typeof fetch;
    await expect(fetchMaintenanceNotice(down)).resolves.toBeNull();
    const unknown = (async () => new Response(JSON.stringify({ active: false, source: "unavailable" }))) as unknown as typeof fetch;
    await expect(fetchMaintenanceNotice(unknown)).resolves.toBeNull();
    const ok = (async () => new Response(JSON.stringify(active))) as unknown as typeof fetch;
    await expect(fetchMaintenanceNotice(ok)).resolves.toEqual(active);
  });

  it("waits for a slow first answer while the page loads, and asks again soon when there is none", () => {
    expect(FETCH_TIMEOUT_MS).toBeGreaterThanOrEqual(10_000);
    expect(nextNoticeCheckMs(false)).toBeLessThanOrEqual(5_000);
    expect(nextNoticeCheckMs(true)).toBeLessThanOrEqual(30_000);
  });
});
