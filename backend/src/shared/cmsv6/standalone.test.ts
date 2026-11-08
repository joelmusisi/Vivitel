import { describe, expect, it } from "vitest";
import {
  buildJt808LocationTelemetry,
  cms808TelemetryEventId,
  cmsv6StoredConfigEnabled,
  isCmsv6StandaloneAssetRecord,
  matchStandaloneAssetForTerminal,
  normalizeCmsv6DeviceId,
  padCmsv6DeviceId,
  summarizeCmsv6Forwarding
} from "./standalone";

const mr700 = {
  tenantId: "dealer:org:db",
  updatedAt: "2026-11-01T10:00:00.000Z",
  asset: { id: "asset-77", standaloneMode: "yes", cameraSerial: "020262202631", imei: "", site: "Nairobi Yard" }
};

const location = { lat: -1.28, lon: 36.82, speed: 12, heading: 90, satellites: 9, timestamp: "2026-11-03T08:15:30.000Z" };

describe("cmsv6 standalone device ids", () => {
  it("compares 12-digit CMSV6 ids with JT808 BCD ids that drop leading zeros", () => {
    expect(normalizeCmsv6DeviceId("020262202631")).toBe("20262202631");
    expect(normalizeCmsv6DeviceId("20262202631")).toBe("20262202631");
    expect(normalizeCmsv6DeviceId("00000000020262202631")).toBe("20262202631");
    expect(normalizeCmsv6DeviceId("cms808:020262202631")).toBe("20262202631");
    expect(normalizeCmsv6DeviceId("123")).toBe("");
    expect(padCmsv6DeviceId("20262202631")).toBe("020262202631");
  });

  it("treats only standalone assets as CMSV6 devices", () => {
    expect(isCmsv6StandaloneAssetRecord({ standaloneMode: "yes" })).toBe(true);
    expect(isCmsv6StandaloneAssetRecord({ id: "cms808:020262202631" })).toBe(true);
    expect(isCmsv6StandaloneAssetRecord({ standaloneMode: "no", imei: "350000000000001" })).toBe(false);
  });
});

describe("JT808 → standalone asset mapping", () => {
  it("resolves a forwarded terminal to its standalone asset and tenant", () => {
    const match = matchStandaloneAssetForTerminal([mr700], "20262202631");
    expect(match).toEqual({
      tenantId: "dealer:org:db",
      assetId: "asset-77",
      imei: "",
      deviceId: "020262202631",
      site: "Nairobi Yard"
    });
  });

  it("ignores non-standalone assets with the same id and ZA (Karongo) tenants", () => {
    const tracker = { tenantId: "dealer:org:db", asset: { id: "t1", standaloneMode: "no", imei: "020262202631" } };
    const karongo = { tenantId: "region:za:x:y:z", asset: { id: "k1", standaloneMode: "yes", cameraSerial: "020262202631" } };
    expect(matchStandaloneAssetForTerminal([tracker, karongo], "20262202631")).toBeNull();
  });

  it("drops an ambiguous frame when one device id is on two sites", () => {
    const otherSite = { ...mr700, asset: { ...mr700.asset, id: "asset-99", site: "Kampala Yard" } };
    let reported = 0;
    expect(matchStandaloneAssetForTerminal([otherSite, mr700], "020262202631", (rows) => (reported = rows.length))).toBeNull();
    expect(reported).toBe(2);
    // The same asset listed twice is not ambiguous.
    expect(matchStandaloneAssetForTerminal([mr700, mr700], "020262202631")?.assetId).toBe("asset-77");
  });

  it("builds a standalone telemetry body with the shared cms808 event id", () => {
    const built = buildJt808LocationTelemetry({
      terminalId: "20262202631",
      location,
      messageId: 0x0200,
      defaultTenant: "west-africa",
      findTenantForImei: () => "west-africa",
      resolveStandalone: (id) => matchStandaloneAssetForTerminal([mr700], id)
    });
    expect(built.tenant).toBe("dealer:org:db");
    expect(built.body.cmsv6AssetId).toBe("asset-77");
    expect(built.body.source).toBe("jt808");
    expect(built.body.eventId).toBe(cms808TelemetryEventId("asset-77", location.timestamp));
    expect(built.body.eventId).toBe("cms808:asset-77:2026-11-03T08:15:30.000Z");
    expect(built.body.data.cmsv6DeviceId).toBe("020262202631");
  });

  it("adds diagnostics fields off ZA and leaves ZA telemetry unchanged", () => {
    const fix = { ...location, ignition: true, valid: false, odometerM: 1_234_500, rssi: 22 };
    const build = (tenant: string) =>
      buildJt808LocationTelemetry({
        terminalId: "13800138000",
        location: fix,
        messageId: 0x0200,
        defaultTenant: tenant,
        findTenantForImei: () => tenant
      }).body.data;
    expect(build("west-africa")).toMatchObject({ ignition: true, valid: false, odometer: 1_234_500, rssi: 22 });
    const za = build("region:za:karongo");
    for (const key of ["ignition", "valid", "odometer", "rssi"]) expect(za).not.toHaveProperty(key);
  });

  it("leaves every other JT808 device on the existing tenant lookup", () => {
    const built = buildJt808LocationTelemetry({
      terminalId: "13800138000",
      location,
      messageId: 0x0200,
      defaultTenant: "west-africa",
      findTenantForImei: (imei, fallback) => `${fallback}:${imei}`,
      resolveStandalone: (id) => matchStandaloneAssetForTerminal([mr700], id)
    });
    expect(built.standalone).toBeNull();
    expect(built.tenant).toBe("west-africa:13800138000");
    expect(built.body).toEqual({ data: expect.objectContaining({ imei: "13800138000", provider: "jt808" }) });
    expect(built.body.eventId).toBeUndefined();
  });

  it("dedupes API-polled and forwarded fixes on the same id (ZA format unchanged)", () => {
    // The Worker refresh writes fix.iso (toISOString) — the id must stay byte-identical.
    expect(cms808TelemetryEventId("asset-77", "2026-11-03T08:15:30.000Z")).toBe("cms808:asset-77:2026-11-03T08:15:30.000Z");
  });
});

describe("cmsv6 forwarding status", () => {
  it("reads only saved, enabled site configs", () => {
    expect(cmsv6StoredConfigEnabled(null)).toBe(false);
    expect(cmsv6StoredConfigEnabled(JSON.stringify({ enabled: false, baseUrl: "https://fleetscontrol.com" }))).toBe(false);
    expect(cmsv6StoredConfigEnabled(JSON.stringify({ enabled: true, baseUrl: "https://fleetscontrol.com" }))).toBe(true);
  });

  it("splits the latest fix by source", () => {
    const summary = summarizeCmsv6Forwarding([
      { id: "a", created_at: "2026-11-03T08:00:00.000Z", data: JSON.stringify({ source: "api" }) },
      { id: "b", created_at: "2026-11-03T08:10:00.000Z", data: JSON.stringify({ source: "jt808" }) },
      { id: "c", created_at: "2026-11-03T08:05:00.000Z", data: "{}" }
    ]);
    expect(summary).toEqual({ jt808: "2026-11-03T08:10:00.000Z", api: "2026-11-03T08:05:00.000Z" });
  });
});
