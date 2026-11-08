/**
 * Pure tenant / site access rules the Worker applies before it forwards a request with the
 * service key. Nothing here reads or writes storage: callers pass in what they looked up.
 */

/** Same token rule as the frontend scope keys (scopeIsolation.normalizeScopeToken). */
export const scopeToken = (value: unknown) =>
  String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

/** What a caller may see inside one tenant. `siteNames: null` = every site in the tenant. */
export type SiteScope = { siteNames: string[] | null };

export const rowSite = (row: unknown): string => {
  const r = (row ?? {}) as Record<string, unknown>;
  return String(r.site ?? r.siteName ?? r.dbSite ?? "").trim();
};

/**
 * Whether a site-limited caller may see/change this row.
 * - A row on one of the caller's sites: yes.
 * - A row on another site: no.
 * - A row with no site: only for collections that hold tenant-wide rows (config groups,
 *   bindings without a site, …). Assets always belong to a site.
 */
export function rowInSiteScope(row: unknown, scope: SiteScope, opts: { siteRequired: boolean }): boolean {
  if (!scope.siteNames) return true;
  const site = rowSite(row);
  if (!site) return !opts.siteRequired;
  const token = scopeToken(site);
  return scope.siteNames.some((name) => scopeToken(name) === token);
}

/** Response fields holding operational rows, and whether each row must carry a site. */
export const OPERATIONAL_LIST_FIELDS: Record<string, { siteRequired: boolean }> = {
  assets: { siteRequired: true },
  anchors: { siteRequired: true },
  cameras: { siteRequired: false },
  trips: { siteRequired: false },
  warehouses: { siteRequired: false },
  groups: { siteRequired: false },
  bindings: { siteRequired: false }
};

/** Single-row responses (`{ asset: {...} }`, `{ camera: {...} }`, …). */
const OPERATIONAL_ITEM_FIELDS: Record<string, { siteRequired: boolean }> = {
  asset: { siteRequired: true },
  anchor: { siteRequired: true },
  camera: { siteRequired: false },
  trip: { siteRequired: false },
  warehouse: { siteRequired: false },
  group: { siteRequired: false },
  binding: { siteRequired: false }
};

/**
 * Drop rows outside the caller's sites from an operational JSON response. Returns the body
 * unchanged for tenant-wide callers. Returns `null` when a single-row response is out of scope.
 */
export function filterOperationalBody(body: unknown, scope: SiteScope): unknown | null {
  if (!scope.siteNames || !body || typeof body !== "object" || Array.isArray(body)) return body;
  const out: Record<string, unknown> = { ...(body as Record<string, unknown>) };
  for (const [field, rule] of Object.entries(OPERATIONAL_LIST_FIELDS)) {
    const rows = out[field];
    if (!Array.isArray(rows)) continue;
    out[field] = rows.filter((row) => rowInSiteScope(row, scope, rule));
    if (typeof out.count === "number") out.count = (out[field] as unknown[]).length;
  }
  for (const [field, rule] of Object.entries(OPERATIONAL_ITEM_FIELDS)) {
    const row = out[field];
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    if (!rowInSiteScope(row, scope, rule)) return null;
  }
  return out;
}

/** Rows a write request carries: the body itself, or arrays under the known list fields. */
export function rowsInWriteBody(body: unknown): Record<string, unknown>[] {
  if (Array.isArray(body)) return body.filter((row) => row && typeof row === "object") as Record<string, unknown>[];
  if (!body || typeof body !== "object") return [];
  const record = body as Record<string, unknown>;
  const lists = Object.keys(OPERATIONAL_LIST_FIELDS)
    .map((field) => record[field])
    .filter(Array.isArray) as unknown[][];
  if (lists.length) return lists.flat().filter((row) => row && typeof row === "object") as Record<string, unknown>[];
  return [record];
}

// ---------------------------------------------------------------------------------------------
// /kv keys

/**
 * Key prefixes the Worker keeps for itself in KV: sessions, password hashes, share links,
 * personal access tokens, hierarchy, maintenance, caches, demo records, … The generic /kv
 * API must never read or write these, whoever is calling.
 */
export const RESERVED_KV_PREFIXES = [
  "auth:",
  "rbac:",
  "pat:",
  "share:",
  "system:",
  "migration:",
  "hierarchy:",
  "support:",
  "support-email:",
  "chat:",
  "presence:",
  "vivi:",
  "geo:",
  "scoped-kv:",
  "region:",
  "home:dash:",
  "deliver:store:",
  "location-alerts-recovered",
  "routes-library:"
] as const;

export function isReservedKvKey(key: string): boolean {
  const k = String(key ?? "").trim().toLowerCase();
  return RESERVED_KV_PREFIXES.some((prefix) => k.startsWith(prefix));
}

