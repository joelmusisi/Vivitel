import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { canForPath, getTenantId } from "../../../utils/api";
import { actionsForPage, type ActionDef } from "../../../utils/actionAccess";
import { roleDisplayName } from "../../../utils/standardRoles";
import { readScopeNaming } from "../../../utils/selectionScope";
import { showToast } from "../../../utils/toast";
import { beginSaving, endSavingDone, endSavingError } from "../../../utils/saveFeedback";
import { sanitizeFeedbackLabel } from "../../../utils/uiMessage";
import { parseUserAdminRoute, ROLES_PATH } from "./paths";
import { rbacApiJson } from "./rbacApi";
import {
  COLUMN_LABEL,
  NO_FLAGS,
  PAGE_CREATE_KEY,
  PERMISSION_COLUMNS,
  ROLE_PROFILES,
  allRolePagePaths,
  buildPermissionCategories,
  grantsToPermissionRows,
  profileForRole,
  resolveRoleGrants,
  rowColumnState,
  type PageFlags,
  type PermissionColumn,
  type PermissionRowDef,
  type RoleGrants
} from "./rolePermissionModel";
import type { RolePermRow, RbacRole } from "./types";
import "../../../index.css";

type Tab = "details" | "permissions";

export default function RoleEditorPage({ mode, entityId }: { mode: "create" | "edit"; entityId?: string }) {
  const navigate = useNavigate();
  const params = useParams();
  const location = useLocation();
  const route = parseUserAdminRoute(location.pathname);
  const editingId = mode === "edit" ? String(entityId || route.entityId || params.roleId || "").trim() : "";
  const tenantId = getTenantId();
  const canEdit = canForPath(ROLES_PATH, "edit");
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<Tab>("details");
  const [roleDraft, setRoleDraft] = useState({
    name: "",
    description: "",
    status: "active",
    roleLevel: 100,
    standardRoleKey: ""
  });
  const categories = useMemo(() => buildPermissionCategories(), []);
  const pagePaths = useMemo(() => allRolePagePaths(categories), [categories]);
  const [grants, setGrants] = useState<RoleGrants>(() => resolveRoleGrants([], pagePaths));
  const headingName = roleDisplayName(roleDraft);
  const isStandardRole = Boolean(roleDraft.standardRoleKey);
  const scopeNaming = readScopeNaming();

  useEffect(() => {
    setGrants(resolveRoleGrants([], pagePaths));
    if (mode !== "edit" || !editingId) {
      setRoleDraft({ name: "", description: "", status: "active", roleLevel: 100, standardRoleKey: "" });
      return;
    }

    let cancelled = false;
    (async () => {
      setBusy(true);
      try {
        const body = await rbacApiJson("/rbac/roles", { method: "GET" }, { tenantRequired: true });
        const roles = Array.isArray(body?.roles) ? (body.roles as RbacRole[]) : [];
        const perms = Array.isArray(body?.permissions) ? (body.permissions as RolePermRow[]) : [];
        const role =
          roles.find((r) => r.id === editingId) ??
          roles.find((r) => String(r.id ?? "").toLowerCase() === editingId.toLowerCase());
        if (!role) throw new Error("Role not found");
        if (cancelled) return;
        setRoleDraft({
          name: roleDisplayName(role),
          description: String(role.description ?? ""),
          status: role.status || "active",
          roleLevel: Number(role.roleLevel ?? 100) || 100,
          standardRoleKey: String(role.standardRoleKey ?? "")
        });
        setGrants(resolveRoleGrants(perms.filter((p) => p.roleId === role.id), pagePaths));
      } catch (e: any) {
        showToast(sanitizeFeedbackLabel(String(e?.message ?? e), "Unable to load this role."), "error");
        navigate(ROLES_PATH);
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mode, editingId, pagePaths, navigate]);

  /** Page rights drive their buttons: switching a right on or off does the same to its buttons. */
  const setPageFlags = (pagePath: string, after: PageFlags) =>
    setGrants((current) => {
      const before = current.pages[pagePath] ?? NO_FLAGS;
      const buttons = { ...(current.buttons[pagePath] ?? {}) };
      for (const action of actionsForPage(pagePath)) {
        if (before[action.base] === after[action.base]) continue;
        buttons[action.key] = !action.explicit && after[action.base];
      }
      return { pages: { ...current.pages, [pagePath]: after }, buttons: { ...current.buttons, [pagePath]: buttons } };
    });

  /** Ticking a button also opens its page and the right it belongs to. */
  const setButtons = (pagePath: string, actions: ActionDef[], checked: boolean) =>
    setGrants((current) => {
      const buttons = { ...(current.buttons[pagePath] ?? {}) };
      for (const action of actions) buttons[action.key] = checked;
      let flags = current.pages[pagePath] ?? NO_FLAGS;
      if (checked) {
        flags = { ...flags, view: true };
        for (const action of actions) flags = { ...flags, [action.base]: true };
      }
      return { pages: { ...current.pages, [pagePath]: flags }, buttons: { ...current.buttons, [pagePath]: buttons } };
    });

  /** Create on a page with no create buttons is its own tick; ticking it also opens the page. */
  const setPageCreate = (pagePath: string, checked: boolean) =>
    setGrants((current) => {
      const flags = current.pages[pagePath] ?? NO_FLAGS;
      return {
        pages: checked ? { ...current.pages, [pagePath]: { ...flags, view: true } } : current.pages,
        buttons: { ...current.buttons, [pagePath]: { ...(current.buttons[pagePath] ?? {}), [PAGE_CREATE_KEY]: checked } }
      };
    });

  const toggleCell = (row: PermissionRowDef, column: PermissionColumn, checked: boolean) => {
    if (row.kind === "button") {
      setButtons(row.path, [row.action], checked);
      return;
    }
    if (column === "create") {
      if (!row.createActions.length) setPageCreate(row.path, checked);
      else setButtons(row.path, row.createActions, checked);
      return;
    }
    const flags = grants.pages[row.path] ?? NO_FLAGS;
    const key = column === "access" ? "view" : column === "update" ? "edit" : "delete";
    const next = { ...flags, [key]: checked };
    if (key !== "view" && checked) next.view = true;
    setPageFlags(row.path, next);
  };

  const saveRole = async () => {
    if (!canEdit) {
      showToast("You do not have permission to edit roles.", "error");
      return;
    }
    if (!(headingName || roleDraft.name).trim()) {
      setTab("details");
      showToast("Enter a role name.", "error");
      return;
    }
    setBusy(true);
    let feedbackStarted = false;
    const isCreate = mode === "create";
    try {
      const payload = {
        name: headingName || roleDraft.name,
        description: roleDraft.description,
        status: roleDraft.status,
        roleLevel: roleDraft.roleLevel,
        permissions: grantsToPermissionRows(grants)
      };
      feedbackStarted = true;
      beginSaving(isCreate ? "Creating role" : "Updating role");
      if (isCreate) {
        await rbacApiJson("/rbac/roles", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) }, { tenantRequired: true });
        endSavingDone("Role created");
      } else {
        await rbacApiJson(
          "/rbac/roles",
          { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: editingId, ...payload }) },
          { tenantRequired: true }
        );
        endSavingDone("Role updated");
      }
      navigate(ROLES_PATH);
    } catch (e: any) {
      const message = sanitizeFeedbackLabel(String(e?.message ?? e), "Unable to save this role.");
      if (feedbackStarted) endSavingError(message);
      else showToast(message, "error");
    } finally {
      setBusy(false);
    }
  };

  const profile = profileForRole(roleDraft);

  return (
    <div className="page admin-page rbac-page">
      <section className="rbac-card rbac-editor">
        <div className="rbac-editor-head">
          <div className="rbac-editor-title">
            <strong>{mode === "create" ? "Create role" : "Edit role:"}</strong> {mode === "edit" ? headingName : ""}
          </div>
          <div className="rbac-editor-actions">
            <button type="button" className="admin-btn ghost" onClick={() => navigate(ROLES_PATH)} disabled={busy}>
              Close
            </button>
            <button type="button" className="admin-btn" onClick={() => void saveRole()} disabled={busy || !canEdit || !tenantId}>
              {busy ? "Saving…" : "Save"}
            </button>
          </div>
        </div>

        <div className="rbac-editor-body">
          <nav className="rbac-tabs" aria-label="Role sections">
            {(["details", "permissions"] as const).map((key) => (
              <button
                key={key}
                type="button"
                className={`rbac-tab${tab === key ? " is-active" : ""}`}
                aria-current={tab === key ? "page" : undefined}
                onClick={() => setTab(key)}
              >
                {key === "details" ? "Details" : "Permissions"}
              </button>
            ))}
          </nav>

          <div className="rbac-editor-panel">
            {tab === "details" ? (
              <div className="rbac-details">
                <div className="rbac-section-title">Role details</div>
                <div className="rbac-field-grid">
                  <label className="rbac-field">
                    <span>
                      Role name <em>*</em>
                    </span>
                    <input
                      value={mode === "create" ? roleDraft.name : headingName}
                      disabled={mode === "edit" && isStandardRole}
                      onChange={(e) => setRoleDraft((c) => ({ ...c, name: e.target.value }))}
                    />
                  </label>
                  <label className="rbac-field">
                    <span>
                      Profile <em>*</em>
                    </span>
                    <select
                      value={profile.key}
                      disabled={isStandardRole}
                      onChange={(e) => {
                        const next = ROLE_PROFILES.find((p) => p.key === e.target.value);
                        if (next) setRoleDraft((c) => ({ ...c, roleLevel: next.roleLevel }));
                      }}
                    >
                      {ROLE_PROFILES.map((p) => (
                        <option key={p.key} value={p.key}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="rbac-field">
                    <span>Available in</span>
                    <div className="rbac-field-note">
                      Roles belong to one database. This role is available to users of{" "}
                      <strong>{[scopeNaming.organisation, scopeNaming.database].filter(Boolean).join(" / ") || "the selected database"}</strong>
                      {scopeNaming.site ? ` (site ${scopeNaming.site})` : ""}.
                    </div>
                  </div>
                  <label className="rbac-field">
                    <span>Description</span>
                    <textarea
                      rows={3}
                      value={roleDraft.description}
                      onChange={(e) => setRoleDraft((c) => ({ ...c, description: e.target.value }))}
                    />
                  </label>
                </div>
              </div>
            ) : (
              <div className="rbac-permissions">
                {categories.map((category) => (
                  <div key={category.id} className="rbac-category">
                    <div className="rbac-category-bar">
                      {category.title}
                      <span className="rbac-category-area">{category.area}</span>
                    </div>
                    <table className="rbac-perm-table">
                      <thead>
                        <tr>
                          <th aria-label="Feature" />
                          {PERMISSION_COLUMNS.map((column) => (
                            <th key={column}>{COLUMN_LABEL[column]}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {category.rows.map((row) => (
                          <tr key={row.id} className={row.kind === "page" ? "rbac-perm-row--page" : undefined}>
                            <td className="rbac-perm-label">{row.label}</td>
                            {PERMISSION_COLUMNS.map((column) => {
                              const state = rowColumnState(row, grants, column);
                              return (
                                <td key={column} className="rbac-perm-cell">
                                  {state !== null && (
                                    <input
                                      type="checkbox"
                                      aria-label={`${row.label} ${COLUMN_LABEL[column]}`}
                                      checked={state}
                                      disabled={!canEdit}
                                      onChange={(e) => toggleCell(row, column, e.target.checked)}
                                    />
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
