import { useEffect, useState } from "react";
import { getApiBaseUrl } from "./api";

/**
 * "Software update in progress" flag (GET /health/maintenance), set by the staged deploy.
 * Purely informational: it never gates sign-in or any request. Fetch failures keep the last
 * active notice until its own expiry (the API restarts during a deploy), otherwise read as off.
 */

export const DEFAULT_MAINTENANCE_MESSAGE =
  "We are currently performing a software update. You may experience intermittent connectivity while the update is in progress.";

export type MaintenanceNotice = {
  active: boolean;
  message: string;
  expiresAt: string | null;
};

export const INACTIVE_NOTICE: MaintenanceNotice = { active: false, message: "", expiresAt: null };

const STORAGE_KEY = "vivi:maintenance-notice:v1";
const POLL_MS = 60_000;
const FETCH_TIMEOUT_MS = 4_000;

/** Normalises a server or cached payload; expired or malformed reads as inactive. */
export function normalizeNotice(raw: unknown, now = Date.now()): MaintenanceNotice {
  const value = raw as Record<string, unknown> | null;
  if (!value || typeof value !== "object" || value.active !== true) return INACTIVE_NOTICE;
  const expiresAt = String(value.expiresAt ?? "").trim();
  const expiresMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresMs) || expiresMs <= now) return INACTIVE_NOTICE;
  const message = String(value.message ?? "").trim() || DEFAULT_MAINTENANCE_MESSAGE;
  return { active: true, message, expiresAt: new Date(expiresMs).toISOString() };
}

/** Picks what to show: a fresh answer wins; with no answer, an unexpired active notice stays up. */
export function resolveNotice(fetched: unknown | null, lastKnown: unknown, now = Date.now()): MaintenanceNotice {
  if (fetched != null) return normalizeNotice(fetched, now);
  return normalizeNotice(lastKnown, now);
}

const readLastKnown = (): unknown => {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

const writeLastKnown = (notice: MaintenanceNotice) => {
  try {
    if (notice.active) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(notice));
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage blocked: the notice still works for this page view.
  }
};

export async function fetchMaintenanceNotice(fetchImpl: typeof fetch = fetch): Promise<unknown | null> {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS) : null;
  try {
    const base = String(getApiBaseUrl() ?? "").replace(/\/$/, "");
    const response = await fetchImpl(`${base}/health/maintenance`, {
      cache: "no-store",
      signal: controller?.signal
    });
    if (!response.ok) return null;
    const body = (await response.json()) as Record<string, unknown>;
    // The Worker answers "unavailable" when it cannot reach the flag store: treat as no answer.
    if (body?.source === "unavailable") return null;
    return body;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function useMaintenanceNotice(): MaintenanceNotice {
  const [notice, setNotice] = useState<MaintenanceNotice>(() => normalizeNotice(readLastKnown()));

  useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      const fetched = await fetchMaintenanceNotice();
      if (cancelled) return;
      const next = resolveNotice(fetched, readLastKnown());
      if (fetched != null) writeLastKnown(next);
      setNotice((prev) =>
        prev.active === next.active && prev.message === next.message && prev.expiresAt === next.expiresAt ? prev : next
      );
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  return notice;
}
