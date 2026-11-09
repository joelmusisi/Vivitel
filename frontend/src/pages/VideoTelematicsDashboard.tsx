import { useEffect, useMemo, useRef, useState } from "react";
import LiveRibbon, { type LiveRibbonItem } from "../components/LiveRibbon";
import NotificationPickerModal, { type NotificationPickerRow } from "../components/NotificationPickerModal";
import ScheduleDateTimePicker from "../components/ScheduleDateTimePicker";
import { BreakdownRing, RankedBars, TrendChart } from "../components/VehicleViewerCharts";
import {
  buildApiUrl,
  getAlertsFromApi,
  getApiKey,
  getAssetsFromApi,
  getCamerasFromApi,
  getTenantId
} from "../utils/api";
import { computeAssetDotStatus } from "../utils/assetStatus";
import { cmsv6StandaloneDeviceId, cmsv6StandaloneSiteActive, isCms808LiveAsset, loadCms808DashboardRecords } from "../utils/cms808";
import { notificationDisplayName } from "../utils/notificationDisplayName";
import { loadNotificationPickerEventsForSite, type NotificationPickerEvent, readActiveSiteName } from "../utils/notificationLibraryStore";
import { notificationToken, trackedNotificationMatcher, useTrackedNotifications } from "../utils/trackedNotifications";
import { formatAgo, formatWorkHours, listDayKeys, localDayKey } from "../utils/vtDashboardCharts";
import "../index.css";

type DashboardRecord = Record<string, unknown>;

type HistoryEvent = {
  assetId: string;
  imei: string;
  createdAt: string;
  data: DashboardRecord | null;
};

type TrendPoint = {
  label: string;
  value: number;
};

type RankedPoint = {
  label: string;
  value: number;
};

type DeviceActivity = {
  label: string;
  online: boolean;
  lastSeenMs: number | null;
};

type RecentAlert = {
  device: string;
  type: string;
  atMs: number;
};

type DerivedDashboardData = {
  total: number;
  online: number;
  offline: number;
  onlineRate: number;
  offlineRate: number;
  alarmTypes: RankedPoint[];
  deviceExceptions: RankedPoint[];
  workTime: RankedPoint[];
  alarmTrend: TrendPoint[];
  onlineTrend: TrendPoint[];
  devices: DeviceActivity[];
  recentAlerts: RecentAlert[];
  alertsInRange: number;
  /** Notifications in the period that the tracked selection leaves out. */
  alertsHidden: number;
  seenAlertTypes: string[];
};

const toText = (value: unknown): string => String(value ?? "").trim();

const toNumber = (value: unknown): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const toMs = (value: unknown): number => {
  const raw = toText(value);
  if (!raw) return Number.NaN;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
};

const isYes = (value: unknown): boolean => toText(value).toLowerCase() === "yes";

const classifyCameraStandalone = (row: DashboardRecord): boolean => {
  if (isYes(row.standaloneMode)) return true;
  if (isYes(row.hasCamera)) return true;
  return Boolean(
    toText(row.camera) ||
      toText(row.cameraModel) ||
      toText(row.cameraSerial) ||
      toText(row.cameraStatus) ||
      toText(row.cameraFirmware)
  );
};

const pickDeviceKey = (row: DashboardRecord): string => {
  const imei = toText(row.imei);
  if (imei) return `imei:${imei}`;
  const cameraSerial = toText(row.cameraSerial);
  if (cameraSerial) return `cam:${cameraSerial}`;
  const cameraId = toText(row.cameraId || row.id);
  if (cameraId) return `camera:${cameraId}`;
  const assetId = toText(row.assetId || row.id);
  if (assetId) return `asset:${assetId}`;
  return "";
};

const pickDeviceLabel = (row: DashboardRecord): string => {
  return (
    toText(row.assetDescription) ||
    toText(row.registration) ||
    toText(row.fleetNumber) ||
    toText(row.imei) ||
    toText(row.cameraSerial) ||
    toText(row.cameraId) ||
    toText(row.id) ||
    "Unknown"
  );
};

const isOnlineRow = (row: DashboardRecord): boolean => {
  const fromTelemetry = computeAssetDotStatus({
    availability: row.status,
    lastSeen: row.lastSeen,
    lastPosition: row.lastPosition,
    lastTrip: row.lastTrip,
    speed: row.speed,
    staleHours: 2
  });
  if (fromTelemetry === "online") return true;

  const cameraStatus = toText(row.cameraStatus).toLowerCase();
  return cameraStatus === "online" || cameraStatus === "active" || cameraStatus === "connected";
};

const percentage = (value: number, total: number): number => {
  if (!total) return 0;
  return Math.round((value / total) * 100);
};

