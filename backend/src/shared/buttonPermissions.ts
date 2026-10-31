/**
 * Button-level rights are stored beside page rights in rbac_role_permissions:
 *
 *   /Track/fleet/assets           page row (view / edit / delete)
 *   /Track/fleet/assets#delete    button "Delete" is granted (can_view = 1)
 *   /Track/fleet/assets#!         this role's buttons for the page were ticked one by one
 *
 * A role saved before button rights existed has page rows only. For such a page
 * the session gets "#@view", "#@edit" and "#@delete" rows that grant every
 * button of that kind, so the role keeps working until it is edited.
 */
export const ACTION_PATH_SEPARATOR = "#";
export const BUTTONS_CONFIGURED_KEY = "!";
export const INHERIT_KEY_PREFIX = "@";

export type RolePermissionRow = {
  roleId: string;
  pagePath: string;
  view: boolean;
  edit: boolean;
  delete: boolean;
};

export type PermissionRow = { pagePath: string; view: boolean; edit: boolean; delete: boolean };

export const isActionPermissionPath = (pagePath: string) => String(pagePath ?? "").includes(ACTION_PATH_SEPARATOR);

/**
 * Union of rights across roles, with inherited button grants added per role.
 * Union per role matters: one role's ticked buttons must not hide another
 * role's page-level edit or delete rights.
 */
export function mergeRolePermissionRows(rows: RolePermissionRow[]): PermissionRow[] {
  const configured = new Set<string>();
  for (const row of rows) {
    const pagePath = String(row.pagePath ?? "").trim();
    if (pagePath.endsWith(`${ACTION_PATH_SEPARATOR}${BUTTONS_CONFIGURED_KEY}`)) {
      configured.add(`${row.roleId}\u0000${pagePath.slice(0, -2)}`);
    }
  }

  const merged = new Map<string, PermissionRow>();
  const grant = (pagePath: string, view: boolean, edit: boolean, del: boolean) => {
    if (!view && !edit && !del) return;
    const current = merged.get(pagePath) ?? { pagePath, view: false, edit: false, delete: false };
    current.view = current.view || view;
    current.edit = current.edit || edit;
    current.delete = current.delete || del;
    merged.set(pagePath, current);
  };

  for (const row of rows) {
    const pagePath = String(row.pagePath ?? "").trim();
    if (!pagePath) continue;
    grant(pagePath, Boolean(row.view), Boolean(row.edit), Boolean(row.delete));
    if (isActionPermissionPath(pagePath)) continue;
    if (configured.has(`${row.roleId}\u0000${pagePath}`)) continue;
    const inherit = (base: "view" | "edit" | "delete", on: boolean) => {
      if (on) grant(`${pagePath}${ACTION_PATH_SEPARATOR}${INHERIT_KEY_PREFIX}${base}`, true, false, false);
    };
    inherit("view", Boolean(row.view));
    inherit("edit", Boolean(row.edit));
    inherit("delete", Boolean(row.delete));
  }
  return Array.from(merged.values());
}
