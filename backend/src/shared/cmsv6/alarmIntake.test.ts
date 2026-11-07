import { describe, expect, it } from "vitest";
import {
  cmsv6AlarmCursorKey,
  cmsv6AlarmEventFromRow,
  cmsv6AlarmEventParams,
  formatCmsv6AlarmTime,
  pollCmsv6SiteAlarms,
  type Cmsv6AlarmEvent
} from "./alarmIntake";
import type { Cmsv6CallResult } from "./client";

const SITE = "Riham Demo";
const TENANT = "region:us:riham";
const camera = { id: "a1", site: SITE, standaloneMode: "yes", cameraSerial: "052040000933", imei: "052040000933" };
const tracker = { id: "t1", site: SITE, imei: "861234567890123" };
const otherSite = { id: "o1", site: "Other Site", standaloneMode: "yes", cameraSerial: "099999999999" };

describe("CMSV6 alarm → VIVI notification event", () => {
  it("maps a platform row to a stable event under the asset's tenant and site", () => {
    const row = { devIdno: "052040000933", armType: 11, bTime: "2026-11-06 10:00:00", mlat: "0.3476", mlng: "32.5825", sp: 905, pos: "Kampala" };
    const event = cmsv6AlarmEventFromRow({ tenantId: TENANT, asset: camera, row })!;
    expect(event.tenantId).toBe(TENANT);
    expect(event.data.site).toBe(SITE);
    expect(event.createdAt).toBe("2026-11-06T07:00:00.000Z"); // platform time is UTC+3
    expect(event.id).toBe("cms808-alarm:a1:11:2026-11-06T07:00:00.000Z");
    expect(event.data.alarm).toMatchObject({ armType: 11, label: "Overspeed", alertKeys: ["overspeed"], speed: 90.5, location: "Kampala" });
    expect(cmsv6AlarmEventFromRow({ tenantId: TENANT, asset: camera, row })!.id).toBe(event.id);
    expect(cmsv6AlarmEventParams(event).slice(0, 5)).toEqual([event.id, TENANT, SITE, "a1", 11]);
  });

  it("drops alarm types VIVI does not map and rows without a time", () => {
    expect(cmsv6AlarmEventFromRow({ tenantId: TENANT, asset: camera, row: { armType: 61, bTime: "2026-11-06 10:00:00" } })).toBeNull();
    expect(cmsv6AlarmEventFromRow({ tenantId: TENANT, asset: camera, row: { armType: 11 } })).toBeNull();
  });

  it("polls only the site's standalone cameras and moves the cursor when all answered", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const stored: Cmsv6AlarmEvent[] = [];
    let cursor: number | null = null;
    const now = Date.parse("2026-11-06T08:00:00Z");
    const call = async (_action: string, params: Record<string, unknown>): Promise<Cmsv6CallResult> => {
      calls.push(params);
      return {
        ok: true,
        result: 0,
        message: "",
        action: "",
        data: { alarms: [{ devIdno: params.devIdno, armType: 618, bTime: "2026-11-06 10:50:00" }, { devIdno: params.devIdno, armType: 61, bTime: "2026-11-06 10:51:00" }] }
      };
    };
    const result = await pollCmsv6SiteAlarms({
      tenantId: TENANT,
      site: SITE,
      assets: [camera, tracker, otherSite],
      call,
      cursor: { read: async () => cursor, write: async (ms) => { cursor = ms; } },
      persist: async (event) => { stored.push(event); },
      now
    });
    expect(calls.map((c) => c.devIdno)).toEqual(["052040000933"]);
    expect(calls[0].begintime).toBe(formatCmsv6AlarmTime(now - 32 * 60 * 1000));
    expect(String(calls[0].armType).split(",")).toContain("618");
    expect(result.stored).toBe(1);
    expect(stored[0].data.alarm.label).toBe("AI: Driver fatigue");
    expect(cursor).toBe(now);
  });

  it("keeps the cursor when the platform fails", async () => {
    let cursor: number | null = 123;
    await pollCmsv6SiteAlarms({
      tenantId: TENANT,
      site: SITE,
      assets: [camera],
      call: async () => ({ ok: false, result: 1, message: "", action: "", data: {} }),
      cursor: { read: async () => cursor, write: async (ms) => { cursor = ms; } },
      persist: async () => undefined
    });
    expect(cursor).toBe(123);
  });

  it("keeps one cursor per tenant + site", () => {
    expect(cmsv6AlarmCursorKey(TENANT, SITE)).not.toBe(cmsv6AlarmCursorKey(TENANT, "Other Site"));
    expect(cmsv6AlarmCursorKey(TENANT, SITE)).not.toBe(cmsv6AlarmCursorKey("region:us:other", SITE));
  });
});
