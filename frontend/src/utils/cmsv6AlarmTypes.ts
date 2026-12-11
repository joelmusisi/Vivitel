/**
 * VIVI alert → CMSV6 alarm type (armType) mapping for standalone cameras off the ZA server.
 *
 * Codes come from the CMSV6 7.37.2 alarm type list (808gps/open/example/explain.html on
 * fleetscontrol.com). Only "start" codes are used; CMSV6 reports the end of an alarm as
 * start + 50 for the low codes (e.g. 11 overspeed start, 61 end), which VIVI does not alert on.
 *
 * Mirror of backend/src/shared/cmsv6/alarmTypes.ts (cmsv6AlarmTypes.test.ts checks they match).
 * The ZA / Karongo CMS808 alarm labels (cms808.ts mapCms808AlarmTypeToVt) are separate and
 * unchanged.
 */

export type Cmsv6AlarmMapping = {
  key: string;
  /** User-facing name. Says "AI" for ADAS / DMS / BSD alarms. */
  label: string;
  armTypes: number[];
  /** Tested against the normalized VIVI alert description. */
  pattern: RegExp;
};

/** Order matters: the first match wins, so specific rows come before generic ones. */
export const CMSV6_ALARM_MAPPINGS: Cmsv6AlarmMapping[] = [
  // AI: driver monitoring (DMS / DSC)
  { key: "ai_fatigue", label: "AI: Driver fatigue", armTypes: [618, 619, 249], pattern: /fatigue|eye clos/ },
  { key: "ai_no_driver", label: "AI: No driver", armTypes: [708, 709], pattern: /no driver|driver not in seat/ },
  { key: "ai_phone", label: "AI: Phone distraction", armTypes: [620, 621], pattern: /phone/ },
  { key: "ai_smoking", label: "AI: Smoking", armTypes: [622, 623], pattern: /smok/ },
  { key: "ai_yawn", label: "AI: Yawn", armTypes: [190], pattern: /yawn/ },
  { key: "ai_distraction", label: "AI: Distraction", armTypes: [624, 625], pattern: /distract/ },
  { key: "ai_seatbelt", label: "AI: No seatbelt", armTypes: [706, 707, 404], pattern: /seat ?belt/ },
  { key: "ai_no_mask", label: "AI: No mask", armTypes: [816], pattern: /no mask|without mask/ },
  { key: "ai_infrared_blocked", label: "AI: Infrared blocked", armTypes: [924, 925], pattern: /infrared/ },
  { key: "ai_camera_fault", label: "AI: Camera disconnected", armTypes: [209], pattern: /device disconnected|camera (fault|disconnected)/ },
  // AI: ADAS
  { key: "ai_lane_departure", label: "AI: Lane departure", armTypes: [602, 603], pattern: /lane depart/ },
  { key: "ai_forward_collision", label: "AI: Forward collision", armTypes: [600, 601], pattern: /forward collision/ },
  { key: "ai_speed_sign", label: "AI: Speed sign overspeed", armTypes: [610, 611], pattern: /^vivi overspeed$|road sign|speed sign/ },
  { key: "ai_headway", label: "AI: Headway", armTypes: [604, 605], pattern: /headway|distance near|following distance|tailgat/ },
  { key: "ai_pedestrian", label: "AI: Pedestrian collision", armTypes: [606, 607], pattern: /pedestrian/ },
  // AI: blind spot (BSD). CMSV6 has side-specific codes only for right and front.
  { key: "ai_bsd_right", label: "AI: Right blind spot", armTypes: [747, 748, 1414], pattern: /right blind/ },
  { key: "ai_bsd_front", label: "AI: Front blind spot", armTypes: [1234, 1235], pattern: /front blind/ },
  { key: "ai_bsd", label: "AI: Blind spot", armTypes: [1211, 1212], pattern: /blind (spot|zone|area)/ },
  { key: "video_loss", label: "Video loss", armTypes: [4], pattern: /video loss/ },
  // Vehicle / device
  { key: "overspeed", label: "Overspeed", armTypes: [11], pattern: /over ?speed|speed limit|speeding/ },
  { key: "geofence_in", label: "Geofence entered", armTypes: [27], pattern: /geofence (enter|in\b)|enter(ed|ing)? (the )?geofence|into fence/ },
  { key: "geofence_out", label: "Geofence exited", armTypes: [28], pattern: /geofence (exit|out\b)|exit(ed|ing)? (the )?geofence|out of fence|left geofence/ },
  { key: "ignition_on", label: "Ignition on", armTypes: [16], pattern: /ignition on|acc on/ },
  { key: "ignition_off", label: "Ignition off", armTypes: [66], pattern: /ignition off|acc off/ },
  { key: "sos", label: "SOS", armTypes: [2], pattern: /\bsos\b|panic|emergency/ },
  { key: "power_cut", label: "Power cut", armTypes: [161, 206], pattern: /power (cut|off|fail|loss|disconnect)|main power|external power/ },
  { key: "status_online", label: "Online", armTypes: [17], pattern: /(status|device) online/ },
  { key: "status_offline", label: "Offline", armTypes: [67], pattern: /(status|device) offline/ },
  { key: "fuel_drop", label: "Fuel drop", armTypes: [47], pattern: /fuel (drop|theft|reduc)/ },
  { key: "fuel_increase", label: "Fuel increase", armTypes: [46], pattern: /fuel (increase|add)|refuel/ },
  { key: "driver_changed", label: "Driver changed", armTypes: [144, 630, 631], pattern: /driver chang/ },
  { key: "harsh_braking", label: "Harsh braking", armTypes: [407, 247], pattern: /harsh brak|slam brake|sudden brak/ },
  { key: "harsh_acceleration", label: "Harsh acceleration", armTypes: [246], pattern: /harsh accel|rapid accel/ },
  { key: "harsh_cornering", label: "Harsh cornering", armTypes: [408, 409, 722], pattern: /harsh (corner|turn)|sharp turn/ },
  { key: "idle", label: "Idling", armTypes: [723], pattern: /\bidl(e|ing)\b/ },
  // Traccar's catch-all "Alarm" row: the device alarms CMSV6 also raises.
  { key: "alarm", label: "Alarm", armTypes: [2, 161, 206], pattern: /^alarm$/ }
];

