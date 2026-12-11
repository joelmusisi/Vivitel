import type { HierarchyVisibility } from "../../../utils/roleScopeRules";
import type { Dealer } from "./types";

/** A place in the hierarchy. Access to it covers everything below it. */
export type ScopeLevel = "dealer" | "organisation" | "database" | "site";
export type ScopeNode = {
  /** `dealer[:organisation[:database]]`, with `|site` for a single site. */
  key: string;
  level: ScopeLevel;
  scopeId: string;
  siteId: string;
  name: string;
  /** Names of the visible levels above it. */
  parents: string[];
  children: ScopeNode[];
};
export type SiteAssignment = { tenantId: string; siteId: string; siteName?: string };

/** Same words as the organisation ribbon. */
export const LEVEL_LABEL: Record<ScopeLevel, string> = {
  dealer: "Organisation",
  organisation: "Dealer Group",
  database: "Database",
  site: "Site"
};
export const LEVEL_PLURAL: Record<ScopeLevel, string> = {
  dealer: "Organisations",
  organisation: "Dealer Groups",
  database: "Databases",
  site: "Sites"
};

export const scopeKey = (scopeId: string, siteId = "") => (siteId ? `${scopeId}|${siteId}` : scopeId);

const ALL_LEVELS: Pick<HierarchyVisibility, "showDealer" | "showOrganisation" | "showDatabase"> = {
  showDealer: true,
  showOrganisation: true,
  showDatabase: true
};

/** The hierarchy as places. A level hidden from this person is left out and what is below it moves up. */
export function buildScopeTree(dealers: Dealer[], visibility = ALL_LEVELS): ScopeNode[] {
  const place = (
    shown: boolean,
    base: Omit<ScopeNode, "key" | "children">,
    childrenFor: (parents: string[]) => ScopeNode[]
  ): ScopeNode[] => {
    if (!shown) return childrenFor(base.parents);
    const children = childrenFor([...base.parents, base.name]);
    return [{ ...base, key: scopeKey(base.scopeId, base.siteId), children }];
  };
  return dealers.flatMap((dealer) =>
    place(visibility.showDealer, { level: "dealer", scopeId: dealer.id, siteId: "", name: dealer.name, parents: [] }, (inDealer) =>
      (dealer.organisations ?? []).flatMap((org) => {
        const orgScope = `${dealer.id}:${org.id}`;
        return place(visibility.showOrganisation, { level: "organisation", scopeId: orgScope, siteId: "", name: org.name, parents: inDealer }, (inOrg) =>
          (org.databases ?? []).flatMap((database) => {
            const scopeId = `${orgScope}:${database.id}`;
            return place(visibility.showDatabase, { level: "database", scopeId, siteId: "", name: database.name, parents: inOrg }, (inDatabase) =>
              (database.sites ?? []).flatMap((site) =>
                place(true, { level: "site", scopeId, siteId: site.id, name: site.name, parents: inDatabase }, () => [])
              )
            );
          })
        );
      })
    )
  );
}

export function flattenScopes(nodes: ScopeNode[]): ScopeNode[] {
  return nodes.flatMap((node) => [node, ...flattenScopes(node.children)]);
}

/** True when `outer` is above `inner`, so access to `outer` already includes it. */
export function scopeContains(outer: string, inner: string): boolean {
  if (outer === inner || outer.includes("|")) return false;
  return inner.startsWith(`${outer}:`) || inner.startsWith(`${outer}|`);
}

/**
 * Tick or untick a place. Ticking one drops the places below it, because they come with it. Ticking a place below
 * a chosen one narrows the choice to it, so a single site can be picked after its database.
 */
export function toggleScope(selected: string[], key: string, multiple = true): string[] {
  if (selected.includes(key)) return selected.filter((item) => item !== key);
  if (!multiple) return [key];
  return [...selected.filter((item) => !scopeContains(key, item) && !scopeContains(item, key)), key];
}

/** What is stored on a user for the chosen places: their databases, and the sites that limit some of them. */
export function scopesToAssignment(selected: string[], dealers: Dealer[]): { tenantIds: string[]; siteAssignments: SiteAssignment[] } {
  const tenantIds: string[] = [];
  const siteAssignments: SiteAssignment[] = [];
  for (const dealer of dealers) {
    for (const org of dealer.organisations ?? []) {
      for (const database of org.databases ?? []) {
        const tenantId = `${dealer.id}:${org.id}:${database.id}`;
        const whole = selected.some((key) => key === tenantId || scopeContains(key, tenantId));
        const sites = whole ? [] : (database.sites ?? []).filter((site) => selected.includes(scopeKey(tenantId, site.id)));
        if (whole || sites.length) tenantIds.push(tenantId);
        for (const site of sites) siteAssignments.push({ tenantId, siteId: site.id, siteName: site.name });
      }
    }
  }
  return { tenantIds, siteAssignments };
}

/** The places stored on a user. A database without sites of its own is held in full. */
export function assignmentToScopes(tenantIds: string[], siteAssignments: SiteAssignment[]): string[] {
  const limited = new Set(siteAssignments.map((row) => row.tenantId));
  return Array.from(
    new Set([
      ...tenantIds.filter((id) => id && !limited.has(id)),
      ...siteAssignments.filter((row) => row.tenantId && row.siteId).map((row) => scopeKey(row.tenantId, row.siteId))
    ])
  );
}
