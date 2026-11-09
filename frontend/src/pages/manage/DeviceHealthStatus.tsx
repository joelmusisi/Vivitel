import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import DeviceHealthStatusModal, { TrendBadge, downloadText } from "../../components/DeviceHealthStatusModal";
import { getSiteTimeZoneSettings, resolveTimeZoneForSite, SITE_TIME_ZONE_SETTINGS_UPDATED_EVENT } from "../../utils/api";
import { readActiveSiteName } from "../../utils/tenantContext";
import { readActiveRegionServer } from "../../utils/regionServers";
import {
  HEALTH_STATE_LABEL,
  NO_SITE_LABEL,
  SILENT_THRESHOLDS,
  POWER_KEYS,
  SATELLITE_KEYS,
  SIGNAL_KEYS,
  BATTERY_KEYS,
  classifyHealth,
  compareCells,
  extractIccid,
  protocolPort,
  formatDeviceTime,
  formatDuration,
  imeiMatchesTokens,
  parseImeiList,
  parseMs,
  summarizeSites,
  summarizeWindow,
  toCsv,
  type HealthState,
  type RawPosition,
  type WindowStats
} from "../../utils/deviceHealthStatus";
import {
  loadDeviceEvents,
  loadDevicePositions,
  loadFleetDevices,
  loadAssetImeis,
  loadNotificationFaults,
  runLimited,
  type FleetDeviceRow
} from "../../utils/deviceHealthStatusApi";
import type { NotificationFault } from "../../utils/traccarNotificationFaults";
import { showToast } from "../../utils/toast";
import {
  DIAG_FIELDS,
  DIAG_GROUPS,
  DIAG_GROUP_LABEL,
  buildDiagnostics,
  diagnosticsCsv,
  type DiagGroup,
  type DiagKey,
  type Diagnostics
} from "../../utils/deviceDiagnostics";
import "../../components/DeviceHealthModal.css";
import "../../components/DeviceHealthStatusModal.css";
import "./DeviceHealthStatus.css";
import "../../index.css";

const LIST_REFRESH_MS = 60_000;
const ALL_SITES = "__all__";
const PAGE_SIZES = [25, 50, 100];
const STATS_CONCURRENCY = 3;

const RANGE_PRESETS: Array<{ label: string; ms: number }> = [
  { label: "1h", ms: 3600_000 },
  { label: "6h", ms: 6 * 3600_000 },
  { label: "24h", ms: 24 * 3600_000 },
  { label: "3d", ms: 3 * 24 * 3600_000 },
  { label: "7d", ms: 7 * 24 * 3600_000 }
];

type StatusFilter = "all" | HealthState;
type DiagSortKey = `diag:${DiagKey}`;
type SortKey =
  | DiagSortKey
  | "imei"
  | "health"
  | "connection"
  | "protocol"
  | "iccid"
  | "port"
  | "serverIp"
  | "lastCommunication"
  | "lastPacket"
  | "lastFix"
  | "satellites"
  | "signal"
  | "power"
  | "battery"
  | "packets"
  | "interval"
  | "maxGap"
  | "events";

/** Diagnostics column groups shown (per browser; all on by default). */
const DIAG_GROUPS_STORAGE_KEY = "vivi.deviceHealthStatus.diagGroups";
const BASE_COLUMN_COUNT = 19;

const readDiagGroups = (): DiagGroup[] => {
  try {
    const raw = window.localStorage.getItem(DIAG_GROUPS_STORAGE_KEY);
    if (!raw) return DIAG_GROUPS;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? DIAG_GROUPS.filter((group) => parsed.includes(group)) : DIAG_GROUPS;
  } catch {
    return DIAG_GROUPS;
  }
};

type StatsEntry = { state: "loading" } | { state: "ready"; stats: WindowStats } | { state: "error" };

/** ICCID from the newest packet, else the newest one seen in the window, else the device record. */
const iccidOf = (row: FleetDeviceRow, stats?: WindowStats | null) =>
  extractIccid(row.position?.attributes) ?? stats?.iccid ?? extractIccid(row.device?.attributes as Record<string, unknown> | undefined);

const HEALTH_ORDER: Record<HealthState, number> = { silent: 0, never: 1, unregistered: 2, delayed: 3, online: 4 };

