import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn(async () => true) }));
vi.mock("./scopeStorage", () => ({ loadScopedFromApi: store.load, saveScopedToApi: store.save }));

import { ensureSiteTraccarDefaultNotifications, normalizeNotificationLibraryRow, type NotificationRow } from "../data/notificationLibrary";
import { loadNotificationLibraryState, persistNotificationLibraryItemsForSite } from "./notificationLibraryStore";

const custom: NotificationRow = { description: "Our own rule", type: "Custom", availability: "Available", eventId: "900" };

describe("reading the notification library", () => {
  beforeEach(() => store.save.mockClear());

  it("adds the missing defaults to what it returns, and never saves", async () => {
    for (const stored of [{ items: [custom] }, { items: [custom], unavailableDefaultsApplied: true }]) {
      store.load.mockResolvedValue(stored);
      const { items, authoritative } = await loadNotificationLibraryState("Depot");
      expect(authoritative).toBe(true);
      const names = items.map((row) => row.description);
      expect(names).toEqual(expect.arrayContaining(["Our own rule", "Status online", "Harsh Cornering"]));
    }
    expect(store.save).not.toHaveBeenCalled();
  });

  it("stores the defaults when a person saves, and then finds nothing left to change", async () => {
    store.load.mockResolvedValue({ items: [custom] });
    const { items } = await loadNotificationLibraryState("Depot");
    await persistNotificationLibraryItemsForSite("Depot", items);
    const saved = (store.save.mock.calls as unknown as [string, { items: NotificationRow[] }][])[0][1].items;
    expect(ensureSiteTraccarDefaultNotifications(saved).changed).toBe(false);
  });

  it("keeps built-in notifications marked as defaults", () => {
    expect(normalizeNotificationLibraryRow({ description: "Harsh Cornering", type: "Default", availability: "Available" })?.type).toBe("Default");
  });
});
