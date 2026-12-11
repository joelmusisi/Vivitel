import { useMemo, useState } from "react";
import { roleDisplayName, sortRolesByPrivilege } from "../../../utils/standardRoles";
import { showToast } from "../../../utils/toast";
import HierarchyDialog from "./HierarchyDialog";
import ResolvedPermissions from "./ResolvedPermissions";
import { OWN_ACCESS_KEY, addPlaces, permissionKey, placeName, roleNeedsWholeDatabase, type GroupPermission } from "./groupPermissions";
import { ROLE_PROFILES, allRolePagePaths, buildPermissionCategories, profileForRole, resolveRoleGrants, summariseRole } from "./rolePermissionModel";
import { scopeContains, type ScopeNode } from "./scopeTree";
import type { RbacRole, RolePermRow } from "./types";

type Props = {
  canEdit: boolean;
  roles: RbacRole[];
  rolePerms: RolePermRow[];
  tree: ScopeNode[];
  nodes: Map<string, ScopeNode>;
  loadingTree: boolean;
  databaseName: string;
  permissions: GroupPermission[];
  onPermissions: (next: GroupPermission[]) => void;
  /** Roles on the members' own sites (groups made before places existed). */
  ownRoleIds: string[];
  onOwnRoleIds: (next: string[]) => void;
  /** Places whose roles are open. Places added together are set together. */
  openKeys: string[];
  onOpenKeys: (next: string[]) => void;
};

