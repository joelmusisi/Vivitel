import { describe, expect, it } from "vitest";
import { createRegionScopedKv } from "./regionStorage";

function memoryKv() {
  const store = new Map<string, string>();
  return {
    store,
    get: async (key: string) => (store.has(key) ? store.get(key)! : null),
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
    delete: async (key: string) => {
      store.delete(key);
    },
    list: async (options?: { prefix?: string }) => ({
      keys: Array.from(store.keys())
        .filter((name) => name.startsWith(String(options?.prefix ?? "")))
        .map((name) => ({ name })),
      list_complete: true,
      cursor: ""
    }),
    getWithMetadata: async () => ({ value: null, metadata: null })
  };
}

describe("demo trial record across regional hosts", () => {
  it("is one record for every host", async () => {
    const raw = memoryKv();
    const us = createRegionScopedKv(raw as any, "us");
    const za = createRegionScopedKv(raw as any, "za");
    await za.put("vivi:demo-access:user-1", "{}");
    expect(raw.store.has("vivi:demo-access:user-1")).toBe(true);
    expect(await us.get("vivi:demo-access:user-1")).toBe("{}");
  });

  it("finds a record an older build wrote on another host and keeps a global copy", async () => {
    const raw = memoryKv();
    raw.store.set("region:za:vivi:demo-access:user-2", "{\"a\":1}");
    const us = createRegionScopedKv(raw as any, "us");
    expect(await us.get("vivi:demo-access:user-2")).toBe("{\"a\":1}");
    expect(raw.store.get("vivi:demo-access:user-2")).toBe("{\"a\":1}");
    // The regional copy is kept: deploys never delete user data.
    expect(raw.store.has("region:za:vivi:demo-access:user-2")).toBe(true);
  });

  it("leaves other keys region scoped", async () => {
    const raw = memoryKv();
    const za = createRegionScopedKv(raw as any, "za");
    await za.put("vivi:shared-demo-tenant", "x");
    expect(raw.store.has("region:za:vivi:shared-demo-tenant")).toBe(true);
  });
});
