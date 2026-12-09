import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { canForPath, getCachedPrincipal } from "../../../utils/api";
import { buildUserRolePickerOptions, isStandardRoleName, sortRolesByPrivilege, STANDARD_ROLES } from "../../../utils/standardRoles";
import {
  resolveRoleScopeRulesFromPrincipal,
  standardRoleScopeSummary,
  validateAssignmentDraft,
  validateEditorAssignmentDraft
} from "../../../utils/roleScopeRules";
import { showToast } from "../../../utils/toast";
import { beginSaving, endSavingDone, endSavingError } from "../../../utils/saveFeedback";
import ChipList from "./ChipList";
import HierarchyDialog from "./HierarchyDialog";
import PickListDialog from "./PickListDialog";
import { permissionsOfGroup, placeName } from "./groupPermissions";
import { parseUserAdminRoute, USERS_PATH } from "./paths";
import {
  formatLastLogin,
  isDuplicateUserEmailError,
  parseIdList,
  pickRbacUserFromResponse,
  RbacApiError,
  rbacApiJson,
  recoverUserAdminTenantId,
  resolveRoleIdAcrossTenants,
  toRolePickerRow,
  toggleId,
  uniqStrings,
  USER_EXISTS_POPUP
} from "./rbacApi";
import { assignmentToScopes, scopesToAssignment, type SiteAssignment } from "./scopeTree";
import { useHierarchy } from "./useHierarchy";
import { resolveEditSaveTenantId, scopesOutsideTree } from "./userAssignmentScope";
import type { GroupGrantRow, GroupScopeRow, RbacGroup, RbacRole, RbacUser } from "./types";
import "../../../index.css";

type Tab = "details" | "permissions";
type SimilarAccount = { id: string; name: string; email: string; lastLoginAt?: string | null; siteNames?: string[] };

const withoutRegion = (id: string) => String(id ?? "").trim().replace(/^region:[^:]+:/, "");
const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body)
});

