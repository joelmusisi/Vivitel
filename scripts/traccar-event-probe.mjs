#!/usr/bin/env node
/**
 * Traccar event probe.
 *
 * 1. `setup`  — creates one Traccar notification per event type the server knows, each set to
 *               "All devices" (always = true) and, for the Alarm type, with every alarm ticked.
 *               Each is tagged with the attribute viviEventProbe = true so it can be removed later.
 * 2. `report` — reads the events Traccar raised in a time window for every device, loads the
 *               position of each event and writes which event types arrived and which position
 *               attributes they carried (traccar-event-probe-report.md / .json).
 * 3. `cleanup` — deletes the notifications `setup` created (and nothing else).
 *
 * Run it on the VPS that hosts Traccar (needs Node 18+, no packages):
 *
 *   TRACCAR_URL=http://127.0.0.1:8082 TRACCAR_USER=admin TRACCAR_PASSWORD=... \
 *     node scripts/traccar-event-probe.mjs setup
 *   # ...let devices report for a while (drive, ignition on/off, press SOS, etc.)...
 *   node scripts/traccar-event-probe.mjs report --hours 24
 *   node scripts/traccar-event-probe.mjs cleanup
 *
 * TRACCAR_TOKEN (Bearer) can be used instead of user/password.
 */
import { writeFileSync } from "node:fs";

const BASE = String(process.env.TRACCAR_URL ?? "http://127.0.0.1:8082").replace(/\/$/, "");
const USER = process.env.TRACCAR_USER ?? "";
const PASSWORD = process.env.TRACCAR_PASSWORD ?? "";
const TOKEN = process.env.TRACCAR_TOKEN ?? "";
const PROBE_ATTR = "viviEventProbe";

/** Every alarm key Traccar defines (Position.ALARM_*). */
const ALL_ALARMS = [
  "general", "sos", "vibration", "movement", "lowspeed", "overspeed", "fallDown", "lowPower",
  "lowBattery", "fault", "powerOff", "powerOn", "door", "lock", "unlock", "geofence",
  "geofenceEnter", "geofenceExit", "gpsAntennaCut", "accident", "tow", "idle", "highRpm",
  "hardAcceleration", "hardBraking", "hardCornering", "laneChange", "fatigueDriving", "powerCut",
  "powerRestored", "jamming", "temperature", "parking", "bonnet", "footBrake", "fuelLeak",
  "tampering", "removing"
];

const headers = () => {
  const h = { Accept: "application/json", "Content-Type": "application/json" };
  if (TOKEN) h.Authorization = `Bearer ${TOKEN}`;
  else if (USER) h.Authorization = `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString("base64")}`;
  return h;
};

