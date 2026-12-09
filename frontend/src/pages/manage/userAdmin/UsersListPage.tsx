import { useCallback, useEffect, useMemo, useState } from "react";
import SortableColumnHeader from "../../../components/SortableColumnHeader";
import { useColumnSort } from "../../../hooks/useColumnSort";
import { useNavigate } from "react-router-dom";
import FooterPager from "../../../components/FooterPager";
import { activateDemoAccount, canForAction, canForPath, getTenantId, isOwnSupportPrincipal } from "../../../utils/api";
import { showToast } from "../../../utils/toast";
import { USERS_PATH } from "./paths";
import { formatLastLogin, rbacApiJson, recoverUserAdminTenantId } from "./rbacApi";
import { readUserList, saveUserList } from "./userListCache";
import type { RbacGroup, RbacUser } from "./types";
import "../../../index.css";
import "../../../components/demo/TrialBanner.css";

const PAGE_SIZE = 50;
const FILTERS = [
  { key: "all", name: "All" },
  { key: "active", name: "Active" },
  { key: "invited", name: "Invited" },
  { key: "suspended", name: "Suspended" }
] as const;
type Filter = (typeof FILTERS)[number]["key"];
const matchesFilter = (user: RbacUser, filter: Filter) => filter === "all" || String(user.status || "active").toLowerCase() === filter;