/**
 * VIVI library alerts with no CMSV6 alarm type. They stay VIVI-only for standalone cameras
 * (nothing is written to CMSV6 for them).
 */
export const VIVI_ALERTS_WITHOUT_CMSV6 = [
  "Device inactive",
  "Device moving",
  "Device stopped",
  "Media",
  "Maintenance required",
  "VIVI Rolling Stop",
  "VIVI Abnormal Driver",
  "VIVI Driver Not Identified",
  "VIVI Driver Camera Photo",
  "VIVI Frequent Lane Change",
  "VIVI Obstacle Detected",
  "VIVI Traffic Sign Recognition",
  "VIVI Road Camera Photo",
  "VIVI Camera Covered",
  "VIVI Abnormal Driving",
  "VIVI Passenger Overload",
  "VIVI Impact",
  "VIVI Storage Fault",
  "VIVI Storage Almost Full",
  "VIVI Video Equipment Fault",
  "Fuel level (computed)",
  "Custom telemetry / computed-attribute rules (digital inputs, analog levels, parameter conditions)"
] as const;

export function normalizeAlertDescription(value: unknown): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function cmsv6AlarmMappingForAlert(description: unknown): Cmsv6AlarmMapping | null {
  const key = normalizeAlertDescription(description);
  if (!key) return null;
  // "Fuel level (computed)" is a VIVI computation, not a device alarm.
  if (/computed/.test(key)) return null;
  return CMSV6_ALARM_MAPPINGS.find((row) => row.pattern.test(key)) ?? null;
}

export function cmsv6ArmTypesForAlert(description: unknown): number[] {
  return cmsv6AlarmMappingForAlert(description)?.armTypes.slice() ?? [];
}

/** Every mapping that lists this CMSV6 alarm type (the "Alarm" catch-all included). */
export function cmsv6AlarmMappingsForArmType(armType: unknown): Cmsv6AlarmMapping[] {
  const code = Number(armType);
  if (!Number.isFinite(code)) return [];
  return CMSV6_ALARM_MAPPINGS.filter((row) => row.armTypes.includes(code));
}

/** Name of a CMSV6 alarm type in VIVI (most specific mapping), or "CMSV6 alarm <code>". */
export function cmsv6ArmTypeLabel(armType: unknown): string {
  const first = cmsv6AlarmMappingsForArmType(armType)[0];
  return first ? first.label : `CMSV6 alarm ${String(armType ?? "").trim() || "?"}`;
}

/**
 * Names for CMSV6 alarm types VIVI shows but has no alert for. Display only: these codes are
 * not polled and never written into CMSV6 rules.
 */
const CMSV6_DISPLAY_ONLY_NAMES: Record<number, string> = {
  626: "AI: Driver abnormal",
  627: "AI: Driver abnormal",
  628: "AI: Automatic capture",
  629: "AI: Automatic capture",
  710: "AI: Hands off wheel",
  711: "AI: Hands off wheel",
  713: "Illegal driving",
  714: "AI: Right blind spot",
  715: "AI: Driver assistance fault",
  716: "AI: Driver assistance fault",
  717: "AI: Driver monitoring fault",
  718: "AI: Driver monitoring fault",
  719: "AI: Driver identity abnormal",
  720: "Harsh acceleration",
  721: "Harsh braking",
  730: "AI: Solid line lane change",
  731: "AI: Solid line lane change",
  732: "Device fault",
  733: "Device fault",
  734: "AI: Camera blocked",
  735: "AI: Camera blocked",
  736: "Driver changed",
  737: "Driver changed",
  738: "Overtime driving",
  739: "Overtime driving"
};

/** The name people see for a CMSV6 alarm type. Never a bare code, even for one VIVI does not know. */
export function cmsv6AlarmDisplayName(armType: unknown): string {
  return cmsv6AlarmMappingsForArmType(armType)[0]?.label ?? CMSV6_DISPLAY_ONLY_NAMES[Number(armType)] ?? "Camera alarm";
}

/** All start codes VIVI maps, for alarm polls (comma list for armType). */
export function allMappedCmsv6ArmTypes(): number[] {
  return Array.from(new Set(CMSV6_ALARM_MAPPINGS.flatMap((row) => row.armTypes))).sort((a, b) => a - b);
}