const formatShortDate = (isoDate: string): string => {
  const dt = new Date(`${isoDate}T00:00:00`);
  if (Number.isNaN(dt.getTime())) return isoDate;
  return dt.toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

type VideoDatePickerTarget = "from" | "to";

const groupByCount = (labels: string[]): RankedPoint[] => {
  const counts = new Map<string, number>();
  for (const label of labels) {
    const key = toText(label) || "Unknown";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([label, value]) => ({ label, value }))
    .sort((a, b) => b.value - a.value);
};

const labelForAlertType = (alert: DashboardRecord): string => {
  return (
    toText(alert.alarmType) ||
    toText(alert.type) ||
    toText(alert.category) ||
    toText(alert.name) ||
    toText(alert.title) ||
    toText(alert.message) ||
    "Unknown"
  );
};

// ─── Video-telematics notification types (Ai: prefix + DVR) ──────────────────
const VT_NOTIFICATION_TYPES = [
  "Ai: Blind spot detection (front)",
  "Ai: Blind spot detection (left)",
  "Ai: Blind spot detection (right)",
  "Ai: Driver distraction",
  "Ai: Driver fatigue - eye closing",
  "Ai: Driver fatigue - yawning",
  "Ai: Driver not wearing seatbelt",
  "Ai: Driver smoking",
  "Ai: End of Trip Video",
  "Ai: Event video requests capped",
  "Ai: Face to Driver ID mismatch",
  "Ai: Following distance warning",
  "Ai: Forward collision warning",
  "Ai: GPS loss",
  "Ai: Impact detection",
  "Ai: Lane departure warning",
  "Ai: Lens covered",
  "Ai: Low voltage",
  "Ai: Manual alert",
  "Ai: Mobile phone distraction",
  "Ai: Motion detection",
  "Ai: No driver",
  "Ai: Pedestrian collision warning",
  "Ai: Power loss",
  "Ai: Rolling stop",
  "Ai: Safeguard extremely high risk",
  "Ai: Safeguard high risk",
  "Ai: Safeguard low risk",
  "Ai: Safeguard medium risk",
  "Ai: Speed sign overspeeding",
  "Ai: Start of Trip Video",
  "Ai: Storage exception",
  "Ai: Video loss",
  "DVR Error detected",
];

type TopN = 5 | 10 | 20;
type ChartType = "line" | "bar";

interface ContainerPrefs {
  notifTopN: TopN;
  devsTopN: TopN;
  workTimeTopN: TopN;
  trendChart: ChartType;
}

const DEFAULT_PREFS: ContainerPrefs = {
  notifTopN: 10,
  devsTopN: 5,
  workTimeTopN: 5,
  trendChart: "line",
};

const storageKey = (suffix: string) => {
  const tid = String(getTenantId() ?? "default").trim() || "default";
  return `vivi.vtDashboard:${tid}:${suffix}`;
};

const todayStr = () => new Date().toISOString().slice(0, 10);
const weekAgoStr = () => {
  const d = new Date();
  d.setDate(d.getDate() - 7);
  return d.toISOString().slice(0, 10);
};

// ─── Sub-components ──────────────────────────────────────────────────────────
interface ContainerPrefsModalProps {
  prefs: ContainerPrefs;
  onSave: (next: ContainerPrefs) => void;
  onClose: () => void;
}

function ContainerPrefsModal({ prefs, onSave, onClose }: ContainerPrefsModalProps) {
  const [draft, setDraft] = useState<ContainerPrefs>({ ...prefs });
  const set = <K extends keyof ContainerPrefs>(k: K, v: ContainerPrefs[K]) =>
    setDraft(p => ({ ...p, [k]: v }));
  return (
    <div className="vt-modal-overlay" onClick={onClose}>
      <div className="vt-modal" onClick={e => e.stopPropagation()}>
        <div className="vt-modal-header">
          <span>Dashboard Customisation</span>
          <button className="vt-modal-close" onClick={onClose}>✕</button>
        </div>
        <div className="vt-pref-grid">
          <label>Notification Statistics — Top</label>
          <select value={draft.notifTopN} onChange={e => set("notifTopN", Number(e.target.value) as TopN)}>
            <option value={5}>Top 5</option><option value={10}>Top 10</option><option value={20}>Top 20</option>
          </select>
          <label>Device Exception — Top</label>
          <select value={draft.devsTopN} onChange={e => set("devsTopN", Number(e.target.value) as TopN)}>
            <option value={5}>Top 5</option><option value={10}>Top 10</option><option value={20}>Top 20</option>
          </select>
          <label>Device Work Time — Top</label>
          <select value={draft.workTimeTopN} onChange={e => set("workTimeTopN", Number(e.target.value) as TopN)}>
            <option value={5}>Top 5</option><option value={10}>Top 10</option>
          </select>
          <label>Trend Chart Style</label>
          <select value={draft.trendChart} onChange={e => set("trendChart", e.target.value as ChartType)}>
            <option value="line">Line</option><option value="bar">Bar</option>
          </select>
        </div>
        <div className="vt-modal-footer">
          <button className="vt-modal-btn vt-modal-btn-secondary" onClick={onClose}>Cancel</button>
          <button className="vt-modal-btn vt-modal-btn-primary" onClick={() => { onSave(draft); onClose(); }}>Save</button>
        </div>
      </div>
    </div>
  );
}

const labelForAlertDevice = (alert: DashboardRecord): string => {
  return (
    toText(alert.assetDescription) ||
    toText(alert.registration) ||
    toText(alert.deviceName) ||
    toText(alert.deviceId) ||
    toText(alert.imei) ||
    toText(alert.cameraSerial) ||
    toText(alert.assetId) ||
    "Unknown"
  );
};

const createdAtForAlert = (alert: DashboardRecord): string => {
  return (
    toText(alert.createdAt) ||
    toText(alert.created_at) ||
    toText(alert.at) ||
    toText(alert.time)
  );
};

const movementForEvent = (event: HistoryEvent): string => {
  const data = event.data && typeof event.data === "object" ? (event.data as Record<string, unknown>) : null;
  const attrs = data?.attributes && typeof data.attributes === "object"
    ? (data.attributes as Record<string, unknown>)
    : null;
  return toText(data?.movement ?? attrs?.movement).toLowerCase();
};

const cleanDeviceId = (value: unknown): string =>
  toText(value).replace(/^cms808:/i, "").replace(/^0+/, "").toLowerCase();

const idsForEvent = (event: HistoryEvent): unknown[] => [
  event.imei,
  event.data?.imei,
  event.assetId,
  event.data?.assetId,
  event.data?.id
];

const fetchTelemetryHistory = async (from: Date, to: Date): Promise<HistoryEvent[]> => {
  try {
    const tenantId = toText(getTenantId());
    const apiKey = toText(getApiKey());
    if (!tenantId || !apiKey) return [];

    const until = new Date(Math.min(to.getTime(), Date.now()));
    const params = new URLSearchParams({
      from: from.toISOString(),
      to: until.toISOString(),
      limit: "5000"
    });

    let response = await fetch(buildApiUrl(`/telemetry/history?${params.toString()}`), {
      method: "GET",
      headers: {
        "content-type": "application/json",
        "x-tenant-id": tenantId,
        "x-api-key": apiKey
      }
    });
    if (response.status === 404) {
      response = await fetch(buildApiUrl(`/api/telemetry/history?${params.toString()}`), {
        method: "GET",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": tenantId,
          "x-api-key": apiKey
        }
      });
    }
    if (!response.ok) return [];

    const body = (await response.json()) as { events?: unknown[] };
    const rows = Array.isArray(body?.events) ? body.events : [];
    return rows
      .map((row) => {
        const event = (row ?? {}) as DashboardRecord;
        const data = event.data;
        return {
          assetId: toText(event.assetId),
          imei: toText(event.imei),
          createdAt: toText(event.createdAt),
          data: data && typeof data === "object" ? (data as DashboardRecord) : null
        } as HistoryEvent;
      })
      .filter((row) => row.createdAt);
  } catch {
    return [];
  }
};

