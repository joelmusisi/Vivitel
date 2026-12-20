import { describe, expect, it } from "vitest";
import { removeAssetDevicesFromTraccar, syncAssetDeviceToTraccar, tenantUsesTraccar } from "./assetTraccarSync";

type Device = { id: number; name: string; uniqueId: string; groupId?: number; [key: string]: unknown };

/** Minimal in-memory Traccar: devices and groups, with the calls the sync makes. */
function fakeTraccar(seed: { devices?: Device[]; groups?: Array<{ id: number; name: string }> } = {}) {
  const devices = [...(seed.devices ?? [])];
  const groups = [...(seed.groups ?? [])];
  const calls: string[] = [];
  let nextId = 100;
  const ok = (body: unknown) => ({ ok: true, status: 200, body });
  const fetch = async (path: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    calls.push(`${method} ${path}`);
    const body = init?.body ? JSON.parse(init.body) : null;
    if (path.startsWith("/api/devices?uniqueId=")) {
      const needle = decodeURIComponent(path.split("=")[1]);
      return ok(devices.filter((device) => device.uniqueId === needle));
    }
    if (path === "/api/devices?all=true") return ok(devices);
    if (path === "/api/devices" && method === "POST") {
      const created = { ...body, id: nextId++ };
      devices.push(created);
      return ok(created);
    }
    const byId = path.match(/^\/api\/devices\/(\d+)$/);
    if (byId) {
      const index = devices.findIndex((device) => device.id === Number(byId[1]));
      if (index < 0) return { ok: false, status: 404, body: null };
      if (method === "DELETE") devices.splice(index, 1);
      else devices[index] = { ...body };
      return ok(devices[index] ?? null);
    }
    if (path === "/api/groups?all=true") return ok(groups);
    if (path === "/api/groups" && method === "POST") {
      const created = { ...body, id: nextId++ };
      groups.push(created);
      return ok(created);
    }
    return { ok: false, status: 404, body: null };
  };
  return { fetch, devices, groups, calls };
}

const asset = (patch: Record<string, unknown> = {}) => ({
  id: "asset-1",
  imei: "111",
  registration: "UA 111",
  site: "MarkH",
  hierarchyNamingVersion: "2",
  ...patch
});

