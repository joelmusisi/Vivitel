import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { canForPath, getTenantId } from "../../../utils/api";
import { isStandardRoleName, roleDisplayName } from "../../../utils/standardRoles";
import { sanitizeFeedbackLabel } from "../../../utils/uiMessage";
import { ROLES_PATH } from "./paths";
import { rbacApiJson } from "./rbacApi";
import {
  COLUMN_LABEL,
  PERMISSION_COLUMNS,
  ROLE_PROFILES,
  allRolePagePaths,
  buildPermissionCategories,
  profileForRole,
  resolveRoleGrants,
  summariseRole,
  type ColumnSummary
} from "./rolePermissionModel";
import type { RbacRole, RolePermRow } from "./types";
import "../../../index.css";
import FooterPager from "../../../components/FooterPager";

const PAGE_SIZE = 50;

const StatusBadge = ({ state, label }: { state: ColumnSummary; label: string }) => (
  <span className={`rbac-status rbac-status--${state}`}>
    <span className="rbac-status-dot" aria-hidden="true">
      {state === "all" ? "✓" : state === "none" ? "×" : "!"}
    </span>
    {label}
  </span>
);

const csvCell = (value: string | number) => `"${String(value).replace(/"/g, '""')}"`;

export default function RolesListPage() {
  const navigate = useNavigate();
  const tenantId = getTenantId();
  const canEdit = canForPath(ROLES_PATH, "edit");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [profile, setProfile] = useState("all");
  const [roles, setRoles] = useState<RbacRole[]>([]);
  const [perms, setPerms] = useState<RolePermRow[]>([]);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [sortDesc, setSortDesc] = useState(false);
  const [page, setPage] = useState(1);
  const [menuRoleId, setMenuRoleId] = useState<string | null>(null);

  const categories = useMemo(() => buildPermissionCategories(), []);
  const pagePaths = useMemo(() => allRolePagePaths(categories), [categories]);

  const reload = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const activeTenant = String(getTenantId() ?? "").trim();
      const body = await rbacApiJson("/rbac/roles", { method: "GET" }, { tenantRequired: true, tenantId: activeTenant || undefined });
      setRoles(Array.isArray(body?.roles) ? (body.roles as RbacRole[]) : []);
      setPerms(Array.isArray(body?.permissions) ? (body.permissions as RolePermRow[]) : []);
    } catch (e: any) {
      setError(sanitizeFeedbackLabel(String(e?.message ?? e), "Unable to load roles. Please retry."));
      setRoles([]);
      setPerms([]);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [tenantId, reload]);

  const rows = useMemo(
    () =>
      roles.map((role) => {
        const grants = resolveRoleGrants(perms.filter((p) => p.roleId === role.id), pagePaths);
        return {
          role,
          name: roleDisplayName(role) || "Role",
          profileKey: profileForRole(role).key,
          shared: Boolean(role.isSystem) || isStandardRoleName(role.name),
          ...summariseRole(grants, categories)
        };
      }),
    [roles, perms, pagePaths, categories]
  );

  const profileCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const row of rows) counts[row.profileKey] = (counts[row.profileKey] ?? 0) + 1;
    return counts;
  }, [rows]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = rows.filter(
      (row) =>
        (profile === "all" || row.profileKey === profile) &&
        (!q || `${row.name} ${row.role.description ?? ""}`.toLowerCase().includes(q))
    );
    list.sort((a, b) => a.name.localeCompare(b.name) * (sortDesc ? -1 : 1));
    return list;
  }, [rows, profile, search, sortDesc]);

  useEffect(() => setPage(1), [profile, search]);

  const pageCount = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const pageRows = visible.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const allOnPageSelected = pageRows.length > 0 && pageRows.every((row) => selected.has(row.role.id));
  const activeProfileLabel = profile === "all" ? "All" : ROLE_PROFILES.find((p) => p.key === profile)?.name ?? "All";

  const openRole = (id: string) => navigate(`${ROLES_PATH}/edit/${encodeURIComponent(id)}`);

  const exportCsv = () => {
    const chosen = visible.filter((row) => selected.size === 0 || selected.has(row.role.id));
    const lines = [
      ["Name", "Profile", "Shared", "Modules", "Features", ...PERMISSION_COLUMNS.map((c) => COLUMN_LABEL[c])].map(csvCell).join(","),
      ...chosen.map((row) =>
        [
          row.name,
          ROLE_PROFILES.find((p) => p.key === row.profileKey)?.name ?? "",
          row.shared ? "Shared" : "",
          row.modules,
          row.features,
          ...PERMISSION_COLUMNS.map((c) => row.summary[c])
        ]
          .map(csvCell)
          .join(",")
      )
    ];
    const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "roles.csv";
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="page admin-page rbac-page">
      <div className="rbac-split">
        <aside className="rbac-side" aria-label="Role profiles">
          {[{ key: "all", name: "All" }, ...ROLE_PROFILES].map((p) => (
            <button
              key={p.key}
              type="button"
              className={`rbac-side-item${profile === p.key ? " is-active" : ""}`}
              aria-pressed={profile === p.key}
              onClick={() => setProfile(p.key)}
            >
              <span>{p.name}</span>
              <span className="rbac-count">{p.key === "all" ? rows.length : profileCounts[p.key] ?? 0}</span>
            </button>
          ))}
        </aside>

        <section className="rbac-card">
          <div className="rbac-card-head">
            <div className="rbac-card-title">
              {activeProfileLabel} <span className="rbac-count rbac-count--solid">{visible.length}</span>
            </div>
            <div className="rbac-card-tools">
              <input
                className="rbac-search"
                type="search"
                placeholder="Search roles"
                aria-label="Search roles"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <button type="button" className="rbac-icon-btn" aria-label="Export roles" title="Export roles" onClick={exportCsv}>
                ⇩
              </button>
              {canEdit && (
                <button
                  type="button"
                  className="rbac-icon-btn rbac-icon-btn--primary"
                  aria-label="Create role"
                  title="Create role"
                  onClick={() => navigate(`${ROLES_PATH}/create`)}
                  disabled={busy || !tenantId}
                >
                  +
                </button>
              )}
            </div>
          </div>

          {error && <div className="admin-empty">{error}</div>}

          <div className="rbac-table-wrap">
            <table className="rbac-table">
              <thead>
                <tr>
                  <th className="rbac-col-check">
                    <input
                      type="checkbox"
                      aria-label="Select all roles on this page"
                      checked={allOnPageSelected}
                      onChange={(e) =>
                        setSelected((current) => {
                          const next = new Set(current);
                          for (const row of pageRows) {
                            if (e.target.checked) next.add(row.role.id);
                            else next.delete(row.role.id);
                          }
                          return next;
                        })
                      }
                    />
                  </th>
                  <th>
                    <button type="button" className="rbac-sort" onClick={() => setSortDesc((d) => !d)} aria-label="Sort by name">
                      Name {sortDesc ? "▴" : "▾"}
                    </button>
                  </th>
                  <th>Shared</th>
                  <th>Modules</th>
                  <th>Features</th>
                  <th colSpan={4}>Permissions</th>
                  <th className="rbac-col-menu" aria-label="Row actions" />
                </tr>
              </thead>
              <tbody>
                {pageRows.map((row) => (
                  <tr key={row.role.id}>
                    <td className="rbac-col-check">
                      <input
                        type="checkbox"
                        aria-label={`Select ${row.name}`}
                        checked={selected.has(row.role.id)}
                        onChange={(e) =>
                          setSelected((current) => {
                            const next = new Set(current);
                            if (e.target.checked) next.add(row.role.id);
                            else next.delete(row.role.id);
                            return next;
                          })
                        }
                      />
                    </td>
                    <td>
                      <a
                        className="rbac-link"
                        href={`${ROLES_PATH}/edit/${encodeURIComponent(row.role.id)}`}
                        onClick={(e) => {
                          e.preventDefault();
                          openRole(row.role.id);
                        }}
                      >
                        {row.name}
                      </a>
                    </td>
                    <td>{row.shared ? "Shared" : ""}</td>
                    <td>{row.modules}</td>
                    <td>{row.features}</td>
                    {PERMISSION_COLUMNS.map((column) => (
                      <td key={column}>
                        <StatusBadge state={row.summary[column]} label={COLUMN_LABEL[column]} />
                      </td>
                    ))}
                    <td className="rbac-col-menu">
                      <button
                        type="button"
                        className="rbac-menu-btn"
                        aria-label={`Actions for ${row.name}`}
                        aria-expanded={menuRoleId === row.role.id}
                        onClick={() => setMenuRoleId((id) => (id === row.role.id ? null : row.role.id))}
                      >
                        ⋯
                      </button>
                      {menuRoleId === row.role.id && (
                        <div className="rbac-menu" role="menu">
                          <button type="button" role="menuitem" onClick={() => openRole(row.role.id)}>
                            Edit
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!busy && !error && visible.length === 0 && (
              <div className="admin-empty">
                {tenantId ? "No roles found. Create a role to get started." : "Select a database to load roles."}
              </div>
            )}
          </div>

          {/* Page numbers sit at the bottom right of the page. */}
          <FooterPager
            page={page}
            pageCount={pageCount}
            onPage={setPage}
            meta={
              visible.length
                ? `${((page - 1) * PAGE_SIZE + 1).toLocaleString()}–${Math.min(page * PAGE_SIZE, visible.length).toLocaleString()} of ${visible.length.toLocaleString()}`
                : undefined
            }
          />
        </section>
      </div>
    </div>
  );
}
