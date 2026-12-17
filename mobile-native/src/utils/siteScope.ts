import type { HierarchyDealer } from "../api/fleet";

/**
 * Which vehicles belong to a site. Same rules as the website
 * (frontend/src/utils/selectionScope.ts and viviCategories.ts); keep them in step.
 */

export type SiteOption = {
  id: string;
  name: string;
  /** Database that holds this site's vehicles: "dealerId:organisationId:databaseId". */
  tenantId: string;
  context: string;
};

const text = (value: unknown) => String(value ?? "").trim();
const token = (value: string) => text(value).toLowerCase().replace(/[^a-z0-9]+/g, "");

function parseSiteLabel(raw: string): { family: string; site: string; full: string } {
  const full = text(raw);
  const slash = full.indexOf("/");
  if (slash > 0 && slash < full.length - 1) {
    const family = full.slice(0, slash).trim();
    const site = full.slice(slash + 1).trim();
    if (family && site) return { family, site, full };
  }
  const decommissioned = full.match(/^XN[_\-\s]+(.*decommission.*)$/i);
  if (decommissioned) return { family: "", site: decommissioned[1].trim(), full };
  const code = full.match(/^((?:CPP|EACOP)(?:[_-][A-Za-z0-9]+)?)\b(.*)$/i);
  if (code) {
    const family = code[1].trim();
    return { family, site: code[2].replace(/^[\s_\-/]+/, "").trim() || family, full };
  }
  return { family: "", site: full, full };
}

/** True when an asset's stored site is this hierarchy site ("FAMILY/Leaf" also matches a plain "Leaf"). */
export function siteMatches(assetSite: unknown, siteName: unknown): boolean {
  const left = text(assetSite);
  const right = text(siteName);
  if (!left || !right) return false;
  if (token(left) && token(left) === token(right)) return true;
  const asset = parseSiteLabel(left);
  const target = parseSiteLabel(right);
  const assetFull = token(asset.full);
  const targetFull = token(target.full);
  const assetLeaf = token(asset.site);
  const targetLeaf = token(target.site);
  if (assetFull && assetFull === targetLeaf) return true;
  if (targetFull && targetFull === assetLeaf) return true;
  if (!assetLeaf || assetLeaf !== targetLeaf) return false;
  const assetFamily = token(asset.family);
  const targetFamily = token(target.family);
  return !assetFamily || !targetFamily || assetFamily === targetFamily;
}

/** Assets at the selected site; no site selected means the whole database. */
export function assetsAtSite<T extends object>(assets: T[], siteName: string): T[] {
  if (!text(siteName)) return assets;
  return assets.filter((asset) => {
    const row = asset as Record<string, unknown>;
    const site = [row.site, row.siteName, row.group, row.groupName].map(text).find(Boolean);
    return siteMatches(site, siteName);
  });
}

/** Every site the user can open, each with the database it lives in. */
export function sitesFromHierarchy(dealers: HierarchyDealer[]): SiteOption[] {
  const options = new Map<string, SiteOption>();
  for (const dealer of dealers) {
    for (const organisation of dealer.organisations ?? []) {
      for (const database of organisation.databases ?? []) {
        const tenantId = [dealer.id, organisation.id, database.id].join(":");
        for (const site of database.sites ?? []) {
          const name = text(site.name);
          // Two organisations can each have a site with this name, so the database is part of the key.
          const key = `${tenantId}|${name.toLowerCase()}`;
          if (!name || options.has(key)) continue;
          options.set(key, {
            id: key,
            name,
            tenantId,
            context: [dealer.name, organisation.name, database.name].map(text).filter(Boolean).join(" · ")
          });
        }
      }
    }
  }
  return [...options.values()];
}

/** Readable names for a "dealerId:organisationId:databaseId" tenant, or null when it isn't in the hierarchy. */
export function tenantLabel(dealers: HierarchyDealer[], tenantId: string): { name: string; context: string } | null {
  for (const dealer of dealers) {
    for (const organisation of dealer.organisations ?? []) {
      for (const database of organisation.databases ?? []) {
        if ([dealer.id, organisation.id, database.id].join(":") !== tenantId) continue;
        return {
          name: text(database.name) || text(organisation.name),
          context: [dealer.name, organisation.name].map(text).filter(Boolean).join(" · ")
        };
      }
    }
  }
  return null;
}
