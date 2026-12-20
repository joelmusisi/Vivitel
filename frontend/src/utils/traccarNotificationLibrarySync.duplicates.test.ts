import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NotificationRow } from "../data/notificationLibrary";

/** A Traccar that remembers its items, so a second copy would really show up. */
const server = vi.hoisted(() => {
  type Item = { id: number; description: string; attributes: Record<string, unknown>; expression?: string };
  const state = { notifications: [] as Item[], computed: [] as Item[], nextId: 100 };
  const create = (list: () => Item[]) => async (payload: any) => {
    const item = { ...payload, id: (state.nextId += 1) };
    list().push(item);
    return { ok: true, body: { id: item.id } };
  };
  const update = (list: () => Item[]) => async (id: number, payload: any) => {
    const item = list().find((row) => row.id === id);
    if (!item) return { ok: false, status: 404 };
    Object.assign(item, payload, { id });
    return { ok: true, body: { id } };
  };
  return {
    state,
    api: {
      getTraccarNotifications: async () => [...state.notifications],
      getTraccarComputedAttributes: async () => [...state.computed],
      createTraccarNotification: create(() => state.notifications),
      createTraccarComputedAttribute: create(() => state.computed),
      updateTraccarNotification: update(() => state.notifications),
      updateTraccarComputedAttribute: update(() => state.computed),
      deleteTraccarNotification: async (id: number) => {
        state.notifications = state.notifications.filter((row) => row.id !== id);
        return { ok: true };
      },
      deleteTraccarComputedAttribute: async (id: number) => {
        state.computed = state.computed.filter((row) => row.id !== id);
        return { ok: true };
      },
      beginTraccarListCacheBatch: () => undefined,
      endTraccarListCacheBatch: () => undefined
    }
  };
});

vi.mock("./api", () => server.api);
vi.mock("./tenantContext", () => ({ readActiveTenantId: () => "d:o:db", isDatabaseTenant: () => true }));

import { syncNotificationLibraryItemToTraccar } from "./traccarNotificationLibrarySync";

const speeding = (eventId: string, limit: string, extra: Partial<NotificationRow> = {}): NotificationRow => ({
  description: "Speed Mulu",
  type: "Custom",
  availability: "Available",
  eventId,
  parameters: { conditions: [{ id: 1, field: "Road speed", operator: ">", value: limit }] },
  ...extra
});
const item = (id: number, description: string, libraryId: string, tenant = "d:o:db") => ({
  id,
  description,
  attributes: { viviLibraryId: libraryId, viviSource: "notification-library", viviTenantId: tenant }
});
const names = () => server.state.notifications.map((row) => row.description);

beforeEach(() => {
  server.state.notifications = [];
  server.state.computed = [];
});

describe("editing an event never adds a second one to Traccar", () => {
  it("keeps one item through a new limit, a moved number, a rename and a lost id", async () => {
    const first = await syncNotificationLibraryItemToTraccar(speeding("609", "80"));
    await syncNotificationLibraryItemToTraccar(speeding("426", "90"));
    const renamed = await syncNotificationLibraryItemToTraccar(
      speeding("426", "90", { description: "Town speed", traccarNotificationId: undefined }),
      { previousDescription: "Speed Mulu" }
    );
    expect(names()).toEqual(["Town speed"]);
    expect(server.state.computed).toHaveLength(1);
    expect(renamed.traccarNotificationId).toBe(first.traccarNotificationId);
    expect(renamed.traccarComputedAttributeId).toBe(first.traccarComputedAttributeId);
    expect(server.state.computed[0].expression).toBe("(speed * 1.852) > 90");
  });

  it("leaves the event that has this number or this saved id alone", async () => {
    server.state.notifications = [item(992, "Mulu Over Speeding", "notification:600")];
    const result = await syncNotificationLibraryItemToTraccar(speeding("600", "80", { traccarNotificationId: 992 }));
    expect(names()).toEqual(["Mulu Over Speeding", "Speed Mulu"]);
    expect(result.traccarNotificationId).not.toBe(992);
  });

  it("removes this tenant's older copies only", async () => {
    server.state.notifications = [
      item(1, "Speed Mulu", "notification:604"),
      item(2, "speed mulu", "notification:609"),
      item(3, "Speed Mulu", "notification:609", "other:o:db"),
      { id: 4, description: "Speed Mulu", attributes: {} },
      { ...item(5, "Speed Mulu", "x"), attributes: { viviTenantId: "d:o:db", viviLocationAlertId: "7" } }
    ];
    await syncNotificationLibraryItemToTraccar(speeding("426", "80", { traccarNotificationId: 2 }));
    expect(server.state.notifications.map((row) => row.id)).toEqual([2, 3, 4, 5]);
  });

  it("creates nothing when the list cannot be read", async () => {
    const read = server.api.getTraccarNotifications;
    server.api.getTraccarNotifications = async () => {
      throw new Error("down");
    };
    const result = await syncNotificationLibraryItemToTraccar(speeding("426", "80"));
    server.api.getTraccarNotifications = read;
    expect(result.ok).toBe(false);
    expect(names()).toEqual([]);
  });
});
