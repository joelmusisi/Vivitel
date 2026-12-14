import { describe, expect, it } from "vitest";
import {
  cameraPlatformOf,
  deviceTypeForConfigurationGroup,
  findConfigurationGroup,
  fittedSerialProblem,
  fittedWithDevice,
  isStandaloneCameraDeviceType
} from "./assetDeviceBinding";

const groups = [
  { id: "g1", name: "Config 3: LV_Various_Vivi4000", site: "Area 1", deviceBinding: "Vivi4000 binding" },
  { id: "g2", name: "Cameras", site: "Area 1", deviceBinding: "cam-binding" },
  { id: "g3", name: "Config 3: LV_Various_Vivi4000", site: "Area 2", deviceBinding: "Teltonika binding" },
  { id: "g4", name: "No binding", site: "Area 1" }
];
const bindings = [
  { id: "b1", name: "Vivi4000 binding", site: "Area 1", deviceType: "Vivi4000" },
  { id: "cam-binding", name: "Camera binding", site: "Area 1", deviceType: "Streamax Standalone" },
  { id: "b3", name: "Teltonika binding", site: "Area 2", deviceType: "Teltonika" }
];

describe("deviceTypeForConfigurationGroup", () => {
  it("follows the group to its device binding's mobile device type", () => {
    expect(deviceTypeForConfigurationGroup(groups, bindings, "g1", "Area 1")).toBe("Vivi4000");
    // Binding referenced by id instead of name.
    expect(deviceTypeForConfigurationGroup(groups, bindings, "Cameras", "Area 1")).toBe("Streamax Standalone");
  });

  it("keeps sites apart when two sites share a group name", () => {
    expect(deviceTypeForConfigurationGroup(groups, bindings, "Config 3: LV_Various_Vivi4000", "Area 2")).toBe("Teltonika");
    expect(findConfigurationGroup(groups, "config 3: lv_various_vivi4000", "area 1")?.id).toBe("g1");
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
    for (const name of ["Vivi4000", "Vivi2000", "Teltonika", "FM 3306/3316", "Digital Matter", "VT 1305 (OBDII Track and Trace)", ""]) {
      expect(isStandaloneCameraDeviceType(name), name).toBe(false);
    }
  });
});

describe("what is fitted beside the tracker", () => {
  const fitted = [
    { id: "b1", name: "Vivi4000 binding", site: "Area 1", lines: [{ id: "video", connected: true, cameraModel: "VIVI Vision A1" }, { id: "bt", connected: true }] },
    { id: "b3", name: "Teltonika binding", site: "Area 2", lines: [{ id: "video", connected: false }, { id: "sp", connected: true }] }
  ];

  it("follows the switches of the group's binding, and not the old SP line", () => {
    expect(fittedWithDevice(groups, fitted, "g1", "Area 1")).toEqual({ videoTelematics: true, cameraModel: "VIVI Vision A1", bluetooth: true });
    expect(fittedWithDevice(groups, fitted, "g3", "Area 2")).toEqual({ videoTelematics: false, cameraModel: "", bluetooth: false });
    expect(fittedWithDevice(groups, fitted, "g4", "Area 1")).toEqual({ videoTelematics: false, cameraModel: "", bluetooth: false });
  });

  it("asks for a camera serial number of at least 10 digits, then for the Bluetooth one", () => {
    const both = { videoTelematics: true, cameraModel: "Streamax AD Plus", bluetooth: true };
    expect(fittedSerialProblem(both, { camera: "", bluetooth: "" })?.field).toBe("cameraSerial");
    expect(fittedSerialProblem(both, { camera: "123456789", bluetooth: "" })?.error).toMatch(/at least 10/);
    expect(fittedSerialProblem(both, { camera: "00F10118FE", bluetooth: "" })?.field).toBe("bluetoothSerial");
    expect(fittedSerialProblem(both, { camera: "1234567890", bluetooth: "BT1" })).toBeNull();
    expect(fittedSerialProblem({ ...both, videoTelematics: false, bluetooth: false }, { camera: "", bluetooth: "" })).toBeNull();
  });

  it("goes by the camera model: 808 cameras have digits only, and without a model nothing can be saved", () => {
    const fitted = (cameraModel: string) => ({ videoTelematics: true, cameraModel, bluetooth: false });
    expect(fittedSerialProblem(fitted("VIVI Vision A1"), { camera: "00F10118FE", bluetooth: "" })?.error).toMatch(/digits only/);
    expect(fittedSerialProblem(fitted("VIVI Vision A1"), { camera: "1234567890", bluetooth: "" })).toBeNull();
    expect(fittedSerialProblem(fitted(""), { camera: "1234567890", bluetooth: "" })?.error).toMatch(/camera model/);
    expect(["Streamax", "VIVI Vision A1+", "FMB130", ""].map(cameraPlatformOf)).toEqual(["streamax", "808", null, null]);
  });
});
