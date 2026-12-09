/**
 * Access held by security groups.
 *
 * A group belongs to one database (its home) and holds a list of permissions. Each one names a place in
 * the hierarchy (dealer, organisation, database or site) and the roles that apply there. Members get all
 * of it, including databases and sites added later below that place. It is added to the access given on
 * the user, and it is worked out when rights are read: nothing is copied onto the user, so removing a
 * member or a permission takes the access away at once.
 *
 * Role ids always belong to the group's home database, and so do the pages ticked on those roles.
 */

type Statement = {
  bind(...values: unknown[]): Statement;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
};
type Db = { prepare(sql: string): Statement };

export const GROUP_SCOPES_TABLE_SQL =
  "CREATE TABLE IF NOT EXISTS rbac_group_scopes (tenant_id TEXT NOT NULL, group_id TEXT NOT NULL, scope_id TEXT NOT NULL, site_id TEXT NOT NULL DEFAULT '', site_name TEXT, role_id TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (tenant_id, group_id, scope_id, site_id, role_id))";
export const GROUP_SCOPES_INDEX_SQL = "CREATE INDEX IF NOT EXISTS idx_rbac_group_scopes_scope ON rbac_group_scopes(scope_id)";

/** One stored permission row: a place and one role. `siteId` is empty for a database or anything above it. */
export type GroupScope = { groupId: string; scopeId: string; siteId: string; siteName: string; roleId: string };

export type GroupGrant = GroupScope & {
  groupTenantId: string;
  groupName: string;
  roleName: string;
  roleLevel: number;
};

export type SiteRef = { tenantId: string; siteId: string; siteName?: string };

export type HierarchyTree = {
  dealers: Array<{
    id: string;
    organisations: Array<{ id: string; databases: Array<{ id: string; sites: Array<{ id: string; name: string }> }> }>;
  }>;
};

const text = (value: unknown) => String(value ?? "").trim();

/** "region:za:" for a database on a regional server, otherwise "". */
export const regionPrefixOf = (tenantId: string) => /^region:[a-z0-9]+:/i.exec(text(tenantId))?.[0] ?? "";
export const withoutRegion = (tenantId: string) => text(tenantId).slice(regionPrefixOf(tenantId).length);

const depth = (scopeId: string) => withoutRegion(scopeId).split(":").filter(Boolean).length;
export const isDatabaseScope = (scopeId: string) => depth(scopeId) >= 3;

/** True when a place is the database itself or something above it. */
export function scopeCoversTenant(scopeId: string, tenantId: string): boolean {
  const scope = text(scopeId);
  const tenant = text(tenantId);
  if (!scope || !isDatabaseScope(tenant)) return false;
  return scope === tenant || tenant.startsWith(`${scope}:`);
}

/** The database and every place above it: "d:o:db" gives "d:o:db", "d:o" and "d". */
export function scopesCovering(tenantId: string): string[] {
  if (!isDatabaseScope(tenantId)) return [];
  const prefix = regionPrefixOf(tenantId);
  const parts = withoutRegion(tenantId).split(":");
  return parts.map((_, index) => prefix + parts.slice(0, parts.length - index).join(":"));
}

/** The table is created by the first request after an update. Until then no group holds any access. */
async function rowsOrNone<T>(read: Promise<{ results?: T[] }>): Promise<T[]> {
  try {
    return (await read).results ?? [];
  } catch (error) {
    if (/no such table:\s*rbac_group_scopes/i.test(String((error as Error)?.message ?? error))) return [];
    throw error;
  }
}

const toScope = (row: Record<string, unknown>): GroupScope => ({
  groupId: text(row.groupId),
  scopeId: text(row.scopeId),
  siteId: text(row.siteId),
  siteName: text(row.siteName),
  roleId: text(row.roleId)
});

/** Every permission a user holds through active security groups, in any database. */
export async function readGroupGrantsForUser(db: Db, userId: string): Promise<GroupGrant[]> {
  const uid = text(userId);
  if (!uid) return [];
  const rows = await rowsOrNone(
    db
      .prepare(
        `SELECT gs.tenant_id AS groupTenantId, gs.group_id AS groupId, sg.name AS groupName, gs.scope_id AS scopeId,
                gs.site_id AS siteId, gs.site_name AS siteName, gs.role_id AS roleId, rr.name AS roleName,
                COALESCE(rr.role_level, 100) AS roleLevel
         FROM rbac_user_groups ug
         INNER JOIN rbac_group_scopes gs ON gs.tenant_id = ug.tenant_id AND gs.group_id = ug.group_id
         INNER JOIN rbac_security_groups sg ON sg.id = gs.group_id AND sg.tenant_id = gs.tenant_id
         INNER JOIN rbac_roles rr ON rr.id = gs.role_id AND rr.tenant_id = gs.tenant_id
         WHERE ug.user_id = ?1 AND LOWER(sg.status) = 'active'
         ORDER BY gs.scope_id ASC, gs.site_id ASC, roleLevel ASC`
      )
      .bind(uid)
      .all<Record<string, unknown>>()
  );
  return rows
    .map((row) => ({
      ...toScope(row),
      groupTenantId: text(row.groupTenantId),
      groupName: text(row.groupName),
      roleName: text(row.roleName),
      roleLevel: Number.isFinite(Number(row.roleLevel)) ? Math.trunc(Number(row.roleLevel)) : 100
    }))
    .filter((row) => row.scopeId && row.roleId);
}

