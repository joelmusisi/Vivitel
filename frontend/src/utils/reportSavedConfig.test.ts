import { describe, expect, it } from "vitest";
import {
  describeSavedReportConfig,
  describeSavedReportScope,
  normalizeSavedReportConfig,
  type SavedReportConfig
} from "./reportSavedConfig";

const base: SavedReportConfig = {
  category: "Fuel Reports",
  report: "Fuel Refills",
  datePreset: "last7",
  basis: "asset",
  database: "TRANSFLEET SERVICES",
  sites: ["MMULU COMPANY"],
  scopeItems: Array.from({ length: 12 }, (_, i) => `UA ${100 + i}EF`)
};

describe("normalizeSavedReportConfig", () => {
  it("returns null for items saved before configs existed", () => {
    expect(normalizeSavedReportConfig(undefined)).toBeNull();
    expect(normalizeSavedReportConfig({ category: "Fuel Reports" })).toBeNull();
  });

  it("keeps a full config and drops blanks and duplicates", () => {
    const config = normalizeSavedReportConfig({
      ...base,
      sites: ["MMULU COMPANY", " ", "MMULU COMPANY"],
      outputMode: "summary",
      notificationTypes: ["overspeed", ""]
    });
    expect(config).toMatchObject({
      report: "Fuel Refills",
      sites: ["MMULU COMPANY"],
      outputMode: "summary",
      notificationTypes: ["overspeed"]
    });
    expect(config?.scopeItems).toHaveLength(12);
  });

  it("falls back to Last 7 Days when a custom range is incomplete or the preset is unknown", () => {
    expect(normalizeSavedReportConfig({ ...base, datePreset: "custom", customFrom: "2026-10-26T14:39" })?.datePreset)
      .toBe("last7");
    expect(normalizeSavedReportConfig({ ...base, datePreset: "fortnight" })?.datePreset).toBe("last7");
  });

  it("keeps a complete custom range", () => {
    const config = normalizeSavedReportConfig({
      ...base,
      datePreset: "custom",
      customFrom: "2026-10-26T14:39",
      customTo: "2026-11-01T14:39"
    });
    expect(config).toMatchObject({ datePreset: "custom", customFrom: "2026-10-26T14:39", customTo: "2026-11-01T14:39" });
  });
});

describe("describeSavedReportConfig", () => {
  it("summarises dates, database, site and asset count", () => {
    expect(describeSavedReportConfig(base)).toBe("Last 7 Days · TRANSFLEET SERVICES · MMULU COMPANY · 12 assets");
  });

  it("names a single asset or driver and says All when nothing is picked", () => {
    expect(describeSavedReportScope({ ...base, scopeItems: ["UA 157EF"] })).toBe("TRANSFLEET SERVICES · MMULU COMPANY · UA 157EF");
    expect(describeSavedReportScope({ ...base, basis: "driver", sites: [], scopeItems: [] }))
      .toBe("TRANSFLEET SERVICES · All sites · All drivers");
  });

  it("shows a custom range with the supplied formatter", () => {
    const text = describeSavedReportConfig(
      { ...base, datePreset: "custom", customFrom: "a", customTo: "b" },
      (value) => value.toUpperCase()
    );
    expect(text.startsWith("A to B · ")).toBe(true);
  });
});
