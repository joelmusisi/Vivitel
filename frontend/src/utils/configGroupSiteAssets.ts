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

export function readAssetConfigGroupRef(asset: AssetConfigGroupLike): string {
  return String(asset.configGroup ?? asset.configurationGroup ?? "").trim();
}

export function configGroupRefs(group: Pick<ConfigGroupLike, "id" | "name">): string[] {
  return [group.id, group.name].map((value) => String(value ?? "").trim()).filter(Boolean);
}

/** True when the asset was assigned to this group, by id or by name. */
export function assetMatchesConfigGroupRef(
  asset: AssetConfigGroupLike,
  group: Pick<ConfigGroupLike, "id" | "name">
): boolean {
  const assigned = normalize(readAssetConfigGroupRef(asset));
  if (assigned && configGroupRefs(group).some((ref) => normalize(ref) === assigned)) return true;
  // "Default" or empty, but with a group's name next to it: the name says where the asset belongs.
  const name = normalize(String(asset.configurationGroup ?? ""));
  return isDefaultConfigGroupRef(assigned) && !isDefaultConfigGroupRef(name) && name === normalize(String(group.name ?? ""));
}

/** True when the asset has no group of its own yet. */
export function assetConfigGroupIsUnassignedOrDefault(asset: AssetConfigGroupLike): boolean {
  return isDefaultConfigGroupRef(readAssetConfigGroupRef(asset)) && isDefaultConfigGroupRef(asset.configurationGroup);
}

/** Assets on this site that were assigned to the group. A group starts empty: nothing joins it by itself. */
export function listAssetsForConfigGroup<T extends AssetConfigGroupLike>(group: ConfigGroupLike, assets: T[]): T[] {
  const site = normalize(String(group.site ?? ""));
  if (!site) return [];
  return (assets ?? []).filter((asset) => normalize(String(asset.site ?? "")) === site && assetMatchesConfigGroupRef(asset, group));
}

export function countAssetsForConfigGroups(
  groups: ConfigGroupLike[],
  assets: AssetConfigGroupLike[]
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const group of groups) {
    const n = listAssetsForConfigGroup(group, assets).length;
    for (const ref of configGroupRefs(group)) {
      counts.set(normalize(ref), n);
    }
  }
  return counts;
}