export default function UsersListPage() {
  const navigate = useNavigate();
  const tenantId = recoverUserAdminTenantId();
  const canEdit = canForPath(USERS_PATH, "edit");
  const canActivateDemo = canEdit && (isOwnSupportPrincipal() || canForAction(USERS_PATH, "activate demo"));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  // The last list of this database shows at once; the fresh one replaces it when it arrives.
  const shown = readUserList(String(recoverUserAdminTenantId() || getTenantId() || tenantId || "").trim());
  const [users, setUsers] = useState<RbacUser[]>(shown?.users ?? []);
  const [groups, setGroups] = useState<RbacGroup[]>((shown?.groups ?? []) as RbacGroup[]);
  const [groupUsers, setGroupUsers] = useState<{ groupId: string; userId: string }[]>(
    (shown?.groupUsers ?? []) as { groupId: string; userId: string }[]
  );
  const [filter, setFilter] = useState<Filter>("all");
  const [page, setPage] = useState(1);
  const [menuId, setMenuId] = useState("");

  const reload = async () => {
    setBusy(true);
    setError(null);
    const activeTenant = String(recoverUserAdminTenantId() || getTenantId() || tenantId || "").trim();
    const cached = readUserList(activeTenant);
    if (cached) {
      setUsers(cached.users);
      setGroups(cached.groups as RbacGroup[]);
      setGroupUsers(cached.groupUsers as { groupId: string; userId: string }[]);
    }
    try {
      if (!activeTenant || activeTenant.split(":").filter(Boolean).length < 3) {
        setUsers([]);
        setError("Select a database to load users.");
        return;
      }
      const [body, groupsBody] = await Promise.all([
        rbacApiJson("/rbac/users", { method: "GET" }, { tenantRequired: true, tenantId: activeTenant }),
        rbacApiJson("/rbac/security-groups", { method: "GET" }, { tenantId: activeTenant }).catch(() => null)
      ]);
      const fresh = {
        users: Array.isArray(body?.users) ? (body.users as RbacUser[]) : [],
        groups: Array.isArray(groupsBody?.groups) ? (groupsBody.groups as RbacGroup[]) : [],
        groupUsers: Array.isArray(groupsBody?.groupUsers) ? groupsBody.groupUsers : []
      };
      setUsers(fresh.users);
      setGroups(fresh.groups);
      setGroupUsers(fresh.groupUsers);
      // Without its security groups the list is not complete: keep the earlier copy then.
      if (groupsBody) saveUserList(activeTenant, fresh);
    } catch (e: any) {
      const raw = String(e?.message ?? e);
      const looksLikeWorkerCrash = /error code:\s*1101|worker threw exception|internal server error/i.test(raw);
      setError(
        looksLikeWorkerCrash
          ? "Unable to load users from the API (worker error). Refresh once, or switch database and try again."
          : raw
      );
      if (!cached) setUsers([]);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId]);

  const groupNameByUserId = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const row of groupUsers) {
      const group = groups.find((g) => g.id === row.groupId);
      if (!group) continue;
      const list = map.get(row.userId) ?? [];
      list.push(group.name);
      map.set(row.userId, list);
    }
    return map;
  }, [groupUsers, groups]);

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users.filter((u) => {
      if (!matchesFilter(u, filter)) return false;
      if (!q) return true;
      const groupNames = (groupNameByUserId.get(u.id) ?? []).join(" ");
      return `${u.name} ${u.email} ${u.assignedRoleName ?? ""} ${groupNames}`.toLowerCase().includes(q);
    });
  }, [search, users, filter, groupNameByUserId]);

  const getUserSortValue = useCallback(
    (user: RbacUser, key: string) => {
      if (key === "user") return user.name;
      if (key === "allocation") return user.assignedRoleName ?? "";
      if (key === "email") return user.email;
      if (key === "status") return user.status;
      if (key === "groups") return (groupNameByUserId.get(user.id) ?? []).join(", ");
      // ISO timestamps sort chronologically as text.
      if (key === "rightsUpdated") return String(user.rightsUpdatedAt ?? "");
      if (key === "lastLogin") return formatLastLogin(user.lastLoginAt ?? user.lastLogin);
      return "";
    },
    [groupNameByUserId]
  );
  const userSort = useColumnSort({ rows: filteredUsers, getValue: getUserSortValue });

  useEffect(() => setPage(1), [filter, search, tenantId]);
  const pageCount = Math.max(1, Math.ceil(filteredUsers.length / PAGE_SIZE));
  const pageRows = userSort.sortedRows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const openUser = (user: RbacUser) => navigate(`${USERS_PATH}/edit/${encodeURIComponent(user.id)}`);

  const activate = async (user: RbacUser) => {
    if (!canActivateDemo || !user.demo || user.demo.activated) return;
    setBusy(true);
    try {
      const result = await activateDemoAccount(user.id);
      if (!result.ok) {
        showToast(result.error ?? "Could not activate this account.", "error");
        return;
      }
      showToast(`${user.email} is now an active account.`, "success");
      await reload();
    } finally {
      setBusy(false);
    }
  };

  const impersonate = async (user: RbacUser) => {
    try {
      const { setStoredApiKey, refreshAuthMe, stashImpersonationReturnSession, restoreImpersonationReturnSession } = await import("../../../utils/api");
      stashImpersonationReturnSession();
      if (typeof window !== "undefined") {
        window.localStorage.setItem("vivi.impersonatedLabel", String(user.name ?? user.email ?? user.id ?? "").trim());
      }
      const body = await rbacApiJson(
        "/auth/impersonate",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ userId: user.id })
        },
        { tenantId: String(user.assignedTenantId ?? tenantId ?? "").trim() || undefined }
      );
      const token = String(body?.token ?? "").trim();
      if (!token) throw new Error("Impersonation failed: no token returned");
      const nextTenant = String(body?.tenantId ?? user.assignedTenantId ?? "").trim();
      if (typeof window !== "undefined") {
        // Drop the admin browser's local hierarchy cache so we load the shared server tree
        // for the impersonated account (including recently added databases/sites).
        window.localStorage.removeItem("vivi.org.dealers");
      }
      setStoredApiKey(token);
      // setStoredApiKey clears tenantId — restore the impersonated user's database scope after.
      if (typeof window !== "undefined") {
        if (nextTenant) window.localStorage.setItem("vivi.tenantId", nextTenant);
        else window.localStorage.removeItem("vivi.tenantId");
        // Drop the previous account's organisation selection so this account opens on its own database.
        window.localStorage.removeItem("vivi.activeDealerId");
        window.localStorage.removeItem("vivi.activeOrgId");
        window.localStorage.removeItem("vivi.activeDbId");
        window.localStorage.removeItem("vivi.activeSiteId");
        window.localStorage.removeItem("vivi.activeSite");
        window.localStorage.removeItem("vivi.selectedPath");
      }
      const auth = await refreshAuthMe();
      if (!auth.ok) {
        throw new Error(auth.unauthorized ? "Unauthorized while starting impersonation." : "Failed to load impersonated session.");
      }
      showToast(`Impersonating ${user.email}`, "success");
      navigate("/");
    } catch (e: any) {
      const { restoreImpersonationReturnSession } = await import("../../../utils/api");
      restoreImpersonationReturnSession();
      showToast(String(e?.message ?? e), "error");
    }
  };

  const sendResetLink = async (user: RbacUser) => {
    try {
      if (!user?.id) return;
      if (!String(user.email ?? "").trim()) {
        showToast("User has no email address.", "error");
        return;
      }
      setBusy(true);
      const editTenantId = String(user.assignedTenantId ?? tenantId ?? "").trim();
      const body = await rbacApiJson(
        "/rbac/users",
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: user.id, email: user.email, sendInvite: true })
        },
        { tenantId: editTenantId, tenantRequired: true }
      );
      const attempted = Boolean(body?.inviteEmailAttempted);
      const sent = Boolean(body?.inviteEmailSent);
      if (attempted && sent) showToast(`Reset link sent to ${user.email}.`, "success");
      else if (!attempted) showToast("Reset link was not attempted. Check MAIL_FROM/Resend settings.", "error");
      else showToast(`Reset link failed: ${String(body?.inviteEmailError ?? "Email provider error")}`, "error");
    } catch (e: any) {
      showToast(String(e?.message ?? e), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page admin-page rbac-page">
      <div className="rbac-split">
        <aside className="rbac-side" aria-label="User filter">
          {FILTERS.map((item) => (
            <button
              key={item.key}
              type="button"
              className={`rbac-side-item${filter === item.key ? " is-active" : ""}`}
              aria-pressed={filter === item.key}
              onClick={() => setFilter(item.key)}
            >
              <span>{item.name}</span>
              <span className="rbac-count">{users.filter((user) => matchesFilter(user, item.key)).length}</span>
            </button>
          ))}
        </aside>

        <section className="rbac-card">
          <div className="rbac-card-head">
            <div className="rbac-card-title">
              Users <span className="rbac-count rbac-count--solid">{filteredUsers.length}</span>
            </div>
            <div className="rbac-card-tools">
              <input
                className="rbac-search"
                type="search"
                placeholder="Filter"
                aria-label="Filter users"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <button type="button" className="rbac-icon-btn" aria-label="Refresh" title="Refresh" onClick={() => void reload()} disabled={busy}>
                ↻
              </button>
              {canEdit ? (
                <button
                  type="button"
                  className="rbac-icon-btn rbac-icon-btn--primary"
                  aria-label="Create user"
                  title="Create user"
                  onClick={() => navigate(`${USERS_PATH}/create`)}
                  disabled={busy}
                >
                  +
                </button>
              ) : null}
            </div>
          </div>

          {error ? <div className="admin-empty">{error}</div> : null}
          <div className="rbac-table-wrap">
            <table className="rbac-table">
              <thead>
                <tr>
                  <SortableColumnHeader as="th" label="User" {...userSort.getHeaderProps("user")} />
                  <SortableColumnHeader as="th" label="Email" {...userSort.getHeaderProps("email")} />
                  <SortableColumnHeader as="th" label="Role" {...userSort.getHeaderProps("allocation")} />
                  <SortableColumnHeader as="th" label="Security groups" {...userSort.getHeaderProps("groups")} />
                  <SortableColumnHeader as="th" label="Status" {...userSort.getHeaderProps("status")} />
                  <SortableColumnHeader as="th" label="Last Updated Date" {...userSort.getHeaderProps("rightsUpdated")} />
                  <SortableColumnHeader as="th" label="Last login" {...userSort.getHeaderProps("lastLogin")} />
                  <th className="rbac-col-menu" aria-label="Row actions" />
                </tr>
              </thead>
              <tbody>
                {pageRows.map((u) => (
                  <tr key={u.id}>
                    <td>
                      <a
                        className="rbac-link"
                        translate="no"
                        href={`${USERS_PATH}/edit/${encodeURIComponent(u.id)}`}
                        onClick={(e) => {
                          e.preventDefault();
                          openUser(u);
                        }}
                      >
                        {u.name || u.email}
                      </a>
                      {u.demo && !u.demo.activated ? (
                        <label className="trial-switch" title={u.demo.expired ? "Trial ended" : `${u.demo.daysRemaining ?? 0} days left`}>
                          <input type="checkbox" checked={false} disabled={!canActivateDemo || busy} onChange={() => void activate(u)} />
                          <span>{u.demo.expired ? "Suspended" : "Demo"}</span>
                        </label>
                      ) : null}
                    </td>
                    <td translate="no">{u.email}</td>
                    <td>{u.assignedRoleName || "—"}</td>
                    <td className="rbac-wrap" translate="no">
                      {(groupNameByUserId.get(u.id) ?? []).join(", ") || "—"}
                    </td>
                    <td>
                      <span className={`admin-pill ${String(u.status || "active").toLowerCase()}`}>{u.status || "active"}</span>
                    </td>
                    <td title="When this user's roles, security groups, databases or sites last changed">
                      {formatLastLogin(u.rightsUpdatedAt ?? undefined)}
                    </td>
                    <td>{formatLastLogin(u.lastLoginAt ?? u.lastLogin)}</td>
                    <td className="rbac-col-menu">
                      <button
                        type="button"
                        className="rbac-menu-btn"
                        aria-label={`Actions for ${u.name || u.email}`}
                        aria-expanded={menuId === u.id}
                        onClick={() => setMenuId((id) => (id === u.id ? "" : u.id))}
                      >
                        ⋯
                      </button>
                      {menuId === u.id ? (
                        <div className="rbac-menu" role="menu" onClick={() => setMenuId("")}>
                          <button type="button" role="menuitem" onClick={() => openUser(u)}>
                            Edit
                          </button>
                          <button type="button" role="menuitem" onClick={() => void sendResetLink(u)} disabled={busy}>
                            Send reset link
                          </button>
                          <button type="button" role="menuitem" onClick={() => void impersonate(u)}>
                            Impersonate
                          </button>
                        </div>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!busy && !error && !filteredUsers.length ? (
              <div className="admin-empty">{users.length ? "No users match." : "No users in this database yet."}</div>
            ) : null}
          </div>
          <FooterPager page={page} pageCount={pageCount} onPage={setPage} />
        </section>
      </div>
    </div>
  );
}
