/**
 * Device Health Status → installer-style "Diagnostics" columns (the fields a MiX-style installer
 * app shows on its Diagnostics screen), filled from whatever each device source supplies:
 *
 *  - VIVI asset record (description, registration, asset id, organisation, site, MSISDN, IMSI, APN)
 *  - Traccar device + latest position (every Traccar region; Teltonika / GT06 / Concox / JT808 /
 *    Queclink / Meitrack … arrive here as standard Traccar attributes and raw `io<N>` keys)
 *  - CMS 808 / CMSV6 `getDeviceStatus` rows (ZA Karongo; short keys gt, sp, hx, lc, ol, s1 …)
 *  - GPS IoT live devices (UK hybrid; Common JSON forward + live API)
 *
 * Location coordinates (latitude / longitude) are deliberately not part of this set.
 * Pure helpers only — no network calls. A field the source does not provide reads "N/A".
 */

export type DiagTone = "good" | "neutral" | "warn" | "bad" | "na";

export type DiagGroup = "general" | "unit" | "hardware" | "gps" | "gsm";

export type DiagKey =
  | "assetDescription"
  | "registration"
  | "assetId"
  | "imei"
  | "organisation"
  | "site"
  | "rawUnitTime"
  | "tripMode"
  | "driverId"
  | "lastActiveEvent"
  | "lastTripTime"
  | "odometer"
  | "engineHours"
  | "ignitionState"
  | "ignitionType"
  | "ignitionVoltage"
  | "commsLog"
  | "configurationStatus"
  | "firmwareVersion"
  | "hardwareVersion"
  | "beaconId"
  | "externalBattery"
  | "internalBattery"
  | "internalBatteryState"
  | "gpsVelocity"
  | "satellites"
  | "ageOfData"
  | "altitude"
  | "heading"
  | "hdop"
  | "lockState"
  | "gsmQuality"
  | "apn"
  | "msisdn"
  | "imsi"
  | "gsmImei"
  | "commissioningServer";

export type DiagField = { key: DiagKey; label: string; group: DiagGroup; help?: string };

export const DIAG_GROUP_LABEL: Record<DiagGroup, string> = {
  general: "General",
  unit: "Unit status",
  hardware: "Hardware",
  gps: "GPS",
  gsm: "GSM"
};

export const DIAG_GROUPS = Object.keys(DIAG_GROUP_LABEL) as DiagGroup[];

export const DIAG_FIELDS: DiagField[] = [
  { key: "assetDescription", label: "Asset description", group: "general" },
  { key: "registration", label: "Registration number", group: "general" },
  { key: "assetId", label: "Asset ID", group: "general" },
  { key: "imei", label: "IMEI", group: "general" },
  { key: "organisation", label: "Organisation", group: "general" },
  { key: "site", label: "Site", group: "general" },
  { key: "rawUnitTime", label: "Raw unit date/time", group: "unit", help: "Device clock of the newest record, in UTC" },
  { key: "tripMode", label: "Trip mode", group: "unit", help: "In trip while the trip flag, ignition or motion is on" },
  { key: "driverId", label: "Driver ID", group: "unit", help: "Driver tag / iButton; 0 = no driver tagged" },
  { key: "lastActiveEvent", label: "Last active event", group: "unit" },
  { key: "lastTripTime", label: "Last trip date/time", group: "unit", help: "Green within 7 days" },
  { key: "odometer", label: "Odometer", group: "unit" },
  { key: "engineHours", label: "Engine hours", group: "unit" },
  { key: "ignitionState", label: "Ignition state", group: "unit" },
  { key: "ignitionType", label: "Ignition", group: "unit", help: "Wired = ignition / ACC input; Virtual = derived from movement" },
  { key: "ignitionVoltage", label: "Ignition line voltage", group: "unit", help: "Red when the ignition reads ON with < 1 V on the line" },
  { key: "commsLog", label: "Comms log", group: "unit", help: "Last time the server heard the unit: green ≤ 1 h, amber ≤ 24 h, red older" },
  { key: "configurationStatus", label: "Configuration status", group: "unit" },
  { key: "firmwareVersion", label: "Firmware version", group: "hardware" },
  { key: "hardwareVersion", label: "Hardware version", group: "hardware" },
  { key: "beaconId", label: "Onboard beacon ID", group: "hardware" },
  { key: "externalBattery", label: "External battery voltage", group: "hardware", help: "Red < 9 V or > 32 V, amber < 11.8 V" },
  { key: "internalBattery", label: "Internal battery voltage", group: "hardware", help: "Red < 3.0 V, amber < 3.3 V" },
  { key: "internalBatteryState", label: "Internal battery state", group: "hardware" },
  { key: "gpsVelocity", label: "GPS velocity", group: "gps" },
  { key: "satellites", label: "Number of satellites", group: "gps", help: "Red < 4, amber < 6" },
  { key: "ageOfData", label: "Age of data", group: "gps", help: "Time since the newest GPS fix (days.hh:mm:ss): green ≤ 1 h, amber ≤ 24 h, red older" },
  { key: "altitude", label: "Altitude", group: "gps" },
  { key: "heading", label: "Heading", group: "gps" },
  { key: "hdop", label: "HDOP", group: "gps", help: "Amber > 5, red > 20" },
  { key: "lockState", label: "Lock state", group: "gps" },
  { key: "gsmQuality", label: "GSM quality status", group: "gsm", help: "Red < 20 %, amber < 40 %" },
  { key: "apn", label: "APN", group: "gsm" },
  { key: "msisdn", label: "MSISDN", group: "gsm" },
  { key: "imsi", label: "IMSI", group: "gsm" },
  { key: "gsmImei", label: "IMEI (modem)", group: "gsm" },
  { key: "commissioningServer", label: "Commissioning server", group: "gsm", help: "Connected while the tracking server has a live session with the unit" }
];

