/**
 * User rights for a site or database move (D1 access-control tables).
 *
 * Database move: every row keyed by the old database path is re-keyed to the new path.
 * Site move, per user:
 *  - limited to the site in the source: the site row moves to the target (with target membership,
 *    and the source roles when they have none there). If it was their only source site, their
 *    direct source membership and roles go, or they would gain the whole source database.
 *  - whole source database: keeps the site, now as a site row in the target, unless they already
 *    have the whole target.
 *  - whole target database: nothing changes.
 * Security-group places on the site move with it; a group with the whole source database gets the
 * site in the target.
 */
import type { ScopeMovePlan } from "./scopeMove";

export type RbacStatement = { sql: string; params: unknown[] };

export type RbacSnapshot = {
  userTenants: Array<{ tenant_id: string; user_id: string; created_at: string }>;
  userSites: Array<{ tenant_id: string; user_id: string; site_id: string; site_name: string | null; created_at: string; updated_at: string }>;
  userRoles: Array<{ tenant_id: string; user_id: string; role_id: string }>;
  groupScopes: Array<{
    tenant_id: string;
    group_id: string;
    scope_id: string;
    site_id: string;
    site_name: string | null;
    role_id: string;
    created_at: string;
  }>;
};

export type RbacMovePlan = {
  statements: RbacStatement[];
  /** Puts every row this plan can touch back as it was. */
  restore: RbacStatement[];
  summary: { usersMoved: number; usersAdded: number; usersRemovedFromSource: number; groupPlaces: number; rows: number };
};

/** Every table keyed by a database path. */
export const RBAC_TENANT_TABLES = [
  "rbac_roles",
  "rbac_security_groups",
  "rbac_user_roles",
  "rbac_user_groups",
  "rbac_group_roles",
  "rbac_user_tenants",
  "rbac_user_sites",
  "rbac_role_permissions",
  "rbac_group_scopes"
] as const;

const marks = (count: number, start = 1) => Array.from({ length: count }, (_, index) => `?${index + start}`).join(", ");

/** Queries that read the rows a site move needs; run them and pass the results as the snapshot. */
export function rbacSnapshotQueries(plan: Pick<ScopeMovePlan, "fromTenants" | "toTenants">): Record<keyof RbacSnapshot, RbacStatement> {
  const tenants = [...plan.fromTenants, ...plan.toTenants];
  const inList = marks(tenants.length);
  return {
    userTenants: { sql: `SELECT tenant_id, user_id, created_at FROM rbac_user_tenants WHERE tenant_id IN (${inList})`, params: tenants },
    userSites: {
      sql: `SELECT tenant_id, user_id, site_id, site_name, created_at, updated_at FROM rbac_user_sites WHERE tenant_id IN (${inList})`,
      params: tenants
    },
    userRoles: { sql: `SELECT tenant_id, user_id, role_id FROM rbac_user_roles WHERE tenant_id IN (${inList})`, params: tenants },
    groupScopes: {
      sql: `SELECT tenant_id, group_id, scope_id, site_id, site_name, role_id, created_at FROM rbac_group_scopes WHERE scope_id IN (${inList})`,
      params: tenants
    }
  };
}

/** Count of rows a database move re-keys, per table. */
export function rbacDatabaseCountQueries(plan: Pick<ScopeMovePlan, "fromTenants">): RbacStatement[] {
  const inList = marks(plan.fromTenants.length);
  return RBAC_TENANT_TABLES.map((table) => ({
    sql: `SELECT '${table}' AS t, COUNT(*) AS n FROM ${table} WHERE tenant_id IN (${inList})`,
    params: plan.fromTenants
  }));
}

function databaseMove(plan: ScopeMovePlan, counts?: Record<string, number>): RbacMovePlan {
  const statements: RbacStatement[] = [];
  const restore: RbacStatement[] = [];
  plan.fromTenants.forEach((from, index) => {
    const to = plan.toTenants[index];
    for (const table of RBAC_TENANT_TABLES) {
      statements.push({ sql: `UPDATE ${table} SET tenant_id = ?1 WHERE tenant_id = ?2`, params: [to, from] });
      restore.push({ sql: `UPDATE ${table} SET tenant_id = ?1 WHERE tenant_id = ?2`, params: [from, to] });
    }
    statements.push({ sql: "UPDATE rbac_group_scopes SET scope_id = ?1 WHERE scope_id = ?2", params: [to, from] });
    restore.push({ sql: "UPDATE rbac_group_scopes SET scope_id = ?1 WHERE scope_id = ?2", params: [from, to] });
  });
  const rows = Object.values(counts ?? {}).reduce((sum, value) => sum + Number(value || 0), 0);
  const users = Number(counts?.rbac_user_tenants ?? 0);
  return { statements, restore, summary: { usersMoved: users, usersAdded: 0, usersRemovedFromSource: 0, groupPlaces: Number(counts?.rbac_group_scopes ?? 0), rows } };
}