const fallbackDashboardData = (days: string[]): DerivedDashboardData => {
  const dates = days.map((day) => ({ label: formatShortDate(day), value: 0 }));
  return {
    total: 0,
    online: 0,
    offline: 0,
    onlineRate: 0,
    offlineRate: 0,
    alarmTypes: [],
    deviceExceptions: [],
    workTime: [],
    alarmTrend: dates,
    onlineTrend: dates,
    devices: [],
    recentAlerts: [],
    alertsInRange: 0,
    alertsHidden: 0,
    seenAlertTypes: []
  };
};

const deriveDashboardData = (
  assets: DashboardRecord[],
  cameras: DashboardRecord[],
  alerts: DashboardRecord[],
  history: HistoryEvent[],
  dayKeys: string[],
  isTypeShown: (type: string) => boolean
): DerivedDashboardData => {
  const cameraStandaloneAssets = assets.filter((row) => classifyCameraStandalone(row));
  const assetCameraKeys = new Set(
    cameraStandaloneAssets
      .map((row) => toText(row.cameraSerial || row.camera || row.cameraId || row.id))
      .filter(Boolean)
  );

  const unboundCameras = cameras
    .filter((row) => {
      const cameraKey = toText(row.cameraSerial || row.cameraId || row.id);
      if (!cameraKey) return false;
      return !assetCameraKeys.has(cameraKey);
    })
    .map((row) => ({
      ...row,
      status: toText(row.status || row.cameraStatus || "available"),
      cameraStatus: toText(row.cameraStatus || row.status),
      hasCamera: true,
      standaloneMode: toText(row.standaloneMode || "yes")
    }));

  const devices = [...cameraStandaloneAssets, ...unboundCameras];
  const total = devices.length;
  const online = devices.filter((row) => isOnlineRow(row)).length;
  const offline = Math.max(total - online, 0);

  // Undated alerts stay in the counts; dated ones must fall inside the chosen range.
  const daysInRange = new Set(dayKeys);
  const alertsInRange = alerts.filter((alert) => {
    const ms = toMs(createdAtForAlert(alert));
    return !Number.isFinite(ms) || daysInRange.has(localDayKey(ms));
  });

  const trackedAlerts = alertsInRange.filter((alert) => isTypeShown(labelForAlertType(alert)));

  const alarmTypes = groupByCount(trackedAlerts.map((alert) => labelForAlertType(alert)));
  const deviceExceptions = groupByCount(trackedAlerts.map((alert) => labelForAlertDevice(alert)));

  const alarmTrendByDay = new Map(dayKeys.map((day) => [day, 0]));
  for (const alert of trackedAlerts) {
    const stamp = createdAtForAlert(alert);
    const ms = toMs(stamp);
    if (!Number.isFinite(ms)) continue;
    const day = localDayKey(ms);
    if (alarmTrendByDay.has(day)) {
      alarmTrendByDay.set(day, (alarmTrendByDay.get(day) ?? 0) + 1);
    }
  }

  // Telemetry history covers the whole account, so only this page's devices are counted.
  const deviceKeyById = new Map<string, string>();
  for (const row of devices) {
    const key = pickDeviceKey(row);
    if (!key) continue;
    const record = row as DashboardRecord;
    for (const id of [record.imei, record.cameraSerial, record.cameraId, record.assetId, record.deviceId, record.id]) {
      const clean = cleanDeviceId(id);
      if (clean) deviceKeyById.set(clean, key);
    }
  }
  const deviceKeyForEvent = (event: HistoryEvent): string => {
    for (const id of idsForEvent(event)) {
      const key = deviceKeyById.get(cleanDeviceId(id));
      if (key) return key;
    }
    return "";
  };

  const onlineTrendByDay = new Map<string, Set<string>>();
  for (const day of dayKeys) onlineTrendByDay.set(day, new Set());
  for (const event of history) {
    const ms = toMs(event.createdAt);
    if (!Number.isFinite(ms)) continue;
    const day = localDayKey(ms);
    const key = deviceKeyForEvent(event);
    if (!key) continue;
    if (!onlineTrendByDay.has(day)) continue;
    onlineTrendByDay.get(day)?.add(key);
  }

  const alarmTrend = dayKeys.map((day) => ({ label: formatShortDate(day), value: alarmTrendByDay.get(day) ?? 0 }));
  const onlineTrend = dayKeys.map((day) => ({ label: formatShortDate(day), value: onlineTrendByDay.get(day)?.size ?? 0 }));

  const workSecondsByDevice = new Map<string, number>();
  const orderedHistory = [...history].sort((a, b) => toMs(a.createdAt) - toMs(b.createdAt));
  const prevByDevice = new Map<string, { ms: number; moving: boolean }>();
  for (const event of orderedHistory) {
    const key = deviceKeyForEvent(event);
    const ms = toMs(event.createdAt);
    if (!key || !Number.isFinite(ms)) continue;
    const movement = movementForEvent(event);
    const speed = toNumber(event.data?.speed);
    const moving = movement === "moving" || speed > 0;

    const prev = prevByDevice.get(key);
    if (prev && prev.moving) {
      const deltaSec = Math.max(0, (ms - prev.ms) / 1000);
      const clamped = Math.min(deltaSec, 30 * 60);
      workSecondsByDevice.set(key, (workSecondsByDevice.get(key) ?? 0) + clamped);
    }
    prevByDevice.set(key, { ms, moving });
  }

  const deviceLabelByKey = new Map<string, string>();
  for (const row of devices) {
    const key = pickDeviceKey(row);
    if (!key) continue;
    deviceLabelByKey.set(key, pickDeviceLabel(row));
  }

  const workTime = Array.from(workSecondsByDevice.entries())
    .map(([key, seconds]) => ({
      label: deviceLabelByKey.get(key) ?? key.replace(/^[^:]+:/, ""),
      value: Math.max(0.1, Math.round((seconds / 3600) * 10) / 10)
    }))
    .sort((a, b) => b.value - a.value)
    .slice(0, 20);

  if (!workTime.length) {
    const fallback = devices
      .map((row) => ({
        label: pickDeviceLabel(row),
        value: toNumber((row as Record<string, unknown>).engineHours)
      }))
      .filter((row) => row.value > 0)
      .sort((a, b) => b.value - a.value)
      .slice(0, 20);
    workTime.push(...fallback);
  }

  return {
    total,
    online,
    offline,
    onlineRate: percentage(online, total),
    offlineRate: percentage(offline, total),
    alarmTypes,
    deviceExceptions,
    workTime,
    alarmTrend,
    onlineTrend,
    devices: devices.map((row) => {
      const record = row as DashboardRecord;
      const seen = [record.lastSeen, record.lastPosition, record.lastTrip].map(toMs).filter(Number.isFinite);
      return { label: pickDeviceLabel(row), online: isOnlineRow(row), lastSeenMs: seen.length ? Math.max(...seen) : null };
    }),
    recentAlerts: trackedAlerts
      .map((alert) => ({
        device: labelForAlertDevice(alert),
        type: labelForAlertType(alert),
        atMs: toMs(createdAtForAlert(alert))
      }))
      .filter((alert) => Number.isFinite(alert.atMs))
      .sort((a, b) => b.atMs - a.atMs)
      .slice(0, 8),
    alertsInRange: trackedAlerts.length,
    alertsHidden: alertsInRange.length - trackedAlerts.length,
    seenAlertTypes: Array.from(new Set(alertsInRange.map((alert) => labelForAlertType(alert))))
  };
};

