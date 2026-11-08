import { beforeEach, describe, expect, it } from "vitest";
import * as backend from "../../../backend/src/shared/cmsv6/alarmTypes";
import * as mirror from "./cmsv6AlarmTypes";
import { cmsv6OccurrencesFromAlarms } from "./cmsv6HistoryAlarms";
import {
  cmsv6AlertsFromLibraryItems,
  splitConfigGroupAssetsBySource,
  standaloneCameraDeviceId
} from "./cmsv6RuleCompile";

const installMemoryStorage = (hostname: string) => {
  const store = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => store.clear()
  };
  (globalThis as any).window = { localStorage, location: { hostname } };
  (globalThis as any).localStorage = localStorage;
};

const tracker = { id: "t1", imei: "350000000000001", site: "Riham Demo" };
const camera = { id: "c1", imei: "052040000933", cameraSerial: "052040000933", standaloneMode: "yes", site: "Riham Demo" };
const platformRow = { id: "cms808:053020001022", site: "Riham Demo" };

describe("config group compile split by asset source", () => {
  it("off ZA: tracking devices keep their path, standalone cameras go to CMSV6", () => {
    installMemoryStorage("us.vivitelematics.ca");
    const split = splitConfigGroupAssetsBySource([tracker, camera, platformRow]);
    expect(split.tracking.map((a) => a.id)).toEqual(["t1"]);
    expect(split.standalone.map((a) => a.id)).toEqual(["c1", "cms808:053020001022"]);
    expect(split.standalone.map(standaloneCameraDeviceId)).toEqual(["052040000933", "053020001022"]);
  });

  it("on ZA nothing is split off (CMS808 / Karongo unchanged)", () => {
    installMemoryStorage("za.vivitelematics.ca");
    const split = splitConfigGroupAssetsBySource([tracker, camera]);
    expect(split.standalone).toEqual([]);
    expect(split.tracking).toHaveLength(2);
  });
});

describe("bound alerts for CMSV6", () => {
  beforeEach(() => installMemoryStorage("us.vivitelematics.ca"));

  it("sends available mapped alerts with their event video, lists the rest", () => {
    const { alerts, unmapped } = cmsv6AlertsFromLibraryItems([
      { description: "Over speeding", type: "Custom", availability: "Available" },
      { description: "VIVI Driver Fatigue", type: "System", availability: "Available", notificationVideo: { enabled: true, beforeSeconds: 10, afterSeconds: 10 } },
      { description: "Device moving", type: "Default", availability: "Available" },
      { description: "Geofence entered", type: "Default", availability: "Unavailable" }
    ]);
    expect(alerts.map((a) => a.description)).toEqual(["Over speeding", "VIVI Driver Fatigue"]);
    expect(alerts[1].video).toMatchObject({ enabled: true, beforeSeconds: 10 });
    expect(unmapped).toEqual(["Device moving"]);
  });
});

describe("alarm mapping mirror", () => {
  it("matches the backend table exactly", () => {
    const strip = (rows: typeof backend.CMSV6_ALARM_MAPPINGS) =>
      rows.map((row) => ({ ...row, pattern: row.pattern.source }));
    expect(strip(mirror.CMSV6_ALARM_MAPPINGS)).toEqual(strip(backend.CMSV6_ALARM_MAPPINGS));
    expect([...mirror.VIVI_ALERTS_WITHOUT_CMSV6]).toEqual([...backend.VIVI_ALERTS_WITHOUT_CMSV6]);
  });
});

describe("standalone history notifications", () => {
  const catalog = [
    { description: "Over speeding", type: "Custom", availability: "Available" },
    { description: "VIVI Phone Distraction", type: "System", availability: "Available" }
  ];

  it("names CMSV6 alarms by the bound alert and merges stored ones", () => {
    const live = [
      { armType: 11, bTime: "2026-11-06 10:00:00", guid: "g1", info: "92 km/h" },
      { armType: 999, bTime: "2026-11-06 10:05:00" }
    ];
    const stored = [
      { armType: 11, createdAt: "2026-11-06T07:00:20.000Z" }, // same alarm as live (UTC+3)
      { armType: 620, createdAt: "2026-11-06T07:10:00.000Z", lat: 0.35, lng: 32.58 }
    ];
    const occ = cmsv6OccurrencesFromAlarms("c1", live, stored, catalog);
    expect(occ.map((o) => o.notificationName)).toEqual(["Over speeding", "VIVI Phone Distraction"]);
    expect(occ[0].eventValue).toBe("92 km/h");
    expect(occ[1].lat).toBe(0.35);
  });

  it("shows nothing when no bound alert maps to CMSV6", () => {
    expect(cmsv6OccurrencesFromAlarms("c1", [{ armType: 11, bTime: "2026-11-06 10:00:00" }], [], [
      { description: "Device moving", type: "Default", availability: "Available" }
    ])).toEqual([]);
  });
});