function siteMove(plan: ScopeMovePlan, snapshot: RbacSnapshot, now: string): RbacMovePlan {
  const siteId = String(plan.siteId ?? "");
  const siteName = String(plan.siteName ?? "");
  const srcIndex = (tenant: string) => plan.fromTenants.indexOf(tenant);
  const dstIndex = (tenant: string) => plan.toTenants.indexOf(tenant);
  const isSrc = (tenant: string) => srcIndex(tenant) >= 0;
  const isDst = (tenant: string) => dstIndex(tenant) >= 0;
  /** Target key in the same form (plain or region-prefixed) as the source row. */
  const dstFor = (srcTenant: string) => plan.toTenants[Math.max(0, srcIndex(srcTenant))] ?? plan.toTenants[0];

  const statements: RbacStatement[] = [];
  const summary = { usersMoved: 0, usersAdded: 0, usersRemovedFromSource: 0, groupPlaces: 0, rows: 0 };
  const users = new Set<string>([
    ...snapshot.userTenants.filter((row) => isSrc(row.tenant_id)).map((row) => row.user_id),
    ...snapshot.userSites.filter((row) => isSrc(row.tenant_id)).map((row) => row.user_id)
  ]);

  for (const userId of users) {
    const srcMember = snapshot.userTenants.find((row) => row.user_id === userId && isSrc(row.tenant_id));
    const srcSites = snapshot.userSites.filter((row) => row.user_id === userId && isSrc(row.tenant_id));
    const dstMember = snapshot.userTenants.find((row) => row.user_id === userId && isDst(row.tenant_id));
    const dstSites = snapshot.userSites.filter((row) => row.user_id === userId && isDst(row.tenant_id));
    const siteRow = srcSites.find((row) => row.site_id === siteId);
    const srcRoles = snapshot.userRoles.filter((row) => row.user_id === userId && isSrc(row.tenant_id));
    const dstRoles = snapshot.userRoles.filter((row) => row.user_id === userId && isDst(row.tenant_id));
    const srcWhole = Boolean(srcMember) && srcSites.length === 0;
    const dstWhole = Boolean(dstMember) && dstSites.length === 0;
    if (!siteRow && !srcWhole) continue;

    const srcTenant = siteRow?.tenant_id ?? srcMember?.tenant_id ?? plan.fromTenants[0];
    const dstTenant = dstMember?.tenant_id ?? dstFor(srcTenant);

    if (siteRow) {
      statements.push({
        sql: "DELETE FROM rbac_user_sites WHERE tenant_id = ?1 AND user_id = ?2 AND site_id = ?3",
        params: [siteRow.tenant_id, userId, siteId]
      });
    }
    if (!dstWhole) {
      if (!dstMember) {
        statements.push({
          sql: "INSERT OR IGNORE INTO rbac_user_tenants (tenant_id, user_id, created_at) VALUES (?1, ?2, ?3)",
          params: [dstTenant, userId, now]
        });
      }
      if (!dstSites.some((row) => row.site_id === siteId)) {
        statements.push({
          sql: "INSERT OR IGNORE INTO rbac_user_sites (tenant_id, user_id, site_id, site_name, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
          params: [dstTenant, userId, siteId, siteRow?.site_name ?? siteName, now]
        });
      }
      if (!dstRoles.length) {
        for (const role of srcRoles) {
          statements.push({
            sql: "INSERT OR IGNORE INTO rbac_user_roles (tenant_id, user_id, role_id) VALUES (?1, ?2, ?3)",
            params: [dstTenant, userId, role.role_id]
          });
        }
      }
      if (dstMember) summary.usersMoved += 1;
      else summary.usersAdded += 1;
    } else {
      summary.usersMoved += 1;
    }
    // The moved site was their only place in the source: without this they would get the whole source.
    if (siteRow && srcSites.length === 1 && srcMember) {
      statements.push({ sql: "DELETE FROM rbac_user_tenants WHERE tenant_id = ?1 AND user_id = ?2", params: [srcMember.tenant_id, userId] });
      statements.push({ sql: "DELETE FROM rbac_user_roles WHERE tenant_id = ?1 AND user_id = ?2", params: [srcMember.tenant_id, userId] });
      summary.usersRemovedFromSource += 1;
    }
  }

  for (const scope of snapshot.groupScopes.filter((row) => isSrc(row.scope_id))) {
    if (scope.site_id === siteId) {
      statements.push({
        sql: "UPDATE OR IGNORE rbac_group_scopes SET scope_id = ?1 WHERE tenant_id = ?2 AND group_id = ?3 AND scope_id = ?4 AND site_id = ?5 AND role_id = ?6",
        params: [dstFor(scope.scope_id), scope.tenant_id, scope.group_id, scope.scope_id, scope.site_id, scope.role_id]
      });
      summary.groupPlaces += 1;
    } else if (!scope.site_id) {
      const groupHasWholeTarget = snapshot.groupScopes.some(
        (row) => row.group_id === scope.group_id && row.tenant_id === scope.tenant_id && isDst(row.scope_id) && !row.site_id
      );
      if (groupHasWholeTarget) continue;
      statements.push({
        sql: "INSERT OR IGNORE INTO rbac_group_scopes (tenant_id, group_id, scope_id, site_id, site_name, role_id, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params: [scope.tenant_id, scope.group_id, dstFor(scope.scope_id), siteId, siteName, scope.role_id, now]
      });
      summary.groupPlaces += 1;
    }
  }

  summary.rows = statements.length;
  return { statements, restore: restoreFromSnapshot(plan, snapshot), summary };
}