/** Permissions stored on the groups of one database, or on one group. */
export async function readGroupScopes(db: Db, tenantId: string, groupId = ""): Promise<GroupScope[]> {
  const rows = await rowsOrNone(
    db
      .prepare(
        `SELECT group_id AS groupId, scope_id AS scopeId, site_id AS siteId, site_name AS siteName, role_id AS roleId
         FROM rbac_group_scopes WHERE tenant_id = ?1 AND (?2 = '' OR group_id = ?2)
         ORDER BY scope_id ASC, site_id ASC`
      )
      .bind(text(tenantId), text(groupId))
      .all<Record<string, unknown>>()
  );
  return rows.map(toScope);
}

/** Members of active groups that reach a database, and the site when the permission is for one site. */
export async function readGroupMembersForTenant(
  db: Db,
  tenantId: string
): Promise<Array<{ userId: string; siteId: string; siteName: string }>> {
  const scopes = scopesCovering(tenantId);
  if (!scopes.length) return [];
  const rows = await rowsOrNone(
    db
      .prepare(
        `SELECT DISTINCT ug.user_id AS userId, gs.site_id AS siteId, gs.site_name AS siteName
         FROM rbac_group_scopes gs
         INNER JOIN rbac_security_groups sg ON sg.id = gs.group_id AND sg.tenant_id = gs.tenant_id
         INNER JOIN rbac_user_groups ug ON ug.tenant_id = gs.tenant_id AND ug.group_id = gs.group_id
         WHERE LOWER(sg.status) = 'active' AND gs.scope_id IN (${scopes.map(() => "?").join(", ")})`
      )
      .bind(...scopes)
      .all<Record<string, unknown>>()
  );
  return rows
    .map((row) => ({ userId: text(row.userId), siteId: text(row.siteId), siteName: text(row.siteName) }))
    .filter((row) => row.userId);
}

const databasesOf = (tree: HierarchyTree, prefix: string) =>
  (tree.dealers ?? []).flatMap((dealer) =>
    (dealer.organisations ?? []).flatMap((org) =>
      (org.databases ?? []).map((database) => ({ tenantId: `${prefix}${dealer.id}:${org.id}:${database.id}`, sites: database.sites ?? [] }))
    )
  );

/** The databases a user reaches: their own, then each one below a place a group gives them. */
export function tenantsWithGrants(directTenants: string[], grants: GroupGrant[], treeFor: (scopeId: string) => HierarchyTree | null): string[] {
  const out = new Set(directTenants.map(text).filter(Boolean));
  if (!grants.length) return [...out];
  for (const scopeId of [...out, ...grants.map((grant) => grant.scopeId)]) {
    if (isDatabaseScope(scopeId)) {
      out.add(scopeId);
      continue;
    }
    const tree = treeFor(scopeId);
    for (const { tenantId } of tree ? databasesOf(tree, regionPrefixOf(scopeId)) : []) {
      if (scopeCoversTenant(scopeId, tenantId)) out.add(tenantId);
    }
  }
  return [...out];
}

/** Sites a user is limited to in one database. null = every site, now and later. */
export function sitesInTenant(
  tenantId: string,
  access: { directTenants: string[]; directSites: SiteRef[]; grants: GroupGrant[] }
): SiteRef[] | null {
  const direct = access.directSites.filter((row) => row.tenantId === tenantId);
  const covering = access.grants.filter((grant) => scopeCoversTenant(grant.scopeId, tenantId));
  if (covering.some((grant) => !grant.siteId)) return null;
  if (!direct.length && (!covering.length || access.directTenants.some((id) => scopeCoversTenant(id, tenantId)))) return null;
  const seen = new Set(direct.map((row) => row.siteId));
  const out = [...direct];
  for (const { siteId, siteName } of covering) {
    if (seen.has(siteId)) continue;
    seen.add(siteId);
    out.push({ tenantId, siteId, siteName });
  }
  return out;
}

/**
 * Every site a user reaches, as one list. Screens treat this list as a limit across all
 * databases, so a database held in full is written out site by site.
 */
