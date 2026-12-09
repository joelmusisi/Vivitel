import { resolveRoleScopeRulesByName } from "../../../utils/roleScopeRules";
import { roleDisplayName } from "../../../utils/standardRoles";
import { scopeKey, type ScopeNode } from "./scopeTree";
import type { GroupScopeRow, RbacRole } from "./types";

/** What a security group gives at one place. */
export type GroupPermission = { scopeId: string; siteId: string; siteName: string; roleIds: string[] };

/** Row for groups made before places existed: their roles apply on the sites given to each member. */
export const OWN_ACCESS_KEY = "@own";

export const permissionKey = (permission: Pick<GroupPermission, "scopeId" | "siteId">) => scopeKey(permission.scopeId, permission.siteId);

export function permissionsOfGroup(rows: GroupScopeRow[], groupId: string): GroupPermission[] {
  const byKey = new Map<string, GroupPermission>();
  for (const row of rows) {
    if (row.groupId !== groupId) continue;
    const key = scopeKey(row.scopeId, row.siteId);
    const item = byKey.get(key) ?? { scopeId: row.scopeId, siteId: row.siteId || "", siteName: row.siteName ?? "", roleIds: [] };
    if (!item.roleIds.includes(row.roleId)) item.roleIds.push(row.roleId);
    byKey.set(key, item);
  }
  return [...byKey.values()];
}

/** Add the chosen places that are not on the group yet. Places already there keep their roles. */
export function addPlaces(
  current: GroupPermission[],
  keys: string[],
  nodes: Map<string, ScopeNode>
): { next: GroupPermission[]; added: string[] } {
  const known = new Set(current.map(permissionKey));
  const added: string[] = [];
  const next = [...current];
  for (const key of keys) {
    const node = nodes.get(key);
    if (!node || known.has(key)) continue;
    next.push({ scopeId: node.scopeId, siteId: node.siteId, siteName: node.siteId ? node.name : "", roleIds: [] });
    added.push(key);
  }
  return { next, added };
}

export function placeName(
  permission: Pick<GroupPermission, "scopeId" | "siteId"> & { siteName?: string },
  nodes: Map<string, ScopeNode>
): string {
  const node = nodes.get(permissionKey(permission));
  if (node) return [...node.parents, node.name].join(" / ");
  return permission.siteName || "A place you cannot open";
}

/** Support and administrator roles open a whole database, so they cannot be given for one site. The server refuses them too. */
export const roleNeedsWholeDatabase = (role: Pick<RbacRole, "name" | "standardRoleKey">) =>
  ["admin", "own-support", "dealer-support", "database-support"].includes(resolveRoleScopeRulesByName(roleDisplayName(role)).key);
