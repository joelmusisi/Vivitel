import { describe, expect, it } from "vitest";
import { DIAG_FIELDS, NA, buildDiagnostics, cmsv6StatusBits, formatAge, gsmPercent, toMillivolts } from "./deviceDiagnostics";

const NOW = Date.parse("2026-11-04T08:53:23Z");

describe("deviceDiagnostics helpers", () => {
  it("formats age of data like the installer app", () => {
    expect(formatAge(((94 * 24 + 17) * 3600 + 23 * 60 + 38) * 1000)).toBe("94.17:23:38");
    expect(formatAge(65_000)).toBe("00:01:05");
    expect(formatAge(null)).toBe(NA);
  });

  it("normalises voltages and GSM levels", () => {
    expect(toMillivolts(12.799)).toBe(12799);
    expect(toMillivolts(3330)).toBe(3330);
    expect(gsmPercent(3)).toBe(60);
    expect(gsmPercent(-113)).toBe(0);
    expect(gsmPercent(63)).toBe(63);
    expect(gsmPercent(20)).toBe(65);
  });

  it("reads CMSV6 s1 status bits", () => {
    expect(cmsv6StatusBits({ s1: 3 })).toEqual({ gpsValid: true, acc: true });
    expect(cmsv6StatusBits({ s1: 2 })).toEqual({ gpsValid: false, acc: true });
    expect(cmsv6StatusBits({})).toEqual({ gpsValid: null, acc: null });
  });
});

describe("buildDiagnostics", () => {
  it("never includes coordinates and fills every field with N/A when nothing is known", () => {
    const keys = DIAG_FIELDS.map((field) => field.key as string);
    expect(keys.some((key) => /lat|lon|lng/i.test(key))).toBe(false);
    const diag = buildDiagnostics({ imei: "358014099982679", now: NOW });
    expect(diag.imei.text).toBe("358014099982679");
    expect(diag.odometer).toEqual({ text: NA, tone: "na", sort: null });
    expect(diag.lockState.text).toBe(NA);
    expect(diag.commissioningServer.text).toBe(NA);
  });

  it("maps a Traccar / Teltonika unit with asset fields and colour codes", () => {
    const diag = buildDiagnostics({
      imei: "358014099982679",
      site: "Maf-Loading",
      asset: { assetDescription: "AFZ402MC-Toyota-Hilux 2.4", registration: "AFZ402MC", assetId: 3684, clientName: "Unitrans Supply Chain Solutions", msisdn: "+27820000000" },
      device: { status: "online", lastUpdate: new Date(NOW - 5 * 60_000).toISOString() },
      position: {
        deviceTime: "2026-11-04T08:53:23Z",
        fixTime: new Date(NOW - 3 * 24 * 3600_000).toISOString(),
        speed: 0,
        course: 20.83,
        altitude: 27,
        valid: false,
        attributes: { io239: 1, io66: 14064, io67: 3330, io21: 3, sat: 6, io182: 255, io16: 386_604_000, event: 240, versionFw: "5.18.15", ignitionVoltage: 11 }
      },
      now: NOW
    });
    expect(diag.assetDescription.text).toBe("AFZ402MC-Toyota-Hilux 2.4");
    expect(diag.assetId.text).toBe("3684");
    expect(diag.organisation.text).toBe("Unitrans Supply Chain Solutions");
    expect(diag.site).toMatchObject({ text: "Maf-Loading", tone: "good" });
    expect(diag.rawUnitTime.text).toBe("04/11/2026 08:53:23 (UTC)");
    expect(diag.ignitionState).toMatchObject({ text: "ON", tone: "good" });
    expect(diag.ignitionType.text).toBe("Wired");
    expect(diag.tripMode.text).toBe("In trip");
    // Ignition ON with ~0 V on the ignition line → red.
    expect(diag.ignitionVoltage).toMatchObject({ text: "11 mV", tone: "bad" });
    expect(diag.externalBattery).toMatchObject({ text: "14,064 mV", tone: "neutral" });
    expect(diag.internalBatteryState).toMatchObject({ text: "OK", tone: "neutral" });
    expect(diag.lockState).toMatchObject({ text: "NO LOCK", tone: "bad" });
    expect(diag.ageOfData.tone).toBe("bad");
    expect(diag.hdop).toMatchObject({ text: "25.5", tone: "bad" });
    expect(diag.gsmQuality).toMatchObject({ text: "60%", tone: "neutral" });
    expect(diag.odometer).toMatchObject({ text: "386,604 km", tone: "good" });
    expect(diag.lastActiveEvent).toMatchObject({ text: "Event IO 240", tone: "good" });
    expect(diag.commsLog.tone).toBe("good");
    expect(diag.commissioningServer).toMatchObject({ text: "Connected", tone: "good" });
    expect(diag.firmwareVersion.text).toBe("5.18.15");
    expect(diag.msisdn.text).toBe("+27820000000");
    expect(diag.engineHours.text).toBe(NA);
  });

  it("reads standalone camera speed as km/h and Traccar speed as knots", () => {
    expect(buildDiagnostics({ imei: "1", position: { speed: 10 }, positionSpeedKph: true, now: NOW }).gpsVelocity.text).toBe("10 km/h");
    expect(buildDiagnostics({ imei: "1", position: { speed: 10 }, now: NOW }).gpsVelocity.text).toBe("19 km/h");
  });

  it("maps a CMS 808 / CMSV6 status row", () => {
    const diag = buildDiagnostics({
      imei: "020262202629",
      cmsv6: { vehiIdno: "UBP-119H", company: "Karongo", gt: "2026-11-04 08:50:00", sp: 455, hx: 90, lc: 1_234_000, ol: 0, s1: 2 },
      now: NOW
    });
    expect(diag.registration.text).toBe("UBP-119H");
    expect(diag.organisation.text).toBe("Karongo");
    expect(diag.gpsVelocity.text).toBe("46 km/h");
    expect(diag.heading.text).toBe("90°");
    expect(diag.odometer.text).toBe("1,234 km");
    expect(diag.ignitionState.text).toBe("ON");
    expect(diag.lockState.text).toBe("NO LOCK");
    expect(diag.commissioningServer).toMatchObject({ text: "Disconnected", tone: "bad" });
  });

  it("maps a GPS IoT live device", () => {
    const diag = buildDiagnostics({
      imei: "866000000000001",
      gpsiot: { name: "Van 7", deviceTime: new Date(NOW - 2 * 3600_000).toISOString(), speed: 30, course: 180, ignition: false, powerVoltage: 8.4, satellites: 3, odometerM: 5000, latitude: 51.5 },
      now: NOW
    });
    expect(diag.assetDescription.text).toBe("Van 7");
    expect(diag.tripMode.text).toBe("Out of trip");
    expect(diag.externalBattery).toMatchObject({ text: "8,400 mV", tone: "bad" });
    expect(diag.satellites.tone).toBe("bad");
    expect(diag.commsLog.tone).toBe("warn");
    expect(diag.commissioningServer.text).toBe("Disconnected");
    expect(diag.lockState.text).toBe("LOCK");
  });
});
