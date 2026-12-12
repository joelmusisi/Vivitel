import { describe, expect, it } from "vitest";
import { ribbonPathForPage } from "./ribbonPath";

const path = "AFRICA / EAST AFRICA / TRANSFLEET SERVICES / MMULU COMPANY / SCANIA T472 DSX - T472 DSX";
const asset = "SCANIA T472 DSX - T472 DSX";

describe("ribbonPathForPage", () => {
  it("stops at the site on Config Admin pages", () => {
    expect(ribbonPathForPage(path, asset, "/Control/config/configuration-groups")).toBe(
      "AFRICA / EAST AFRICA / TRANSFLEET SERVICES / MMULU COMPANY"
    );
    expect(ribbonPathForPage(path, asset, "/Control/config/libraries")).toBe(
      "AFRICA / EAST AFRICA / TRANSFLEET SERVICES / MMULU COMPANY"
    );
  });

  it("stops at the site on every page that covers all vehicles of the site", () => {
    for (const page of ["/", "/Track/videos/video-gallery", "/Track/tracking/live", "/Track/fleet/assets", "/Analyze/insights/reports", "/Track/fleet/drivers"]) {
      expect(ribbonPathForPage(path, asset, page)).toBe("AFRICA / EAST AFRICA / TRANSFLEET SERVICES / MMULU COMPANY");
    }
  });

  it("keeps the asset on asset pages and when no asset is selected", () => {
    expect(ribbonPathForPage(path, asset, "/Track/activity/trip-timeline")).toBe(path);
    expect(ribbonPathForPage(path, asset, "/Track/tracking/historical")).toBe(path);
    expect(ribbonPathForPage("AFRICA / MMULU COMPANY", "", "/Control/config/configuration-groups")).toBe(
      "AFRICA / MMULU COMPANY"
    );
  });

  it("names the server on Device Health Status, which lists every organisation's devices", () => {
    expect(ribbonPathForPage(path, asset, "/Control/config/Vivi-d-Track-configuration", "us")).toBe(
      "ALL ORGANISATIONS · US SERVER"
    );
    expect(ribbonPathForPage(path, "", "/Control/config/Vivi-d-Track-configuration")).toBe("ALL ORGANISATIONS");
  });
});