async function api(path, init = {}) {
  const resp = await fetch(`${BASE}${path}`, { ...init, headers: { ...headers(), ...(init.headers ?? {}) } });
  const text = await resp.text();
  if (!resp.ok) throw new Error(`${init.method ?? "GET"} ${path} -> ${resp.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};

async function setup() {
  const types = (await api("/api/notifications/types")).map((row) => row.type);
  const notificators = (await api("/api/notifications/notificators")).map((row) => row.type);
  const notificator = notificators.includes("web") ? "web" : notificators[0] ?? "web";
  const existing = await api("/api/notifications");
  const already = new Set(existing.filter((n) => n.attributes?.[PROBE_ATTR]).map((n) => n.type));
  console.log(`Server event types (${types.length}): ${types.join(", ")}`);
  for (const type of types) {
    if (already.has(type)) {
      console.log(`  = ${type} (probe notification already exists)`);
      continue;
    }
    const attributes = { [PROBE_ATTR]: true };
    if (type === "alarm") attributes.alarms = ALL_ALARMS.join(",");
    const created = await api("/api/notifications", {
      method: "POST",
      body: JSON.stringify({ type, always: true, notificators: notificator, attributes })
    });
    console.log(`  + ${type} -> notification ${created.id} (all devices, ${notificator})`);
  }
  console.log("\nAll event types are active for all devices. Let devices report, then run `report`.");
}

async function report() {
  const hours = Number(arg("hours", "24"));
  const to = new Date();
  const from = new Date(to.getTime() - hours * 3600_000);
  const devices = await api("/api/devices?all=true");
  const byType = new Map();
  const positionCache = new Map();
  for (const device of devices) {
    const q = `deviceId=${device.id}&from=${from.toISOString()}&to=${to.toISOString()}`;
    let events = [];
    try {
      events = await api(`/api/reports/events?${q}`);
    } catch (err) {
      console.warn(`  ! ${device.name}: ${err.message}`);
      continue;
    }
    for (const event of events) {
      const key = event.type === "alarm" ? `alarm:${event.attributes?.alarm ?? "?"}` : event.type;
      const entry = byType.get(key) ?? { type: key, count: 0, devices: new Set(), eventAttributes: new Set(), positionAttributes: new Map(), example: null };
      entry.count += 1;
      entry.devices.add(device.name);
      Object.keys(event.attributes ?? {}).forEach((k) => entry.eventAttributes.add(k));
      if (event.positionId && !positionCache.has(event.positionId)) {
        try {
          const rows = await api(`/api/positions?id=${event.positionId}`);
          positionCache.set(event.positionId, rows[0] ?? null);
        } catch {
          positionCache.set(event.positionId, null);
        }
      }
      const position = event.positionId ? positionCache.get(event.positionId) : null;
      for (const [k, v] of Object.entries(position?.attributes ?? {})) {
        if (!entry.positionAttributes.has(k)) entry.positionAttributes.set(k, v);
      }
      if (!entry.example) entry.example = { device: device.name, eventTime: event.eventTime, event, position };
      byType.set(key, entry);
    }
  }

  const types = (await api("/api/notifications/types")).map((row) => row.type);
  const seen = new Set([...byType.keys()].map((k) => k.split(":")[0]));
  const rows = [...byType.values()].sort((a, b) => b.count - a.count);
  const json = {
    window: { from: from.toISOString(), to: to.toISOString() },
    devices: devices.length,
    received: rows.map((r) => ({
      type: r.type,
      count: r.count,
      devices: [...r.devices],
      eventAttributes: [...r.eventAttributes],
      positionAttributes: Object.fromEntries(r.positionAttributes),
      example: r.example
    })),
    notReceived: types.filter((t) => !seen.has(t))
  };
  writeFileSync("traccar-event-probe-report.json", JSON.stringify(json, null, 2));

  const md = [
    `# Traccar event probe`,
    ``,
    `Window: ${json.window.from} → ${json.window.to} · ${devices.length} devices`,
    ``,
    `## Received`,
    ``,
    `| Event | Count | Devices | Event attributes | Position attributes |`,
    `|---|---|---|---|---|`,
    ...rows.map(
      (r) =>
        `| ${r.type} | ${r.count} | ${[...r.devices].slice(0, 5).join(", ")}${r.devices.size > 5 ? " …" : ""} | ${[...r.eventAttributes].join(", ") || "—"} | ${[...r.positionAttributes.keys()].join(", ") || "—"} |`
    ),
    ``,
    `## Active but not received in this window`,
    ``,
    json.notReceived.length ? json.notReceived.map((t) => `- ${t}`).join("\n") : "- (none)",
    ``
  ].join("\n");
  writeFileSync("traccar-event-probe-report.md", md);
  console.log(md);
  console.log("Wrote traccar-event-probe-report.md and traccar-event-probe-report.json");
}

async function cleanup() {
  const existing = await api("/api/notifications");
  for (const n of existing.filter((row) => row.attributes?.[PROBE_ATTR])) {
    await api(`/api/notifications/${n.id}`, { method: "DELETE" });
    console.log(`  - removed ${n.type} (notification ${n.id})`);
  }
}

const command = process.argv[2];
const run = { setup, report, cleanup }[command];
if (!run) {
  console.log("Usage: node scripts/traccar-event-probe.mjs <setup|report|cleanup> [--hours 24]");
  process.exit(1);
}
run().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
