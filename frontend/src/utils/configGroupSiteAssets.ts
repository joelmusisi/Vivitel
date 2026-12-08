/** Helpers for linking site assets to configuration groups. */

const normalize = (value: string) => String(value ?? "").trim().toLowerCase();

export type ConfigGroupLike = {
  id?: string;
  name?: string;
  site?: string;
};

export type AssetConfigGroupLike = {
  site?: string;
  configGroup?: string;
  configurationGroup?: string;
};

export function isDefaultConfigGroupRef(value: unknown): boolean {
  const key = normalize(String(value ?? ""));
  return !key || key === "default" || key === "default-group" || key === "default group";
}

/**
 * The automatic "Default" group. A group that was given its own name and a site is a real one, even when its
 * id is still "default-group" (the first group of a database can be a renamed default).
 */
export function isPlaceholderConfigGroup(group: ConfigGroupLike): boolean {
  if (isDefaultConfigGroupRef(group.name)) return true;
  return isDefaultConfigGroupRef(group.id) && !normalize(String(group.site ?? ""));
}

export function readAssetConfigGroupRef(asset: AssetConfigGroupLike): string {
  return String(asset.configGroup ?? asset.configurationGroup ?? "").trim();
}

export function configGroupRefs(group: Pick<ConfigGroupLike, "id" | "name">): string[] {
  return [group.id, group.name].map((value) => String(value ?? "").trim()).filter(Boolean);
}

export function assetMatchesConfigGroupRef(
  asset: AssetConfigGroupLike,
  group: Pick<ConfigGroupLike, "id" | "name">
): boolean {
  const assigned = readAssetConfigGroupRef(asset);
  if (!assigned) return false;
  const assignedKey = normalize(assigned);
  return configGroupRefs(group).some((ref) => normalize(ref) === assignedKey);
}

/** True when the asset is on Default / empty — safe to auto-join a site group. */
export function assetConfigGroupIsUnassignedOrDefault(asset: AssetConfigGroupLike, allGroups: ConfigGroupLike[] = []): boolean {
  const ref = readAssetConfigGroupRef(asset);
  if (!isDefaultConfigGroupRef(ref)) return false;
  // The group's name is stored too: an asset that names a group was assigned to it.
  if (!isDefaultConfigGroupRef(asset.configurationGroup)) return false;
  return !ref || !allGroups.some((group) => normalize(String(group.id ?? "")) === normalize(ref) && !isPlaceholderConfigGroup(group));
}

export function listConfigGroupsForSite<T extends ConfigGroupLike>(groups: T[], site: string): T[] {
  const target = normalize(site);
  if (!target) return [];
  return (groups ?? []).filter((group) => normalize(String(group.site ?? "")) === target);
}

/**
 * Preferred config group for a site: the sole non-default site group when unique,
 * otherwise null (caller keeps explicit assignment / Default).
 */
export function resolvePreferredConfigGroupForSite<T extends ConfigGroupLike>(
  groups: T[],
  site: string
): T | null {
  const siteGroups = listConfigGroupsForSite(groups, site).filter((group) => !isPlaceholderConfigGroup(group));
  if (siteGroups.length === 1) return siteGroups[0];
  return null;
}

/**
 * Assets on this site that belong to the group, including unassigned/Default assets
 * when this group is the site's preferred (sole) configuration group.
 */
export function listAssetsForConfigGroup<T extends AssetConfigGroupLike>(
  group: ConfigGroupLike,
  assets: T[],
  allGroups: ConfigGroupLike[] = []
): T[] {
  const site = String(group.site ?? "").trim();
  if (!site) return [];
  const preferred =
    allGroups.length > 0 ? resolvePreferredConfigGroupForSite(allGroups, site) : null;
  const groupIsPreferred =
    preferred != null
    && (
      normalize(String(preferred.id ?? "")) === normalize(String(group.id ?? ""))
      || normalize(String(preferred.name ?? "")) === normalize(String(group.name ?? ""))
    );

  return (assets ?? []).filter((asset) => {
    const assetSite = String(asset.site ?? "").trim();
    if (normalize(assetSite) !== normalize(site)) return false;
    if (assetMatchesConfigGroupRef(asset, group)) return true;
    // "default-group" with another group's name: the name says where the asset belongs.
    if (
      isDefaultConfigGroupRef(readAssetConfigGroupRef(asset))
      && !isDefaultConfigGroupRef(asset.configurationGroup)
      && normalize(String(asset.configurationGroup)) === normalize(String(group.name ?? ""))
    ) {
      return true;
    }
    if (groupIsPreferred && assetConfigGroupIsUnassignedOrDefault(asset, allGroups)) return true;
    // When allGroups is empty (compile path without catalog), still pull Default/empty
    // site assets into any non-default site-scoped group so newly added assets compile.
    if (
      allGroups.length === 0
      && !isPlaceholderConfigGroup(group)
      && assetConfigGroupIsUnassignedOrDefault(asset)
    ) {
      return true;
    }
    return false;
  });
}

export function countAssetsForConfigGroups(
  groups: ConfigGroupLike[],
  assets: AssetConfigGroupLike[]
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const group of groups) {
    const n = listAssetsForConfigGroup(group, assets, groups).length;
    for (const ref of configGroupRefs(group)) {
      counts.set(normalize(ref), n);
    }
  }
  return counts;
}