/** Where a security group gives access, and with which roles. */
export default function GroupPermissionsTab(props: Props) {
  const { canEdit, roles, rolePerms, tree, nodes, permissions, onPermissions, ownRoleIds, onOwnRoleIds, openKeys, onOpenKeys } = props;
  const [choosing, setChoosing] = useState(false);
  const [menuKey, setMenuKey] = useState("");
  const [profile, setProfile] = useState("all");

  const roleById = useMemo(() => new Map(roles.map((role) => [role.id, role])), [roles]);
  const summaries = useMemo(() => {
    const categories = buildPermissionCategories();
    const paths = allRolePagePaths(categories);
    return new Map(
      roles.map((role) => [role.id, summariseRole(resolveRoleGrants(rolePerms.filter((row) => row.roleId === role.id), paths), categories)])
    );
  }, [roles, rolePerms]);

  const roleName = (id: string) => {
    const role = roleById.get(id);
    return role ? roleDisplayName(role) || "Role" : "A role you cannot see";
  };
  const rolesAt = (key: string) =>
    key === OWN_ACCESS_KEY ? ownRoleIds : permissions.find((row) => permissionKey(row) === key)?.roleIds ?? [];
  const nameAt = (key: string) => {
    if (key === OWN_ACCESS_KEY) return `Members' own sites in ${props.databaseName}`;
    const row = permissions.find((item) => permissionKey(item) === key);
    return row ? placeName(row, nodes) : "";
  };
  const setOpenRoles = (roleIds: string[]) => {
    if (openKeys.includes(OWN_ACCESS_KEY)) onOwnRoleIds(roleIds);
    else onPermissions(permissions.map((row) => (openKeys.includes(permissionKey(row)) ? { ...row, roleIds } : row)));
  };
  const takeOff = (key: string) => {
    setMenuKey("");
    if (key === OWN_ACCESS_KEY) onOwnRoleIds([]);
    else onPermissions(permissions.filter((row) => permissionKey(row) !== key));
  };

  if (openKeys.length) {
    const roleIds = rolesAt(openKeys[0]);
    const onSite = openKeys.some((key) => key.includes("|"));
    const options = sortRolesByPrivilege(roles).filter(
      (role) =>
        !roleIds.includes(role.id) &&
        (profile === "all" || profileForRole(role).key === profile) &&
        !(onSite && roleNeedsWholeDatabase(role))
    );
    return (
      <>
        <div className="rbac-perm-head">
          <button type="button" className="admin-btn ghost" onClick={() => onOpenKeys([])}>
            ‹ All permissions
          </button>
          <strong translate="no">{openKeys.map(nameAt).join(", ")}</strong>
        </div>
        {canEdit ? (
          <div className="rbac-field-grid">
            <label className="rbac-field">
              <span>Profile</span>
              <select value={profile} onChange={(e) => setProfile(e.target.value)}>
                <option value="all">All</option>
                {ROLE_PROFILES.map((item) => (
                  <option key={item.key} value={item.key}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="rbac-field">
              <span>Roles</span>
              <select value="" onChange={(e) => e.target.value && setOpenRoles([...roleIds, e.target.value])}>
                <option value="">Add a role</option>
                {options.map((role) => (
                  <option key={role.id} value={role.id}>
                    {roleDisplayName(role) || "Role"}
                  </option>
                ))}
              </select>
              {onSite ? (
                <small className="rbac-field-note">Support and Admin roles need a whole database, so they are not listed for a site.</small>
              ) : null}
            </label>
          </div>
        ) : null}
        <div className="rbac-category">
          <table className="rbac-table">
            <thead>
              <tr>
                <th>Role</th>
                <th>Modules</th>
                <th>Features</th>
                <th className="rbac-col-menu" aria-label="Row actions" />
              </tr>
            </thead>
            <tbody>
              {roleIds.map((id) => (
                <tr key={id}>
                  <td>{roleName(id)}</td>
                  <td>{summaries.get(id)?.modules ?? "–"}</td>
                  <td>{summaries.get(id)?.features ?? "–"}</td>
                  <td className="rbac-col-menu">
                    {canEdit ? (
                      <button
                        type="button"
                        className="rbac-remove-btn"
                        aria-label={`Take off ${roleName(id)}`}
                        onClick={() => setOpenRoles(roleIds.filter((item) => item !== id))}
                      >
                        ×
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!roleIds.length ? <div className="admin-empty">No role yet. Add one to give access here.</div> : null}
        </div>
        <ResolvedPermissions title="Resolved permissions for this security group" roleIds={roleIds} permissions={rolePerms} />
      </>
    );
  }

  const keys = [...permissions.map(permissionKey), ...(ownRoleIds.length ? [OWN_ACCESS_KEY] : [])];
  return (
    <>
      <div className="rbac-perm-head">
        <div className="rbac-field-note">
          Members get these roles at each place and everything below it, including databases and sites added later.
        </div>
        {canEdit ? (
          <button type="button" className="admin-btn" onClick={() => setChoosing(true)}>
            Add permissions
          </button>
        ) : null}
      </div>
      <div className="rbac-category rbac-category--menus">
        <table className="rbac-table">
          <thead>
            <tr>
              <th>Organisation group</th>
              <th>Profile</th>
              <th>Roles</th>
              <th className="rbac-col-menu" aria-label="Row actions" />
            </tr>
          </thead>
          <tbody>
            {keys.map((key) => {
              const known = rolesAt(key)
                .map((id) => roleById.get(id))
                .filter((role): role is RbacRole => Boolean(role));
              const highest = sortRolesByPrivilege(known)[0];
              return (
                <tr key={key}>
                  <td className="rbac-wrap">
                    <button type="button" className="rbac-link rbac-link-btn" translate="no" onClick={() => onOpenKeys([key])}>
                      {nameAt(key)}
                    </button>
                    {key === OWN_ACCESS_KEY ? (
                      <div className="rbac-field-note">These roles apply only where each member has access on the Users page.</div>
                    ) : null}
                  </td>
                  <td>{highest ? profileForRole(highest).name : "–"}</td>
                  <td className="rbac-wrap">{rolesAt(key).map(roleName).join(", ") || "No role yet"}</td>
                  <td className="rbac-col-menu">
                    <button
                      type="button"
                      className="rbac-menu-btn"
                      aria-label={`Actions for ${nameAt(key)}`}
                      aria-expanded={menuKey === key}
                      onClick={() => setMenuKey((current) => (current === key ? "" : key))}
                    >
                      ⋯
                    </button>
                    {menuKey === key ? (
                      <div className="rbac-menu" role="menu">
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMenuKey("");
                            onOpenKeys([key]);
                          }}
                        >
                          Open
                        </button>
                        {canEdit ? (
                          <button type="button" role="menuitem" onClick={() => takeOff(key)}>
                            Take off
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!keys.length ? <div className="admin-empty">This group gives no access yet.</div> : null}
      </div>
      {choosing ? (
        <HierarchyDialog
          tree={tree}
          loading={props.loadingTree}
          value={[]}
          hint="Only ticked places are chosen. A ticked place includes everything below it."
          onCancel={() => setChoosing(false)}
          onSelect={(chosen) => {
            const { next, added } = addPlaces(permissions, chosen, nodes);
            onPermissions(next);
            onOpenKeys(added);
            setProfile("all");
            setChoosing(false);
            if (chosen.length && !added.length) showToast("Those places are already in this group.", "info");
            // Roles add up, so a wider place already on the group is not narrowed by a smaller one.
            const wider = permissions.find((row) => added.some((key) => scopeContains(permissionKey(row), key)));
            if (wider) {
              showToast(`${placeName(wider, nodes)} is still in this group and covers everything below it. Take it off to limit access.`, "info");
            }
          }}
        />
      ) : null}
    </>
  );
}
