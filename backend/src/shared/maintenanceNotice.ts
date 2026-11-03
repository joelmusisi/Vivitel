/**
 * Global "software update in progress" flag.
 *
 * One platform-wide row (not per tenant/site): the staged deploy turns it on before the first
 * module and clears it after the last module passes verification. The login page and header read
 * it through GET /health/maintenance. Reads never throw and never block sign-in: any store or
 * parse failure reads as "inactive".
 *
 * The flag carries its own expiry so a deploy that dies half-way cannot leave the notice up forever.
 */

export const MAINTENANCE_KV_KEY = "system:maintenance:v1";
export const MAINTENANCE_KV_TENANT = "__system__";

export const DEFAULT_MAINTENANCE_MESSAGE =
  "We are currently performing a software update. You may experience intermittent connectivity while the update is in progress.";

/** Upper bound for one notice; a stuck deploy drops the banner after this. */
export const MAX_MAINTENANCE_MINUTES = 12 * 60;
export const DEFAULT_MAINTENANCE_MINUTES = 3 * 60;

export type MaintenanceState = {
  active: boolean;
  message: string;
  startedAt: string | null;
  expiresAt: string | null;
  /** Module currently going up (for the deploy log; the UI does not show it). */
  module: string | null;
  updatedAt: string | null;
};

export const INACTIVE_MAINTENANCE: MaintenanceState = Object.freeze({
  active: false,
  message: DEFAULT_MAINTENANCE_MESSAGE,
  startedAt: null,
  expiresAt: null,
  module: null,
  updatedAt: null
});

const cleanText = (value: unknown, max: number) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);

const isoOrNull = (value: unknown) => {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

/** Parses a stored row. Expired or malformed rows read as inactive. */
export function parseMaintenanceState(raw: unknown, now = Date.now()): MaintenanceState {
  let value: any = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return { ...INACTIVE_MAINTENANCE };
    }
  }
  if (!value || typeof value !== "object" || value.active !== true) return { ...INACTIVE_MAINTENANCE };
  const expiresAt = isoOrNull(value.expiresAt);
  if (!expiresAt || Date.parse(expiresAt) <= now) return { ...INACTIVE_MAINTENANCE };
  return {
    active: true,
    message: cleanText(value.message, 400) || DEFAULT_MAINTENANCE_MESSAGE,
    startedAt: isoOrNull(value.startedAt),
    expiresAt,
    module: cleanText(value.module, 80) || null,
    updatedAt: isoOrNull(value.updatedAt)
  };
}

export type MaintenanceUpdate = {
  active?: unknown;
  message?: unknown;
  module?: unknown;
  expiresInMinutes?: unknown;
};

/**
 * Builds the next stored row from a write request. Turning the flag on again keeps the original
 * startedAt so the notice reads as one update across every module.
 */
export function buildMaintenanceState(
  update: MaintenanceUpdate,
  previous: MaintenanceState,
  now = Date.now()
): MaintenanceState {
  const at = new Date(now).toISOString();
  if (update.active !== true) return { ...INACTIVE_MAINTENANCE, updatedAt: at };
  const requested = Number(update.expiresInMinutes);
  const minutes = Number.isFinite(requested) && requested > 0
    ? Math.min(MAX_MAINTENANCE_MINUTES, requested)
    : DEFAULT_MAINTENANCE_MINUTES;
  return {
    active: true,
    message: cleanText(update.message, 400) || DEFAULT_MAINTENANCE_MESSAGE,
    startedAt: previous.active && previous.startedAt ? previous.startedAt : at,
    expiresAt: new Date(now + minutes * 60_000).toISOString(),
    module: cleanText(update.module, 80) || null,
    updatedAt: at
  };
}

/** What the public read returns: no module name or other deploy detail leaks to browsers. */
export function publicMaintenanceView(state: MaintenanceState) {
  return {
    active: state.active,
    message: state.active ? state.message : "",
    startedAt: state.active ? state.startedAt : null,
    expiresAt: state.active ? state.expiresAt : null
  };
}