/**
 * Colour thresholds (one place, so support can reason about a red cell):
 *  - Comms log: ≤ 1 h green, ≤ 24 h amber, older red.
 *  - Age of data (GPS fix age): ≤ 1 h green, ≤ 24 h amber, older red.
 *  - Last trip: ≤ 7 days green, older amber.
 *  - Ignition line voltage: red when ignition ON and < 1000 mV (wire not seen); amber when ignition
 *    OFF but > 6000 mV (line still live); else neutral.
 *  - External battery: < 9000 mV red (unit on backup / supply cut), < 11800 mV amber (flat 12 V
 *    battery), > 32000 mV red (over-voltage); else neutral.
 *  - Internal battery: < 3000 mV red, < 3300 mV amber; level % < 20 red, < 40 amber.
 *  - Satellites: < 4 red (no 3-D fix possible), < 6 amber.
 *  - HDOP: > 5 amber, > 20 red.
 *  - GSM quality: < 20 % red, < 40 % amber.
 *  - Lock state NO LOCK, commissioning server Disconnected, configuration Rejected/Failed: red.
 */
export const DIAG_THRESHOLDS = {
  commsGoodMs: 60 * 60_000,
  commsWarnMs: 24 * 60 * 60_000,
  fixGoodMs: 60 * 60_000,
  fixWarnMs: 24 * 60 * 60_000,
  tripGoodMs: 7 * 24 * 60 * 60_000,
  ignitionOnMinMv: 1000,
  ignitionOffMaxMv: 6000,
  externalBadMv: 9000,
  externalWarnMv: 11800,
  externalOverMv: 32000,
  internalBadMv: 3000,
  internalWarnMv: 3300,
  internalBadPct: 20,
  internalWarnPct: 40,
  satellitesBad: 4,
  satellitesWarn: 6,
  hdopWarn: 5,
  hdopBad: 20,
  gsmBadPct: 20,
  gsmWarnPct: 40
} as const;

export type DiagSource = "asset" | "traccar" | "cmsv6" | "gpsiot";

export type DiagCell = { text: string; tone: DiagTone; sort: string | number | null; source?: DiagSource };

export type DiagnosticsInput = {
  imei: string;
  site?: string;
  asset?: Record<string, unknown> | null;
  /** Traccar device record (status, lastUpdate, phone, model, attributes). */
  device?: Record<string, unknown> | null;
  /** Traccar latest position (top-level fields + attributes incl. raw io<N>). */
  position?: Record<string, unknown> | null;
  /** CMSV6 / CMS 808 getDeviceStatus row merged with its vehicle (vehiIdno, company). */
  cmsv6?: Record<string, unknown> | null;
  /** GPS IoT live device. */
  gpsiot?: Record<string, unknown> | null;
  /** `position.speed` is already km/h (standalone CMSV6 camera rows), not Traccar knots. */
  positionSpeedKph?: boolean;
  now?: number;
};

