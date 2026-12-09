import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import SortableColumnHeader from "../../../components/SortableColumnHeader";
import FooterPager from "../../../components/FooterPager";
import { useColumnSort } from "../../../hooks/useColumnSort";
import { canForPath, getTenantId } from "../../../utils/api";
import { permissionsOfGroup, placeName } from "./groupPermissions";
import { SECURITY_GROUPS_PATH } from "./paths";
import { rbacApiJson } from "./rbacApi";
import { useHierarchy } from "./useHierarchy";
import type { GroupScopeRow, RbacGroup } from "./types";
import "../../../index.css";

const PAGE_SIZE = 50;
const FILTERS = [
  { key: "all", name: "All" },
  { key: "with", name: "With Users" },
  { key: "without", name: "Without Users" }
] as const;
type Filter = (typeof FILTERS)[number]["key"];
type Row = { group: RbacGroup; users: number; places: string[] };
type Loaded = { groups: RbacGroup[]; groupRoles: Array<{ groupId: string }>; groupUsers: Array<{ groupId: string }>; groupScopes: GroupScopeRow[] };
const NOTHING: Loaded = { groups: [], groupRoles: [], groupUsers: [], groupScopes: [] };

const matchesFilter = (row: Row, filter: Filter) => filter === "all" || (filter === "with") === row.users > 0;

export default function SecurityGroupsListPage() {
  const navigate = useNavigate();
  const tenantId = String(getTenantId() ?? "").trim();
  const canEdit = canForPath(SECURITY_GROUPS_PATH, "edit");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [page, setPage] = useState(1);
  const [menuId, setMenuId] = useState("");
  const [loaded, setLoaded] = useState<Loaded>(NOTHING);
  const { nodes } = useHierarchy(tenantId);

  const reload = useCallback(async () => {
    setError(null);
    if (!tenantId) {
      setLoaded(NOTHING);
      return;
    }
    setBusy(true);
    try {
      const body = await rbacApiJson("/rbac/security-groups", { method: "GET" }, { tenantRequired: true, tenantId });
      setLoaded({
        groups: body?.groups ?? [],
        groupRoles: body?.groupRoles ?? [],
        groupUsers: body?.groupUsers ?? [],
        groupScopes: body?.groupScopes ?? []
      });
    } catch (e: any) {
      setLoaded(NOTHING);
      setError(String(e?.message ?? e));
    } finally {
      setBusy(false);
    }
  }, [tenantId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const rows = useMemo<Row[]>(
    () =>
      loaded.groups.map((group) => {
        const places = permissionsOfGroup(loaded.groupScopes, group.id).map((row) => placeName(row, nodes));
        if (loaded.groupRoles.some((row) => row.groupId === group.id)) places.push("Members' own sites");
        return { group, places, users: loaded.groupUsers.filter((row) => row.groupId === group.id).length };
      }),
    [loaded, nodes]
  );
  const visible = useMemo(() => {
    const query = search.trim().toLowerCase();
    return rows.filter(
      (row) =>
        matchesFilter(row, filter) &&
        (!query || `${row.group.name} ${row.group.description ?? ""} ${row.places.join(" ")}`.toLowerCase().includes(query))
    );
  }, [rows, filter, search]);
  const getValue = useCallback((row: Row, key: string) => {
    if (key === "places") return row.places.join(", ");
    if (key === "users") return row.users;
    if (key === "status") return row.group.status;
    return row.group.name;
  }, []);
  const sort = useColumnSort({ rows: visible, getValue });
  useEffect(() => setPage(1), [filter, search, tenantId]);
  const pageCount = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const pageRows = sort.sortedRows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const open = (id: string) => navigate(`${SECURITY_GROUPS_PATH}/edit/${encodeURIComponent(id)}`);

  return (
    <div className="page admin-page rbac-page">
      <div className="rbac-split">
        <aside className="rbac-side" aria-label="Security group filter">
          {FILTERS.map((item) => (
            <button
              key={item.key}
              type="button"
              className={`rbac-side-item${filter === item.key ? " is-active" : ""}`}
              aria-pressed={filter === item.key}
              onClick={() => setFilter(item.key)}
            >
              <span>{item.name}</span>
              <span className="rbac-count">{rows.filter((row) => matchesFilter(row, item.key)).length}</span>
            </button>
          ))}
        </aside>

        <section className="rbac-card">
          <div className="rbac-card-head">
            <div className="rbac-card-title">
              Security groups <span className="rbac-count rbac-count--solid">{visible.length}</span>
            </div>
            <div className="rbac-card-tools">
              <input
                className="rbac-search"
                type="search"
                placeholder="Filter"
                aria-label="Filter security groups"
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
                  aria-label="Create security group"
                  title="Create security group"
                  onClick={() => navigate(`${SECURITY_GROUPS_PATH}/create`)}
                  disabled={busy || !tenantId}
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
                  <SortableColumnHeader as="th" label="Security group" {...sort.getHeaderProps("group")} />
                  <SortableColumnHeader as="th" label="Organisation group" {...sort.getHeaderProps("places")} />
                  <SortableColumnHeader as="th" label="User count" {...sort.getHeaderProps("users")} />
                  <SortableColumnHeader as="th" label="Status" {...sort.getHeaderProps("status")} />
                  <th className="rbac-col-menu" aria-label="Row actions" />
                </tr>
              </thead>
              <tbody>
                {pageRows.map(({ group, places, users }) => (
                  <tr key={group.id}>
                    <td className="rbac-wrap">
                      <a
                        className="rbac-link"
                        translate="no"
                        href={`${SECURITY_GROUPS_PATH}/edit/${encodeURIComponent(group.id)}`}
                        onClick={(e) => {
                          e.preventDefault();
                          open(group.id);
                        }}
                      >
                        {group.name}
                      </a>
                      {group.description ? <div className="rbac-field-note">{group.description}</div> : null}
                    </td>
                    <td className="rbac-wrap" title={places.join("\n")}>
                      {places.length ? `${places.slice(0, 2).join(", ")}${places.length > 2 ? ` +${places.length - 2}` : ""}` : "No access"}
                    </td>
                    <td>{users}</td>
                    <td>
                      <span className={`admin-pill ${String(group.status || "").toLowerCase()}`}>{group.status}</span>
                    </td>
                    <td className="rbac-col-menu">
                      <button
                        type="button"
                        className="rbac-menu-btn"
                        aria-label={`Actions for ${group.name}`}
                        aria-expanded={menuId === group.id}
                        onClick={() => setMenuId((id) => (id === group.id ? "" : group.id))}
                      >
                        ⋯
                      </button>
                      {menuId === group.id ? (
                        <div className="rbac-menu" role="menu">
                          <button type="button" role="menuitem" onClick={() => open(group.id)}>
                            Edit
                          </button>
                        </div>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!busy && !error && !visible.length ? (
              <div className="admin-empty">
                {!tenantId
                  ? "Select a database to load security groups."
                  : rows.length
                    ? "No security groups match."
                    : "No security groups yet."}
              </div>
            ) : null}
          </div>
          <FooterPager page={page} pageCount={pageCount} onPage={setPage} />
        </section>
      </div>
    </div>
  );
}
