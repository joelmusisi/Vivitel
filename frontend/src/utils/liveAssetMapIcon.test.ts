import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("leaflet", () => ({ default: { icon: (options: unknown) => ({ options }) } }));
const { buildLiveAssetMapIcon, buildMovingVehicleIcon } = await import("./liveAssetMapIcon");
const drawing = (icon: any) => atob(icon.options.iconUrl.split(",")[1]);
const page = (path: string) => readFileSync(new URL(`../pages/${path}`, import.meta.url), "utf8");

describe("moving vehicle icon", () => {
  it("turns only the pointer towards the heading and is reused while the heading stays", () => {
    expect(drawing(buildMovingVehicleIcon(90)).match(/rotate\([^)]*\)/g)).toEqual(["rotate(90,24,24)"]);
    expect(buildMovingVehicleIcon(91)).toBe(buildMovingVehicleIcon(90));
    expect(buildMovingVehicleIcon(-5)).toBe(buildMovingVehicleIcon(355));
    expect(buildMovingVehicleIcon(359)).toBe(buildMovingVehicleIcon(0));
    expect(buildMovingVehicleIcon(Number.NaN)).toBe(buildMovingVehicleIcon(0));
  });

  it("is used for moving vehicles only", () => {
    expect(buildLiveAssetMapIcon({ status: "online", showDirectionArrow: true, headingDeg: 45 })).toBe(buildMovingVehicleIcon(45));
    for (const status of ["warning", "stale", "offline"]) {
      expect(drawing(buildLiveAssetMapIcon({ status, showDirectionArrow: false }))).not.toContain("#6cc24a");
    }
  });

  it("is the same drawing on Live Tracking, Historical and Easy Track", () => {
    for (const path of ["LiveTracking.tsx", "HistoricalTracking.tsx", "monitor/tracking/EasyTrack.tsx"]) {
      expect([path, /utils\/liveAssetMapIcon/.test(page(path))]).toEqual([path, true]);
    }
  });
});
