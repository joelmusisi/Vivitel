import { beforeEach, describe, expect, it, vi } from "vitest";

const server = vi.hoisted(() => ({ items: [] as any[], failDelete: false }));
vi.mock("./api", () => ({
  getTraccarComputedAttributes: async () => server.items,
  createTraccarComputedAttribute: async (payload: any) => {
    const body = { ...payload, id: server.items.length + 1 };
    server.items.push(body);
    return { ok: true, body };
  },
  updateTraccarComputedAttribute: async (id: number, payload: any) => ({ ok: true, body: { ...payload, id } }),
  deleteTraccarComputedAttribute: async (id: number) => {
    if (server.failDelete) return { ok: false, status: 502, error: "unavailable" };
    server.items = server.items.filter((item) => item.id !== id);
    return { ok: true };
  }
}));
vi.mock("./regionServers", async (original) => ({ ...(await original<object>()), isGpsIotServer: () => false }));
vi.mock("./tenantContext", async (original) => ({
  ...(await original<object>()), readActiveTenantId: () => "d:o:db", isDatabaseTenant: () => true
}));

import { removeBluetoothFormula, syncBluetoothSensorAttribute } from "./bluetoothSensorAttribute";
import { removeFuelFormula, syncFuelCapacityComputedAttributeFromDeviceBinding as syncFuel } from "./syncFuelCapacityComputedAttribute";

const chart = [{ mv: 0, liters: 0 }, { mv: 100, liters: 50 }];
const binding = (id: string, on = true) => ({
  id, name: "Truck",
  lines: [
    { id: "fuel", connected: on, analogInput: "IO6", tankCapacityMax: "50", fuelCalibration: chart },
    { id: "bt", connected: on, bluetoothSensorType: "temperature", analogInput: "BLE Temperature #1", fuelCalibration: chart }
  ]
});
const saveBoth = async (row: ReturnType<typeof binding>) => {
  await syncFuel(row);
  await syncBluetoothSensorAttribute(row);
};

describe("formulas of a device binding on the tracking server", () => {
  beforeEach(() => { server.items = []; server.failDelete = false; });

  it("are deleted with the binding, and only its own", async () => {
    await saveBoth(binding("one"));
    await saveBoth(binding("two"));
    expect(server.items).toHaveLength(4);
    await removeFuelFormula(binding("one"));
    await removeBluetoothFormula(binding("one"));
    expect(server.items).toHaveLength(2);
    expect(server.items.every((item) => item.description.includes("two"))).toBe(true);
  });

  it("are deleted when the sensors are switched off and the binding is saved", async () => {
    await saveBoth(binding("one"));
    await saveBoth(binding("one", false));
    expect(server.items).toEqual([]);
  });

  it("report a delete the server refused", async () => {
    await saveBoth(binding("one"));
    server.failDelete = true;
    expect(await removeFuelFormula(binding("one"))).toEqual({ ok: false, error: "unavailable" });
  });
});
