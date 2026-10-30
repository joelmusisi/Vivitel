import { eventMatchesAllowedLabels, type StreamLiveNotification } from "./streamLive";

/** Same window as TRAIL_NOTIFICATION_ACTIVE_MS (trailNotificationMarker imports Leaflet, so not reused here). */
export const ATTENTION_ACTIVE_MS = 30 * 60 * 1000;

/** A notification ticked in the Live Tracking selector and when it was ticked. */
export type SelectedAttentionNotification = {
  name: string;
  eventType: string;
  selectedAtMs: number;
};

export type AttentionAssetLike = {
  id: string;
  registration?: string;
  assetDescription?: string;
  name?: string;
  imei?: string;
  traccarDeviceId?: number;
};

const compactLabel = (value: unknown) =>
  String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");

/** Short tokens ("UA", "12") would match half the fleet by containment. */
const MIN_CONTAINMENT_LENGTH = 5;

/**
 * Info Hub labels notes with the Traccar device name ("UA 427EC") while the asset list shows
 * "SHACKMAN UA 427EC", so compare compact labels by equality or containment.
 */
export function noteMatchesAsset(
  note: Pick<StreamLiveNotification, "asset" | "deviceId">,
  asset: AttentionAssetLike
): boolean {
  if (
    typeof note.deviceId === "number"
    && typeof asset.traccarDeviceId === "number"
    && note.deviceId === asset.traccarDeviceId
  ) {
    return true;
  }
  const noteLabel = compactLabel(note.asset);
  if (!noteLabel) return false;
  for (const candidate of [asset.registration, asset.assetDescription, asset.name, asset.imei]) {
    const label = compactLabel(candidate);
    if (!label) continue;
    if (label === noteLabel) return true;
    const shorter = label.length < noteLabel.length ? label : noteLabel;
    if (shorter.length >= MIN_CONTAINMENT_LENGTH && (label.includes(noteLabel) || noteLabel.includes(label))) {
      return true;
    }
  }
  return false;
}

/** Selected notification whose type matches the note, or null. */
export function matchSelectedNotification(
  note: Pick<StreamLiveNotification, "event" | "traccarType">,
  selected: SelectedAttentionNotification[]
): SelectedAttentionNotification | null {
  for (const sel of selected) {
    const typeMap = sel.eventType ? { [sel.name]: sel.eventType } : undefined;
    const labels = [sel.name];
    if (sel.eventType && sel.eventType.toLowerCase() !== "default") labels.push(sel.eventType);
    if (eventMatchesAllowedLabels(note, labels, typeMap)) return sel;
  }
  return null;
}

/**
 * Asset id → latest matching notification time, for notes that fired after their notification
 * type was selected and are still inside the attention window.
 */
export function computeAttentionAssets(
  notes: Array<Pick<StreamLiveNotification, "asset" | "deviceId" | "event" | "traccarType" | "timestamp">>,
  selected: SelectedAttentionNotification[],
  assets: AttentionAssetLike[],
  nowMs = Date.now(),
  activeMs = ATTENTION_ACTIVE_MS
): Map<string, number> {
  const out = new Map<string, number>();
  if (selected.length === 0 || assets.length === 0) return out;
  for (const note of notes) {
    const atMs = Number(note.timestamp);
    if (!Number.isFinite(atMs) || nowMs - atMs >= activeMs) continue;
    const sel = matchSelectedNotification(note, selected);
    if (!sel || atMs < sel.selectedAtMs) continue;
    const asset = assets.find((row) => noteMatchesAsset(note, row));
    if (!asset) continue;
    out.set(asset.id, Math.max(out.get(asset.id) ?? 0, atMs));
  }
  return out;
}
