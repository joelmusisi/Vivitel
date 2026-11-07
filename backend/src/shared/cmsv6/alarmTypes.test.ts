import { describe, expect, it } from "vitest";
import {
  CMSV6_ALARM_MAPPINGS,
  VIVI_ALERTS_WITHOUT_CMSV6,
  allMappedCmsv6ArmTypes,
  cmsv6AlarmMappingForAlert,
  cmsv6AlarmMappingsForArmType,
  cmsv6ArmTypeLabel,
  cmsv6ArmTypesForAlert
} from "./alarmTypes";

describe("VIVI alert → CMSV6 armType", () => {
  it.each([
    ["Over speeding", [11]],
    ["Speed limit exceeded", [11]],
    ["Geofence entered", [27]],
    ["Geofence exited", [28]],
    ["Ignition on", [16]],
    ["Ignition off", [66]],
    ["SOS", [2]],
    ["Panic button", [2]],
    ["Power cut", [161, 206]],
    ["External power disconnected", [161, 206]],
    ["Status online", [17]],
    ["Status offline", [67]],
    ["Alarm", [2, 161, 206]],
    ["Fuel drop", [47]],
    ["Fuel increase", [46]],
    ["Driver changed", [144, 630, 631]],
    ["Harsh braking", [407, 247]],
    ["Harsh acceleration", [246]],
    // AI (ADAS / DMS / BSD)
    ["VIVI Driver Fatigue", [618, 619, 249]],
    ["VIVI No Driver", [708, 709]],
    ["VIVI Phone Distraction", [620, 621]],
    ["VIVI Smoking", [622, 623]],
    ["VIVI Distraction", [624, 625]],
    ["VIVI Yawn", [190]],
    ["VIVI Seatbelt", [706, 707, 404]],
    ["VIVI No Mask", [816]],
    ["VIVI Infrared Blocked", [924, 925]],
    ["VIVI Device Disconnected", [209]],
    ["VIVI Lane Departure Warning", [602, 603]],
    ["VIVI Forward Collision Warning", [600, 601]],
    ["VIVI Overspeed", [610, 611]],
    ["VIVI Headway Monitoring Warning", [604, 605]],
    ["VIVI Pedestrian Collision Warning", [606, 607]],
    ["VIVI Right Blind Spot Detection", [747, 748, 1414]],
    ["VIVI Front Blind Area", [1234, 1235]],
    ["VIVI Left Blind Spot Detection", [1211, 1212]],
    ["VIVI Rear Blind Spot", [1211, 1212]],
    ["VIVI Video Loss", [4]]
  ])("%s", (description, codes) => {
    expect(cmsv6ArmTypesForAlert(description)).toEqual(codes);
  });

  it("phone distraction is not caught by the generic distraction row", () => {
    expect(cmsv6AlarmMappingForAlert("VIVI Phone Distraction")?.key).toBe("ai_phone");
  });

  it("leaves alerts without a CMSV6 equivalent unmapped", () => {
    for (const name of VIVI_ALERTS_WITHOUT_CMSV6) expect(cmsv6AlarmMappingForAlert(name)).toBeNull();
    expect(cmsv6AlarmMappingForAlert("")).toBeNull();
  });

  it("labels AI alarms with AI, never Active Safety / Security or Traccar", () => {
    for (const row of CMSV6_ALARM_MAPPINGS) {
      expect(row.label).not.toMatch(/active (safety|security)|traccar/i);
      if (row.key.startsWith("ai_")) expect(row.label.startsWith("AI: ")).toBe(true);
    }
  });

  it("maps codes back to VIVI names, specific first", () => {
    expect(cmsv6ArmTypeLabel(11)).toBe("Overspeed");
    expect(cmsv6ArmTypeLabel(2)).toBe("SOS");
    expect(cmsv6AlarmMappingsForArmType(2).map((row) => row.key)).toEqual(["sos", "alarm"]);
    expect(cmsv6ArmTypeLabel(9999)).toBe("CMSV6 alarm 9999");
    expect(cmsv6AlarmMappingsForArmType(61)).toEqual([]); // overspeed end code
  });

  it("lists every mapped start code once", () => {
    const codes = allMappedCmsv6ArmTypes();
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes).toContain(11);
    expect(codes).toContain(618);
  });
});
