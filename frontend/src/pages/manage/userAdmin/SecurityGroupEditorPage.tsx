import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { canForPath, getTenantId } from "../../../utils/api";
import { showToast } from "../../../utils/toast";
import { beginSaving, endSavingDone, endSavingError } from "../../../utils/saveFeedback";
import ChipList from "./ChipList";
import GroupPermissionsTab from "./GroupPermissionsTab";
import PickListDialog from "./PickListDialog";
import { permissionKey, permissionsOfGroup, placeName, type GroupPermission } from "./groupPermissions";
import { parseUserAdminRoute, SECURITY_GROUPS_PATH } from "./paths";
import { rbacApiJson } from "./rbacApi";
import { useHierarchy } from "./useHierarchy";
import type { GroupScopeRow, RbacGroup, RbacRole, RbacUser, RolePermRow } from "./types";
import "../../../index.css";

type Tab = "details" | "permissions";

export default function SecurityGroupEditorPage({ mode }: { mode: "create" | "edit" }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const editingId = mode === "edit" ? parseUserAdminRoute(pathname).entityId.trim() : "";
  const tenantId = String(getTenantId() ?? "").trim();
  const canEdit = canForPath(SECURITY_GROUPS_PATH, "edit");
  const [saving, setSaving] = useState(false);
  const [ready, setReady] = useState(false);
  const [tab, setTab] = useState<Tab>("details");
  const [roles, setRoles] = useState<RbacRole[]>([]);
  const [rolePerms, setRolePerms] = useState<RolePermRow[]>([]);
  const [users, setUsers] = useState<RbacUser[]>([]);
  const [draft, setDraft] = useState({ name: "", description: "", status: "active", userIds: [] as string[] });
  const [permissions, setPermissions] = useState<GroupPermission[]>([]);
  const [ownRoleIds, setOwnRoleIds] = useState<string[]>([]);
  const [openKeys, setOpenKeys] = useState<string[]>([]);
  const [choosingUsers, setChoosingUsers] = useState(false);

  const { tree, nodes, loading } = useHierarchy(tenantId);
  const home = nodes.get(tenantId);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (!tenantId) throw new Error("Select a database first.");
        const options = { tenantRequired: true, tenantId };
        const [rolesBody, usersBody, groupsBody] = await Promise.all([
          rbacApiJson("/rbac/roles", { method: "GET" }, options).catch(() => null),
          rbacApiJson("/rbac/users", { method: "GET" }, options).catch(() => null),
          mode === "edit" ? rbacApiJson("/rbac/security-groups", { method: "GET" }, options) : null
        ]);
        if (cancelled) return;
        setRoles(Array.isArray(rolesBody?.roles) ? rolesBody.roles : []);
        setRolePerms(Array.isArray(rolesBody?.permissions) ? rolesBody.permissions : []);
        setUsers(Array.isArray(usersBody?.users) ? usersBody.users : []);
        if (!rolesBody || !usersBody) showToast("Roles or users could not be loaded. Reload the page to choose them.", "error");
        if (mode === "edit") {
          const group = ((groupsBody?.groups ?? []) as RbacGroup[]).find((row) => row.id === editingId);
          if (!group) throw new Error("Security group not found");
          const ofGroup = <T extends { groupId: string }>(rows: T[] | undefined) => (rows ?? []).filter((row) => row.groupId === editingId);
          setDraft({
            name: group.name,
            description: String(group.description ?? ""),
            status: group.status || "active",
            userIds: ofGroup<{ groupId: string; userId: string }>(groupsBody?.groupUsers).map((row) => row.userId)
          });
          setOwnRoleIds(ofGroup<{ groupId: string; roleId: string }>(groupsBody?.groupRoles).map((row) => row.roleId));
          setPermissions(permissionsOfGroup((groupsBody?.groupScopes ?? []) as GroupScopeRow[], editingId));
        }
        setReady(true);
      } catch (e: any) {
        if (cancelled) return;
        showToast(String(e?.message ?? e), "error");
        if (mode === "edit") navigate(SECURITY_GROUPS_PATH);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mode, editingId, tenantId, navigate]);

  const save = async () => {
    const name = draft.name.trim();
    if (!name) {
      setTab("details");
      showToast("Group name is required.", "error");
      return;
    }
    const missing = permissions.find((row) => !row.roleIds.length);
    if (missing) {
      setTab("permissions");
      setOpenKeys([permissionKey(missing)]);
      showToast(`Add a role for ${placeName(missing, nodes)}, or take it off.`, "error");
      return;
    }
    setSaving(true);
    beginSaving(mode === "create" ? "Creating security group" : "Updating security group");
    try {
      await rbacApiJson(
        "/rbac/security-groups",
        {
          method: mode === "create" ? "POST" : "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ...(mode === "edit" ? { id: editingId } : {}),
            name,
            description: draft.description,
            status: draft.status,
            userIds: draft.userIds,
            roleIds: ownRoleIds,
            permissions: permissions.map(({ scopeId, siteId, roleIds }) => ({ scopeId, siteId, roleIds }))
          })
        },
        { tenantRequired: true, tenantId }
      );
      endSavingDone(mode === "create" ? "Security group created" : "Security group updated");
      navigate(SECURITY_GROUPS_PATH);
    } catch (e: any) {
      endSavingError(String(e?.message ?? e));
    } finally {
      setSaving(false);
    }
  };

  const members = users.filter((user) => draft.userIds.includes(user.id));
  const unseenMembers = draft.userIds.length - members.length;

  return (
    <div className="page admin-page rbac-page">
      <section className="rbac-card rbac-editor">
        <div className="rbac-editor-head">
          <div className="rbac-editor-title">
            <strong>{mode === "create" ? "Create group" : "Edit group:"}</strong>{" "}
            {mode === "edit" ? <span translate="no">{draft.name}</span> : null}
          </div>
          <div className="rbac-editor-actions">
            <button type="button" className="admin-btn ghost" onClick={() => navigate(SECURITY_GROUPS_PATH)} disabled={saving}>
              Close
            </button>
            <button type="button" className="admin-btn" onClick={() => void save()} disabled={saving || !ready || !canEdit}>
              {saving ? "Saving…" : "Save"}
            </button>
          </div>
        </div>

        <div className="rbac-editor-body">
          <nav className="rbac-tabs" aria-label="Security group sections">
            {(["details", "permissions"] as const).map((key) => (
              <button
                key={key}
                type="button"
                className={`rbac-tab${tab === key ? " is-active" : ""}`}
                aria-current={tab === key ? "page" : undefined}
                onClick={() => {
                  setTab(key);
                  setOpenKeys([]);
                }}
              >
                {key === "details" ? "Details" : "Permissions"}
              </button>
            ))}
          </nav>

          <div className="rbac-editor-panel">
            {!ready ? (
              <div className="admin-empty">Loading…</div>
            ) : tab === "details" ? (
              <>
                <div className="rbac-section-title">Group details</div>
                <div className="rbac-field-grid">
                  <label className="rbac-field">
                    <span>
                      Group name <em>*</em>
                    </span>
                    <input value={draft.name} onChange={(e) => setDraft((c) => ({ ...c, name: e.target.value }))} />
                  </label>
                  <label className="rbac-field">
                    <span>Status</span>
                    <select value={draft.status} onChange={(e) => setDraft((c) => ({ ...c, status: e.target.value }))}>
                      <option value="active">Active</option>
                      <option value="inactive">Inactive</option>
                    </select>
                  </label>
                  <div className="rbac-field">
                    <span>Organisation group</span>
                    <strong translate="no">{home ? [...home.parents, home.name].join(" / ") : "The selected database"}</strong>
                    <div className="rbac-field-note">Where this group is kept. It does not give access. Access is set under Permissions.</div>
                  </div>
                  <label className="rbac-field">
                    <span>Description</span>
                    <textarea
                      rows={3}
                      value={draft.description}
                      onChange={(e) => setDraft((c) => ({ ...c, description: e.target.value }))}
                    />
                  </label>
                </div>
                <div className="rbac-section-title rbac-section-title--next">Group membership</div>
                <div className="rbac-field">
                  <ChipList
                    chips={members.map((user) => ({ id: user.id, label: user.name || user.email }))}
                    empty={unseenMembers ? undefined : "No users in this group yet."}
                    onRemove={canEdit ? (id) => setDraft((c) => ({ ...c, userIds: c.userIds.filter((item) => item !== id) })) : undefined}
                  />
                  {unseenMembers ? (
                    <div className="rbac-field-note">{`${unseenMembers} more that you cannot see here. They stay in the group.`}</div>
                  ) : null}
                  {canEdit ? (
                    <button type="button" className="admin-btn ghost rbac-field-btn" onClick={() => setChoosingUsers(true)}>
                      Select users
                    </button>
                  ) : null}
                </div>
              </>
            ) : (
              <GroupPermissionsTab
                canEdit={canEdit}
                roles={roles}
                rolePerms={rolePerms}
                tree={tree}
                nodes={nodes}
                loadingTree={loading}
                databaseName={home?.name ?? "this database"}
                permissions={permissions}
                onPermissions={setPermissions}
                ownRoleIds={ownRoleIds}
                onOwnRoleIds={setOwnRoleIds}
                openKeys={openKeys}
                onOpenKeys={setOpenKeys}
              />
            )}
          </div>
        </div>
      </section>

      {choosingUsers ? (
        <PickListDialog
          title="Select users"
          items={users.map((user) => ({ id: user.id, name: user.name || user.email, detail: user.email }))}
          value={draft.userIds}
          empty="No users in this database yet."
          onCancel={() => setChoosingUsers(false)}
          onSelect={(userIds) => {
            setDraft((c) => ({ ...c, userIds }));
            setChoosingUsers(false);
          }}
        />
      ) : null}
    </div>
  );
}
