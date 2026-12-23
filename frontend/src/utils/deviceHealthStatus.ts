/**
 * Device Health Status (Control / Config admin): fleet-wide communication health per IMEI.
 * Pure helpers — IMEI parsing, health classification, range statistics, trend arrows and
 * raw-row flattening for the "More" popup. No network calls here.
 */

export type HealthState = "online" | "delayed" | "silent" | "never" | "unregistered";

/** Reported within this window → communicating. */
export const ONLINE_WINDOW_MS = 10 * 60_000;

export const SILENT_THRESHOLDS: Array<{ label: string; ms: number }> = [
  { label: "15 min", ms: 15 * 60_000 },
  { label: "1 hour", ms: 60 * 60_000 },
  { label: "6 hours", ms: 6 * 60 * 60_000 },
  { label: "24 hours", ms: 24 * 60 * 60_000 },
  { label: "3 days", ms: 3 * 24 * 60 * 60_000 },
  { label: "7 days", ms: 7 * 24 * 60 * 60_000 }
];

export const HEALTH_STATE_LABEL: Record<HealthState, string> = {
  online: "Communicating",
  delayed: "Delayed",
  silent: "Silent",
  never: "Never seen",
  unregistered: "Not on server"
};

/** Site bucket for devices with no asset site and no tracking-server group. */
export const NO_SITE_LABEL = "No site";

/**
 * Sites with device counts per health state, alphabetical with "No site" last.
 * Drives the site filter and the per-site section headers.
 */
export function summarizeSites(rows: Array<{ site: string; health: HealthState }>) {
  const bySite = new Map<string, { site: string; total: number; counts: Record<HealthState, number> }>();
  for (const row of rows) {
    const site = row.site || NO_SITE_LABEL;
    let entry = bySite.get(site);
    if (!entry) {
      entry = { site, total: 0, counts: { online: 0, delayed: 0, silent: 0, never: 0, unregistered: 0 } };
      bySite.set(site, entry);
    }
    entry.total += 1;
    entry.counts[row.health] += 1;
  }
  return [...bySite.values()].sort((a, b) =>
    a.site === NO_SITE_LABEL ? 1 : b.site === NO_SITE_LABEL ? -1 : a.site.localeCompare(b.site, undefined, { sensitivity: "base" })
  );
}

/** Digits only; IMEIs and Traccar unique ids are compared this way. */
export const normalizeImei = (value: unknown) => String(value ?? "").replace(/\D+/g, "");

const MIN_IMEI_DIGITS = 8;
const MAX_IMEI_DIGITS = 20;

/**
 * Bulk IMEI paste: one or many values separated by newlines, commas, semicolons, tabs or spaces
 * (Excel columns paste as newlines). Keeps order, removes duplicates, reports rejected tokens.
 */