/** `…:tenant:{token}[:site:{token}]` parts of a scoped settings key. */
export function parseKvScope(key: string): { tenantToken: string; siteToken: string } | null {
  const match = /:tenant:([^:]+)(?::site:([^:]+))?/i.exec(String(key ?? ""));
  if (!match) return null;
  return { tenantToken: scopeToken(match[1]), siteToken: scopeToken(match[2] ?? "") };
}

export type KvAccessInput = {
  key: string;
  isAdmin: boolean;
  /** Tenant the caller sent (x-tenant-id / ?tenant=) and passed the rights check for, or "". */
  checkedTenant: string;
  /** Tenants the caller holds directly (exact ids). */
  allowedTenants: string[];
  /** Sites the caller is limited to in the checked tenant; null = all sites. */
  siteNames: string[] | null;
  /** The signed-in user, for per-user keys ("" for platform keys). */
  userId?: string;
};

const USER_PREFS_KEY = /^user-prefs:.*:([^:]+)$/i;

/** Tenant part of a stored key: database-level, without the region partition prefix. */
export function kvTenantToken(tenantId: string): string {
  const parts = String(tenantId ?? "")
    .trim()
    .replace(/^region:[a-z0-9-]+:/i, "")
    .split(":")
    .map((part) => part.trim())
    .filter(Boolean);
  return scopeToken(parts.slice(0, 3).join(":"));
}

/**
 * Where a settings key is stored for this tenant. App keys saved without a tenant in the name
 * (libraries:firmware, settings:siteTimeZones, ...) get one, so tenants no longer overwrite
 * each other. Keys that already name a tenant, per-user keys and tenantless platform callers
 * keep the key as sent. The old shared row is left as it is: see readers' fallback.
 */
export function tenantSeparatedKvKey(key: string, tenantId: string): string {
  const token = kvTenantToken(tenantId);
  if (!token || USER_PREFS_KEY.test(key)) return key;
  const scope = parseKvScope(key);
  if (!scope) return `${key}:tenant:${token}`;
  if (scope.tenantToken === "global") return key.replace(/:tenant:global/i, `:tenant:${token}`);
  return key;
}

/** null when allowed, else the reason for a 403. */
export function kvAccessDenial(input: KvAccessInput): string | null {
  if (isReservedKvKey(input.key)) return "This key is reserved.";
  if (input.isAdmin) return null;
  const owner = USER_PREFS_KEY.exec(input.key)?.[1];
  if (owner) return owner === input.userId || owner === "anon" ? null : "This key belongs to another user.";
  const scope = parseKvScope(input.key);
  // Without a tenant the key would be the old store shared by every tenant.
  if (!scope || !scope.tenantToken || scope.tenantToken === "global") {
    return input.checkedTenant ? null : "A tenant is required for this key.";
  }
  const checked = scopeToken(input.checkedTenant);
  const ownsTenant =
    (checked && checked === scope.tenantToken) ||
    input.allowedTenants.some(
      (tenant) =>
        scopeToken(tenant) === scope.tenantToken ||
        scopeToken(String(tenant).replace(/^region:[a-z0-9-]+:/i, "")) === scope.tenantToken
    );
  if (!ownsTenant) return "This key belongs to another tenant.";
  if (scope.siteToken && input.siteNames && checked === scope.tenantToken) {
    if (!input.siteNames.some((name) => scopeToken(name) === scope.siteToken)) {
      return "This key belongs to another site.";
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Devices

/** Identifiers the dashboard uses for a device (buildDeviceRow in DeviceRemoteActions). */
export function deviceIdentifiers(row: unknown): string[] {
  const r = (row ?? {}) as Record<string, unknown>;
  return [r.deviceId, r.imei, r.uniqueId, r.cameraId, r.cameraSerial, r.serial, r.id, r.registration]
    .map((value) => String(value ?? "").trim())
    .filter(Boolean);
}

/** The asset or camera row in the caller's tenant (and sites) that owns this device id. */
export function findOwnedDevice(
  deviceId: string,
  assets: unknown[],
  cameras: unknown[],
  scope: SiteScope
): Record<string, unknown> | null {
  const id = String(deviceId ?? "").trim();
  if (!id) return null;
  const matches = (row: unknown) => deviceIdentifiers(row).includes(id);
  const asset = assets.find((row) => matches(row) && rowInSiteScope(row, scope, { siteRequired: true }));
  if (asset) return asset as Record<string, unknown>;
  const camera = cameras.find((row) => matches(row) && rowInSiteScope(row, scope, { siteRequired: false }));
  return (camera as Record<string, unknown>) ?? null;
}
