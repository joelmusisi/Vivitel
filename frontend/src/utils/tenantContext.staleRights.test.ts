import { beforeEach, describe, expect, it } from "vitest";
import { adoptServerTenant, restoreSessionResume, saveSessionResume } from "./tenantContext";

const memory = new Map<string, string>();

beforeEach(() => {
  memory.clear();
  const store = {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => {
      memory.set(key, String(value));
    },
    removeItem: (key: string) => {
      memory.delete(key);
    },
    clear: () => memory.clear(),
    key: (index: number) => Array.from(memory.keys())[index] ?? null,
    get length() {
      return memory.size;
    }
  };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: store });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { localStorage: store, dispatchEvent: () => true }
  });
});

describe("stale rights after an access change", () => {
  it("follows the server off a restored hierarchy that no longer holds the account's rights", () => {
    // Saved at the last sign-out, before an admin moved the account's role to another database.
    memory.set("vivi.tenantId", "dealer:org:old");
    memory.set("vivi.activeDealerId", "dealer");
    memory.set("vivi.activeOrgId", "org");
    memory.set("vivi.activeDbId", "old");
    memory.set("vivi.activeSite", "Old Yard");
    memory.set("vivi.selectedPath", "dealer/org/old/Old Yard");
    saveSessionResume("user-1");
    for (const key of [...memory.keys()]) {
      if (!key.startsWith("vivi.sessionResume:")) memory.delete(key);
    }

    // Next real sign-in restores that hierarchy...
    restoreSessionResume(true, "user-1");
    expect(memory.get("vivi.tenantId")).toBe("dealer:org:old");

    // ...and /auth/me answers for the database holding the current role.
    const moved = adoptServerTenant("dealer:org:old", "dealer:org:riham");
    expect(moved).toBe(true);
    expect(memory.get("vivi.tenantId")).toBe("dealer:org:riham");
    expect(memory.get("vivi.activeDealerId")).toBe("dealer");
    expect(memory.get("vivi.activeOrgId")).toBe("org");
    expect(memory.get("vivi.activeDbId")).toBe("riham");
    expect(memory.has("vivi.activeSite")).toBe(false);
    expect(memory.has("vivi.selectedPath")).toBe(false);
  });

  it("leaves the selection alone when the server confirms the requested database", () => {
    memory.set("vivi.tenantId", "dealer:org:riham");
    memory.set("vivi.activeSite", "Riham Demo");
    expect(adoptServerTenant("dealer:org:riham", "dealer:org:riham")).toBe(false);
    expect(adoptServerTenant("", "dealer:org:riham")).toBe(false);
    expect(memory.get("vivi.activeSite")).toBe("Riham Demo");
  });
});