export default function VideoTelematicsDashboard() {
  const [now, setNow] = useState(() => new Date());
  const [loading, setLoading] = useState(true);
  const [assets, setAssets] = useState<DashboardRecord[]>([]);
  const [cameras, setCameras] = useState<DashboardRecord[]>([]);
  const [alerts, setAlerts] = useState<DashboardRecord[]>([]);
  const [history, setHistory] = useState<HistoryEvent[]>([]);
  const [lastLoadedAt, setLastLoadedAt] = useState<number | null>(null);

  // ── Editable date range ──────────────────────────────────────────────────
  const [dateFrom, setDateFrom] = useState(() =>
    localStorage.getItem(storageKey("dateFrom")) ?? weekAgoStr()
  );
  const [dateTo, setDateTo] = useState(() =>
    localStorage.getItem(storageKey("dateTo")) ?? todayStr()
  );
  const [showDatePickerModal, setShowDatePickerModal] = useState(false);
  const [datePickerTarget, setDatePickerTarget] = useState<VideoDatePickerTarget>("from");
  const [datePickerValue, setDatePickerValue] = useState(() => new Date());
  const [datePickerMode, setDatePickerMode] = useState<"date" | "time">("date");
  const prevDateFrom = useRef(dateFrom);
  const prevDateTo = useRef(dateTo);
  useEffect(() => {
    if (dateFrom !== prevDateFrom.current) {
      localStorage.setItem(storageKey("dateFrom"), dateFrom);
      prevDateFrom.current = dateFrom;
    }
  }, [dateFrom]);
  useEffect(() => {
    if (dateTo !== prevDateTo.current) {
      localStorage.setItem(storageKey("dateTo"), dateTo);
      prevDateTo.current = dateTo;
    }
  }, [dateTo]);

  const openVideoDatePicker = (target: VideoDatePickerTarget) => {
    const source = target === "from" ? dateFrom : dateTo;
    const parsed = new Date(`${source}T00:00:00.000`);
    setDatePickerTarget(target);
    setDatePickerValue(Number.isNaN(parsed.getTime()) ? new Date() : parsed);
    setDatePickerMode("date");
    setShowDatePickerModal(true);
  };

  const applyVideoDatePicker = () => {
    const next = datePickerValue.toISOString().slice(0, 10);
    if (datePickerTarget === "from") {
      setDateFrom(next > dateTo ? dateTo : next);
    } else {
      setDateTo(next < dateFrom ? dateFrom : next);
    }
    setShowDatePickerModal(false);
  };

  // ── Tracked notifications, shared with every page that has a notification picker ──
  const { tokens: trackedTokens, commit: commitTracked } = useTrackedNotifications();
  const isTracked = useMemo(() => trackedNotificationMatcher(trackedTokens), [trackedTokens]);
  const [showNotifPicker, setShowNotifPicker] = useState(false);
  const [notifDraft, setNotifDraft] = useState<Set<string>>(() => new Set());
  const [boundNotifs, setBoundNotifs] = useState<NotificationPickerEvent[]>([]);

  useEffect(() => {
    if (!showNotifPicker) return;
    let cancelled = false;
    loadNotificationPickerEventsForSite(readActiveSiteName())
      .then((rows) => { if (!cancelled) setBoundNotifs(rows); })
      .catch(() => { if (!cancelled) setBoundNotifs([]); });
    return () => { cancelled = true; };
  }, [showNotifPicker]);

  const openNotifPicker = () => {
    setNotifDraft(new Set(trackedTokens));
    setShowNotifPicker(true);
  };

  // ── Container prefs ──────────────────────────────────────────────────────
  const [prefs, setPrefs] = useState<ContainerPrefs>(() => {
    try {
      const raw = localStorage.getItem(storageKey("containerPrefs"));
      if (raw) return { ...DEFAULT_PREFS, ...(JSON.parse(raw) as Partial<ContainerPrefs>) };
    } catch { /* ignore */ }
    return DEFAULT_PREFS;
  });
  const [showPrefsModal, setShowPrefsModal] = useState(false);

  const savePrefs = (next: ContainerPrefs) => {
    setPrefs(next);
    try { localStorage.setItem(storageKey("containerPrefs"), JSON.stringify(next)); } catch { /* ignore */ }
  };

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      const from = new Date(`${dateFrom}T00:00:00`);
      const to = new Date(`${dateTo}T23:59:59`);
      const rangeFrom = Number.isNaN(from.getTime()) ? new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) : from;
      const rangeTo = Number.isNaN(to.getTime()) ? new Date() : to;

      const cms = await loadCms808DashboardRecords(rangeFrom, rangeTo)      .catch(() => ({ vehicles: [], devices: [], alarms: [], history: [] }));
      if (cancelled) return;
            const cmsHistory = (Array.isArray(cms.history) ? cms.history : []) as HistoryEvent[];
            const cmsDevices = Array.isArray(cms.devices) ? cms.devices : [];
      const cmsAlarms = Array.isArray(cms.alarms) ? cms.alarms : [];
      // A saved Standalone asset and its CMSV6 device are one camera, so it is only counted once.
      const cmsDeviceIds = new Set(cmsDevices.map((row) => String(row.imei ?? "").trim()).filter(Boolean));
      const notFromCms = (row: DashboardRecord) => !isCms808LiveAsset(row) && !cmsDeviceIds.has(cmsv6StandaloneDeviceId(row));
      if (cmsDevices.length) {
        setAssets((current) => [...cmsDevices, ...current.filter(notFromCms)]);
        setCameras((current) => [...cmsDevices, ...current.filter(notFromCms)]);
        setAlerts((current) => [...cmsAlarms, ...current.filter((row) => !String(row.imei || row.cameraSerial || "").match(/^\d{6,}$/))]);
        setHistory((current) => (current.length ? current : cmsHistory));
        setLoading(false);
      }

      const [assetRows, cameraRows, alertRows, historyRows] = await Promise.all([
        getAssetsFromApi<DashboardRecord>().catch(() => []),
        getCamerasFromApi<DashboardRecord>().catch(() => []),
        getAlertsFromApi<DashboardRecord>().catch(() => []),
        fetchTelemetryHistory(rangeFrom, rangeTo)
      ]);
      if (cancelled) return;
      setAssets([
        ...cmsDevices,
        ...(Array.isArray(assetRows) ? assetRows : []).filter(notFromCms)
      ]);
      setCameras([
        ...cmsDevices,
        ...(Array.isArray(cameraRows) ? cameraRows : []).filter(notFromCms)
      ]);
      setAlerts([...(Array.isArray(alertRows) ? alertRows : []), ...cmsAlarms]);
      // Standalone cameras report through CMSV6 only, never Traccar telemetry.
      const standaloneSite = cmsv6StandaloneSiteActive();
      const telemetryRows = (Array.isArray(historyRows) ? historyRows : []).filter(
        (event) => !standaloneSite || !cmsDeviceIds.has(event.imei || event.assetId)
      );
      setHistory([...telemetryRows, ...cmsHistory]);
      setLastLoadedAt(Date.now());
      setLoading(false);
    };

    void load();
    const refresh = window.setInterval(() => void load(), 60_000);
    const handleOrgChange = () => void load();
    window.addEventListener("vivi:orgchange", handleOrgChange);
    window.addEventListener("vivi:contextchange", handleOrgChange);
    return () => {
      cancelled = true;
      window.clearInterval(refresh);
      window.removeEventListener("vivi:orgchange", handleOrgChange);
      window.removeEventListener("vivi:contextchange", handleOrgChange);
    };
  }, [dateFrom, dateTo]);

  const dayKeys = useMemo(() => listDayKeys(dateFrom, dateTo), [dateFrom, dateTo]);

  const data = useMemo(() => {
    if (loading && assets.length === 0 && cameras.length === 0 && alerts.length === 0) {
      return fallbackDashboardData(dayKeys);
    }
    return deriveDashboardData(assets, cameras, alerts, history, dayKeys, isTracked);
  }, [assets, cameras, alerts, history, loading, dayKeys, isTracked]);

  const stats = useMemo(() => {
    const ofTotal = `of ${data.total.toLocaleString()} devices`;
    return [
      { label: "Online Devices", value: data.online.toLocaleString(), hint: ofTotal, tone: "online" },
      { label: "Offline Devices", value: data.offline.toLocaleString(), hint: ofTotal, tone: "offline" },
      { label: "Online Rate", value: `${data.onlineRate}%`, hint: `Offline ${data.offlineRate}%`, tone: "rate", meter: data.onlineRate },
      { label: "Notifications", value: data.alertsInRange.toLocaleString(), hint: "in period", tone: "alerts" }
    ];
  }, [data.alertsInRange, data.offline, data.offlineRate, data.online, data.onlineRate, data.total]);

  // Two source names can share one "VIVI Vision" name, so counts are combined by what people see.
  const alarmTypeRows = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of data.alarmTypes) {
      const label = notificationDisplayName(item.label);
      counts.set(label, (counts.get(label) ?? 0) + item.value);
    }
    return Array.from(counts, ([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
  }, [data.alarmTypes]);

  const notifPickerRows = useMemo<NotificationPickerRow[]>(() => {
    const rows = new Map<string, NotificationPickerRow>();
    const add = (name: string, eventType: string) => {
      const id = notificationToken(name);
      if (id && !rows.has(id)) rows.set(id, { id, name, eventType });
    };
    for (const row of boundNotifs) add(row.name, row.eventType);
    for (const name of VT_NOTIFICATION_TYPES) add(name, "Video");
    for (const name of data.seenAlertTypes) add(name, "Video");
    return Array.from(rows.values()).sort((a, b) =>
      notificationDisplayName(a.name).localeCompare(notificationDisplayName(b.name))
    );
  }, [boundNotifs, data.seenAlertTypes]);

  const saveNotifPicker = () => {
    commitTracked(
      notifPickerRows.map((row) => row.name),
      notifPickerRows.filter((row) => notifDraft.has(row.id)).map((row) => row.name)
    );
    setShowNotifPicker(false);
  };

  const topDeviceExceptions = data.deviceExceptions.slice(0, prefs.devsTopN);
  const topWorkTime = data.workTime.slice(0, prefs.workTimeTopN);

  const notifTrendTotal = data.alarmTrend.reduce((sum, item) => sum + item.value, 0);
  const onlineTrendPeak = Math.max(0, ...data.onlineTrend.map((item) => item.value));

  const rangeLabel = `${dateFrom} to ${dateTo}`;
  const emptyMessage = (what: string) => (loading ? "Loading…" : `No ${what} from ${rangeLabel}.`);
  // Only a tracked selection can hide notifications, and the message says how to change it.
  const alertEmptyMessage = (what: string) =>
    !loading && data.alertsHidden > 0
      ? `Your tracked notifications leave out all ${data.alertsHidden.toLocaleString()} notifications in this period. Use the Notifications button to change them.`
      : emptyMessage(what);

  // Built from what this page has already loaded for the selected scope, so it adds no data calls.
  const ribbonItems = useMemo<LiveRibbonItem[]>(() => {
    if (lastLoadedAt === null) return [{ text: "Loading live data…" }];
    const items: LiveRibbonItem[] = [
      { text: `All ${data.total.toLocaleString()}`, className: "vt-ribbon-all" },
      { text: `Online ${data.online.toLocaleString()}`, className: "vt-ribbon-online" },
      { text: `Offline ${data.offline.toLocaleString()}`, className: "vt-ribbon-offline" },
      { text: `Notifications ${data.alertsInRange.toLocaleString()}`, className: "vt-ribbon-alerts" },
      {
        text: `Updated ${new Date(lastLoadedAt).toLocaleTimeString(undefined, { hour12: false })} · every 60s`,
        className: "vt-ribbon-all"
      }
    ];
    const seenText = (device: DeviceActivity) =>
      device.lastSeenMs === null ? "no contact yet" : formatAgo(device.lastSeenMs, lastLoadedAt);
    for (const alert of data.recentAlerts) {
      items.push({ text: `⚠ ${alert.device} · ${notificationDisplayName(alert.type)} · ${formatAgo(alert.atMs, lastLoadedAt)}`, device: true, tone: "warn" });
    }
    const newestFirst = (a: DeviceActivity, b: DeviceActivity) => (b.lastSeenMs ?? 0) - (a.lastSeenMs ?? 0);
    const online = data.devices.filter((device) => device.online).sort(newestFirst).slice(0, 12);
    const offline = data.devices.filter((device) => !device.online).sort(newestFirst).slice(0, 8);
    for (const device of online) items.push({ text: `▲ ${device.label} · Online · ${seenText(device)}`, device: true, tone: "up" });
    for (const device of offline) items.push({ text: `▼ ${device.label} · Offline · ${seenText(device)}`, device: true, tone: "down" });
    return items;
  }, [data, lastLoadedAt]);

  const timeLabel = now.toLocaleTimeString(undefined, { hour12: false });
  const fullDateLabel = now.toLocaleDateString(undefined, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "long"
  });

  return (
    <div className="page video-telematicss-page">
      {showNotifPicker && (
        <NotificationPickerModal
          title="Select notifications"
          rows={notifPickerRows}
          selected={notifDraft}
          emptyMessage="No notifications match this filter."
          onToggle={(id) =>
            setNotifDraft((current) => {
              const next = new Set(current);
              if (next.has(id)) next.delete(id);
              else next.add(id);
              return next;
            })
          }
          onSelectAll={(ids) => setNotifDraft(new Set(ids))}
          onCancel={() => setShowNotifPicker(false)}
          onConfirm={saveNotifPicker}
        />
      )}
      {showPrefsModal && (
        <ContainerPrefsModal
          prefs={prefs}
          onSave={savePrefs}
          onClose={() => setShowPrefsModal(false)}
        />
      )}
      <div className="vt-dashboard">
        <ScheduleDateTimePicker
          open={showDatePickerModal}
          showTime={false}
          restrictToPast
          title={datePickerTarget === "from" ? "Select start date" : "Select end date"}
          date={datePickerValue}
          time="00:00"
          mode={datePickerMode}
          onClose={() => setShowDatePickerModal(false)}
          onConfirm={applyVideoDatePicker}
          onDateChange={setDatePickerValue}
          onTimeChange={() => undefined}
          onModeChange={setDatePickerMode}
        />
        <header className="vt-header">
          <div className="vt-heading">
            <h1 className="vt-title">Vehicle Viewer</h1>
            <div className="vt-date">{fullDateLabel}</div>
          </div>
          <div className="vt-toolbar">
            <div className="vt-date-range">
              <button
                type="button"
                className="vt-date-button"
                onClick={() => openVideoDatePicker("from")}
                aria-label="From date"
              >
                {dateFrom}
              </button>
              <span className="vt-date-sep">To</span>
              <button
                type="button"
                className="vt-date-button"
                onClick={() => openVideoDatePicker("to")}
                aria-label="To date"
              >
                {dateTo}
              </button>
            </div>
            <div className="vt-quick-links">
              <button
                className="vt-quick-link vt-notif-btn"
                type="button"
                onClick={openNotifPicker}
                title="Choose which notifications to track. Applies on every page."
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                  <path d="M18 16v-5a6 6 0 1 0-12 0v5l-2 2h16l-2-2z" />
                  <path d="M9.5 20a2.5 2.5 0 0 0 5 0" />
                </svg>
                Notifications
                <span className="vt-notif-count">{trackedTokens.size || "All"}</span>
              </button>
              <button
                className="vt-quick-link vt-customize-btn"
                type="button"
                onClick={() => setShowPrefsModal(true)}
                title="Customise dashboard containers"
              >
                ⚙ Customise
              </button>
            </div>
          </div>
          <div className="vt-time">{timeLabel}</div>
        </header>

        <section className="vt-stats">
          {stats.map((stat) => (
            <div key={stat.label} className={`vt-stat-card vt-stat-${stat.tone}`}>
              <div className="vt-stat-label">{stat.label}</div>
              <div className="vt-stat-value">
                {stat.value}
                <span className="vt-stat-hint">{stat.hint}</span>
              </div>
              {stat.meter !== undefined && (
                <div className="vt-meter" aria-hidden="true">
                  <span style={{ width: `${stat.meter}%` }} />
                </div>
              )}
            </div>
          ))}
        </section>

        <section className="vt-grid">
          <div className="vt-card vt-card-wide">
            <div className="vt-card-title">
              Devices Notification Trend
              <span className="vt-card-meta">{notifTrendTotal.toLocaleString()} in period</span>
            </div>
            <TrendChart
              points={data.alarmTrend}
              chartStyle={prefs.trendChart}
              tone="green"
              unit={["notification", "notifications"]}
              emptyMessage={alertEmptyMessage("notifications")}
              label="Notifications per day"
            />
          </div>
          <div className="vt-card vt-card-wide">
            <div className="vt-card-title">
              Devices Online Trend
              <span className="vt-card-meta">Active per day · peak {onlineTrendPeak} of {data.total}</span>
            </div>
            <TrendChart
              points={data.onlineTrend}
              chartStyle={prefs.trendChart}
              tone="blue"
              unit={["device", "devices"]}
              emptyMessage={emptyMessage("device activity")}
              label="Devices active per day"
            />
          </div>

          <div className="vt-card">
            <div className="vt-card-title">
              Notification Type Statistics Top {prefs.notifTopN}
            </div>
            {alarmTypeRows.length === 0 ? (
              <div className="vt-empty-state">{alertEmptyMessage("notifications")}</div>
            ) : (
              <BreakdownRing items={alarmTypeRows} topN={prefs.notifTopN} caption="notifications" />
            )}
          </div>
          <div className="vt-card">
            <div className="vt-card-title">
              Device Notification Count Top {prefs.notifTopN}
            </div>
            {data.deviceExceptions.length === 0 ? (
              <div className="vt-empty-state">{alertEmptyMessage("notifications")}</div>
            ) : (
              <BreakdownRing items={data.deviceExceptions} topN={prefs.notifTopN} caption="notifications" />
            )}
          </div>
          <div className="vt-card">
            <div className="vt-card-title">Top {prefs.devsTopN} Devices Exception</div>
            {topDeviceExceptions.length === 0 ? (
              <div className="vt-empty-state">{alertEmptyMessage("exceptions")}</div>
            ) : (
              <RankedBars items={topDeviceExceptions} tone="blue" />
            )}
          </div>
          <div className="vt-card">
            <div className="vt-card-title">Device Work Time Top {prefs.workTimeTopN}</div>
            {topWorkTime.length === 0 ? (
              <div className="vt-empty-state">{emptyMessage("trips")}</div>
            ) : (
              <RankedBars items={topWorkTime} tone="violet" format={formatWorkHours} />
            )}
          </div>
        </section>

        <LiveRibbon items={ribbonItems} label="Live fleet status" title="Hover to pause" variant="navy" />
      </div>
    </div>
  );
}