export function parseImeiList(raw: string): { imeis: string[]; rejected: string[] } {
  const imeis: string[] = [];
  const rejected: string[] = [];
  const seen = new Set<string>();
  for (const token of String(raw ?? "").split(/[\s,;|]+/)) {
    const trimmed = token.trim().replace(/^["']+|["']+$/g, "");
    if (!trimmed) continue;
    const digits = normalizeImei(trimmed);
    if (digits.length < MIN_IMEI_DIGITS || digits.length > MAX_IMEI_DIGITS || digits.length < trimmed.replace(/[-\s]/g, "").length) {
      rejected.push(trimmed);
      continue;
    }
    if (seen.has(digits)) continue;
    seen.add(digits);
    imeis.push(digits);
  }
  return { imeis, rejected };
}

/** Bulk filter match: exact IMEI, or a partial (≥ 4 digits) contained in it. */
export function imeiMatchesTokens(imei: string, tokens: string[]): boolean {
  if (!tokens.length) return true;
  const value = normalizeImei(imei);
  return tokens.some((token) => token === value || (token.length >= 4 && value.includes(token)));
}

export const parseMs = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const ms = typeof value === "number" ? value : Date.parse(String(value));
  return Number.isFinite(ms) ? ms : null;
};

/**
 * Health from the last time the server heard the device (Traccar `lastUpdate` covers
 * heartbeats/logins as well as positions) and the newest position.
 */
export function classifyHealth(input: {
  registered: boolean;
  lastCommunication?: unknown;
  lastPosition?: unknown;
  silentAfterMs: number;
  now?: number;
}): HealthState {
  if (!input.registered) return "unregistered";
  const now = input.now ?? Date.now();
  const candidates = [parseMs(input.lastCommunication), parseMs(input.lastPosition)].filter((ms): ms is number => ms !== null);
  if (!candidates.length) return "never";
  const age = now - Math.max(...candidates);
  if (age <= ONLINE_WINDOW_MS) return "online";
  if (age <= Math.max(ONLINE_WINDOW_MS, input.silentAfterMs)) return "delayed";
  return "silent";
}

export type TrendDirection = "up" | "down" | "flat" | "none";
export type Trend = { direction: TrendDirection; delta: number | null; arrow: string };

const ARROWS: Record<TrendDirection, string> = { up: "▲", down: "▼", flat: "▬", none: "" };

/**
 * Up/down arrow comparing the newer value with the older one. Changes smaller than
 * `tolerance` (absolute) or `relative` (fraction of the older value) read as flat.
 */
export function trendOf(current: number | null | undefined, previous: number | null | undefined, options?: { tolerance?: number; relative?: number }): Trend {
  if (current == null || previous == null || !Number.isFinite(current) || !Number.isFinite(previous)) {
    return { direction: "none", delta: null, arrow: "" };
  }
  const delta = current - previous;
  const threshold = Math.max(options?.tolerance ?? 0, Math.abs(previous) * (options?.relative ?? 0));
  const direction: TrendDirection = Math.abs(delta) <= threshold ? "flat" : delta > 0 ? "up" : "down";
  return { direction, delta, arrow: ARROWS[direction] };
}

export type RawPosition = {
  id?: number;
  deviceId?: number;
  protocol?: string;
  serverTime?: string;
  deviceTime?: string;
  fixTime?: string;
  valid?: boolean;
  latitude?: number;
  longitude?: number;
  speed?: number;
  attributes?: Record<string, unknown>;
  [key: string]: unknown;
};

export type RawEvent = {
  id?: number;
  type?: string;
  eventTime?: string;
  deviceId?: number;
  positionId?: number;
  attributes?: Record<string, unknown>;
  [key: string]: unknown;
};

const numAttr = (position: RawPosition, keys: string[]): number | null => {
  for (const key of keys) {
    const value = position.attributes?.[key];
    if (value === null || value === undefined || value === "") continue;
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
};

export const SIGNAL_KEYS = ["rssi", "gsm", "signal", "io21"];
export const POWER_KEYS = ["power", "externalPower", "io66"];
export const BATTERY_KEYS = ["battery", "io67"];
export const SATELLITE_KEYS = ["sat", "satellites", "io69"];

/**
 * VIVI server listening port per device protocol (server defaults; e.g. GT06 logs show
 * "RECV FROM <server>:5023"). A device that reports over a protocol is set to this port.
 */
export const PROTOCOL_PORTS: Record<string, number> = {
  gps103: 5001,
  tk103: 5002,
  gl200: 5004,
  suntech: 5011,
  h02: 5013,
  jt600: 5014,
  huabao: 5015,
  meitrack: 5020,
  skypatrol: 5021,
  gt02: 5022,
  gt06: 5023,
  teltonika: 5027,
  watch: 5093,
  osmand: 5055,
  ruptela: 5046,
  queclink: 5004,
  concox: 5023
};

export const protocolPort = (protocol: unknown): number | null => PROTOCOL_PORTS[String(protocol ?? "").trim().toLowerCase()] ?? null;

/**
 * SIM ICCID from a packet: the decoded `iccid` attribute, else Teltonika IO 11 (ICCID1) + IO 14
 * (ICCID2). Returns digits only, or null when the packet does not carry it.
 */
export function extractIccid(attributes: Record<string, unknown> | null | undefined): string | null {
  if (!attributes) return null;
  const direct = String(attributes.iccid ?? attributes.ICCID ?? "").replace(/[^0-9A-Fa-f]/g, "");
  if (direct.length >= 10) return direct;
  const part1 = attributes.io11 ?? attributes.iccid1;
  const part2 = attributes.io14 ?? attributes.iccid2;
  if (part1 === undefined || part1 === null || part1 === "") return null;
  const combined = `${String(part1).replace(/\D+/g, "")}${part2 === undefined || part2 === null ? "" : String(part2).replace(/\D+/g, "")}`;
  return combined.length >= 10 ? combined : null;
}

export type ServerConfig = { host: string; port: number | null; at: number | null; raw: string };

/**
 * Server IP/domain and port from a command reply: Teltonika "Param ID:2004 Value:x;Param ID:2005
 * Value:y", GT06 "SERVER,0,<host>,<port>,0#", or any "<ip>:<port>" / "<ip>,<port>" pair.
 */
export function parseServerConfigReply(text: unknown): Omit<ServerConfig, "at" | "raw"> | null {
  const reply = String(text ?? "");
  if (!reply.trim()) return null;
  const teltonikaHost = /Param\s*ID\s*:?\s*2004\s*(?:New\s*)?Val(?:ue)?\s*:?\s*([^;\s]+)/i.exec(reply);
  if (teltonikaHost) {
    const teltonikaPort = /Param\s*ID\s*:?\s*2005\s*(?:New\s*)?Val(?:ue)?\s*:?\s*(\d{1,5})/i.exec(reply);
    return { host: teltonikaHost[1], port: teltonikaPort ? Number(teltonikaPort[1]) : null };
  }
  const gt06 = /SERVER\s*,\s*\d\s*,\s*([^,#\s]+)\s*,\s*(\d{1,5})/i.exec(reply);
  if (gt06) return { host: gt06[1], port: Number(gt06[2]) };
  const pair = /(\d{1,3}(?:\.\d{1,3}){3})\s*[:,]\s*(\d{2,5})/.exec(reply);
  if (pair) return { host: pair[1], port: Number(pair[2]) };
  return null;
}

/** Newest server IP/port reply among positions and events (`result` attribute). */
export function findServerConfig(positions: RawPosition[], events: RawEvent[]): ServerConfig | null {
  let best: ServerConfig | null = null;
  const consider = (result: unknown, at: number | null) => {
    const parsed = parseServerConfigReply(result);
    if (!parsed) return;
    if (!best || (at ?? 0) >= (best.at ?? 0)) best = { ...parsed, at, raw: String(result) };
  };
  for (const position of positions) consider(position.attributes?.result, parseMs(position.serverTime) ?? parseMs(position.fixTime));
  for (const event of events) consider(event.attributes?.result, parseMs(event.eventTime));
  return best;
}

/** The tracker's first answer after a command was sent, from a packet or a commandResult event. */
export function findCommandReply(positions: RawPosition[], events: RawEvent[], sentAt: number): { text: string; at: number } | null {
  const replies = [
    ...positions.map((row) => ({ text: String(row.attributes?.result ?? "").trim(), at: parseMs(row.serverTime) ?? parseMs(row.fixTime) })),
    ...events.map((row) => ({ text: String(row.attributes?.result ?? "").trim(), at: parseMs(row.eventTime) }))
  ].filter((row): row is { text: string; at: number } => Boolean(row.text) && row.at !== null && row.at >= sentAt);
  return replies.sort((a, b) => a.at - b.at)[0] ?? null;
}

const average = (values: number[]) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);

const positionMs = (position: RawPosition) => parseMs(position.serverTime) ?? parseMs(position.fixTime) ?? parseMs(position.deviceTime);

export type WindowStats = {
  packets: number;
  packetsFirstHalf: number;
  packetsSecondHalf: number;
  invalidFixes: number;
  avgIntervalSec: number | null;
  maxGapSec: number | null;
  avgDelaySec: number | null;
  firstAt: number | null;
  lastAt: number | null;
  signal: { first: number | null; second: number | null; latest: number | null };
  power: { first: number | null; second: number | null; latest: number | null; min: number | null };
  battery: { latest: number | null };
  satellites: { latest: number | null; avg: number | null };
  protocols: string[];
  /** Newest SIM ICCID reported in the window (devices send it only now and then). */
  iccid: string | null;
  /** Configured server from the newest "Read server IP" reply in the window. */
  serverConfig: ServerConfig | null;
  events: number;
  eventTypes: Record<string, number>;
  rateTrend: Trend;
  signalTrend: Trend;
  powerTrend: Trend;
};

/**
 * Packet counts and quality over [from, to]. Trends compare the second half of the window
 * with the first half (▲ improving / more packets, ▼ falling).
 */
export function summarizeWindow(positions: RawPosition[], events: RawEvent[], fromMs: number, toMs: number): WindowStats {
  const midMs = fromMs + (toMs - fromMs) / 2;
  const timed = positions
    .map((position) => ({ position, ms: positionMs(position) }))
    .filter((row): row is { position: RawPosition; ms: number } => row.ms !== null)
    .sort((a, b) => a.ms - b.ms);
  const first = timed.filter((row) => row.ms < midMs);
  const second = timed.filter((row) => row.ms >= midMs);

  const gaps: number[] = [];
  for (let index = 1; index < timed.length; index += 1) gaps.push(timed[index].ms - timed[index - 1].ms);
  const delays = timed
    .map(({ position }) => {
      const fix = parseMs(position.fixTime);
      const server = parseMs(position.serverTime);
      return fix !== null && server !== null ? (server - fix) / 1000 : null;
    })
    .filter((value): value is number => value !== null);

  const valuesOf = (rows: typeof timed, keys: string[]) =>
    rows.map(({ position }) => numAttr(position, keys)).filter((value): value is number => value !== null);
  const latestOf = (keys: string[]) => {
    for (let index = timed.length - 1; index >= 0; index -= 1) {
      const value = numAttr(timed[index].position, keys);
      if (value !== null) return value;
    }
    return null;
  };

  const powerAll = valuesOf(timed, POWER_KEYS);
  const signalFirst = average(valuesOf(first, SIGNAL_KEYS));
  const signalSecond = average(valuesOf(second, SIGNAL_KEYS));
  const powerFirst = average(valuesOf(first, POWER_KEYS));
  const powerSecond = average(valuesOf(second, POWER_KEYS));

  const eventTypes: Record<string, number> = {};
  for (const event of events) {
    const type = String(event.type ?? "unknown");
    eventTypes[type] = (eventTypes[type] ?? 0) + 1;
  }

  return {
    packets: timed.length,
    packetsFirstHalf: first.length,
    packetsSecondHalf: second.length,
    invalidFixes: timed.filter(({ position }) => position.valid === false).length,
    avgIntervalSec: gaps.length ? Math.round(average(gaps)! / 1000) : null,
    maxGapSec: gaps.length ? Math.round(Math.max(...gaps) / 1000) : null,
    avgDelaySec: delays.length ? Math.round(average(delays)!) : null,
    firstAt: timed.length ? timed[0].ms : null,
    lastAt: timed.length ? timed[timed.length - 1].ms : null,
    signal: { first: signalFirst, second: signalSecond, latest: latestOf(SIGNAL_KEYS) },
    power: { first: powerFirst, second: powerSecond, latest: latestOf(POWER_KEYS), min: powerAll.length ? Math.min(...powerAll) : null },
    battery: { latest: latestOf(BATTERY_KEYS) },
    satellites: { latest: latestOf(SATELLITE_KEYS), avg: average(valuesOf(timed, SATELLITE_KEYS)) },
    protocols: [...new Set(timed.map(({ position }) => String(position.protocol ?? "")).filter(Boolean))],
    iccid: (() => {
      for (let index = timed.length - 1; index >= 0; index -= 1) {
        const iccid = extractIccid(timed[index].position.attributes);
        if (iccid) return iccid;
      }
      return null;
    })(),
    serverConfig: findServerConfig(positions, events),
    events: events.length,
    eventTypes,
    rateTrend: trendOf(second.length, first.length, { tolerance: 1, relative: 0.1 }),
    signalTrend: trendOf(signalSecond, signalFirst, { tolerance: 0.5 }),
    powerTrend: trendOf(powerSecond, powerFirst, { tolerance: 0.2 })
  };
}

/** Silent periods longer than `minGapMs` inside the window (from sorted packet times). */
export function findSilentGaps(positions: RawPosition[], fromMs: number, toMs: number, minGapMs: number, nowMs = Date.now()) {
  const times = positions
    .map(positionMs)
    .filter((ms): ms is number => ms !== null && ms >= fromMs && ms <= toMs)
    .sort((a, b) => a - b);
  const edges = [fromMs, ...times, Math.min(toMs, nowMs)];
  const gaps: Array<{ from: number; to: number; durationMs: number }> = [];
  for (let index = 1; index < edges.length; index += 1) {
    const durationMs = edges[index] - edges[index - 1];
    if (durationMs >= minGapMs) gaps.push({ from: edges[index - 1], to: edges[index], durationMs });
  }
  return gaps;
}

/**
 * One flat record per position: every top-level field plus every attribute as `attr.<key>`.
 * Nothing is whitelisted, so new IO elements show up as new columns.
 */
export function flattenRecord(record: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (key === "attributes" && value && typeof value === "object" && !Array.isArray(value)) {
      for (const [attrKey, attrValue] of Object.entries(value as Record<string, unknown>)) out[`attr.${attrKey}`] = attrValue;
      continue;
    }
    out[key] = value;
  }
  return out;
}

const PREFERRED_COLUMNS = ["serverTime", "deviceTime", "fixTime", "eventTime", "type", "protocol", "valid", "latitude", "longitude", "speed", "course", "altitude", "accuracy"];

/** Union of keys across rows; well-known fields first, then attributes alphabetically (io keys numerically). */
export function collectColumns(rows: Array<Record<string, unknown>>): string[] {
  const keys = new Set<string>();
  for (const row of rows) for (const key of Object.keys(row)) keys.add(key);
  const preferred = PREFERRED_COLUMNS.filter((key) => keys.has(key));
  const rest = [...keys].filter((key) => !PREFERRED_COLUMNS.includes(key));
  const ioNumber = (key: string) => {
    const match = /^attr\.io(\d+)$/.exec(key);
    return match ? Number(match[1]) : null;
  };
  rest.sort((a, b) => {
    const aAttr = a.startsWith("attr.") ? 1 : 0;
    const bAttr = b.startsWith("attr.") ? 1 : 0;
    if (aAttr !== bAttr) return aAttr - bAttr;
    const aIo = ioNumber(a);
    const bIo = ioNumber(b);
    if (aIo !== null && bIo !== null) return aIo - bIo;
    if (aIo !== null) return 1;
    if (bIo !== null) return -1;
    return a.localeCompare(b);
  });
  return [...preferred, ...rest];
}

export const cellText = (value: unknown): string => {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
};

/** RFC 4180 CSV. */
export function toCsv(rows: Array<Record<string, unknown>>, columns = collectColumns(rows)): string {
  const escape = (text: string) => (/[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
  const lines = [columns.map(escape).join(",")];
  for (const row of rows) lines.push(columns.map((column) => escape(cellText(row[column]))).join(","));
  return lines.join("\r\n");
}

/** Sort comparator for raw cells: numbers numerically, ISO dates by time, else text. */
export function compareCells(a: unknown, b: unknown): number {
  const blankA = a === null || a === undefined || a === "";
  const blankB = b === null || b === undefined || b === "";
  if (blankA || blankB) return blankA === blankB ? 0 : blankA ? 1 : -1;
  const numA = typeof a === "number" ? a : typeof a === "string" && /^-?\d+(\.\d+)?$/.test(a) ? Number(a) : NaN;
  const numB = typeof b === "number" ? b : typeof b === "string" && /^-?\d+(\.\d+)?$/.test(b) ? Number(b) : NaN;
  if (Number.isFinite(numA) && Number.isFinite(numB)) return numA - numB;
  const isoA = typeof a === "string" && /^\d{4}-\d{2}-\d{2}T/.test(a) ? Date.parse(a) : NaN;
  const isoB = typeof b === "string" && /^\d{4}-\d{2}-\d{2}T/.test(b) ? Date.parse(b) : NaN;
  if (Number.isFinite(isoA) && Number.isFinite(isoB)) return isoA - isoB;
  return cellText(a).localeCompare(cellText(b));
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

/** Date-time in the site time zone (EAT unless the site sets another). */
export function formatDeviceTime(value: unknown, timeZone = "Africa/Nairobi"): string {
  const ms = parseMs(value);
  if (ms === null) return "—";
  try {
    return new Date(ms).toLocaleString("en-GB", { timeZone, dateStyle: "short", timeStyle: "medium" });
  } catch {
    return new Date(ms).toLocaleString("en-GB", { timeZone: "Africa/Nairobi", dateStyle: "short", timeStyle: "medium" });
  }
}
