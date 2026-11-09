/**
 * The notifications a user has chosen to track, shared by Live Tracking, Trip Timeline,
 * Video Gallery and the Video Telematics dashboard.
 *
 * Saved in this browser per tenant, user and site, so sites never share a selection.
 * Names are stored as tokens because each page has its own row ids for the same notification.
 */
import { useCallback, useEffect, useState } from "react";
import { CMSV6_ALARM_MAPPINGS, cmsv6AlarmMappingForAlert } from "./cmsv6AlarmTypes";
import {
  readActiveSiteName,
  readActiveTenantId,
  readUserScopedJson,
  subscribeScopeChange,
  writeUserScopedJson
} from "./tenantContext";

export const TRACKED_NOTIFICATIONS_EVENT = "vivi:trackednotifications";

const STORAGE_BASE = "vivi.trackedNotifications";
const LIVE_TRACKING_KEY = "vivi.liveTracking.selectedEvents";
const LIVE_TRACKING_ID_PREFIX = "bound-notif-";

export const notificationToken = (value: unknown): string =>
  String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ");

const storageKey = (site: string) => `${STORAGE_BASE}:${notificationToken(site) || "_"}`;

const cleanTokens = (values: unknown[]): string[] =>
  Array.from(new Set(values.map(notificationToken).filter(Boolean)));

/** Carries a selection saved before this store existed over on first use. */
function legacySelection(): string[] {
  const live = readUserScopedJson<unknown[]>(LIVE_TRACKING_KEY);
  if (Array.isArray(live) && live.length) {
    return cleanTokens(live.map((id) => String(id ?? "").replace(LIVE_TRACKING_ID_PREFIX, "")));
  }
  try {
    const tenant = String(readActiveTenantId() ?? "").trim() || "default";
    const raw = window.localStorage.getItem(`vivi.vtDashboard:${tenant}:enabledNotifs`);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return Array.isArray(parsed) ? cleanTokens(parsed) : [];
  } catch {
    return [];
  }
}

export function readTrackedNotifications(site = readActiveSiteName()): string[] {
  if (typeof window === "undefined") return [];
  const key = storageKey(site);
  const saved = readUserScopedJson<unknown[]>(key);
  if (Array.isArray(saved)) return cleanTokens(saved);
  const legacy = legacySelection();
  if (legacy.length) writeUserScopedJson(key, legacy);
  return legacy;
}

export function writeTrackedNotifications(tokens: string[], site = readActiveSiteName()) {
  if (typeof window === "undefined") return;
  writeUserScopedJson(storageKey(site), cleanTokens(tokens));
  window.dispatchEvent(new CustomEvent(TRACKED_NOTIFICATIONS_EVENT));
}

/**
 * Applies one page's choices. Notifications that page doesn't list are kept, so choosing on a
 * page with a shorter list can't wipe what was picked elsewhere.
 */
export function mergeTrackedTokens(current: string[], pageTokens: string[], selectedTokens: string[]): string[] {
  const onPage = new Set(pageTokens);
  return cleanTokens([...current.filter((token) => !onPage.has(token)), ...selectedTokens]);
}

const CMSV6_LABELS = new Set(CMSV6_ALARM_MAPPINGS.map((row) => row.label));

/**
 * Whether a notification label is tracked. Nothing tracked means everything shows. Standalone
 * cameras report shorter CMSV6 names, so those also match the library notification they map to.
 */
export function trackedNotificationMatcher(tokens: Set<string>): (label: string) => boolean {
  if (tokens.size === 0) return () => true;
  const cmsv6Keys = new Set<string>();
  for (const token of tokens) {
    const key = cmsv6AlarmMappingForAlert(token)?.key;
    if (key) cmsv6Keys.add(key);
  }
  return (label) => {
    if (tokens.has(notificationToken(label))) return true;
    if (!CMSV6_LABELS.has(label)) return false;
    const key = cmsv6AlarmMappingForAlert(label)?.key;
    return Boolean(key && cmsv6Keys.has(key));
  };
}

const sameTokens = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((token) => b.has(token));

export function useTrackedNotifications() {
  const [tokens, setTokens] = useState<Set<string>>(() => new Set(readTrackedNotifications()));

  useEffect(() => {
    const reload = () => {
      const next = new Set(readTrackedNotifications());
      setTokens((current) => (sameTokens(current, next) ? current : next));
    };
    window.addEventListener(TRACKED_NOTIFICATIONS_EVENT, reload);
    window.addEventListener("storage", reload);
    const unsubscribe = subscribeScopeChange(reload);
    return () => {
      window.removeEventListener(TRACKED_NOTIFICATIONS_EVENT, reload);
      window.removeEventListener("storage", reload);
      unsubscribe();
    };
  }, []);

  /** `pageNames` is everything the page lists; `selectedNames` is what is ticked there. */
  const commit = useCallback((pageNames: string[], selectedNames: string[]) => {
    writeTrackedNotifications(
      mergeTrackedTokens(readTrackedNotifications(), cleanTokens(pageNames), cleanTokens(selectedNames))
    );
  }, []);

  return { tokens, commit };
}
