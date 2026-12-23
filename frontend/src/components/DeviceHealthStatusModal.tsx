import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { TraccarDevice } from "../utils/api";
import {
  HEALTH_STATE_LABEL,
  classifyHealth,
  collectColumns,
  compareCells,
  cellText,
  extractIccid,
  protocolPort,
  findSilentGaps,
  flattenRecord,
  formatDeviceTime,
  formatDuration,
  parseMs,
  summarizeWindow,
  toCsv,
  type RawEvent,
  type RawPosition,
  type Trend
} from "../utils/deviceHealthStatus";
import {
  canReadServerIp,
  canSendDeviceCommand,
  requestServerConfigReadback,
  loadDeviceEvents,
  loadDeviceFeedStatus,
  loadDevicePositions,
  loadDeviceRecord,
  type DeviceFeedStatus
} from "../utils/deviceHealthStatusApi";
import { showToast } from "../utils/toast";
import DeviceCommandsPanel from "./DeviceCommandsPanel";
import { DIAG_FIELDS, DIAG_GROUPS, DIAG_GROUP_LABEL, type Diagnostics } from "../utils/deviceDiagnostics";
import { describeNotificationFault, type NotificationFault } from "../utils/traccarNotificationFaults";
import "./DeviceHealthModal.css";
import "./DeviceHealthStatusModal.css";

type Props = {
  imei: string;
  /** Initial window, as ISO strings (from the list page). */
  from: string;
  to: string;
  silentAfterMs: number;
  timeZone: string;
  /** Installer Diagnostics fields from the list row (asset + every device source). */
  diagnostics?: Diagnostics | null;
  /** Linked notifications the tracking server cannot deliver. */
  notificationFaults?: NotificationFault[];
  onClose: () => void;
};

type Tab = "overview" | "positions" | "events" | "gaps" | "device" | "feed" | "commands";

const TABS: Array<{ key: Tab; label: string }> = [
  { key: "overview", label: "Overview" },
  { key: "positions", label: "Raw packets" },
  { key: "events", label: "Events" },
  { key: "gaps", label: "Silent gaps" },
  { key: "device", label: "Device record" },
  { key: "feed", label: "Live feed" },
  { key: "commands", label: "Commands" }
];

const LIVE_REFRESH_MS = 30_000;
/** Rows rendered at once in a raw table (export always includes every row). */
const RENDER_LIMIT = 2000;

const toLocalInput = (iso: string) => {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};
const fromLocalInput = (value: string) => {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : "";
};

const positionKey = (row: RawPosition) => (row.id != null ? `p${row.id}` : `t${row.serverTime ?? ""}|${row.fixTime ?? ""}`);
const eventKey = (row: RawEvent) => (row.id != null ? `e${row.id}` : `t${row.eventTime ?? ""}|${row.type ?? ""}`);

const mergeBy = <T,>(current: T[], incoming: T[], key: (row: T) => string) => {
  const map = new Map<string, T>();
  for (const row of current) map.set(key(row), row);
  for (const row of incoming) map.set(key(row), row);
  return [...map.values()];
};

export const downloadText = (filename: string, text: string, type: string) => {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
};

export const copyText = async (text: string) => {
  try {
    await navigator.clipboard.writeText(text);
    showToast("Copied to clipboard", "success");
  } catch {
    showToast("Copy failed — use Export instead", "error");
  }
};

export function TrendBadge({ trend, goodWhen = "up", title }: { trend: Trend; goodWhen?: "up" | "down"; title?: string }) {
  if (trend.direction === "none") return null;
  const tone = trend.direction === "flat" ? "flat" : trend.direction === goodWhen ? "good" : "bad";
  const delta = trend.delta == null ? "" : `${trend.delta > 0 ? "+" : ""}${Math.abs(trend.delta) < 10 ? trend.delta.toFixed(1) : Math.round(trend.delta)}`;
  return (
    <span className={`dhs-trend dhs-trend-${tone}`} title={title ? `${title}: ${delta} (second half vs first half of the range)` : delta}>
      {trend.arrow}
    </span>
  );
}

