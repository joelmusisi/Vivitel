import { describe, expect, it } from "vitest";
import {
  buildFuelCapacityComputedAttributePayload,
  deviceFuelAttributeDescription,
  excludeForeignFuelAttributeIds,
  findExistingFuelCapacityAttribute,
  selectStaleFuelAttributeIds
} from "./syncFuelCapacityComputedAttribute";

// Shapes as Traccar returns them: no attributes map, no [vivi:…] marker in the description.
const trialTriton = { id: 889, attribute: "fuel", description: "Fuel Trial Triton" };
const shackmanFormula = { id: 900, attribute: "fuelLevel", description: "Fuel capacity (SHACKMAN | dev-shackman)" };
const oldBindingFormula = { id: 888, attribute: "fuelLevel", description: "Fuel capacity (TSF_LV_Teltonica_No-Fuel_Tracking)" };
const libraryFuelLevel = { id: 435, attribute: "fuel", description: "Fuel drop (MMULU COMPANY)" };
const overspeed = { id: 12, attribute: "viviEvt_604", description: "Mulu Speed" };

describe("selectStaleFuelAttributeIds", () => {
  const linked = [trialTriton, shackmanFormula, oldBindingFormula, overspeed, { id: 13, attribute: "fuel_level" }];

  it("unlinks every other fuel formula, including the group's library row, but keeps the binding's own", () => {
    expect(selectStaleFuelAttributeIds([...linked, libraryFuelLevel], 901)).toEqual([889, 900, 888, 13, 435]);
    expect(selectStaleFuelAttributeIds(linked, 900)).toEqual([889, 888, 13]);
  });

  it("without a binding formula, unlinks only other bindings' formulas and keeps hand-made ones", () => {
    expect(selectStaleFuelAttributeIds(linked, null)).toEqual([900, 888]);
  });
});

describe("excludeForeignFuelAttributeIds", () => {
  const catalog = [trialTriton, shackmanFormula, oldBindingFormula, libraryFuelLevel, overspeed];

  it("links only the binding's own fuel formula alongside the group's other resources", () => {
    expect(excludeForeignFuelAttributeIds([12, 435, 900, 901], catalog, 901)).toEqual([12, 901]);
  });

  it("keeps ids it cannot look up (catalog unavailable) rather than dropping notifications", () => {
    expect(excludeForeignFuelAttributeIds([12, 77], [], 901)).toEqual([12, 77]);
  });
});

describe("findExistingFuelCapacityAttribute", () => {
  it("finds the binding's attribute by the binding id in its description, even after a rename", () => {
    const items = [oldBindingFormula, shackmanFormula, { id: 905, attribute: "fuelLevel", description: "Fuel capacity (Old name | dev-mitsubishi)" }];
    expect(findExistingFuelCapacityAttribute(items, "dev-shackman", "SHACKMAN")?.id).toBe(900);
    expect(findExistingFuelCapacityAttribute(items, "dev-mitsubishi", "Mitsubishi")?.id).toBe(905);
  });

  it("never adopts a shared, legacy or other binding's fuelLevel attribute", () => {
    const legacy = { id: 50, attribute: "fuelLevel", description: "Fuel level (L)", attributes: { viviComputeKind: "fuel-level" } };
    const sameName = { id: 51, attribute: "fuelLevel", description: "Fuel capacity (Mitsubishi)" };
    expect(findExistingFuelCapacityAttribute([legacy, sameName, shackmanFormula], "dev-mitsubishi", "Mitsubishi")).toBeNull();
  });
});

describe("buildFuelCapacityComputedAttributePayload", () => {
  it("names the attribute after the binding and its id", () => {
    const payload = buildFuelCapacityComputedAttributePayload(
      {
        id: "dev-mitsubishi",
        name: "Mitsubishi",
        lines: [
          { id: "fuel", line: "Fuel", connected: true, analogInput: "IO6", tankCapacityMax: "200", analogMvMin: "0", analogMvMax: "10000" }
        ]
      } as never,
      "dealer:org:db"
    );
    expect(payload?.description).toBe(deviceFuelAttributeDescription("dev-mitsubishi", "Mitsubishi"));
    expect(payload?.description).toBe("Fuel capacity (Mitsubishi | dev-mitsubishi)");
    expect(payload?.attribute).toBe("fuelLevel");
    expect(payload?.expression).toContain("io6");
  });
});

describe("IO9 fuel formula for Traccar", () => {
  const payload = buildFuelCapacityComputedAttributePayload(
    {
      id: "dev-hilux",
      name: "Hilux",
      lines: [
        {
          id: "fuel",
          line: "Fuel",
          connected: true,
          analogInput: "IO9",
          tankCapacityMax: "75",
          analogMvMin: "0",
          analogMvMax: "7000",
          fuelCalibration: [
            { mv: 0, liters: 75 },
            { mv: 3500, liters: 37.5 },
            { mv: 7000, liters: 0 }
          ]
        }
      ]
    } as never,
    "dealer:org:db"
  );
  // Same semantics in JS for these operators (??, *, ternaries), so evaluate the expression directly.
  const evaluate = (vars: Record<string, number>) => {
    const names = ["io9", "adc1"];
    return new Function(...names, `return ${payload?.expression};`)(...names.map((name) => vars[name]));
  };

  it("reads io9 millivolts, else adc1 volts × 1000", () => {
    expect(payload?.expression).toContain("(io9 ?? adc1 * 1000)");
    expect(evaluate({ io9: 3500 })).toBeCloseTo(37.5, 5);
    expect(evaluate({ adc1: 3.5 })).toBeCloseTo(37.5, 5);
    expect(evaluate({ adc1: 7 })).toBeCloseTo(0, 5);
  });

  it("stays well inside Traccar's 4000-character expression column", () => {
    expect(String(payload?.expression).length).toBeLessThan(4000);
  });
});
