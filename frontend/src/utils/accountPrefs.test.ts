import { beforeEach, describe, expect, it, vi } from "vitest";
import { adoptAccountPrefs } from "./accountPrefs";

const items = new Map<string, string>();
const store = {
  getItem: (key: string) => items.get(key) ?? null,
  setItem: (key: string, value: string) => void items.set(key, String(value)),
  removeItem: (key: string) => void items.delete(key)
};
vi.stubGlobal("window", { localStorage: store });

describe("settings belong to one account", () => {
  beforeEach(() => items.clear());

  it("gives each person their own values on a shared computer", () => {
    adoptAccountPrefs("a");
    store.setItem("vivi.chat.conversationId", "a-chat");
    store.setItem("vivi.reports.contacts", "a-contacts");
    store.setItem("vivi.theme", "dark");

    adoptAccountPrefs("");
    expect(store.getItem("vivi.chat.conversationId")).toBeNull();
    expect(store.getItem("vivi.theme")).toBe("dark");

    adoptAccountPrefs("b");
    expect(store.getItem("vivi.chat.conversationId")).toBeNull();
    expect(store.getItem("vivi.reports.contacts")).toBeNull();
    store.setItem("vivi.chat.conversationId", "b-chat");
    store.setItem("vivi.theme", "light");

    adoptAccountPrefs("a");
    expect(store.getItem("vivi.chat.conversationId")).toBe("a-chat");
    expect(store.getItem("vivi.reports.contacts")).toBe("a-contacts");
    expect(store.getItem("vivi.theme")).toBe("dark");
  });

  it("keeps what was saved before accounts were separate with the account signed in", () => {
    store.setItem("vivi.auth.principal", JSON.stringify({ principal: { userId: "a" } }));
    store.setItem("vivi.lockedAsset", "truck-1");
    adoptAccountPrefs("");
    store.removeItem("vivi.auth.principal");
    adoptAccountPrefs("b");
    expect(store.getItem("vivi.lockedAsset")).toBeNull();
    adoptAccountPrefs("a");
    expect(store.getItem("vivi.lockedAsset")).toBe("truck-1");
  });
});