/** Searchable, sortable table over flattened raw records. Every key becomes a column. */
function RawTable({
  rows,
  originals,
  search,
  timeZone,
  emptyText
}: {
  rows: Array<Record<string, unknown>>;
  originals: unknown[];
  search: string;
  timeZone: string;
  emptyText: string;
}) {
  const columns = useMemo(() => collectColumns(rows), [rows]);
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
  const [expanded, setExpanded] = useState<number | null>(null);

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    let indexed = rows.map((row, index) => ({ row, index }));
    if (needle) {
      indexed = indexed.filter(({ row }) =>
        Object.entries(row).some(([key, value]) => key.toLowerCase().includes(needle) || cellText(value).toLowerCase().includes(needle))
      );
    }
    const key = sort?.key ?? (columns.includes("serverTime") ? "serverTime" : columns.includes("eventTime") ? "eventTime" : null);
    const dir = sort?.dir ?? -1;
    if (key) indexed.sort((a, b) => dir * compareCells(a.row[key], b.row[key]));
    return indexed;
  }, [rows, search, sort, columns]);

  if (!rows.length) return <div className="device-health-empty">{emptyText}</div>;

  const isTime = (column: string) => /Time$|^attr\.(lastUpdate|eventTime)$/.test(column);
  return (
    <>
      {visible.length > RENDER_LIMIT && (
        <div className="dhs-table-meta">Showing the first {RENDER_LIMIT.toLocaleString()} of {visible.length.toLocaleString()} rows (export includes all).</div>
      )}
      <div className="device-health-table-wrap dhs-raw-wrap">
        <table className="device-health-table dhs-raw-table">
          <thead>
            <tr>
              {columns.map((column) => {
                const active = sort?.key === column;
                return (
                  <th
                    key={column}
                    onClick={() => setSort((current) => (current?.key === column ? { key: column, dir: current.dir === 1 ? -1 : 1 } : { key: column, dir: 1 }))}
                    title="Sort"
                  >
                    {column.replace(/^attr\./, "")}
                    {column.startsWith("attr.") && <span className="dhs-attr-tag">attr</span>}
                    {active ? (sort?.dir === 1 ? " ▲" : " ▼") : ""}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {visible.slice(0, RENDER_LIMIT).map(({ row, index }) => (
              <Fragment key={index}>
                <tr className={expanded === index ? "is-expanded" : ""} onClick={() => setExpanded((current) => (current === index ? null : index))}>
                  {columns.map((column) => (
                    <td key={column} title={cellText(row[column])}>
                      {isTime(column) && typeof row[column] === "string" ? formatDeviceTime(row[column], timeZone) : cellText(row[column])}
                    </td>
                  ))}
                </tr>
                {expanded === index && (
                  <tr className="device-health-raw">
                    <td colSpan={columns.length}>
                      <div className="dhs-raw-actions">
                        <button type="button" className="btn ghost" onClick={() => void copyText(JSON.stringify(originals[index], null, 2))}>
                          Copy record
                        </button>
                      </div>
                      <pre>{JSON.stringify(originals[index], null, 2)}</pre>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

type SummaryRow = { key: string; value: ReactNode; tone?: "ok" | "warn" | "bad" };

function KeyValueTable({ record, timeZone, summary = [] }: { record: Record<string, unknown>; timeZone: string; summary?: SummaryRow[] }) {
  const entries = Object.entries(record);
  if (!entries.length && !summary.length) return <div className="device-health-empty">No fields.</div>;
  return (
    <div className="dhs-kv">
      {summary.map((row) => (
        <div className={`dhs-kv-row dhs-kv-summary${row.tone ? ` dhs-kv-${row.tone}` : ""}`} key={`summary:${row.key}`}>
          <span className="dhs-kv-key">{row.key}</span>
          <span className="dhs-kv-value">{row.value}</span>
        </div>
      ))}
      {entries.map(([key, value]) => (
        <div className="dhs-kv-row" key={key}>
          <span className="dhs-kv-key">{key.replace(/^attr\./, "")}{key.startsWith("attr.") && <span className="dhs-attr-tag">attr</span>}</span>
          <span className="dhs-kv-value">
            {/Time$|lastUpdate$/.test(key) && typeof value === "string" ? `${formatDeviceTime(value, timeZone)} (${value})` : cellText(value) || "—"}
          </span>
        </div>
      ))}
    </div>
  );
}

/**
 * Everything the tracking server holds for one IMEI over a window: every position with all
 * attributes (Teltonika IO, GSM, HDOP, voltages, CAN, alarms, raw hex when stored), every
 * event, the device record and the VIVI push-feed state. Nothing is filtered or whitelisted.
 */
export default function DeviceHealthStatusModal({ imei, from, to, silentAfterMs, timeZone, diagnostics, notificationFaults, onClose }: Props) {
  const [tab, setTab] = useState<Tab>("overview");
  const [fromInput, setFromInput] = useState(() => toLocalInput(from));
  const [toInput, setToInput] = useState(() => toLocalInput(to));
  const [window_, setWindow] = useState({ from, to });
  const [device, setDevice] = useState<TraccarDevice | null>(null);
  const [positions, setPositions] = useState<RawPosition[]>([]);
  const [events, setEvents] = useState<RawEvent[]>([]);
  const [feed, setFeed] = useState<DeviceFeedStatus | null>(null);
  const [feedHistory, setFeedHistory] = useState<RawPosition[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [live, setLive] = useState(true);
  const [lastLoadedAt, setLastLoadedAt] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const inFlight = useRef(false);
  const [readbackState, setReadbackState] = useState<"idle" | "sending" | "waiting">("idle");
  const mayReadServerIp = useMemo(() => canReadServerIp(), []);
  const maySendCommand = useMemo(() => canSendDeviceCommand(), []);

  const loadAll = useCallback(async (range: { from: string; to: string }) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setStatus("loading");
    setError("");
    try {
      const record = await loadDeviceRecord(imei);
      setDevice(record);
      if (!record) {
        setPositions([]);
        setEvents([]);
        setStatus("error");
        setError("This IMEI is not registered on the tracking server, so it has never been able to send data.");
        return;
      }
      const [rangePositions, rangeEvents, feedState] = await Promise.all([
        loadDevicePositions(record.id, range.from, range.to),
        loadDeviceEvents([record.id], range.from, range.to),
        loadDeviceFeedStatus(record.id)
      ]);
      setPositions(rangePositions);
      setEvents(rangeEvents);
      setFeed(feedState.feed);
      setFeedHistory(feedState.history);
      setStatus("ready");
      setLastLoadedAt(Date.now());
    } catch (err) {
      setStatus("error");
      setError(String((err as Error)?.message ?? err ?? "Load failed"));
    } finally {
      inFlight.current = false;
    }
  }, [imei]);

  /** Live mode: fetch only what arrived since the newest row and extend the window to now. */
  const refreshLive = useCallback(async () => {
    if (inFlight.current || !device) return;
    inFlight.current = true;
    try {
      const newest = Math.max(
        parseMs(window_.to) ?? 0,
        ...positions.map((row) => parseMs(row.serverTime) ?? 0)
      );
      const sinceIso = new Date(Math.max(parseMs(window_.from) ?? 0, newest - 60_000)).toISOString();
      const nowIso = new Date().toISOString();
      const [record, fresh, freshEvents, feedState] = await Promise.all([
        loadDeviceRecord(imei),
        loadDevicePositions(device.id, sinceIso, nowIso),
        loadDeviceEvents([device.id], sinceIso, nowIso),
        loadDeviceFeedStatus(device.id)
      ]);
      if (record) setDevice(record);
      setPositions((current) => mergeBy(current, fresh, positionKey));
      setEvents((current) => mergeBy(current, freshEvents, eventKey));
      setFeed(feedState.feed);
      setFeedHistory(feedState.history);
      setWindow((current) => ({ ...current, to: nowIso }));
      setToInput(toLocalInput(nowIso));
      setLastLoadedAt(Date.now());
    } finally {
      inFlight.current = false;
    }
  }, [device, imei, positions, window_]);

  useEffect(() => {
    void loadAll({ from, to });
  }, [loadAll, from, to]);

  useEffect(() => {
    const clock = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(clock);
  }, []);

  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      void refreshLive();
    }, LIVE_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [live, refreshLive]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const fromMs = parseMs(window_.from) ?? Date.now() - 3600_000;
  const toMs = parseMs(window_.to) ?? Date.now();
  const stats = useMemo(() => summarizeWindow(positions, events, fromMs, toMs), [positions, events, fromMs, toMs]);
  const latest = useMemo(
    () => [...positions].sort((a, b) => (parseMs(b.serverTime) ?? 0) - (parseMs(a.serverTime) ?? 0))[0] ?? null,
    [positions]
  );
  const gapThreshold = Math.max(5 * 60_000, (stats.avgIntervalSec ?? 60) * 1000 * 5);
  const gaps = useMemo(() => findSilentGaps(positions, fromMs, toMs, gapThreshold, now), [positions, fromMs, toMs, gapThreshold, now]);
  const health = classifyHealth({
    registered: Boolean(device),
    lastCommunication: device?.lastUpdate,
    lastPosition: latest?.serverTime,
    silentAfterMs,
    now
  });

  const flatPositions = useMemo(() => positions.map((row) => flattenRecord(row as Record<string, unknown>)), [positions]);
  const flatEvents = useMemo(() => events.map((row) => flattenRecord(row as Record<string, unknown>)), [events]);
  const flatFeed = useMemo(() => feedHistory.map((row) => flattenRecord(row as Record<string, unknown>)), [feedHistory]);
  const gapRows = useMemo(
    () => gaps.map((gap) => ({ from: new Date(gap.from).toISOString(), to: new Date(gap.to).toISOString(), duration: formatDuration(gap.durationMs), durationSec: Math.round(gap.durationMs / 1000) })),
    [gaps]
  );

  const tabData = (): { rows: Array<Record<string, unknown>>; originals: unknown[]; name: string } => {
    switch (tab) {
      case "events":
        return { rows: flatEvents, originals: events, name: "events" };
      case "gaps":
        return { rows: gapRows, originals: gapRows, name: "silent-gaps" };
      case "device":
        return { rows: device ? [flattenRecord(device as Record<string, unknown>)] : [], originals: device ? [device] : [], name: "device" };
      case "feed":
        return { rows: flatFeed, originals: feedHistory, name: "live-feed" };
      default:
        return { rows: flatPositions, originals: positions, name: "packets" };
    }
  };

  const exportCurrent = (format: "csv" | "json") => {
    const data = tab === "overview" ? { rows: flatPositions, originals: positions, name: "packets" } : tabData();
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    if (format === "csv") {
      downloadText(`device-health-${imei}-${data.name}-${stamp}.csv`, toCsv(data.rows), "text/csv;charset=utf-8");
    } else {
      downloadText(
        `device-health-${imei}-${data.name}-${stamp}.json`,
        JSON.stringify({ imei, from: window_.from, to: window_.to, exportedAt: new Date().toISOString(), rows: data.originals }, null, 2),
        "application/json"
      );
    }
  };

  const copyAll = () =>
    void copyText(JSON.stringify({ imei, from: window_.from, to: window_.to, device, feed, positions, events }, null, 2));

  const applyRange = () => {
    const nextFrom = fromLocalInput(fromInput);
    const nextTo = fromLocalInput(toInput);
    if (!nextFrom || !nextTo || Date.parse(nextFrom) >= Date.parse(nextTo)) {
      showToast("Pick a start time before the end time", "error");
      return;
    }
    setWindow({ from: nextFrom, to: nextTo });
    void loadAll({ from: nextFrom, to: nextTo });
  };

  const latestFlat = latest ? flattenRecord(latest as Record<string, unknown>) : {};

  const readServerIp = async () => {
    if (!mayReadServerIp || readbackState === "sending") return;
    setReadbackState("sending");
    const result = await requestServerConfigReadback(imei, stats.protocols[0] ?? (latest?.protocol ? String(latest.protocol) : undefined));
    if (!result.ok) {
      setReadbackState("idle");
      showToast(result.error || "Read server IP failed", "error");
      return;
    }
    setReadbackState("waiting");
    setLive(true);
    showToast(
      result.queued
        ? "Device is offline: the command is queued and runs when it reconnects."
        : "Command sent. The reply appears here within about a minute.",
      "success"
    );
    window.setTimeout(() => void refreshLive(), 10_000);
  };
  const lastCommMs = parseMs(device?.lastUpdate);
  const one = (value: number | null, unit = "") => (value === null ? "—" : `${value.toFixed(1)}${unit}`);
  // Health and window figures that are not fields of the latest packet; shown at the top of its field list.
  const summaryRows: SummaryRow[] = [
    { key: "health", value: HEALTH_STATE_LABEL[health], tone: health === "online" ? "ok" : health === "delayed" ? "warn" : "bad" },
    { key: "server status", value: String(device?.status ?? "—") },
    {
      key: "last communication",
      value: `${formatDeviceTime(device?.lastUpdate, timeZone)}${lastCommMs === null ? "" : ` (${formatDuration(now - lastCommMs)} ago, incl. heartbeats/logins)`}`
    },
    {
      key: "packets in range",
      value: (
        <>
          {stats.packets.toLocaleString()} <TrendBadge trend={stats.rateTrend} title="Packet rate" /> ({stats.packetsFirstHalf} → {stats.packetsSecondHalf}, 1st → 2nd half)
        </>
      )
    },
    { key: "avg interval", value: stats.avgIntervalSec === null ? "—" : `${stats.avgIntervalSec}s`, tone: stats.avgIntervalSec !== null && stats.avgIntervalSec > 120 ? "warn" : undefined },
    { key: "max gap", value: formatDuration(stats.maxGapSec === null ? null : stats.maxGapSec * 1000) },
    { key: "avg delay (server − fix)", value: stats.avgDelaySec === null ? "—" : `${stats.avgDelaySec}s`, tone: stats.avgDelaySec !== null && stats.avgDelaySec > 60 ? "warn" : undefined },
    { key: "invalid GPS fixes", value: String(stats.invalidFixes), tone: stats.invalidFixes ? "warn" : undefined },
    { key: "avg satellites", value: one(stats.satellites.avg) },
    {
      key: "GSM signal trend",
      value: (
        <>
          {one(stats.signal.first)} → {one(stats.signal.second)} <TrendBadge trend={stats.signalTrend} title="GSM signal" />
        </>
      )
    },
    {
      key: "ext. power trend",
      value: (
        <>
          {one(stats.power.first, " V")} → {one(stats.power.second, " V")} <TrendBadge trend={stats.powerTrend} title="External power" /> · min {one(stats.power.min, " V")}
        </>
      ),
      tone: stats.power.min !== null && stats.power.min < 9 ? "bad" : undefined
    },
    {
      key: "server port",
      value: (() => {
        const protocol = stats.protocols[0] ?? latest?.protocol;
        const port = protocolPort(protocol);
        return port === null ? "—" : `${port} (${String(protocol)})`;
      })()
    },
    {
      key: "configured server (readback)",
      value: stats.serverConfig
        ? `${stats.serverConfig.host}${stats.serverConfig.port === null ? "" : `:${stats.serverConfig.port}`} · replied ${formatDeviceTime(stats.serverConfig.at, timeZone)}`
        : readbackState === "waiting"
          ? "Waiting for the device to reply…"
          : mayReadServerIp
            ? "Not read in this window — use Read server IP"
            : "Not read in this window"
    },
    {
      key: "SIM ICCID",
      value: stats.iccid ?? extractIccid(device?.attributes as Record<string, unknown> | undefined) ?? "Not reported in this window"
    },
    { key: "model", value: String(device?.model ?? "") || "—" },
    { key: "SIM", value: String(device?.phone ?? "") || "—" },
    {
      key: "VIVI live feed",
      value: feed
        ? `${feed.socket ? "Socket connected" : feed.lastForwardAt ? "Forwarding" : "Idle"}${feed.lastForwardAt ? ` · last forward ${formatDeviceTime(feed.lastForwardAt, timeZone)}` : feed.lastSocketAt ? ` · last socket ${formatDeviceTime(feed.lastSocketAt, timeZone)}` : ""}`
        : "Not available"
    }
  ];
  const ageSec = lastLoadedAt ? Math.round((now - lastLoadedAt) / 1000) : null;

  return (
    <div className="assets-add-modal" role="dialog" aria-modal="true" aria-label={`Device health ${imei}`}>
      <div className="assets-add-card device-health-card dhs-modal-card">
        <div className="assets-add-header">
          <div className="assets-add-title">
            IMEI {imei}
            <span className={`dhs-state dhs-state-${health}`}>{HEALTH_STATE_LABEL[health]}</span>
          </div>
          <div className="assets-add-actions">
            <label className="dhs-live-toggle" title="Fetch new packets every 30 s and extend the window to now">
              <input type="checkbox" checked={live} onChange={(event) => setLive(event.target.checked)} /> Live
            </label>
            <span className="device-health-refresh">
              {status === "loading" ? "Loading…" : ageSec === null ? "" : `Updated ${ageSec}s ago`}
            </span>
            {mayReadServerIp && (
              <button
                type="button"
                className="btn ghost"
                disabled={!device || readbackState === "sending"}
                onClick={() => void readServerIp()}
                title="Ask the device which server IP and port it is set to (Teltonika, GT06)"
              >
                {readbackState === "sending" ? "Sending…" : "Read server IP"}
              </button>
            )}
            <button type="button" className="btn ghost" onClick={() => void (live ? refreshLive() : loadAll(window_))}>
              Refresh
            </button>
            <button type="button" className="btn ghost" onClick={onClose}>
              Close
            </button>
          </div>
        </div>

        <div className="assets-add-body device-health-body">
          <div className="dhs-modal-toolbar">
            <label>
              From <input type="datetime-local" value={fromInput} onChange={(event) => setFromInput(event.target.value)} />
            </label>
            <label>
              To <input type="datetime-local" value={toInput} onChange={(event) => setToInput(event.target.value)} />
            </label>
            <button type="button" className="btn" onClick={applyRange}>
              Load range
            </button>
            <input
              className="dhs-search"
              placeholder="Search any field or value (e.g. io239, alarm, 7878)"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <button type="button" className="btn ghost" onClick={() => exportCurrent("csv")}>
              Export CSV
            </button>
            <button type="button" className="btn ghost" onClick={() => exportCurrent("json")}>
              Export JSON
            </button>
            <button type="button" className="btn ghost" onClick={copyAll}>
              Copy JSON
            </button>
          </div>

          <div className="dhs-tabs" role="tablist">
            {TABS.filter((item) => item.key !== "commands" || maySendCommand).map((item) => {
              const count =
                item.key === "positions" ? positions.length : item.key === "events" ? events.length : item.key === "gaps" ? gaps.length : item.key === "feed" ? feedHistory.length : null;
              return (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={tab === item.key}
                  className={`dhs-tab${tab === item.key ? " is-active" : ""}`}
                  onClick={() => setTab(item.key)}
                >
                  {item.label}
                  {count !== null && <span className="dhs-tab-count">{count.toLocaleString()}</span>}
                </button>
              );
            })}
          </div>

          {error && <div className="device-health-error">⚠ {error}</div>}

          <div className="dhs-tab-body">
            {tab === "commands" && device && <DeviceCommandsPanel imei={imei} deviceId={device.id} timeZone={timeZone} />}
            {tab === "overview" && (
              <div className="dhs-overview">
                {notificationFaults?.length ? (
                  <div className="dhs-section">
                    <div className="dhs-section-title">Event faults</div>
                    <div className="device-health-error">
                      {notificationFaults.map((fault) => (
                        <div key={fault.id}>{describeNotificationFault(fault)}</div>
                      ))}
                    </div>
                  </div>
                ) : null}
                <div className="dhs-section">
                  <div className="dhs-section-title">Events in range</div>
                  {Object.keys(stats.eventTypes).length ? (
                    <div className="dhs-chips">
                      {Object.entries(stats.eventTypes)
                        .sort((a, b) => b[1] - a[1])
                        .map(([type, count]) => (
                          <span key={type} className="dhs-chip">
                            {type} <b>{count}</b>
                          </span>
                        ))}
                    </div>
                  ) : (
                    <div className="dhs-muted">No events in this range.</div>
                  )}
                </div>


                {diagnostics && (
                  <div className="dhs-section">
                    <div className="dhs-section-title">Diagnostics (installer view)</div>
                    {DIAG_GROUPS.map((group) => (
                      <div className="dhs-kv" key={group}>
                        <div className="dhs-kv-row dhs-kv-summary">
                          <span className="dhs-kv-key">{DIAG_GROUP_LABEL[group]}</span>
                          <span className="dhs-kv-value" />
                        </div>
                        {DIAG_FIELDS.filter((field) => field.group === group).map((field) => {
                          const value = diagnostics[field.key];
                          const tone = value.tone === "good" ? "ok" : value.tone === "warn" || value.tone === "bad" ? value.tone : "";
                          return (
                            <div className={`dhs-kv-row${tone ? ` dhs-kv-${tone}` : ""}${value.tone === "na" ? " dhs-kv-na" : ""}`} key={field.key} title={field.help}>
                              <span className="dhs-kv-key">{field.label}</span>
                              <span className="dhs-kv-value">{value.text}</span>
                            </div>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                )}

                <div className="dhs-section">
                  <div className="dhs-section-title">Device status and latest packet — every field</div>
                  <KeyValueTable record={latestFlat} timeZone={timeZone} summary={summaryRows} />
                </div>
              </div>
            )}

            {tab === "positions" && (
              <RawTable
                rows={flatPositions}
                originals={positions}
                search={search}
                timeZone={timeZone}
                emptyText={status === "loading" ? "Loading packets…" : "No packets from this device in the selected range."}
              />
            )}
            {tab === "events" && (
              <RawTable
                rows={flatEvents}
                originals={events}
                search={search}
                timeZone={timeZone}
                emptyText={status === "loading" ? "Loading events…" : "No events in the selected range."}
              />
            )}
            {tab === "gaps" && (
              <>
                <div className="dhs-muted">Periods of at least {formatDuration(gapThreshold)} with no packet (5× the average interval, minimum 5 min).</div>
                <RawTable rows={gapRows} originals={gapRows} search={search} timeZone={timeZone} emptyText="No silent gaps in the selected range." />
              </>
            )}
            {tab === "device" && (device ? <KeyValueTable record={flattenRecord(device as Record<string, unknown>)} timeZone={timeZone} /> : <div className="device-health-empty">Not registered on the tracking server.</div>)}
            {tab === "feed" && (
              <>
                <RawTable rows={flatFeed} originals={feedHistory} search={search} timeZone={timeZone} emptyText="No live-feed packets for this device." />
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