export type Diagnostics = Record<DiagKey, DiagCell>;

export const NA = "N/A";

// ---------------------------------------------------------------- readers

type Rec = Record<string, unknown> | null | undefined;

const blank = (value: unknown) =>
  value === null || value === undefined || (typeof value === "string" && (!value.trim() || value.trim() === "--"));

const textOf = (value: unknown): string | null => (blank(value) || typeof value === "object" ? null : String(value).trim());

const numOf = (value: unknown): number | null => {
  if (blank(value) || typeof value === "boolean" || typeof value === "object") return null;
  const n = typeof value === "number" ? value : Number(String(value).trim());
  return Number.isFinite(n) ? n : null;
};

const boolOf = (value: unknown): boolean | null => {
  if (typeof value === "boolean") return value;
  if (blank(value) || typeof value === "object") return null;
  const token = String(value).trim().toLowerCase();
  if (["1", "true", "on", "yes"].includes(token)) return true;
  if (["0", "false", "off", "no"].includes(token)) return false;
  return null;
};

const parseTime = (value: unknown): number | null => {
  if (blank(value) || typeof value === "boolean" || typeof value === "object") return null;
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? (value < 1e12 ? value * 1000 : value) : null;
  const raw = String(value).trim();
  // CMSV6 sends "yyyy-MM-dd HH:mm:ss"; make it ISO-like so every engine parses it.
  const ms = Date.parse(/^\d{4}-\d{2}-\d{2} \d/.test(raw) ? raw.replace(" ", "T") : raw);
  return Number.isFinite(ms) ? ms : null;
};

const recOf = (value: unknown): Rec => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

type Picked<T> = { value: T; source: DiagSource } | null;

/** First non-blank among (source, record, keys) candidates. */
function pick<T>(read: (value: unknown) => T | null, ...candidates: Array<[DiagSource, Rec, string[]]>): Picked<T> {
  for (const [source, record, keys] of candidates) {
    if (!record) continue;
    for (const key of keys) {
      const value = read(record[key]);
      if (value !== null) return { value, source };
    }
  }
  return null;
}

// ---------------------------------------------------------------- formatting

const pad2 = (value: number) => String(value).padStart(2, "0");

/** "94.17:23:38" (days.hh:mm:ss) like the installer app; "17:23:38" under a day. */
export function formatAge(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return NA;
  const total = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(total / 86400);
  const clock = `${pad2(Math.floor((total % 86400) / 3600))}:${pad2(Math.floor((total % 3600) / 60))}:${pad2(total % 60)}`;
  return days ? `${days}.${clock}` : clock;
}

export const formatUtc = (ms: number) => {
  const date = new Date(ms);
  return `${pad2(date.getUTCDate())}/${pad2(date.getUTCMonth() + 1)}/${date.getUTCFullYear()} ${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}:${pad2(date.getUTCSeconds())} (UTC)`;
};

const formatLocal = (ms: number, timeZone: string) => {
  try {
    return new Date(ms).toLocaleString("en-GB", { timeZone, dateStyle: "short", timeStyle: "medium" });
  } catch {
    return formatUtc(ms);
  }
};

/** Volts or millivolts → millivolts (values under 100 are taken as volts). */
export const toMillivolts = (value: number | null): number | null =>
  value === null ? null : Math.round(Math.abs(value) < 100 ? value * 1000 : value);

/**
 * GSM signal → percent. Teltonika IO21 / GT06 levels 0–5 (×20), CSQ 6–31, already-percent 32–100,
 * or dBm (−113 … −51).
 */
export function gsmPercent(raw: number | null): number | null {
  if (raw === null) return null;
  if (raw < 0) return Math.round(Math.min(100, Math.max(0, ((raw + 113) / 62) * 100)));
  if (raw <= 5) return Math.round(raw * 20);
  if (raw <= 31) return Math.round((raw / 31) * 100);
  if (raw <= 100) return Math.round(raw);
  return null;
}

const ageTone = (ageMs: number | null, goodMs: number, warnMs: number): DiagTone =>
  ageMs === null ? "na" : ageMs <= goodMs ? "good" : ageMs <= warnMs ? "warn" : "bad";

