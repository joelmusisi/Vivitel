import { scopeKey, type SiteAssignment } from "./scopeTree";
import type { Dealer } from "./types";

export type OutsideScope = { key: string; tenantId: string; siteId: string; siteName: string };

/** Stored places that are not in the loaded hierarchy: outside this editor's view, or since deleted. */
export function scopesOutsideTree(scopes: string[], dealers: Dealer[], stored: SiteAssignment[]): OutsideScope[] {
  const known = new Set<string>();
  for (const dealer of dealers) {
    known.add(dealer.id);
    for (const org of dealer.organisations ?? []) {
      known.add(`${dealer.id}:${org.id}`);
      for (const database of org.databases ?? []) {
        const tenantId = `${dealer.id}:${org.id}:${database.id}`;
        known.add(tenantId);
        for (const site of database.sites ?? []) known.add(scopeKey(tenantId, site.id));
      }
    }
  }
  return scopes
    .filter((key) => !known.has(key))
    .map((key) => {
      const [tenantId, siteId = ""] = key.split("|");
      const siteName = stored.find((row) => row.tenantId === tenantId && row.siteId === siteId)?.siteName ?? "";
      return { key, tenantId, siteId, siteName };
    })
    // Legacy flat ids ("default", "west-africa") are not full database paths; the server rejects them.
    .filter((row) => row.tenantId.split(":").filter((part) => part.trim()).length >= 3);
}

export function resolveEditSaveTenantId(input: {
  editingUserTenantId?: string;
  activeTenantId?: string;
  resolvedRoleTenantId?: string;
  assignmentTenantIds: string[];
  siteTenantIds: string[];
}): string {
  const editing = String(input.editingUserTenantId ?? "").trim();
  if (editing) return editing;
  const active = String(input.activeTenantId ?? "").trim();
  if (active) return active;
  return String(
    input.resolvedRoleTenantId || input.assignmentTenantIds[0] || input.siteTenantIds[0] || ""
  ).trim();
}
