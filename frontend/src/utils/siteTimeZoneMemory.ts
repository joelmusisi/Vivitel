import type { SiteTimeZoneSettings } from "./api";

/**
 * Last time zone settings the server confirmed, per database. Pages format times before their own load
 * finishes, and a failed refresh answers "nothing": both used to show EAT until the next good answer.
 */
const memory = new Map<string, SiteTimeZoneSettings>();
const storageKey = (tenantId: string) => `vivi.siteTimeZones.known:${tenantId || "_"}`;

export function rememberSiteTimeZones(tenantId: string, settings: SiteTimeZoneSettings) {
  memory.set(tenantId, settings);
  try {
    window.localStorage.setItem(storageKey(tenantId), JSON.stringify(settings));
  } catch {
    // Private mode or full storage: the in-memory copy still holds for this visit.
  }
}

export function knownSiteTimeZones(tenantId: string): SiteTimeZoneSettings | null {
  const held = memory.get(tenantId);
  if (held) return held;
  try {
    const parsed = JSON.parse(window.localStorage.getItem(storageKey(tenantId)) ?? "null");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    memory.set(tenantId, parsed);
    return parsed;
  } catch {
    return null;
  }
}

export function forgetSiteTimeZonesForTests() {
  memory.clear();
}