const NA_CELL: DiagCell = { text: NA, tone: "na", sort: null };

const cell = (text: string | null, tone: DiagTone = "neutral", sort: string | number | null = text, source?: DiagSource): DiagCell =>
  text === null ? NA_CELL : { text, tone, sort, ...(source ? { source } : {}) };

/** Text cell straight from a pick. */
const textCell = (picked: Picked<string>, tone: DiagTone = "neutral"): DiagCell =>
  picked ? cell(picked.value, tone, picked.value, picked.source) : NA_CELL;

// ---------------------------------------------------------------- CMSV6 status bits

/**
 * CMSV6 `s1` status word (StandardApiAction_getDeviceStatus): bit 0 = GPS positioned, bit 1 = ACC on.
 * Other keys: `ol` 1 = online; `lc` mileage in metres; `sp` speed in 0.1 km/h; `hx` heading.
 */
export function cmsv6StatusBits(row: Rec): { gpsValid: boolean | null; acc: boolean | null } {
  const s1 = numOf(row?.s1);
  if (s1 === null) return { gpsValid: null, acc: null };
  return { gpsValid: (s1 & 1) === 1, acc: (s1 & 2) === 2 };
}

// ---------------------------------------------------------------- builder

export function buildDiagnostics(input: DiagnosticsInput, timeZone = "Africa/Nairobi"): Diagnostics {
  const now = input.now ?? Date.now();
  const asset = recOf(input.asset);
  const device = recOf(input.device);
  const devAttrs = recOf(device?.attributes);
  const position = recOf(input.position);
  const attrs = recOf(position?.attributes);
  const cms = recOf(input.cmsv6);
  const iot = recOf(input.gpsiot);
  const iotAttrs = recOf(iot?.attributes);
  const cmsBits = cmsv6StatusBits(cms);

  const out = {} as Diagnostics;

  // ---- General
  out.assetDescription = textCell(
    pick(textOf,
      ["asset", asset, ["assetDescription", "description", "name", "assetName", "vehicleName"]],
      ["traccar", device, ["name"]],
      ["gpsiot", iot, ["name"]],
      ["cmsv6", cms, ["vehiIdno", "vid", "nm"]])
  );
  out.registration = textCell(pick(textOf, ["asset", asset, ["registration", "regNumber", "reg", "plate"]], ["cmsv6", cms, ["vehiIdno", "vid"]]));
  const assetId = pick(textOf, ["asset", asset, ["assetId", "asset_id"]]);
  out.assetId = assetId ? cell(assetId.value, "neutral", numOf(assetId.value) ?? assetId.value, "asset") : NA_CELL;
  out.imei = cell(textOf(input.imei));
  out.organisation = textCell(
    pick(textOf,
      ["asset", asset, ["organisation", "organization", "clientName", "client", "customer", "company", "tenantName", "owner"]],
      ["cmsv6", cms, ["company", "pnm"]],
      ["traccar", devAttrs, ["organisation", "organization", "company"]])
  );
  const site = textOf(input.site) ?? textOf(asset?.site);
  // The installer app shows an assigned site in green.
  out.site = cell(site && site !== "No site" ? site : null, "good");

  // ---- Unit status
  const unitTime = pick(parseTime, ["traccar", position, ["deviceTime", "fixTime"]], ["cmsv6", cms, ["gt", "tm", "gpsTime"]], ["gpsiot", iot, ["deviceTime"]]);
  out.rawUnitTime = unitTime ? cell(formatUtc(unitTime.value), "neutral", unitTime.value, unitTime.source) : NA_CELL;

  const ignition: Picked<boolean> =
    pick(boolOf, ["traccar", attrs, ["ignition", "io239", "acc"]], ["gpsiot", iot, ["ignition"]], ["gpsiot", iotAttrs, ["ignition"]]) ??
    (cmsBits.acc === null ? null : { value: cmsBits.acc, source: "cmsv6" });
  const motion = pick(boolOf, ["traccar", attrs, ["motion", "io240"]]);
  const tripFlag = pick(boolOf, ["traccar", attrs, ["trip", "inTrip"]]);
  const tripBasis = tripFlag ?? ignition ?? motion;
  out.tripMode = tripBasis
    ? cell(tripBasis.value ? "In trip" : "Out of trip", tripBasis.value ? "good" : "neutral", tripBasis.value ? 1 : 0, tripBasis.source)
    : NA_CELL;

  const driver = pick(textOf,
    ["traccar", attrs, ["driverUniqueId", "io78", "rfid", "card", "driverId"]],
    ["cmsv6", cms, ["jn", "driverId", "dn"]],
    ["gpsiot", iotAttrs, ["driverId", "driverUniqueId", "driverName"]],
    ["asset", asset, ["driverId"]]);
  out.driverId = textCell(driver, driver && driver.value !== "0" ? "good" : "neutral");

  const event = pick(textOf,
    ["traccar", attrs, ["alarm", "event", "eventName"]],
    ["gpsiot", iot, ["eventName"]],
    ["gpsiot", iotAttrs, ["eventName"]],
    ["cmsv6", cms, ["alarmType", "armType"]]);
  out.lastActiveEvent = event ? textCell({ ...event, value: /^\d+$/.test(event.value) ? `Event IO ${event.value}` : event.value }, "good") : NA_CELL;

  const lastTrip = pick(parseTime, ["asset", asset, ["lastTrip", "last_trip", "lastTripAt"]], ["traccar", devAttrs, ["lastTrip"]]) ??
    (tripBasis?.value && unitTime ? unitTime : null);
  out.lastTripTime = lastTrip
    ? cell(formatLocal(lastTrip.value, timeZone), now - lastTrip.value <= DIAG_THRESHOLDS.tripGoodMs ? "good" : "warn", lastTrip.value, lastTrip.source)
    : NA_CELL;

  // Odometer in metres: Traccar odometer / totalDistance, Teltonika IO87 (CAN) / IO16 (GNSS total), CMSV6 lc, GPS IoT odometerM.
  const odometer = pick(numOf,
    ["traccar", attrs, ["odometer", "obdOdometer", "io87", "io16", "totalDistance"]],
    ["cmsv6", cms, ["lc", "mileage"]],
    ["gpsiot", iot, ["odometerM"]]);
  out.odometer = odometer && odometer.value > 0
    ? cell(`${Math.round(odometer.value / 1000).toLocaleString("en-US")} km`, "good", odometer.value, odometer.source)
    : NA_CELL;

  // Engine hours: Traccar `hours` (ms), Teltonika IO449 ignition-on counter (s), GPS IoT workingHours (h).
  const hoursMs = pick(numOf, ["traccar", attrs, ["hours"]]);
  const ioSeconds = pick(numOf, ["traccar", attrs, ["io449"]]);
  const workHours = pick(numOf, ["gpsiot", iot, ["workingHours"]]);
  const engineHours = hoursMs ? hoursMs.value / 3_600_000 : ioSeconds ? ioSeconds.value / 3600 : workHours ? workHours.value : null;
  out.engineHours = engineHours !== null && engineHours > 0
    ? cell(`${engineHours.toFixed(1)} h`, "neutral", engineHours, (hoursMs ?? ioSeconds ?? workHours)?.source)
    : NA_CELL;

  out.ignitionState = ignition ? cell(ignition.value ? "ON" : "OFF", ignition.value ? "good" : "neutral", ignition.value ? 1 : 0, ignition.source) : NA_CELL;

  const ignitionSource = pick(textOf, ["traccar", attrs, ["ignitionSource"]], ["traccar", devAttrs, ["ignitionSource"]]);
  const wired = Boolean(pick(boolOf, ["traccar", attrs, ["ignition", "io239", "acc", "io1"]])) || cmsBits.acc !== null;
  const ignitionType = ignitionSource?.value ?? (wired ? "Wired" : motion ? "Virtual (motion)" : ignition ? "Reported" : null);
  out.ignitionType = cell(ignitionType, "neutral", ignitionType, (ignitionSource ?? ignition ?? motion)?.source);

  const ignitionVolts = pick(numOf, ["traccar", attrs, ["ignitionVoltage", "accVoltage", "ignitionLineVoltage"]]);
  // The ignition line legitimately reads a few mV when dead (e.g. 11 mV), so only fractional values are volts here.
  const ignRaw = ignitionVolts?.value ?? null;
  const ignMv = ignRaw === null ? null : Number.isInteger(ignRaw) ? ignRaw : Math.round(ignRaw * 1000);
  out.ignitionVoltage = ignMv === null
    ? NA_CELL
    : cell(
        `${ignMv.toLocaleString("en-US")} mV`,
        ignition?.value === true && ignMv < DIAG_THRESHOLDS.ignitionOnMinMv
          ? "bad"
          : ignition?.value === false && ignMv > DIAG_THRESHOLDS.ignitionOffMaxMv
            ? "warn"
            : "neutral",
        ignMv,
        ignitionVolts?.source
      );

  const comms = pick(parseTime,
    ["traccar", device, ["lastUpdate"]],
    ["traccar", position, ["serverTime"]],
    ["gpsiot", iot, ["deviceTime"]],
    ["cmsv6", cms, ["gt", "tm"]]);
  out.commsLog = comms
    ? cell(formatLocal(comms.value, timeZone), ageTone(now - comms.value, DIAG_THRESHOLDS.commsGoodMs, DIAG_THRESHOLDS.commsWarnMs), comms.value, comms.source)
    : NA_CELL;

  const config = pick(textOf,
    ["traccar", attrs, ["configurationStatus", "configStatus"]],
    ["traccar", devAttrs, ["configurationStatus", "configStatus"]],
    ["gpsiot", iotAttrs, ["configurationStatus", "configStatus"]]);
  out.configurationStatus = textCell(
    config,
    config && /reject|fail|error|invalid/i.test(config.value) ? "bad" : config && /accept|ok|success|applied|done/i.test(config.value) ? "good" : "warn"
  );

  // ---- Hardware
  out.firmwareVersion = textCell(
    pick(textOf,
      ["traccar", attrs, ["versionFw", "firmware", "firmwareVersion"]],
      ["traccar", devAttrs, ["versionFw", "firmware", "firmwareVersion"]],
      ["gpsiot", iotAttrs, ["firmwareVersion", "firmware"]],
      ["gpsiot", iot, ["firmwareVersion"]],
      ["asset", asset, ["firmwareVersion", "firmware"]])
  );
  out.hardwareVersion = textCell(
    pick(textOf,
      ["traccar", attrs, ["versionHw", "hardware", "hardwareVersion"]],
      ["traccar", devAttrs, ["versionHw", "hardware", "hardwareVersion"]],
      ["traccar", device, ["model"]],
      ["gpsiot", iotAttrs, ["hardwareVersion", "model"]],
      ["asset", asset, ["deviceModel", "trackerModel", "hardwareVersion"]])
  );
  out.beaconId = textCell(
    pick(textOf,
      ["traccar", attrs, ["beaconId", "beacon1Id", "beacon1Uuid", "tag1Id", "bleBeaconId"]],
      ["traccar", devAttrs, ["beaconId"]],
      ["gpsiot", iotAttrs, ["beaconId"]])
  );

  // External: Traccar power (V) / Teltonika IO66 (mV) / GPS IoT powerVoltage (V).
  const external = pick(numOf, ["traccar", attrs, ["power", "externalPower", "io66"]], ["gpsiot", iot, ["powerVoltage"]], ["cmsv6", cms, ["voltage", "vol"]]);
  const extMv = toMillivolts(external?.value ?? null);
  out.externalBattery = extMv === null || extMv <= 0
    ? NA_CELL
    : cell(
        `${extMv.toLocaleString("en-US")} mV`,
        extMv < DIAG_THRESHOLDS.externalBadMv || extMv > DIAG_THRESHOLDS.externalOverMv ? "bad" : extMv < DIAG_THRESHOLDS.externalWarnMv ? "warn" : "neutral",
        extMv,
        external?.source
      );

  // Internal: Traccar battery (V) / Teltonika IO67 (mV); level % from batteryLevel / Teltonika IO113 / GPS IoT batteryLevel.
  const internal = pick(numOf, ["traccar", attrs, ["battery", "io67", "batteryVoltage"]]);
  const intMv = toMillivolts(internal?.value ?? null);
  const level = pick(numOf, ["traccar", attrs, ["batteryLevel", "io113"]], ["gpsiot", iot, ["batteryLevel"]]);
  out.internalBattery = intMv === null || intMv <= 0
    ? NA_CELL
    : cell(
        `${intMv.toLocaleString("en-US")} mV`,
        intMv < DIAG_THRESHOLDS.internalBadMv ? "bad" : intMv < DIAG_THRESHOLDS.internalWarnMv ? "warn" : "neutral",
        intMv,
        internal?.source
      );
  let batteryState: { text: string; tone: DiagTone } | null = null;
  if (intMv !== null && intMv > 0) {
    batteryState =
      intMv < DIAG_THRESHOLDS.internalBadMv
        ? { text: "LOW", tone: "bad" }
        : intMv < DIAG_THRESHOLDS.internalWarnMv
          ? { text: "WEAK", tone: "warn" }
          : { text: "OK", tone: "neutral" };
  } else if (level) {
    const pct = Math.round(level.value);
    batteryState =
      pct < DIAG_THRESHOLDS.internalBadPct
        ? { text: `LOW (${pct}%)`, tone: "bad" }
        : pct < DIAG_THRESHOLDS.internalWarnPct
          ? { text: `WEAK (${pct}%)`, tone: "warn" }
          : { text: `OK (${pct}%)`, tone: "neutral" };
  }
  if (batteryState && pick(boolOf, ["traccar", attrs, ["charge", "charging"]])?.value) {
    batteryState = { ...batteryState, text: `${batteryState.text} · charging` };
  }
  out.internalBatteryState = batteryState ? cell(batteryState.text, batteryState.tone, batteryState.text, (internal ?? level)?.source) : NA_CELL;

  // ---- GPS
  // Traccar speed is knots; CMSV6 sp is 0.1 km/h; GPS IoT speed is km/h.
  const knots = numOf(position?.speed);
  const cmsSpeed = numOf(cms?.sp);
  const iotSpeed = numOf(iot?.speed);
  const speedKph: Picked<number> =
    knots !== null
      ? { value: input.positionSpeedKph ? knots : knots * 1.852, source: "traccar" }
      : cmsSpeed !== null
        ? { value: cmsSpeed / 10, source: "cmsv6" }
        : iotSpeed !== null
          ? { value: iotSpeed, source: "gpsiot" }
          : null;
  out.gpsVelocity = speedKph ? cell(`${Math.round(speedKph.value)} km/h`, "neutral", speedKph.value, speedKph.source) : NA_CELL;

  const sats = pick(numOf, ["traccar", attrs, ["sat", "satellites", "satVisible"]], ["gpsiot", iot, ["satellites"]], ["cmsv6", cms, ["sn", "satellites", "gpsNum"]]);
  out.satellites = sats
    ? cell(String(sats.value), sats.value < DIAG_THRESHOLDS.satellitesBad ? "bad" : sats.value < DIAG_THRESHOLDS.satellitesWarn ? "warn" : "neutral", sats.value, sats.source)
    : NA_CELL;

  const fix = pick(parseTime, ["traccar", position, ["fixTime"]], ["cmsv6", cms, ["gt", "tm"]], ["gpsiot", iot, ["deviceTime"]]);
  const fixAge = fix ? Math.max(0, now - fix.value) : null;
  out.ageOfData = fix ? cell(formatAge(fixAge), ageTone(fixAge, DIAG_THRESHOLDS.fixGoodMs, DIAG_THRESHOLDS.fixWarnMs), fixAge, fix.source) : NA_CELL;

  const altitude = pick(numOf, ["traccar", position, ["altitude"]], ["gpsiot", iot, ["altitude"]], ["cmsv6", cms, ["alt", "altitude"]]);
  out.altitude = altitude ? cell(`${Math.round(altitude.value)} m`, "neutral", altitude.value, altitude.source) : NA_CELL;

  const heading = pick(numOf, ["traccar", position, ["course"]], ["cmsv6", cms, ["hx", "heading"]], ["gpsiot", iot, ["course"]]);
  out.heading = heading ? cell(`${Math.round(heading.value)}°`, "neutral", heading.value, heading.source) : NA_CELL;

  // Teltonika IO182 is HDOP × 10.
  const hdopDirect = pick(numOf, ["traccar", attrs, ["hdop"]]);
  const hdopIo = pick(numOf, ["traccar", attrs, ["io182"]]);
  const hdop: Picked<number> = hdopDirect ?? (hdopIo ? { value: hdopIo.value / 10, source: hdopIo.source } : null);
  out.hdop = hdop
    ? cell(String(Math.round(hdop.value * 10) / 10), hdop.value > DIAG_THRESHOLDS.hdopBad ? "bad" : hdop.value > DIAG_THRESHOLDS.hdopWarn ? "warn" : "neutral", hdop.value, hdop.source)
    : NA_CELL;

  // Lock: Traccar `valid`; Teltonika IO69 GNSS status (1 = on with fix); CMSV6 s1 bit 0; GPS IoT only reports fixed points.
  const io69 = numOf(attrs?.io69);
  const iotLat = numOf(iot?.latitude);
  const lock: Picked<boolean> =
    typeof position?.valid === "boolean"
      ? { value: position.valid, source: "traccar" }
      : io69 !== null
        ? { value: io69 === 1, source: "traccar" }
        : cmsBits.gpsValid !== null
          ? { value: cmsBits.gpsValid, source: "cmsv6" }
          : iot && iotLat !== null && iotLat !== 0
            ? { value: true, source: "gpsiot" }
            : null;
  out.lockState = lock ? cell(lock.value ? "LOCK" : "NO LOCK", lock.value ? "good" : "bad", lock.value ? 1 : 0, lock.source) : NA_CELL;

  // ---- GSM
  const signal = pick(numOf, ["traccar", attrs, ["rssi", "gsm", "signal", "io21", "gsmSignal"]], ["gpsiot", iotAttrs, ["gsmSignal", "rssi", "signal"]], ["cmsv6", cms, ["signal", "sig"]]);
  const gsm = gsmPercent(signal?.value ?? null);
  out.gsmQuality = gsm === null
    ? NA_CELL
    : cell(`${gsm}%`, gsm < DIAG_THRESHOLDS.gsmBadPct ? "bad" : gsm < DIAG_THRESHOLDS.gsmWarnPct ? "warn" : "neutral", gsm, signal?.source);

  out.apn = textCell(pick(textOf, ["traccar", attrs, ["apn"]], ["traccar", devAttrs, ["apn"]], ["asset", asset, ["apn"]], ["gpsiot", iotAttrs, ["apn"]]));
  out.msisdn = textCell(
    pick(textOf,
      ["asset", asset, ["msisdn", "gsmNo", "GsmNo", "simNumber"]],
      ["traccar", device, ["phone"]],
      ["traccar", attrs, ["phone", "msisdn"]],
      ["gpsiot", iotAttrs, ["msisdn", "gsmNo"]])
  );
  out.imsi = textCell(pick(textOf, ["asset", asset, ["imsi", "IMSI"]], ["traccar", attrs, ["imsi"]], ["traccar", devAttrs, ["imsi"]], ["gpsiot", iotAttrs, ["imsi"]]));
  const modemImei = pick(textOf, ["traccar", attrs, ["imei", "modemImei"]], ["cmsv6", cms, ["imei"]]);
  out.gsmImei = modemImei ? textCell(modemImei) : cell(textOf(input.imei));

  // Connected while the tracking server holds a live session with the unit.
  const status = textOf(device?.status)?.toLowerCase();
  let server: { text: string; tone: DiagTone; source: DiagSource } | null = null;
  if (status === "online") server = { text: "Connected", tone: "good", source: "traccar" };
  else if (status === "offline") server = { text: "Disconnected", tone: "bad", source: "traccar" };
  else if (status === "unknown") server = { text: "Unknown", tone: "warn", source: "traccar" };
  else if (cms && !blank(cms.ol)) {
    const online = boolOf(cms.ol) ?? String(cms.ol).trim().toLowerCase() === "online";
    server = online ? { text: "Connected", tone: "good", source: "cmsv6" } : { text: "Disconnected", tone: "bad", source: "cmsv6" };
  } else if (iot) {
    const seen = parseTime(iot.deviceTime);
    server =
      seen !== null && now - seen <= DIAG_THRESHOLDS.commsGoodMs
        ? { text: "Connected", tone: "good", source: "gpsiot" }
        : { text: "Disconnected", tone: "bad", source: "gpsiot" };
  }
  out.commissioningServer = server ? cell(server.text, server.tone, server.text, server.source) : NA_CELL;

  return out;
}

/** Flat text record for CSV export ("N/A" kept so blanks are explicit). */
export function diagnosticsCsv(diag: Diagnostics): Record<string, string> {
  const out: Record<string, string> = {};
  for (const field of DIAG_FIELDS) out[field.label] = diag[field.key].text;
  return out;
}
