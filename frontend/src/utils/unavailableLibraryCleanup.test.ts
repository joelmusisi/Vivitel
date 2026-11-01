import { describe, expect, it } from "vitest";
import { planUnavailableLibraryCleanup } from "./traccarNotificationLibrarySync";
import { formatTraccarEventValue } from "./notificationEventMatch";

const row = (description: string, eventId: string, availability: string) =>
  ({ description, eventId, type: "System", availability }) as any;

const item = (id: number, eventId: string, description: string, tenant?: string) => ({
  id,
  description,
  attribute: `viviEvt_${eventId}`,
  expression: "true",
  type: "boolean",
  attributes: {
    viviLibraryId: `notification:${eventId}`,
    viviSource: "notification-library",
    ...(tenant ? { viviTenantId: tenant } : {})
  }
});

const TENANT = "dealer:org:db";

describe("planUnavailableLibraryCleanup", () => {
  it("removes this database's Unavailable items and keeps Available ones", () => {
    const plan = planUnavailableLibraryCleanup({
      tenantId: TENANT,
      siteLibraries: [[row("Over speeding - WARNING", "100", "Unavailable"), row("Mulu Over Speeding", "200", "Available")]],
      notifications: [item(1, "100", "Over speeding - WARNING", TENANT), item(2, "200", "Mulu Over Speeding", TENANT)] as any,
      computedAttributes: [item(11, "100", "Over speeding - WARNING", TENANT), item(12, "200", "Mulu Over Speeding", TENANT)] as any
    });
    expect(plan.notifications.map((entry) => entry.id)).toEqual([1]);
    expect(plan.computedAttributes.map((entry) => entry.id)).toEqual([11]);
  });

  it("keeps an item that another site of the database has Available", () => {
    const plan = planUnavailableLibraryCleanup({
      tenantId: TENANT,
      siteLibraries: [[row("Over speeding", "29969", "Unavailable")], [row("Over speeding", "29969", "Available")]],
      notifications: [item(1, "29969", "Over speeding", TENANT)] as any,
      computedAttributes: []
    });
    expect(plan.notifications).toEqual([]);
  });

  it("never touches another database's items or untagged ones", () => {
    const plan = planUnavailableLibraryCleanup({
      tenantId: TENANT,
      siteLibraries: [[row("Over speeding - WARNING", "100", "Unavailable")]],
      notifications: [item(1, "100", "Over speeding - WARNING", "dealer:org:other"), item(2, "100", "Over speeding - WARNING")] as any,
      computedAttributes: []
    });
    expect(plan.notifications).toEqual([]);
    expect(plan.untaggedSkipped).toBe(1);
  });

  it("leaves config-group binding items alone", () => {
    const binding = {
      ...item(5, "100", "Over speeding - WARNING", TENANT),
      attributes: { viviLibraryId: `vivi:${TENANT}:depot:cg1:b1:100`, viviSource: "notification-binding", viviTenantId: TENANT }
    };
    const plan = planUnavailableLibraryCleanup({
      tenantId: TENANT,
      siteLibraries: [[row("Over speeding - WARNING", "100", "Unavailable")]],
      notifications: [binding] as any,
      computedAttributes: []
    });
    expect(plan.notifications).toEqual([]);
  });
});

describe("formatTraccarEventValue", () => {
  it("shows whole numbers and converts Traccar speed from knots to km/h", () => {
    expect(formatTraccarEventValue({ speed: 11.879054 })).toBe("22");
    expect(formatTraccarEventValue({ value: 84.6 })).toBe("85");
    expect(formatTraccarEventValue({ additionalEventInfo: "door" })).toBe("door");
    expect(formatTraccarEventValue({}, "—")).toBe("—");
  });
});
