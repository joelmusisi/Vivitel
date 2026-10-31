import type { TraccarEvent, ViviUserAlert } from "./api";
import { getSharedRealtimeClient, type RealtimeStatus } from "./realtimeWs";
import { readActiveSiteName } from "./tenantContext";

export type StreamBackgroundBatch = {
  events: TraccarEvent[];
  alerts: ViviUserAlert[];
};

type BatchListener = (batch: StreamBackgroundBatch) => void;
type StatusListener = (open: boolean) => void;

const ENABLED_KEY = "vivi.streams.backgroundEnabled";
const BUFFER_MAX = 400;

let unsubscribe: (() => void) | null = null;
/** Site the realtime "streams" subscription (and the buffer) belongs to. */
let subscribedSite = "";
let wsOpen = false;
let buffer: StreamBackgroundBatch[] = [];
let siteWatcherInstalled = false;
const batchListeners = new Set<BatchListener>();
const statusListeners = new Set<StatusListener>();

const normalizeSite = (site: string) => String(site ?? "").trim().toLowerCase();

export function markStreamsBackgroundEnabled(): void {
  try {
    window.localStorage.setItem(ENABLED_KEY, "1");
  } catch {
    // storage unavailable
  }
}

export function isStreamsBackgroundEnabled(): boolean {
  try {
    return window.localStorage.getItem(ENABLED_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Streams are per site: switching site drops the old subscription and its buffered events,
 * so one site's stream events never show while another site is selected.
 */
function installSiteWatcher(): void {
  if (siteWatcherInstalled || typeof window === "undefined") return;
  siteWatcherInstalled = true;
  const onSiteChange = () => {
    if (!unsubscribe) return;
    if (normalizeSite(readActiveSiteName()) === normalizeSite(subscribedSite)) return;
    stopStreamsBackground();
    startStreamsBackground();
  };
  window.addEventListener("vivi:contextchange", onSiteChange);
  window.addEventListener("vivi:orgchange", onSiteChange);
}

/**
 * Keeps the realtime "streams" channel subscribed for the whole app session so events keep
 * arriving (and are buffered) while the Streams page is closed — for the active site only.
 */
export function startStreamsBackground(): void {
  if (typeof window === "undefined") return;
  installSiteWatcher();
  const site = readActiveSiteName();
  if (unsubscribe) {
    if (normalizeSite(site) === normalizeSite(subscribedSite)) return;
    stopStreamsBackground();
  }
  subscribedSite = site;
  unsubscribe = getSharedRealtimeClient().subscribe({
    channels: ["streams"],
    site,
    onStatus: (status: RealtimeStatus) => {
      wsOpen = status === "open";
      statusListeners.forEach((listener) => listener(wsOpen));
    },
    onMessage: (message) => {
      if (message.type !== "streams.events") return;
      // A late message from a subscription replaced after a site switch belongs to the old site.
      if (normalizeSite(readActiveSiteName()) !== normalizeSite(site)) return;
      const payload = (message.payload ?? {}) as { events?: TraccarEvent[]; alerts?: ViviUserAlert[] };
      const batch: StreamBackgroundBatch = {
        events: Array.isArray(payload.events) ? payload.events : [],
        alerts: Array.isArray(payload.alerts) ? payload.alerts : []
      };
      if (!batch.events.length && !batch.alerts.length) return;
      buffer.push(batch);
      let total = 0;
      for (let i = buffer.length - 1; i >= 0; i -= 1) {
        total += buffer[i].events.length + buffer[i].alerts.length;
        if (total > BUFFER_MAX) {
          buffer = buffer.slice(i + 1);
          break;
        }
      }
      batchListeners.forEach((listener) => listener(batch));
    }
  });
}

export function stopStreamsBackground(): void {
  unsubscribe?.();
  unsubscribe = null;
  subscribedSite = "";
  wsOpen = false;
  buffer = [];
}

/** Replays batches received for the active site while no listener was attached, then streams new ones. */
export function listenToStreamsBackground(onBatch: BatchListener, onStatus: StatusListener): () => void {
  startStreamsBackground();
  batchListeners.add(onBatch);
  statusListeners.add(onStatus);
  onStatus(wsOpen);
  for (const batch of buffer) onBatch(batch);
  return () => {
    batchListeners.delete(onBatch);
    statusListeners.delete(onStatus);
  };
}