export default function UserEditorPage({ mode, entityId }: { mode: "create" | "edit"; entityId?: string }) {
  const navigate = useNavigate();
  const location = useLocation();
  const editingId = mode === "edit" ? String(entityId || parseUserAdminRoute(location.pathname).entityId || "").trim() : "";
  const tenantId = String(recoverUserAdminTenantId() ?? "").trim();
  const canEdit = canForPath(USERS_PATH, "edit");
  const auth = getCachedPrincipal();
  const allowedTenants: string[] = Array.isArray(auth?.allowedTenants) ? auth.allowedTenants : [];
  const actorKey = resolveRoleScopeRulesFromPrincipal(auth?.principal).key;
  const unrestricted = actorKey === "admin" || actorKey === "own-support";

  const [tab, setTab] = useState<Tab>("details");
  const [ready, setReady] = useState(mode === "create");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"places" | "groups" | null>(null);
  const [draft, setDraft] = useState({ name: "", email: "", status: "", roleId: "", sendInvite: mode === "create" });
  const [loadedStatus, setLoadedStatus] = useState("");
  const [isTrial, setIsTrial] = useState(false);
  const [scopes, setScopes] = useState<string[]>([]);
  const [homeTenantId, setHomeTenantId] = useState("");
  const [loadedRoleName, setLoadedRoleName] = useState("");
  const [extraRoleIds, setExtraRoleIds] = useState<string[]>([]);
  const [roles, setRoles] = useState<RbacRole[]>([]);
  const [groups, setGroups] = useState<RbacGroup[]>([]);
  const [groupScopes, setGroupScopes] = useState<GroupScopeRow[]>([]);
  /** Null until the stored groups are known: a save then leaves them as they are. */
  const [groupIds, setGroupIds] = useState<string[] | null>(mode === "create" ? [] : null);
  const [groupGrants, setGroupGrants] = useState<GroupGrantRow[]>([]);
  const [similarAccounts, setSimilarAccounts] = useState<SimilarAccount[]>([]);
  const storedSitesRef = useRef<SiteAssignment[]>([]);

  const { dealers, tree, nodes, loading } = useHierarchy(tenantId);

  // Security groups of the open database.
  useEffect(() => {
    let cancelled = false;
    if (!tenantId) return;
    rbacApiJson("/rbac/security-groups", { method: "GET" }, { tenantId })
      .then((body) => {
        if (cancelled) return;
        setGroups(body?.groups ?? []);
        setGroupScopes(body?.groupScopes ?? []);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [tenantId]);

  useEffect(() => {
    if (mode !== "edit" || !editingId) return;
    let cancelled = false;
    const readUser = async (onTenant: string) =>
      pickRbacUserFromResponse(
        await rbacApiJson(`/rbac/users?userId=${encodeURIComponent(editingId)}`, { method: "GET" }, { tenantId: onTenant || undefined }),
        editingId
      );
    (async () => {
      try {
        let record: RbacUser | null = await readUser(tenantId);
        if (!record) throw new Error("Unable to load this user. Open Users and try Edit again.");
        const own = Array.isArray(record.ownTenantIds)
          ? record.ownTenantIds
          : parseIdList(record.assignedTenantIds ?? record.assignedTenantId ?? "");
        const sites = (record.siteAssignments ?? []).map((row) => ({ ...row, tenantId: withoutRegion(row.tenantId) }));
        const home = own[0] || tenantId;
        // Opened from a database this user has no role on: read the role from their own database.
        if (!String(record.assignedRoleId ?? "").trim() && own.length && home !== tenantId) {
          record = (await readUser(home).catch(() => null)) ?? record;
        }
        const readAssignments = (onTenant: string) =>
          rbacApiJson(
            `/rbac/assignments?userId=${encodeURIComponent(editingId)}`,
            { method: "GET" },
            { tenantRequired: true, tenantId: onTenant }
          ).catch(() => null);
        // Roles are kept on the user's own database, security groups on the open one.
        const [onHome, onOpen] = await Promise.all([readAssignments(home), home === tenantId ? null : readAssignments(tenantId)]);
        if (cancelled) return;
        const groupSource = home === tenantId ? onHome : onOpen;
        const roleId = String(record.assignedRoleId ?? "").trim();
        storedSitesRef.current = sites;
        setScopes(assignmentToScopes(own.map(withoutRegion), sites));
        setHomeTenantId(home);
        setLoadedRoleName(String(record.assignedRoleName ?? "").trim());
        setLoadedStatus(String(record.status || "active").toLowerCase());
        setIsTrial(Boolean(record.demo && !record.demo.activated));
        setDraft({
          name: record.name,
          email: record.email,
          status: String(record.status || "active").toLowerCase(),
          roleId,
          sendInvite: false
        });
        setExtraRoleIds(uniqStrings(onHome?.roleIds ?? []).filter((id) => id !== roleId));
        setGroupIds(Array.isArray(groupSource?.groupIds) ? groupSource.groupIds : null);
        setGroupGrants((groupSource ?? onHome)?.groupGrants ?? []);
        // Without the stored roles a save would remove the additional ones.
        if (!onHome) throw new Error("This user's roles could not be loaded. Reload the page before making changes.");
        setReady(true);
      } catch (e: any) {
        if (!cancelled) {
          const message = String(e?.message ?? e);
          setSaveError(message);
          showToast(message, "error");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mode, editingId, tenantId]);

  // Warn when another account has the same mailbox name on a different domain (x@a.com vs x@a.ca):
  // the person may sign in with that one and never see this account's changes.
  useEffect(() => {
    const email = draft.email.trim();
    if (!email.includes("@") || !tenantId) {
      setSimilarAccounts([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const query = `email=${encodeURIComponent(email)}${editingId ? `&excludeId=${encodeURIComponent(editingId)}` : ""}`;
      rbacApiJson(`/rbac/users/similar?${query}`, { method: "GET" }, { tenantId })
        .then((body) => !cancelled && setSimilarAccounts(Array.isArray(body?.accounts) ? body.accounts : []))
        .catch(() => !cancelled && setSimilarAccounts([]));
    }, 400);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [draft.email, editingId, tenantId]);

  const picked = useMemo(() => {
    const inTree = scopesToAssignment(scopes, dealers);
    const outside = scopesOutsideTree(scopes, dealers, storedSitesRef.current);
    return { ...inTree, outside };
  }, [scopes, dealers]);

  // Roles belong to a database: use the user's own one, then the first chosen one, then the open one.
  const rolesTenantId = homeTenantId || picked.tenantIds[0] || tenantId;
  useEffect(() => {
    if (!ready || !rolesTenantId) return;
    let cancelled = false;
    (async () => {
      for (const candidate of uniqStrings([rolesTenantId, tenantId])) {
        try {
          const list = ((await rbacApiJson("/rbac/roles", { method: "GET" }, { tenantId: candidate }))?.roles ?? []) as RbacRole[];
          if (cancelled) return;
          if (!list.length) continue;
          setRoles(list);
          const options = buildUserRolePickerOptions(list.map(toRolePickerRow));
          setDraft((current) => {
            if (!current.roleId || options.some((role) => role.id === current.roleId)) return current;
            // The same role has another id on another database. Never guess a different one.
            const wanted = (roles.find((role) => role.id === current.roleId)?.name || loadedRoleName).trim().toLowerCase();
            return { ...current, roleId: options.find((role) => role.name.trim().toLowerCase() === wanted)?.id ?? "" };
          });
          return;
        } catch {
          /* try the next database */
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, rolesTenantId, tenantId, loadedRoleName]);

  const roleOptions = useMemo(() => sortRolesByPrivilege(buildUserRolePickerOptions(roles.map(toRolePickerRow))), [roles]);
  const pickedRole = roles.find((role) => role.id === draft.roleId);
  const roleName = useMemo(() => {
    const key = String(pickedRole?.standardRoleKey ?? "").trim().toLowerCase();
    return STANDARD_ROLES.find((row) => row.key === key)?.name ?? String(pickedRole?.name ?? "").trim();
  }, [pickedRole]);

  const chosenGroups = groups.filter((group) => groupIds?.includes(group.id));
  const groupPlaces = (groupId: string) => permissionsOfGroup(groupScopes, groupId).map((row) => placeName(row, nodes));
  const groupsGiveAccess = chosenGroups.some((group) => group.status === "active" && groupPlaces(group.id).length > 0);
  const elsewhere = groupGrants.filter((grant) => withoutRegion(grant.groupTenantId) !== withoutRegion(tenantId));

  const placeChips = [
    ...scopes
      .filter((key) => nodes.has(key))
      .map((key) => {
        const node = nodes.get(key)!;
        return { id: key, label: [...node.parents, node.name].join(" / ") };
      }),
    ...picked.outside.map((row) => ({ id: row.key, label: row.siteName || "A place outside your hierarchy" }))
  ];

  const saveUser = async () => {
    const fail = (message: string, on: Tab = "details") => {
      setTab(on);
      setSaveError(message);
      showToast(message, "error");
    };
    setSaveError(null);
    const name = draft.name.trim();
    const email = draft.email.trim();
    if (!name) return fail("Enter the user's name.");
    if (!email.includes("@")) return fail("Enter the user's email address.");

    // Places outside the loaded hierarchy were never unticked, so they stay. Restricted editors cannot send
    // databases outside their own; the server keeps those.
    const visibleTenants = new Set(dealers.flatMap((d) => d.organisations.flatMap((o) => o.databases.map((b) => `${d.id}:${o.id}:${b.id}`))));
    const kept = picked.outside.filter((row) => unrestricted || visibleTenants.has(row.tenantId));
    const tenantIds = uniqStrings([...picked.tenantIds, ...kept.map((row) => row.tenantId)]);
    const siteAssignments = [
      ...picked.siteAssignments,
      ...kept.filter((row) => row.siteId).map((row) => ({ tenantId: row.tenantId, siteId: row.siteId, siteName: row.siteName }))
    ];
    const hasOwnAccess = tenantIds.length > 0;

    if (!hasOwnAccess && !groupsGiveAccess) {
      return fail("Select an organisation group, or a security group that has permissions.");
    }
    if (hasOwnAccess && !draft.roleId && !chosenGroups.length) return fail("Select a role or a security group for this user.", "permissions");
    if (hasOwnAccess) {
      const problem =
        (roleName ? validateAssignmentDraft(roleName, tenantIds, siteAssignments.map((row) => row.siteId), siteAssignments) : null) ??
        validateEditorAssignmentDraft(allowedTenants.map(withoutRegion), tenantIds, siteAssignments, unrestricted);
      if (problem) return fail(problem);
    }

    setSaving(true);
    let feedbackStarted = false;
    const isCreate = mode === "create";
    try {
      const resolved =
        hasOwnAccess && draft.roleId
          ? await resolveRoleIdAcrossTenants({
              roleId: draft.roleId,
              roleName: pickedRole?.name ?? loadedRoleName,
              tenantIds: uniqStrings([...tenantIds, rolesTenantId, tenantId])
            })
          : null;
      if (hasOwnAccess && draft.roleId && !resolved && !isStandardRoleName(roleName)) {
        fail(`Role "${roleName || "selected"}" is not available in the chosen databases.`, "permissions");
        return;
      }
      const roleId = resolved?.roleId ?? (hasOwnAccess ? draft.roleId : "");
      const saveTenantId = !hasOwnAccess
        ? tenantId || homeTenantId
        : isCreate
          ? resolved?.tenantId ?? tenantIds[0]
          : resolveEditSaveTenantId({
              editingUserTenantId: homeTenantId,
              activeTenantId: tenantId,
              resolvedRoleTenantId: resolved?.tenantId,
              assignmentTenantIds: tenantIds,
              siteTenantIds: siteAssignments.map((row) => row.tenantId)
            });
      const payload = {
        ...(isCreate ? {} : { id: editingId }),
        name,
        email,
        sendInvite: draft.sendInvite,
        ...(!isCreate && draft.status && draft.status !== loadedStatus ? { status: draft.status } : {}),
        ...(groupIds ? { groupTenantId: tenantId, groupIds } : {}),
        ...(hasOwnAccess
          ? {
              ...(roleId ? { roleId, roleName: pickedRole?.name ?? roleName } : {}),
              assignment: { tenantId: tenantIds[0], tenantIds, siteAssignments }
            }
          : { accessFromGroupsOnly: true })
      };

      feedbackStarted = true;
      beginSaving(isCreate ? "Creating user" : "Updating user");
      const body = await rbacApiJson("/rbac/users", json(isCreate ? "POST" : "PUT", payload), { tenantRequired: true, tenantId: saveTenantId });
      endSavingDone(body?.reused ? "Existing user added" : isCreate ? "User created" : "User updated");
      if (body?.inviteEmailRequested && body?.inviteEmailSent) showToast("Set-password email sent.", "success");
      else if (body?.inviteEmailRequested && String(body?.inviteEmailError ?? "").trim()) {
        showToast(`Account saved. Set-password email was not sent: ${String(body.inviteEmailError)}`, "info");
      }

      // The exact role set on screen. Waits, so the rights are in place (and a failure is shown) before closing.
      const savedUserId = editingId || String(body?.id ?? body?.user?.id ?? "").trim();
      if (hasOwnAccess && savedUserId) {
        const onTenant = tenantIds.includes(withoutRegion(saveTenantId)) ? saveTenantId : tenantIds[0];
        try {
          const extras = await Promise.all(
            extraRoleIds.map(async (id) => {
              const role = roles.find((row) => row.id === id);
              return role ? (await resolveRoleIdAcrossTenants({ roleId: id, roleName: role.name, tenantIds: [onTenant] }))?.roleId : undefined;
            })
          );
          const primary = roleId
            ? (await resolveRoleIdAcrossTenants({ roleId, roleName: pickedRole?.name ?? roleName, tenantIds: [onTenant] }))?.roleId ?? roleId
            : undefined;
          await rbacApiJson("/rbac/assignments", json("PUT", { userId: savedUserId, tenantAccess: true, roleIds: uniqStrings([primary, ...extras]) }), {
            tenantRequired: true,
            tenantId: onTenant
          });
        } catch (e: any) {
          fail(`User saved, but the roles were not updated: ${String(e?.message ?? e)}`, "permissions");
          return;
        }
      }
      navigate(USERS_PATH);
    } catch (e: any) {
      const existingId = e instanceof RbacApiError ? e.existingId : "";
      if (existingId && existingId !== editingId) {
        if (feedbackStarted) endSavingDone("Opening existing user");
        showToast("That email already has an account. Opening it.", "info");
        navigate(`${USERS_PATH}/edit/${encodeURIComponent(existingId)}`, { replace: true });
        return;
      }
      const message = String(e?.message ?? e);
      const shown = isDuplicateUserEmailError(message) ? USER_EXISTS_POPUP : message;
      setSaveError(shown);
      if (feedbackStarted) endSavingError(shown);
      else showToast(shown, "error");
    } finally {
      setSaving(false);
    }
  };

  if (!canEdit && mode === "create") {
    return (
      <div className="page admin-page">
        <div className="admin-empty">You do not have permission to create users.</div>
      </div>
    );
  }

  const statusOptions = uniqStrings([loadedStatus, "active", "suspended"]);

  return (
    <div className="page admin-page rbac-page">
      <section className="rbac-card rbac-editor">
        <div className="rbac-editor-head">
          <div className="rbac-editor-title">
            <strong>{mode === "create" ? "Create user" : "Edit user:"}</strong>{" "}
            {mode === "edit" ? <span translate="no">{draft.name || draft.email}</span> : null}
          </div>
          <div className="rbac-editor-actions">
            <button type="button" className="admin-btn ghost" onClick={() => navigate(USERS_PATH)} disabled={saving}>
              Close
            </button>
            <button type="button" className="admin-btn" onClick={() => void saveUser()} disabled={saving || !ready || !canEdit}>
              {saving ? "Saving…" : "Save"}
            </button>
          </div>
        </div>

        <div className="rbac-editor-body">
          <nav className="rbac-tabs" aria-label="User sections">
            {(["details", "permissions"] as const).map((key) => (
              <button
                key={key}
                type="button"
                className={`rbac-tab${tab === key ? " is-active" : ""}`}
                aria-current={tab === key ? "page" : undefined}
                onClick={() => setTab(key)}
              >
                {key === "details" ? "Personal details" : "Permissions"}
              </button>
            ))}
          </nav>

          <div className="rbac-editor-panel">
            {saveError ? (
              <div className="rbac-error" role="alert">
                {saveError}
              </div>
            ) : null}
            {!ready ? (
              saveError ? null : <div className="admin-empty">Loading…</div>
            ) : tab === "details" ? (
              <>
                <div className="rbac-section-title">Personal details</div>
                <div className="rbac-field-grid">
                  <label className="rbac-field">
                    <span>
                      Full name <em>*</em>
                    </span>
                    <input value={draft.name} onChange={(e) => setDraft((c) => ({ ...c, name: e.target.value }))} />
                  </label>
                  <label className="rbac-field">
                    <span>
                      Username / Email <em>*</em>
                    </span>
                    <input type="email" value={draft.email} onChange={(e) => setDraft((c) => ({ ...c, email: e.target.value }))} />
                  </label>
                  {similarAccounts.length ? (
                    <div className="user-editor-similar rbac-field--full" role="status">
                      <strong>Similar accounts found</strong>
                      <span>Make sure you are changing the account this person signs in with.</span>
                      {similarAccounts.map((account) => (
                        <Link key={account.id} to={`${USERS_PATH}/edit/${encodeURIComponent(account.id)}`}>
                          {account.name || account.email} ({account.email})
                          {account.siteNames?.length ? ` · ${account.siteNames.join(", ")}` : ""}
                          {` · last sign-in ${account.lastLoginAt ? formatLastLogin(account.lastLoginAt) : "never"}`}
                        </Link>
                      ))}
                    </div>
                  ) : null}
                  <div className="rbac-field rbac-field--full">
                    <span>
                      Organisation group {groupsGiveAccess ? null : <em>*</em>}
                    </span>
                    <button
                      type="button"
                      className="rbac-select-btn"
                      aria-haspopup="dialog"
                      aria-label="Organisation group"
                      disabled={!canEdit}
                      onClick={() => setDialog("places")}
                    >
                      <span translate={placeChips.length ? "no" : undefined}>
                        {placeChips.length === 0
                          ? "Select organisation group"
                          : placeChips.length === 1
                            ? placeChips[0].label
                            : `${placeChips[0].label} +${placeChips.length - 1}`}
                      </span>
                      <span aria-hidden="true">▾</span>
                    </button>
                    <ChipList chips={placeChips.length > 1 ? placeChips : []} onRemove={canEdit ? (id) => setScopes((c) => c.filter((key) => key !== id)) : undefined} />
                    <div className="rbac-field-note">
                      {groupsGiveAccess
                        ? "Optional here: the chosen security groups already give access. Anything selected is added to it."
                        : "The organisations, databases or sites this user can open."}
                    </div>
                  </div>
                  <div className="rbac-field rbac-field--full">
                    <span>Security group(s)</span>
                    <ChipList
                      chips={chosenGroups.map((group) => ({ id: group.id, label: group.name }))}
                      empty={groupIds ? "No security group." : "Security groups could not be loaded. Saving leaves them as they are."}
                      onRemove={canEdit ? (id) => setGroupIds((c) => c?.filter((item) => item !== id) ?? c) : undefined}
                    />
                    {canEdit && groupIds ? (
                      <button type="button" className="admin-btn ghost rbac-field-btn" onClick={() => setDialog("groups")}>
                        Select group
                      </button>
                    ) : null}
                  </div>
                  {mode === "edit" && !isTrial ? (
                    <label className="rbac-field">
                      <span>Status</span>
                      <select value={draft.status} onChange={(e) => setDraft((c) => ({ ...c, status: e.target.value }))}>
                        {statusOptions.map((status) => (
                          <option key={status} value={status}>
                            {status === "suspended" ? "Suspended (cannot sign in)" : status.charAt(0).toUpperCase() + status.slice(1)}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                  <label className="rbac-check rbac-field--full">
                    <input type="checkbox" checked={draft.sendInvite} onChange={(e) => setDraft((c) => ({ ...c, sendInvite: e.target.checked }))} />
                    <span>Send set-password email</span>
                  </label>
                </div>
              </>
            ) : (
              <>
                <div className="rbac-section-title">Role on the selected organisation group</div>
                <div className="rbac-field-grid">
                  <label className="rbac-field">
                    <span>Role</span>
                    <select value={draft.roleId} onChange={(e) => setDraft((c) => ({ ...c, roleId: e.target.value }))} disabled={!canEdit}>
                      <option value="">{chosenGroups.length ? "From security groups" : "Select role"}</option>
                      {roleOptions.map((role) => (
                        <option key={role.id} value={role.id}>
                          {role.name}
                        </option>
                      ))}
                    </select>
                    <small className="rbac-field-note">
                      {scopes.length ? standardRoleScopeSummary(roleName) : "Used only when an organisation group is selected."}
                    </small>
                  </label>
                  <div className="rbac-field">
                    <span>Additional roles</span>
                    <div className="rbac-checks">
                      {roleOptions
                        .filter((role) => role.id !== draft.roleId)
                        .map((role) => (
                          <label key={role.id} className="rbac-check">
                            <input
                              type="checkbox"
                              checked={extraRoleIds.includes(role.id)}
                              disabled={!canEdit}
                              onChange={() => setExtraRoleIds((c) => toggleId(c, role.id))}
                            />
                            <span>{role.name}</span>
                          </label>
                        ))}
                    </div>
                  </div>
                </div>
                <div className="rbac-section-title rbac-section-title--next">Access from security groups</div>
                <div className="rbac-category">
                  <table className="rbac-table">
                    <thead>
                      <tr>
                        <th>Security group</th>
                        <th>Organisation group</th>
                      </tr>
                    </thead>
                    <tbody>
                      {chosenGroups.map((group) => (
                        <tr key={group.id}>
                          <td translate="no">{group.name}</td>
                          <td className="rbac-wrap">
                            {group.status !== "active"
                              ? "Inactive group"
                              : groupPlaces(group.id).join(", ") || "The organisation group selected on this user"}
                          </td>
                        </tr>
                      ))}
                      {elsewhere.map((grant) => (
                        <tr key={`${grant.groupId}|${grant.scopeId}|${grant.siteId}|${grant.roleId}`}>
                          <td className="rbac-wrap">
                            <span translate="no">{grant.groupName}</span>
                            <div className="rbac-field-note">Kept in another database. Change it there.</div>
                          </td>
                          <td className="rbac-wrap">{`${placeName(grant, nodes)} (${grant.roleName})`}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!chosenGroups.length && !elsewhere.length ? <div className="admin-empty">No access from security groups.</div> : null}
                </div>
              </>
            )}
          </div>
        </div>
      </section>

      {dialog === "places" ? (
        <HierarchyDialog
          tree={tree}
          loading={loading}
          value={scopes}
          hint="A place includes everything below it."
          onCancel={() => setDialog(null)}
          onSelect={(keys) => {
            setScopes(keys);
            setDialog(null);
          }}
        />
      ) : null}
      {dialog === "groups" ? (
        <PickListDialog
          title="Select security groups"
          items={groups.map((group) => ({ id: group.id, name: group.name, detail: groupPlaces(group.id).join(", ") || group.description }))}
          value={groupIds ?? []}
          empty="No security groups in this database yet."
          onCancel={() => setDialog(null)}
          onSelect={(ids) => {
            setGroupIds(ids);
            setDialog(null);
          }}
        />
      ) : null}
    </div>
  );
}
