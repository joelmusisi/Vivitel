import { describe, expect, it } from "vitest";
import { hmsToMs, tripRulesFromAdvancedSettings } from "./tripRulesFromBinding";

describe("tripRulesFromAdvancedSettings", () => {
  it("maps arming delay, standing delay and ignition wiring from the device binding", () => {
    const rules = tripRulesFromAdvancedSettings(
      { armingDelay: { hours: 0, minutes: 0, seconds: 30 }, standingDelay: { hours: 0, minutes: 2, seconds: 0 }, ignitionWired: false },
      "Mmulu trucks"
    );
    expect(rules.ignitionOffMs).toBe(30_000);
    expect(rules.stationaryMs).toBe(120_000);
    expect(rules.useIgnition).toBe(false);
    expect(rules.source).toBe("binding");
    expect(rules.bindingName).toBe("Mmulu trucks");
  });

  it("keeps the 30 s defaults when there is no binding or a value is zero", () => {
    expect(tripRulesFromAdvancedSettings(null)).toMatchObject({ ignitionOffMs: 30_000, stationaryMs: 30_000, useIgnition: true, source: "default" });
    expect(tripRulesFromAdvancedSettings({ armingDelay: { hours: 0, minutes: 0, seconds: 0 } }).ignitionOffMs).toBe(30_000);
  });

  it("parses h/m/s values stored as strings", () => {
    expect(hmsToMs({ hours: "1", minutes: "2", seconds: "3" })).toBe(3_723_000);
    expect(hmsToMs(undefined)).toBeNull();
  });
});
