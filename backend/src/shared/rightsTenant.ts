/** Legacy ids for the same database only. Sibling databases are not included. */
export function databaseTenantAliases(tenantId: string): string[] {
  const scoped = String(tenantId ?? "").trim();
  if (!scoped) return [];
  const parts = scoped.split(":").map((part) => part.trim()).filter(Boolean);
  const aliases = new Set<string>([scoped]);
  if (parts.length >= 3) {
    aliases.add(parts[parts.length - 1]);
    aliases.add(`${parts[parts.length - 2]}:${parts[parts.length - 1]}`);
  } else if (parts.length === 2) {
    aliases.add(parts[1]);
  }
  return Array.from(aliases);
}

/** True when a role held on `roleTenantId` applies on `tenantId`: the same database, or a dealer/org above it. */
export function roleTenantCovers(roleTenantId: string, tenantId: string): boolean {
  const role = String(roleTenantId ?? "").trim();
  const target = String(tenantId ?? "").trim();
  if (!role || !target) return false;
  if (databaseTenantAliases(target).includes(role)) return true;
  return target.startsWith(`${role}:`);
}

/**
 * The database whose rights /auth/me reports for a user session.
 *
 * The browser's tenant hint can be stale: a saved hierarchy restored at sign-in, or the
 * database the account was created on before an admin moved its role elsewhere. A user
 * kept on a database where they hold no role sees no pages and no vehicles, while
 * impersonation (which starts on the admin's database) shows the new rights. So a hint
 * is honoured only where a role applies; otherwise the session moves to the first allowed
 * database that has one. Accounts with no role anywhere keep the old behaviour.
 */
export function resolveRightsTenantId(input: {
  requestedTenantId: string;
  allowedTenants: string[];
  /** Tenants holding the user's roles (direct or via security groups), plus any pinned tenant such as the shared demo. */
  roleTenantIds: string[];
  canAccess: (allowedTenants: string[], tenantId: string) => boolean;
}): string {
  const requested = String(input.requestedTenantId ?? "").trim();
  const allowed = input.allowedTenants.map((id) => String(id ?? "").trim()).filter(Boolean);
  const roleTenants = input.roleTenantIds.map((id) => String(id ?? "").trim()).filter(Boolean);
  const hasRightsOn = (tenantId: string) => roleTenants.some((roleTenant) => roleTenantCovers(roleTenant, tenantId));
  const firstWithRights = allowed.find(hasRightsOn) ?? "";

  if (requested && input.canAccess(allowed, requested)) {
    if (!roleTenants.length || hasRightsOn(requested)) return requested;
    return firstWithRights || requested;
  }
  return firstWithRights || allowed[0] || requested;
}
