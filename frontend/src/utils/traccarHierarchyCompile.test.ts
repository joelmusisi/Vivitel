import { describe, expect, it } from "vitest";
import { traccarHierarchyFieldsForCompile } from "./traccarBindingSync";

const asset = (patch: Record<string, unknown> = {}) => ({
  imei: "111",
  site: "MarkH",
  hierarchyNamingVersion: "2",
  ...patch
});

describe("traccarHierarchyFieldsForCompile", () => {
  it("puts Organisation in Model, never the device type", () => {
    const fields = traccarHierarchyFieldsForCompile(
      asset({ organisation: "Tristar Energy", dealer: "Vivi", database: "TZ", mobileDevice: "FMB130" }),
      { model: "FMB130" },
      "FMB130"
    );
    expect(fields).toEqual({ model: "Tristar Energy", contact: "Vivi", phone: "TZ" });
  });

  it("clears a device type from Model when the asset has no Organisation", () => {
    expect(traccarHierarchyFieldsForCompile(asset(), { model: "VC-400" }, "VC-400")).toEqual({ model: "" });
    expect(traccarHierarchyFieldsForCompile(asset(), { model: "FMC920" }, "")).toEqual({ model: "" });
  });

  it("leaves an Organisation already in Model alone", () => {
    expect(traccarHierarchyFieldsForCompile(asset(), { model: "Tristar Energy" }, "FMB130")).toEqual({});
  });
});