export function allSitesWithGrants(
  tenantIds: string[],
  access: { directTenants: string[]; directSites: SiteRef[]; grants: GroupGrant[] },
  treeFor: (scopeId: string) => HierarchyTree | null
): SiteRef[] {
  const mixed = access.directSites.length > 0 && tenantIds.some((tenantId) => !sitesInTenant(tenantId, access));
  if (!access.grants.length && !mixed) return access.directSites;
  return tenantIds.flatMap((tenantId) => {
    const limited = sitesInTenant(tenantId, access);
    if (limited) return limited;
    const tree = treeFor(tenantId);
    const database = tree ? databasesOf(tree, regionPrefixOf(tenantId)).find((row) => row.tenantId === tenantId) : null;
    return (database?.sites ?? []).map((site) => ({ tenantId, siteId: text(site.id), siteName: text(site.name) }));
  });
}

export type RequestedPermission = { scopeId?: string; siteId?: string; roleIds?: string[] };

/** Check and flatten the permissions sent by the editor. The site name comes from the hierarchy, never from the browser. */
export function resolveRequestedPermissions(
  requested: RequestedPermission[],
  context: { homeTenantId: string; groupId: string; tree: HierarchyTree; existing: GroupScope[]; siteRoleAllowed: (roleId: string) => boolean }
): { scopes: GroupScope[] } | { error: string } {
  const prefix = regionPrefixOf(context.homeTenantId);
  const scopes = new Map<string, GroupScope>();
  for (const item of requested) {
    const logical = withoutRegion(text(item?.scopeId));
    const siteId = text(item?.siteId);
    const [dealerId, orgId, databaseId, ...rest] = logical.split(":").map(text);
    const roleIds = (Array.isArray(item?.roleIds) ? item.roleIds : []).map(text).filter(Boolean);
    if (!logical) return { error: "Choose a dealer, database or site for each permission." };
    if (!roleIds.length) return { error: "Choose at least one role for each permission." };

    const scopeId = prefix + logical;
    // A place deleted from the hierarchy stays on the group until someone removes it.
    const kept = context.existing.find((row) => row.scopeId === scopeId && row.siteId === siteId);
    const dealer = context.tree.dealers.find((row) => row.id === dealerId);
    const org = orgId ? dealer?.organisations.find((row) => row.id === orgId) : undefined;
    const database = databaseId ? org?.databases.find((row) => row.id === databaseId) : undefined;
    const site = siteId ? database?.sites.find((row) => row.id === siteId) : undefined;
    const found = Boolean(dealer) && !rest.length && (!orgId || org) && (!databaseId || database) && (!siteId || site);
    if (!found && !kept) return { error: "A chosen dealer, database or site no longer exists. Reload the page and try again." };
    const siteName = siteId ? text(site?.name) || text(kept?.siteName) : "";
    if (siteId && !siteName) return { error: "A site without a name cannot be used in a security group." };
    for (const roleId of roleIds) {
      if (siteId && !context.siteRoleAllowed(roleId)) {
        return { error: "Admin and support roles work on whole databases. Choose the database instead of a site, or another role." };
      }
      scopes.set(`${scopeId}|${siteId}|${roleId}`, { groupId: context.groupId, scopeId, siteId, siteName, roleId });
    }
  }
  return { scopes: [...scopes.values()] };
}

const scopeKey = (row: GroupScope) => `${row.scopeId}|${row.siteId}|${row.roleId}`;

/** Rows that are only on one side: what an edit adds and what it takes away. */
export function changedScopes(before: GroupScope[], after: GroupScope[]): GroupScope[] {
  const was = new Set(before.map(scopeKey));
  const is = new Set(after.map(scopeKey));
  return [...after.filter((row) => !was.has(scopeKey(row))), ...before.filter((row) => !is.has(scopeKey(row)))];
}

/** Nobody can hand out a place they do not hold in full themselves. */
export function scopeWithinAccess(
  scope: Pick<GroupScope, "scopeId" | "siteId">,
  access: { directTenants: string[]; directSites: SiteRef[]; grants: GroupGrant[] }
): boolean {
  const { scopeId, siteId } = scope;
  if (!isDatabaseScope(scopeId)) {
    // A dealer or organisation includes databases added later, so the editor must hold it, not just what is below it.
    const held = [...access.directTenants, ...access.grants.filter((grant) => !grant.siteId).map((grant) => grant.scopeId)];
    return held.some((id) => id === scopeId || scopeId.startsWith(`${id}:`));
  }
  const reaches =
    access.directTenants.some((id) => scopeCoversTenant(id, scopeId)) || access.grants.some((grant) => scopeCoversTenant(grant.scopeId, scopeId));
  if (!reaches) return false;
  const limited = sitesInTenant(scopeId, access);
  return limited === null || Boolean(siteId && limited.some((row) => row.siteId === siteId));
}

/** The databases a place covers today: itself, or everything below a dealer or organisation. */
export function databasesUnder(scopeId: string, tree: HierarchyTree): string[] {
  if (isDatabaseScope(scopeId)) return [scopeId];
  return databasesOf(tree, regionPrefixOf(scopeId))
    .map((row) => row.tenantId)
    .filter((tenantId) => scopeCoversTenant(scopeId, tenantId));
}
