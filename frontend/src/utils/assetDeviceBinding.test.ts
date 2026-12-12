import { describe, expect, it } from "vitest";
import {
  deviceTypeForConfigurationGroup,
  findConfigurationGroup,
  fittedSerialProblem,
  fittedWithDevice,
  isStandaloneCameraDeviceType
} from "./assetDeviceBinding";

const groups = [
  { id: "g1", name: "Config 3: LV_Various_MiX4000", site: "Area 1", deviceBinding: "MiX4000 binding" },
  { id: "g2", name: "Cameras", site: "Area 1", deviceBinding: "cam-binding" },
  { id: "g3", name: "Config 3: LV_Various_MiX4000", site: "Area 2", deviceBinding: "Teltonika binding" },
  { id: "g4", name: "No binding", site: "Area 1" }
];
const bindings = [
  { id: "b1", name: "MiX4000 binding", site: "Area 1", deviceType: "MiX4000" },
  { id: "cam-binding", name: "Camera binding", site: "Area 1", deviceType: "Streamax Standalone" },
  { id: "b3", name: "Teltonika binding", site: "Area 2", deviceType: "Teltonika" }
];

describe("deviceTypeForConfigurationGroup", () => {
  it("follows the group to its device binding's mobile device type", () => {
    expect(deviceTypeForConfigurationGroup(groups, bindings, "g1", "Area 1")).toBe("MiX4000");
    // Binding referenced by id instead of name.
    expect(deviceTypeForConfigurationGroup(groups, bindings, "Cameras", "Area 1")).toBe("Streamax Standalone");
  });

  it("keeps sites apart when two sites share a group name", () => {
    expect(deviceTypeForConfigurationGroup(groups, bindings, "Config 3: LV_Various_MiX4000", "Area 2")).toBe("Teltonika");
    expect(findConfigurationGroup(groups, "config 3: lv_various_mix4000", "area 1")?.id).toBe("g1");
  });

  it("is empty when the group or its binding is missing", () => {
    expect(deviceTypeForConfigurationGroup(groups, bindings, "g4", "Area 1")).toBe("");
    expect(deviceTypeForConfigurationGroup(groups, bindings, "unknown", "Area 1")).toBe("");
    expect(deviceTypeForConfigurationGroup(groups, bindings, "", "Area 1")).toBe("");
  });
});

describe("isStandaloneCameraDeviceType", () => {
  it("recognises camera device types", () => {
    for (const name of ["MR700", "CMS 808", "AI-MDVR", "ViviCam VC-400", "Dash camera"]) {
      expect(isStandaloneCameraDeviceType(name), name).toBe(true);
    }
  });

  it("keeps Streamax cameras off 808", () => {
    for (const name of ["Streamax", "Streamax AD Plus", "Streamax camera"]) expect(isStandaloneCameraDeviceType(name), name).toBe(false);
  });

  it("treats trackers as trackers", () => {
    for (const name of ["MiX4000", "MiX2000", "Teltonika", "FM 3306/3316", "Digital Matter", "VT 1305 (OBDII Track and Trace)", ""]) {
      expect(isStandaloneCameraDeviceType(name), name).toBe(false);
    }
  });
});

describe("what is fitted beside the tracker", () => {
  const fitted = [
    { id: "b1", name: "MiX4000 binding", site: "Area 1", lines: [{ id: "video", connected: true }, { id: "bt", connected: true }] },
    { id: "b3", name: "Teltonika binding", site: "Area 2", lines: [{ id: "video", connected: false }, { id: "sp", connected: true }] }
  ];

  it("follows the switches of the group's binding, and not the old SP line", () => {
    expect(fittedWithDevice(groups, fitted, "g1", "Area 1")).toEqual({ videoTelematics: true, bluetooth: true });
    expect(fittedWithDevice(groups, fitted, "g3", "Area 2")).toEqual({ videoTelematics: false, bluetooth: false });
    expect(fittedWithDevice(groups, fitted, "g4", "Area 1")).toEqual({ videoTelematics: false, bluetooth: false });
  });

  it("asks for a Streamax serial number of at least 10 digits, then for the Bluetooth one", () => {
    const both = { videoTelematics: true, bluetooth: true };
    expect(fittedSerialProblem(both, { streamax: "", bluetooth: "" })?.field).toBe("cameraSerial");
    expect(fittedSerialProblem(both, { streamax: "123456789", bluetooth: "" })?.error).toMatch(/at least 10/);
    expect(fittedSerialProblem(both, { streamax: "00F10118FE", bluetooth: "" })?.field).toBe("bluetoothSerial");
    expect(fittedSerialProblem(both, { streamax: "1234567890", bluetooth: "BT1" })).toBeNull();
    expect(fittedSerialProblem({ videoTelematics: false, bluetooth: false }, { streamax: "", bluetooth: "" })).toBeNull();
  });
});