const toLocalInput = (ms: number) => {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

const attrNum = (position: RawPosition | null, keys: string[]): number | null => {
  for (const key of keys) {
    const value = position?.attributes?.[key];
    if (value === null || value === undefined || value === "") continue;
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
};

type ListRow = FleetDeviceRow & {
  health: HealthState;
  diag: Diagnostics;
  lastCommunicationMs: number | null;
  lastPacketMs: number | null;
  lastFixMs: number | null;
};

/**
 * Control / Config admin / Device Health Status.
 * One row per IMEI (all sites, assigned or server-only): is the device talking to the server, how often, and
 * with what signal / power. "More" opens every raw packet and event for the selected window.
 */
/** The list refreshes every minute; the notification check does not need to. */
const NOTIFICATION_CHECK_MS = 10 * 60_000;

export default function DeviceHealthStatus() {
  const [notificationFaults, setNotificationFaults] = useState<Map<string, NotificationFault[]>>(() => new Map());
  const notificationCheck = useRef({ at: 0, run: 0 });
  const [imeis, setImeis] = useState<string[]>([]);
  const [fleet, setFleet] = useState<FleetDeviceRow[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [lastLoadedAt, setLastLoadedAt] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const [timeZone, setTimeZone] = useState("Africa/Nairobi");
  const [serverReachable, setServerReachable] = useState(true);

  const [rangeFromInput, setRangeFromInput] = useState(() => toLocalInput(Date.now() - 24 * 3600_000));
  const [rangeToInput, setRangeToInput] = useState(() => toLocalInput(Date.now()));
  const [range, setRange] = useState(() => ({ from: new Date(Date.now() - 24 * 3600_000).toISOString(), to: new Date().toISOString() }));

  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [silentAfterMs, setSilentAfterMs] = useState(SILENT_THRESHOLDS[1].ms);
  const [quickSearch, setQuickSearch] = useState("");
  const [bulkTokens, setBulkTokens] = useState<string[]>([]);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkDraft, setBulkDraft] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "health", dir: 1 });
  const [pageSize, setPageSize] = useState(PAGE_SIZES[1]);
  const [page, setPage] = useState(0);
  const [stats, setStats] = useState<Record<string, StatsEntry>>({});
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [modalImei, setModalImei] = useState<string | null>(null);
  const [siteFilter, setSiteFilter] = useState(ALL_SITES);
  const [groupBySite, setGroupBySite] = useState(true);
  const [diagGroups, setDiagGroups] = useState<DiagGroup[]>(readDiagGroups);
  const diagFields = useMemo(() => DIAG_FIELDS.filter((field) => diagGroups.includes(field.group)), [diagGroups]);
  const toggleDiagGroup = (group: DiagGroup) =>
    setDiagGroups((current) => {
      const next = current.includes(group)
        ? current.filter((item) => item !== group)
        : DIAG_GROUPS.filter((item) => item === group || current.includes(item));
      try {
        window.localStorage.setItem(DIAG_GROUPS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Per-browser preference only.
      }
      return next;
    });
  // Each regional site (US, ZA, UK, …) only reads its own server's devices.
  const server = useMemo(() => readActiveRegionServer(), []);
  const statsRangeKey = useRef("");
  const loadInFlight = useRef(false);

  const loadList = useCallback(async (options?: { force?: boolean }) => {
    if (loadInFlight.current) return;
    loadInFlight.current = true;
    try {
      const { imeis: assetImeis, siteByImei, cameraRows, assetByImei } = await loadAssetImeis({ force: options?.force });
      // Show asset IMEIs straight away; server-only devices and status fill in when the tracking server answers.
      setFleet((current) =>
        current.length
          ? current
          : [
              ...assetImeis.map((imei) => ({
                imei,
                onAsset: true,
                site: siteByImei.get(imei) || NO_SITE_LABEL,
                device: null,
                position: null,
                asset: assetByImei.get(imei) ?? null
              })),
              ...cameraRows
            ]
      );
      const result = await loadFleetDevices(assetImeis, siteByImei, cameraRows, assetByImei);
      setImeis(result.rows.map((row) => row.imei));
      setFleet(result.rows);
      setServerReachable(result.serverReachable);
      setStatus("ready");
      setLastLoadedAt(Date.now());
      if (result.serverReachable && (options?.force || Date.now() - notificationCheck.current.at >= NOTIFICATION_CHECK_MS)) {
        notificationCheck.current.at = Date.now();
        const run = (notificationCheck.current.run += 1);
        void loadNotificationFaults(result.rows)
          .then((faults) => {
            if (run === notificationCheck.current.run) setNotificationFaults(faults);
          })
          .catch(() => undefined);
      }
    } catch {
      setStatus("error");
    } finally {
      loadInFlight.current = false;
    }
  }, []);

  // Not filtered by site: only a tenant change (org ribbon) or edited assets reload the list.
  useEffect(() => {
    void loadList();
    const onChange = () => void loadList({ force: true });
    window.addEventListener("vivi:orgchange", onChange);
    window.addEventListener("vivi:assetschange", onChange);
    return () => {
      window.removeEventListener("vivi:orgchange", onChange);
      window.removeEventListener("vivi:assetschange", onChange);
    };
  }, [loadList]);

  useEffect(() => {
    const syncZone = async () => {
      const settings = await getSiteTimeZoneSettings().catch(() => null);
      setTimeZone(resolveTimeZoneForSite(readActiveSiteName(), settings) || "Africa/Nairobi");
    };
    void syncZone();
    window.addEventListener(SITE_TIME_ZONE_SETTINGS_UPDATED_EVENT, syncZone);
    window.addEventListener("vivi:contextchange", syncZone);
    return () => {
      window.removeEventListener(SITE_TIME_ZONE_SETTINGS_UPDATED_EVENT, syncZone);
      window.removeEventListener("vivi:contextchange", syncZone);
    };
  }, []);

  useEffect(() => {
    const clock = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(clock);
  }, []);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden" || modalImei) return;
      void loadList();
    }, LIST_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [autoRefresh, loadList, modalImei]);

  const rows: ListRow[] = useMemo(
    () =>
      fleet.map((row) => {
        const diag = buildDiagnostics(
          {
            imei: row.imei,
            site: row.site,
            asset: row.asset,
            device: row.device as unknown as Record<string, unknown> | null,
            position: row.position,
            gpsiot: row.gpsiot,
            positionSpeedKph: row.source === "cmsv6",
            now
          },
          timeZone
        );
        // GPS IoT units have no Traccar record: their own status time counts as communication.
        const sideCommsMs = !row.device && row.gpsiot && typeof diag.commsLog.sort === "number" ? diag.commsLog.sort : null;
        const lastCommunicationMs = parseMs(row.device?.lastUpdate) ?? sideCommsMs;
        const lastPacketMs = parseMs(row.position?.serverTime);
        return {
          ...row,
          diag,
          lastCommunicationMs,
          lastPacketMs,
          lastFixMs: parseMs(row.position?.fixTime),
          health: classifyHealth({
            // Server unreachable: unknown devices read as "never seen", not "not on server".
            registered: Boolean(row.device || row.gpsiot) || !serverReachable,
            lastCommunication: lastCommunicationMs,
            lastPosition: lastPacketMs,
            silentAfterMs,
            now
          })
        };
      }),
    [fleet, silentAfterMs, now, serverReachable, timeZone]
  );

  const sites = useMemo(() => summarizeSites(rows), [rows]);
  const siteRows = useMemo(
    () => (siteFilter === ALL_SITES ? rows : rows.filter((row) => row.site === siteFilter)),
    [rows, siteFilter]
  );
  // A site that disappears (tenant change, asset moved) falls back to all sites.
  useEffect(() => {
    if (siteFilter !== ALL_SITES && status === "ready" && !sites.some((entry) => entry.site === siteFilter)) setSiteFilter(ALL_SITES);
  }, [sites, siteFilter, status]);

  const counts = useMemo(() => {
    const out: Record<StatusFilter, number> = { all: siteRows.length, online: 0, delayed: 0, silent: 0, never: 0, unregistered: 0 };
    for (const row of siteRows) out[row.health] += 1;
    return out;
  }, [siteRows]);

  const filtered = useMemo(() => {
    const quick = quickSearch.replace(/\D+/g, "");
    return siteRows.filter(
      (row) =>
        (statusFilter === "all" || row.health === statusFilter) &&
        imeiMatchesTokens(row.imei, bulkTokens) &&
        (!quick || row.imei.includes(quick))
    );
  }, [siteRows, statusFilter, bulkTokens, quickSearch]);

  const sortValue = useCallback(
    (row: ListRow, key: SortKey): unknown => {
      if (key.startsWith("diag:")) return row.diag[key.slice(5) as DiagKey]?.sort ?? null;
      const entry = stats[row.imei];
      const ready = entry?.state === "ready" ? entry.stats : null;
      switch (key) {
        case "imei": return row.imei;
        case "health": return HEALTH_ORDER[row.health];
        case "connection": return String(row.device?.status ?? "");
        case "protocol": return String(row.position?.protocol ?? "");
        case "iccid": return iccidOf(row, ready);
        case "port": return ready?.serverConfig?.port ?? protocolPort(row.position?.protocol);
        case "serverIp": return ready?.serverConfig?.host ?? null;
        case "lastCommunication": return row.lastCommunicationMs;
        case "lastPacket": return row.lastPacketMs;
        case "lastFix": return row.lastFixMs;
        case "satellites": return attrNum(row.position, SATELLITE_KEYS);
        case "signal": return attrNum(row.position, SIGNAL_KEYS);
        case "power": return attrNum(row.position, POWER_KEYS);
        case "battery": return attrNum(row.position, BATTERY_KEYS);
        case "packets": return ready?.packets ?? null;
        case "interval": return ready?.avgIntervalSec ?? null;
        case "maxGap": return ready?.maxGapSec ?? null;
        case "events": return ready?.events ?? null;
      }
      return null;
    },
    [stats]
  );

  // Grouped: site order first (as in the site list), then the chosen column within each site.
  const siteOrder = useMemo(() => new Map(sites.map((entry, index) => [entry.site, index])), [sites]);
  const sorted = useMemo(
    () =>
      [...filtered].sort(
        (a, b) =>
          (groupBySite ? (siteOrder.get(a.site) ?? 0) - (siteOrder.get(b.site) ?? 0) : 0) ||
          sort.dir * compareCells(sortValue(a, sort.key), sortValue(b, sort.key)) ||
          a.imei.localeCompare(b.imei)
      ),
    [filtered, sort, sortValue, groupBySite, siteOrder]
  );
  const filteredBySite = useMemo(() => summarizeSites(filtered), [filtered]);

  const pageCount = Math.max(1, Math.ceil(sorted.length / pageSize));
  const safePage = Math.min(page, pageCount - 1);
  const visible = sorted.slice(safePage * pageSize, safePage * pageSize + pageSize);

  useEffect(() => setPage(0), [statusFilter, bulkTokens, quickSearch, pageSize, siteFilter, groupBySite]);

  // Range statistics for the visible rows only (each is one positions read + one events read).
  const visibleKey = visible.map((row) => row.imei).join(",");
  useEffect(() => {
    const key = `${range.from}|${range.to}`;
    const rangeChanged = statsRangeKey.current !== key;
    statsRangeKey.current = key;
    const known = rangeChanged ? {} : stats;
    // Standalone CMSV6 cameras have no tracking-server history to read.
    const pending = visible.filter((row) => row.device && row.source !== "cmsv6" && !known[row.imei]);
    if (rangeChanged) setStats({});
    if (!pending.length) return;
    // In-flight reads keep running when the page or sort changes; results for an old range are dropped.
    const cancelled = () => statsRangeKey.current !== key;
    setStats((current) => {
      const next = { ...current };
      for (const row of pending) next[row.imei] = { state: "loading" };
      return next;
    });
    const fromMs = Date.parse(range.from);
    const toMs = Date.parse(range.to);
    void (async () => {
      const events = await loadDeviceEvents(pending.map((row) => row.device!.id), range.from, range.to);
      const eventsByDevice = new Map<number, typeof events>();
      for (const event of events) {
        const id = Number(event.deviceId);
        eventsByDevice.set(id, [...(eventsByDevice.get(id) ?? []), event]);
      }
      await runLimited(
        pending,
        STATS_CONCURRENCY,
        async (row) => {
          try {
            const positions = await loadDevicePositions(row.device!.id, range.from, range.to);
            if (cancelled()) return;
            const windowStats = summarizeWindow(positions, eventsByDevice.get(Number(row.device!.id)) ?? [], fromMs, toMs);
            setStats((current) => ({ ...current, [row.imei]: { state: "ready", stats: windowStats } }));
          } catch {
            if (!cancelled()) setStats((current) => ({ ...current, [row.imei]: { state: "error" } }));
          }
        },
        cancelled
      );
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleKey, range.from, range.to]);

  const applyRange = (fromInput = rangeFromInput, toInput = rangeToInput) => {
    const fromMs = Date.parse(fromInput);
    const toMs = Date.parse(toInput);
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs >= toMs) {
      showToast("Pick a start time before the end time", "error");
      return;
    }
    setRange({ from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString() });
  };

  const applyPreset = (ms: number) => {
    const end = Date.now();
    const fromInput = toLocalInput(end - ms);
    const toInput = toLocalInput(end);
    setRangeFromInput(fromInput);
    setRangeToInput(toInput);
    setRange({ from: new Date(end - ms).toISOString(), to: new Date(end).toISOString() });
  };

  const applyBulk = () => {
    const { imeis: tokens, rejected } = parseImeiList(bulkDraft);
    if (!tokens.length) {
      showToast("Paste at least one IMEI", "error");
      return;
    }
    setBulkTokens(tokens);
    setBulkOpen(false);
    const known = new Set(imeis);
    const outOfScope = tokens.filter((token) => token.length >= 14 && !known.has(token)).length;
    showToast(
      `Bulk IMEI filter: ${tokens.length} value${tokens.length === 1 ? "" : "s"}` +
        (rejected.length ? ` · ${rejected.length} ignored (not IMEIs)` : "") +
        (outOfScope ? ` · ${outOfScope} not found on assets or the server` : ""),
      "info"
    );
  };

  const exportList = () => {
    const out = sorted.map((row) => {
      const entry = stats[row.imei];
      const ready = entry?.state === "ready" ? entry.stats : null;
      return {
        server: server.id.toUpperCase(),
        site: row.site,
        imei: row.imei,
        onAsset: row.onAsset ? "yes" : "server only",
        health: HEALTH_STATE_LABEL[row.health],
        connection: row.device?.status ?? "",
        protocol: row.position?.protocol ?? "",
        serverIpSet: ready?.serverConfig?.host ?? "",
        serverPort: ready?.serverConfig?.port ?? protocolPort(row.position?.protocol) ?? "",
        simIccid: iccidOf(row, ready) ?? "",
        lastCommunication: row.device?.lastUpdate ?? "",
        lastPacket: row.position?.serverTime ?? "",
        lastFix: row.position?.fixTime ?? "",
        gpsValid: row.position?.valid ?? "",
        satellites: attrNum(row.position, SATELLITE_KEYS) ?? "",
        gsmSignal: attrNum(row.position, SIGNAL_KEYS) ?? "",
        externalPowerV: attrNum(row.position, POWER_KEYS) ?? "",
        batteryV: attrNum(row.position, BATTERY_KEYS) ?? "",
        packetsInRange: ready?.packets ?? "",
        avgIntervalSec: ready?.avgIntervalSec ?? "",
        maxGapSec: ready?.maxGapSec ?? "",
        eventsInRange: ready?.events ?? "",
        rangeFrom: range.from,
        rangeTo: range.to,
        ...diagnosticsCsv(row.diag)
      };
    });
    downloadText(`device-health-status-${new Date().toISOString().slice(0, 16).replace(/:/g, "")}.csv`, toCsv(out), "text/csv;charset=utf-8");
  };

  const header = (key: SortKey, label: string, help?: string, className?: string) => (
    <th
      onClick={() => setSort((current) => (current.key === key ? { key, dir: current.dir === 1 ? -1 : 1 } : { key, dir: key === "health" || key === "imei" ? 1 : -1 }))}
      title={help ? `${help} — click to sort` : "Click to sort"}
      className={[sort.key === key ? "is-sorted" : "", className ?? ""].filter(Boolean).join(" ") || undefined}
    >
      {label}
      {sort.key === key ? (sort.dir === 1 ? " ▲" : " ▼") : ""}
    </th>
  );

  const age = (ms: number | null) => (ms === null ? "" : `${formatDuration(now - ms)} ago`);
  const loadedAgo = lastLoadedAt ? formatDuration(now - lastLoadedAt) : null;
  // Bottom ribbon: status counts, then the latest activity (newest communication first, then the longest silent).
  const tickerItems = useMemo(() => {
    const items: Array<{ text: string; filter?: StatusFilter; imei?: string; tone?: "up" | "down" }> = (
      ["all", "online", "delayed", "silent", "never", "unregistered"] as StatusFilter[]
    ).map((key) => ({ text: `${key === "all" ? "All" : HEALTH_STATE_LABEL[key]} ${counts[key].toLocaleString()}`, filter: key }));
    const describe = (row: ListRow) => {
      const power = attrNum(row.position, POWER_KEYS);
      const signal = attrNum(row.position, SIGNAL_KEYS);
      const last = Math.max(row.lastCommunicationMs ?? 0, row.lastPacketMs ?? 0);
      return [
        row.imei,
        HEALTH_STATE_LABEL[row.health],
        last ? `${formatDuration(now - last)} ago` : "",
        row.position?.protocol ? String(row.position.protocol) : "",
        power !== null ? `${power.toFixed(1)} V` : "",
        signal !== null ? `GSM ${signal}` : ""
      ]
        .filter(Boolean)
        .join(" · ");
    };
    const latestActive = siteRows
      .filter((row) => row.health === "online")
      .sort((a, b) => (b.lastCommunicationMs ?? 0) - (a.lastCommunicationMs ?? 0))
      .slice(0, 12);
    const silent = siteRows
      .filter((row) => row.health === "silent")
      .sort((a, b) => (a.lastCommunicationMs ?? 0) - (b.lastCommunicationMs ?? 0))
      .slice(0, 8);
    for (const row of latestActive) items.push({ text: `▲ ${describe(row)}`, imei: row.imei, tone: "up" });
    for (const row of silent) items.push({ text: `▼ ${describe(row)}`, imei: row.imei, tone: "down" });
    return items;
  }, [siteRows, counts, now]);

  const filterChips: Array<{ key: StatusFilter; label: string }> = [
    { key: "all", label: "All" },
    { key: "online", label: HEALTH_STATE_LABEL.online },
    { key: "delayed", label: HEALTH_STATE_LABEL.delayed },
    { key: "silent", label: HEALTH_STATE_LABEL.silent },
    { key: "never", label: HEALTH_STATE_LABEL.never },
    { key: "unregistered", label: HEALTH_STATE_LABEL.unregistered }
  ];

  return (
    <div className="page admin-page dhs-page">
      <div className="admin-topbar">
        <div>
          <div className="admin-title">Device Health Status</div>
          <div className="admin-path">Control / Config admin / Device Health Status</div>
        </div>
        <span className="dhs-server-chip" title={`Devices on ${server.host}. Each regional server lists only its own devices.`}>
          <span className="dhs-server-chip-label">Server</span>
          {server.id.toUpperCase()}
          <span className="dhs-server-chip-host">{server.host}</span>
        </span>
        <div className="admin-actions">
          <label className="dhs-live-toggle" title="Reload the device list every minute">
            <input type="checkbox" checked={autoRefresh} onChange={(event) => setAutoRefresh(event.target.checked)} /> Auto-refresh
          </label>
          <span className="device-health-refresh">{status === "loading" ? "Loading…" : loadedAgo ? `Updated ${loadedAgo} ago` : ""}</span>
          <button type="button" className="admin-btn ghost" onClick={() => void loadList({ force: true })}>
            Refresh
          </button>
          <button type="button" className="admin-btn ghost" onClick={exportList} disabled={!sorted.length}>
            Export CSV
          </button>
        </div>
      </div>

      {!serverReachable && (
        <div className="device-health-error">
          ⚠ The tracking server did not answer. All asset IMEIs are still listed; their communication status is unknown until it
          responds (auto-refresh retries every minute).
        </div>
      )}

      {notificationFaults.size > 0 && (
        <div className="device-health-error">
          ⚠ {notificationFaults.size} {notificationFaults.size === 1 ? "device has" : "devices have"} a notification with an invalid
          delivery channel. The tracking server throws an error when it fires, and a Status Online notification drops the device
          straight after login. Flagged devices are marked in the list; open one to see which notification.
        </div>
      )}

      <section className="admin-panel">
        <div className="dhs-filter-bar">
          <div className="dhs-filter-group">
            <span className="dhs-filter-label">Data window</span>
            <input type="datetime-local" value={rangeFromInput} onChange={(event) => setRangeFromInput(event.target.value)} aria-label="From" />
            <span className="dhs-muted">to</span>
            <input type="datetime-local" value={rangeToInput} onChange={(event) => setRangeToInput(event.target.value)} aria-label="To" />
            <button type="button" className="admin-btn" onClick={() => applyRange()}>
              Apply
            </button>
            <div className="dhs-presets">
              {RANGE_PRESETS.map((preset) => (
                <button key={preset.label} type="button" className="dhs-preset" onClick={() => applyPreset(preset.ms)}>
                  {preset.label}
                </button>
              ))}
            </div>
          </div>
          <div className="dhs-filter-group">
            <span className="dhs-filter-label">Site</span>
            <select className="admin-select" value={siteFilter} onChange={(event) => setSiteFilter(event.target.value)}>
              <option value={ALL_SITES}>All sites ({rows.length.toLocaleString()})</option>
              {sites.map((entry) => (
                <option key={entry.site} value={entry.site}>
                  {entry.site} ({entry.total.toLocaleString()})
                </option>
              ))}
            </select>
            <label className="dhs-live-toggle" title="Show devices in a section per site">
              <input type="checkbox" checked={groupBySite} onChange={(event) => setGroupBySite(event.target.checked)} /> Group by site
            </label>
          </div>
          <div className="dhs-filter-group" title="Installer Diagnostics columns (N/A where the device source does not report the value)">
            <span className="dhs-filter-label">Diagnostics</span>
            {DIAG_GROUPS.map((group) => (
              <label key={group} className="dhs-live-toggle">
                <input type="checkbox" checked={diagGroups.includes(group)} onChange={() => toggleDiagGroup(group)} /> {DIAG_GROUP_LABEL[group]}
              </label>
            ))}
          </div>
          <div className="dhs-filter-group">
            <span className="dhs-filter-label">Status</span>
            <select className="admin-select" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as StatusFilter)}>
              {filterChips.map((chip) => (
                <option key={chip.key} value={chip.key}>
                  {chip.label} ({counts[chip.key].toLocaleString()})
                </option>
              ))}
            </select>
            <span className="dhs-filter-label">Silent after</span>
            <select className="admin-select" value={silentAfterMs} onChange={(event) => setSilentAfterMs(Number(event.target.value))}>
              {SILENT_THRESHOLDS.map((option) => (
                <option key={option.ms} value={option.ms}>
                  {option.label}
                </option>
              ))}
            </select>
            <input
              className="admin-search dhs-imei-search"
              inputMode="numeric"
              placeholder="Search IMEI"
              value={quickSearch}
              onChange={(event) => setQuickSearch(event.target.value)}
            />
            <button
              type="button"
              className={`admin-btn ghost${bulkTokens.length ? " dhs-bulk-active" : ""}`}
              onClick={() => {
                setBulkDraft(bulkTokens.join("\n"));
                setBulkOpen(true);
              }}
            >
              Bulk IMEI search{bulkTokens.length ? ` (${bulkTokens.length})` : ""}
            </button>
            {bulkTokens.length > 0 && (
              <button type="button" className="admin-btn ghost" onClick={() => setBulkTokens([])}>
                Clear bulk
              </button>
            )}
          </div>
        </div>


        <div className="device-health-table-wrap dhs-list-wrap">
          <table className="device-health-table dhs-list-table">
            <thead>
              <tr>
                {header("imei", "IMEI")}
                {header("health", "Health", "Communicating ≤ 10 min, Delayed until the Silent-after limit, then Silent")}
                {header("connection", "Connection", "Tracking-server socket status (online / offline / unknown)")}
                {header("protocol", "Protocol")}
                {header("serverIp", "Server IP (set)", "From the newest Read server IP reply in the window (More… → Read server IP)")}
                {header("port", "Server port", "Read back from the device when available, else the VIVI port for its protocol (GT06 → 5023, Teltonika → 5027)")}
                {header("iccid", "SIM ICCID", "SIM card number reported by the device (newest in the window)")}
                {header("lastCommunication", "Last communication", "Any packet incl. heartbeat / login")}
                {header("lastPacket", "Last packet", "Server time of the newest position")}
                {header("lastFix", "Last GPS fix", "Device fix time of the newest position")}
                {header("satellites", "GPS")}
                {header("signal", "GSM", "Signal level of the newest packet; arrow = trend over the window")}
                {header("power", "Ext. power", "Vehicle supply voltage; arrow = trend over the window")}
                {header("battery", "Battery")}
                {header("packets", "Packets", "Positions received in the window; arrow = rate trend")}
                {header("interval", "Avg interval")}
                {header("maxGap", "Max gap")}
                {header("events", "Events")}
                {diagFields.map((field, index) => (
                  <Fragment key={field.key}>
                    {header(
                      `diag:${field.key}`,
                      field.label,
                      `${DIAG_GROUP_LABEL[field.group]}${field.help ? ` · ${field.help}` : ""}`,
                      `dhs-diag-th${index === 0 || diagFields[index - 1].group !== field.group ? " dhs-diag-group-start" : ""}`
                    )}
                  </Fragment>
                ))}
                <th className="dhs-col-more">More</th>
              </tr>
            </thead>
            <tbody>
              {visible.length === 0 ? (
                <tr>
                  <td colSpan={BASE_COLUMN_COUNT + diagFields.length} className="dhs-empty-cell">
                    {status === "loading"
                      ? "Loading devices…"
                      : imeis.length === 0
                        ? "No IMEIs found on assets or on the tracking server."
                        : "No devices match the filters."}
                  </td>
                </tr>
              ) : (
                visible.map((row, index) => {
                  const startsSite = groupBySite && (index === 0 || visible[index - 1].site !== row.site);
                  const siteSummary = startsSite ? filteredBySite.find((item) => item.site === row.site) : undefined;
                  const entry = stats[row.imei];
                  const ready = entry?.state === "ready" ? entry.stats : null;
                  const pendingCell = !row.device || row.source === "cmsv6" ? "—" : entry?.state === "error" ? "error" : ready ? null : "…";
                  const sats = attrNum(row.position, SATELLITE_KEYS);
                  const signal = attrNum(row.position, SIGNAL_KEYS);
                  const power = attrNum(row.position, POWER_KEYS);
                  const battery = attrNum(row.position, BATTERY_KEYS);
                  const connection = String(row.device?.status ?? "");
                  return (
                    <Fragment key={row.imei}>
                    {siteSummary && (
                      <tr className="dhs-site-row">
                        <td colSpan={BASE_COLUMN_COUNT + diagFields.length}>
                          <span className="dhs-site-name">{siteSummary.site}</span>
                          <span className="dhs-site-count">
                            {siteSummary.total.toLocaleString()} device{siteSummary.total === 1 ? "" : "s"}
                          </span>
                          {(["online", "delayed", "silent", "never", "unregistered"] as HealthState[])
                            .filter((state) => siteSummary.counts[state] > 0)
                            .map((state) => (
                              <span key={state} className={`dhs-state dhs-state-${state}`}>
                                {HEALTH_STATE_LABEL[state]} {siteSummary.counts[state].toLocaleString()}
                              </span>
                            ))}
                        </td>
                      </tr>
                    )}
                    <tr>
                      <td className="dhs-imei">
                        {row.imei}
                        {!row.onAsset && <div className="dhs-sub" title="Registered on the tracking server but not on any VIVI asset">server only</div>}
                        {row.source === "cmsv6" && <div className="dhs-sub" title="Standalone camera: status from the CMSV6 platform">CMSV6 camera</div>}
                        {notificationFaults.has(row.imei) && (
                          <div className="dhs-sub dhs-sub-bad" title="A linked notification has an invalid delivery channel. Open this device for details.">
                            {notificationFaults.get(row.imei)!.some((fault) => fault.dropsAtLogin) ? "dropped at login" : "notification fault"}
                          </div>
                        )}
                      </td>
                      <td>
                        <span className={`dhs-state dhs-state-${row.health}`}>{HEALTH_STATE_LABEL[row.health]}</span>
                      </td>
                      <td>
                        {connection ? (
                          <span className={`dhs-conn dhs-conn-${connection}`}>
                            {connection === "online" ? "▲ " : connection === "offline" ? "▼ " : ""}
                            {connection}
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td>{String(row.position?.protocol ?? "—")}</td>
                      <td className="dhs-imei dhs-iccid">{ready?.serverConfig?.host ?? "—"}</td>
                      <td className="is-num" title={ready?.serverConfig?.port != null ? "Read back from the device" : "VIVI port for this protocol"}>
                        {ready?.serverConfig?.port ?? protocolPort(row.position?.protocol) ?? "—"}
                      </td>
                      <td className="dhs-imei dhs-iccid">{iccidOf(row, ready) ?? (row.device && row.source !== "cmsv6" && !ready ? "…" : "—")}</td>
                      <td>
                        <div>{formatDeviceTime(row.device?.lastUpdate, timeZone)}</div>
                        <div className="dhs-sub">{age(row.lastCommunicationMs)}</div>
                      </td>
                      <td>
                        <div>{formatDeviceTime(row.position?.serverTime, timeZone)}</div>
                        <div className="dhs-sub">{age(row.lastPacketMs)}</div>
                      </td>
                      <td>
                        <div>{formatDeviceTime(row.position?.fixTime, timeZone)}</div>
                        <div className="dhs-sub">
                          {row.lastFixMs !== null && row.lastPacketMs !== null ? `delay ${formatDuration(row.lastPacketMs - row.lastFixMs)}` : ""}
                        </div>
                      </td>
                      <td className={row.position?.valid === false ? "dhs-warn" : ""}>
                        {row.position ? (row.position.valid === false ? "No fix" : "Fix") : "—"}
                        {sats !== null && <div className="dhs-sub">{sats} sats</div>}
                      </td>
                      <td className="is-num">
                        {signal ?? "—"}
                        {ready && <TrendBadge trend={ready.signalTrend} title="GSM signal" />}
                      </td>
                      <td className={`is-num${power !== null && power < 9 ? " dhs-bad" : ""}`}>
                        {power === null ? "—" : `${power.toFixed(1)} V`}
                        {ready && <TrendBadge trend={ready.powerTrend} title="External power" />}
                      </td>
                      <td className="is-num">{battery === null ? "—" : `${battery.toFixed(2)} V`}</td>
                      <td className="is-num">
                        {pendingCell ?? (
                          <>
                            {ready!.packets.toLocaleString()}
                            <TrendBadge trend={ready!.rateTrend} title="Packet rate" />
                          </>
                        )}
                      </td>
                      <td className="is-num">{pendingCell ?? (ready!.avgIntervalSec === null ? "—" : `${ready!.avgIntervalSec}s`)}</td>
                      <td className="is-num">{pendingCell ?? formatDuration(ready!.maxGapSec === null ? null : ready!.maxGapSec * 1000)}</td>
                      <td className="is-num">{pendingCell ?? ready!.events.toLocaleString()}</td>
                      {diagFields.map((field, fieldIndex) => {
                        const value = row.diag[field.key];
                        return (
                          <td
                            key={field.key}
                            className={`dhs-diag dhs-diag-${value.tone}${fieldIndex === 0 || diagFields[fieldIndex - 1].group !== field.group ? " dhs-diag-group-start" : ""}`}
                            title={value.source ? `${field.label} · from ${value.source}` : `${field.label} · not reported by this device source`}
                          >
                            {value.text}
                          </td>
                        );
                      })}
                      <td className="dhs-col-more">
                        {row.source === "cmsv6" ? (
                          <span className="dhs-sub" title="Raw packets for standalone cameras are on the CMSV6 platform">—</span>
                        ) : (
                          <button type="button" className="admin-btn ghost dhs-more-btn" onClick={() => setModalImei(row.imei)} title="All raw data for this IMEI">
                            More…
                          </button>
                        )}
                      </td>
                    </tr>
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="dhs-pager">
          <span className="dhs-muted">
            {sorted.length.toLocaleString()} device{sorted.length === 1 ? "" : "s"}
            {sorted.length !== rows.length ? ` of ${rows.length.toLocaleString()}` : ""}
          </span>
          <select className="admin-select" value={pageSize} onChange={(event) => setPageSize(Number(event.target.value))}>
            {PAGE_SIZES.map((size) => (
              <option key={size} value={size}>
                {size} / page
              </option>
            ))}
          </select>
          <button type="button" className="admin-btn ghost" disabled={safePage === 0} onClick={() => setPage(safePage - 1)}>
            ◀ Prev
          </button>
          <span className="dhs-muted">
            Page {safePage + 1} of {pageCount}
          </span>
          <button type="button" className="admin-btn ghost" disabled={safePage >= pageCount - 1} onClick={() => setPage(safePage + 1)}>
            Next ▶
          </button>
        </div>
      </section>

      <div className="dhs-ticker" aria-label="Live device status" title="Hover to pause · click a status to filter">
        <span className="dhs-ticker-badge">LIVE</span>
        <div className="dhs-ticker-viewport">
          <div className="dhs-ticker-track" style={{ animationDuration: `${Math.max(30, tickerItems.length * 6)}s` }}>
            {[0, 1].map((copy) => (
              <div className="dhs-ticker-group" key={copy} aria-hidden={copy === 1}>
                {tickerItems.map((item, index) =>
                  item.filter ? (
                    <button
                      key={`${copy}-${index}`}
                      type="button"
                      tabIndex={copy === 1 ? -1 : 0}
                      className={`dhs-ticker-item dhs-filter-${item.filter}${statusFilter === item.filter ? " is-active" : ""}`}
                      onClick={() => setStatusFilter(item.filter!)}
                    >
                      {item.text}
                    </button>
                  ) : (
                    <button
                      key={`${copy}-${index}`}
                      type="button"
                      tabIndex={copy === 1 ? -1 : 0}
                      className={`dhs-ticker-item dhs-ticker-device dhs-ticker-${item.tone}`}
                      onClick={() => item.imei && setModalImei(item.imei)}
                    >
                      {item.text}
                    </button>
                  )
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      {bulkOpen && (
        <div className="assets-add-modal" role="dialog" aria-modal="true" aria-label="Bulk IMEI search">
          <div className="assets-add-card dhs-bulk-card">
            <div className="assets-add-header">
              <div className="assets-add-title">Bulk IMEI search</div>
              <div className="assets-add-actions">
                <button type="button" className="btn ghost" onClick={() => setBulkOpen(false)}>
                  Close
                </button>
              </div>
            </div>
            <div className="assets-add-body">
              <p className="dhs-muted">
                Paste IMEIs from Excel or a message: one per line, or separated by commas, spaces or semicolons. Partial IMEIs of 4+ digits also
                match. All sites are searched.
              </p>
              <textarea
                className="dhs-bulk-text"
                rows={12}
                value={bulkDraft}
                onChange={(event) => setBulkDraft(event.target.value)}
                placeholder={"350612073987654\n864993060123456"}
                autoFocus
              />
              <div className="dhs-muted">{parseImeiList(bulkDraft).imeis.length} IMEI(s) detected</div>
              <div className="dhs-bulk-actions">
                <button
                  type="button"
                  className="admin-btn ghost"
                  onClick={() => {
                    setBulkDraft("");
                    setBulkTokens([]);
                    setBulkOpen(false);
                  }}
                >
                  Clear
                </button>
                <button type="button" className="admin-btn" onClick={applyBulk}>
                  Apply filter
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {modalImei && (
        <DeviceHealthStatusModal
          imei={modalImei}
          from={range.from}
          to={range.to}
          silentAfterMs={silentAfterMs}
          timeZone={timeZone}
          diagnostics={rows.find((row) => row.imei === modalImei)?.diag ?? null}
          notificationFaults={notificationFaults.get(modalImei)}
          onClose={() => setModalImei(null)}
        />
      )}
    </div>
  );
}