describe("syncAssetDeviceToTraccar", () => {
  it("writes Organisation into Model, replacing a device type left by older syncs", async () => {
    const traccar = fakeTraccar({ devices: [{ id: 5, name: "UA 111", uniqueId: "111", groupId: 7, model: "FMB130" }] });
    await syncAssetDeviceToTraccar(traccar.fetch, {
      asset: asset({ organisation: "Tristar Energy", dealer: "Vivi", database: "TZ" })
    });
    expect(traccar.devices[0]).toMatchObject({ model: "Tristar Energy", contact: "Vivi", phone: "TZ" });
  });

  it("clears a device type from Model when the asset has no Organisation", async () => {
    const traccar = fakeTraccar({ devices: [{ id: 5, name: "UA 111", uniqueId: "111", groupId: 7, model: "VC-400" }] });
    await syncAssetDeviceToTraccar(traccar.fetch, { asset: asset({ mobileDevice: "VC-400" }) });
    expect(traccar.devices[0].model).toBe("");
  });

  it("keeps an Organisation already in Model when the asset has none", async () => {
    const traccar = fakeTraccar({ devices: [{ id: 5, name: "UA 111", uniqueId: "111", groupId: 7, model: "Tristar Energy" }] });
    await syncAssetDeviceToTraccar(traccar.fetch, { asset: asset({ mobileDevice: "FMB130" }) });
    expect(traccar.devices[0].model).toBe("Tristar Energy");
  });

  it("creates the device in the site group for a new asset", async () => {
    const traccar = fakeTraccar({ groups: [{ id: 7, name: "MarkH" }] });
    const result = await syncAssetDeviceToTraccar(traccar.fetch, { asset: asset() });
    expect(result.synced).toBe(true);
    expect(traccar.devices).toHaveLength(1);
    expect(traccar.devices[0]).toMatchObject({ uniqueId: "111", name: "UA 111", groupId: 7 });
  });

  it("renames the existing device when the registration is edited, keeping its group", async () => {
    const traccar = fakeTraccar({ devices: [{ id: 5, name: "OLD", uniqueId: "111", groupId: 7 }] });
    const result = await syncAssetDeviceToTraccar(traccar.fetch, { asset: asset({ registration: "UA 999" }) });
    expect(result).toMatchObject({ synced: true, traccarDeviceId: 5 });
    expect(traccar.devices).toEqual([expect.objectContaining({ id: 5, name: "UA 999", uniqueId: "111", groupId: 7 })]);
  });

  it("moves the device to the new IMEI instead of leaving the old one behind", async () => {
    const traccar = fakeTraccar({ devices: [{ id: 5, name: "UA 111", uniqueId: "111", groupId: 7 }] });
    const result = await syncAssetDeviceToTraccar(traccar.fetch, {
      asset: asset({ imei: "222" }),
      previousImei: "111"
    });
    expect(result).toMatchObject({ synced: true, traccarDeviceId: 5, previousDevice: "renamed" });
    expect(traccar.devices).toEqual([expect.objectContaining({ id: 5, uniqueId: "222" })]);
  });

  it("removes the old device when the new IMEI already has one", async () => {
    const traccar = fakeTraccar({
      devices: [
        { id: 5, name: "UA 111", uniqueId: "111", groupId: 7 },
        { id: 6, name: "spare", uniqueId: "222", groupId: 7 }
      ]
    });
    const result = await syncAssetDeviceToTraccar(traccar.fetch, {
      asset: asset({ imei: "222" }),
      previousImei: "111"
    });
    expect(result).toMatchObject({ synced: true, traccarDeviceId: 6, previousDevice: "removed" });
    expect(traccar.devices.map((device) => device.uniqueId)).toEqual(["222"]);
  });

  it("leaves the old device alone when another asset still uses that IMEI", async () => {
    const traccar = fakeTraccar({ devices: [{ id: 5, name: "UA 111", uniqueId: "111", groupId: 7 }] });
    const result = await syncAssetDeviceToTraccar(
      traccar.fetch,
      { asset: asset({ imei: "222" }), previousImei: "111" },
      { isImeiUsedByAnotherAsset: (imei) => imei === "111" }
    );
    expect(result).toMatchObject({ synced: true, previousDevice: "kept" });
    expect(traccar.devices.map((device) => device.uniqueId).sort()).toEqual(["111", "222"]);
  });

  it("removes the device when the IMEI is cleared from the asset", async () => {
    const traccar = fakeTraccar({ devices: [{ id: 5, name: "UA 111", uniqueId: "111" }] });
    const result = await syncAssetDeviceToTraccar(traccar.fetch, { asset: asset({ imei: "" }), previousImei: "111" });
    expect(result).toMatchObject({ synced: true, previousDevice: "removed" });
    expect(traccar.devices).toHaveLength(0);
  });

  it("moves the device to the new site's group when the site changes", async () => {
    const traccar = fakeTraccar({
      devices: [{ id: 5, name: "UA 111", uniqueId: "111", groupId: 7 }],
      groups: [{ id: 7, name: "MarkH" }, { id: 8, name: "WJL" }]
    });
    await syncAssetDeviceToTraccar(traccar.fetch, { asset: asset({ site: "WJL" }), previousSite: "MarkH" });
    expect(traccar.devices[0].groupId).toBe(8);
  });

  it("never touches Traccar for a standalone CMSV6 camera", async () => {
    const traccar = fakeTraccar();
    const result = await syncAssetDeviceToTraccar(traccar.fetch, { asset: asset({ standaloneMode: "yes" }) });
    expect(result).toEqual({ synced: false, skipped: true });
    expect(traccar.calls).toHaveLength(0);
  });

  it("reports an error (so the caller can queue a retry) when Traccar is down", async () => {
    const down = async () => ({ ok: false, status: 502, body: { error: "Traccar request failed" } });
    const result = await syncAssetDeviceToTraccar(down, { asset: asset() });
    expect(result.synced).toBe(false);
    expect(result.error).toContain("Traccar request failed");
  });
});

describe("removeAssetDevicesFromTraccar", () => {
  it("deletes the devices of deleted assets and skips IMEIs still in use", async () => {
    const traccar = fakeTraccar({
      devices: [
        { id: 5, name: "a", uniqueId: "111" },
        { id: 6, name: "b", uniqueId: "222" }
      ]
    });
    const result = await removeAssetDevicesFromTraccar(traccar.fetch, ["111", "222", "333"], {
      isImeiUsedByAnotherAsset: (imei) => imei === "222"
    });
    expect(result).toEqual({ removed: ["111"], failed: [] });
    expect(traccar.devices.map((device) => device.uniqueId)).toEqual(["222"]);
  });
});

describe("tenantUsesTraccar", () => {
  it("is true for plain tenants and false for an empty or unknown-region tenant", () => {
    expect(tenantUsesTraccar("dealer:org:db")).toBe(true);
    expect(tenantUsesTraccar("")).toBe(false);
    expect(tenantUsesTraccar("region:nowhere:dealer:org")).toBe(false);
  });
});