/** Delete every row in the move's reach and write the snapshot back. */
export function restoreFromSnapshot(plan: Pick<ScopeMovePlan, "fromTenants" | "toTenants">, snapshot: RbacSnapshot): RbacStatement[] {
  const tenants = [...plan.fromTenants, ...plan.toTenants];
  const inList = marks(tenants.length);
  const out: RbacStatement[] = [
    { sql: `DELETE FROM rbac_user_tenants WHERE tenant_id IN (${inList})`, params: tenants },
    { sql: `DELETE FROM rbac_user_sites WHERE tenant_id IN (${inList})`, params: tenants },
    { sql: `DELETE FROM rbac_user_roles WHERE tenant_id IN (${inList})`, params: tenants },
    { sql: `DELETE FROM rbac_group_scopes WHERE scope_id IN (${inList})`, params: tenants }
  ];
  for (const row of snapshot.userTenants) {
    out.push({ sql: "INSERT OR IGNORE INTO rbac_user_tenants (tenant_id, user_id, created_at) VALUES (?1, ?2, ?3)", params: [row.tenant_id, row.user_id, row.created_at] });
  }
  for (const row of snapshot.userSites) {
    out.push({
      sql: "INSERT OR IGNORE INTO rbac_user_sites (tenant_id, user_id, site_id, site_name, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
      params: [row.tenant_id, row.user_id, row.site_id, row.site_name, row.created_at, row.updated_at]
    });
  }
  for (const row of snapshot.userRoles) {
    out.push({ sql: "INSERT OR IGNORE INTO rbac_user_roles (tenant_id, user_id, role_id) VALUES (?1, ?2, ?3)", params: [row.tenant_id, row.user_id, row.role_id] });
  }
  for (const row of snapshot.groupScopes) {
    out.push({
      sql: "INSERT OR IGNORE INTO rbac_group_scopes (tenant_id, group_id, scope_id, site_id, site_name, role_id, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
      params: [row.tenant_id, row.group_id, row.scope_id, row.site_id, row.site_name, row.role_id, row.created_at]
    });
  }
  return out;
}

export function planRbacMove(
  plan: ScopeMovePlan,
  input: { snapshot?: RbacSnapshot; databaseCounts?: Record<string, number>; now?: string }
): RbacMovePlan {
  const now = input.now ?? new Date().toISOString();
  if (plan.kind === "database") return databaseMove(plan, input.databaseCounts);
  return siteMove(plan, input.snapshot ?? { userTenants: [], userSites: [], userRoles: [], groupScopes: [] }, now);
}
