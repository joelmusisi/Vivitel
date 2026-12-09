import { useMemo } from "react";
import {
  COLUMN_LABEL,
  PERMISSION_COLUMNS,
  allRolePagePaths,
  buildPermissionCategories,
  mergeRoleGrants,
  resolveRoleGrants,
  rowColumnState,
  summariseRole,
  type ColumnSummary
} from "./rolePermissionModel";
import type { RolePermRow } from "./types";

export const StatusBadge = ({ state, label }: { state: ColumnSummary; label: string }) => (
  <span className={`rbac-status rbac-status--${state}`}>
    <span className="rbac-status-dot" aria-hidden="true">
      {state === "all" ? "✓" : state === "none" ? "×" : "!"}
    </span>
    {label}
  </span>
);

/** Every page and button, and whether any of the given roles opens it. */
export default function ResolvedPermissions({ title, roleIds, permissions }: { title: string; roleIds: string[]; permissions: RolePermRow[] }) {
  const categories = useMemo(() => buildPermissionCategories(), []);
  const grants = useMemo(() => {
    const paths = allRolePagePaths(categories);
    return mergeRoleGrants(roleIds.map((id) => resolveRoleGrants(permissions.filter((row) => row.roleId === id), paths)));
  }, [categories, permissions, roleIds]);
  const { summary } = useMemo(() => summariseRole(grants, categories), [grants, categories]);

  return (
    <section className="rbac-resolved" aria-label={title}>
      <div className="rbac-resolved-head">
        <strong>{title}</strong>
        <span>
          {PERMISSION_COLUMNS.map((column) => (
            <StatusBadge key={column} state={summary[column]} label={COLUMN_LABEL[column]} />
          ))}
        </span>
      </div>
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
                      const mark = state === null ? "na" : state ? "yes" : "no";
                      return (
                        <td key={column} className={`rbac-perm-cell rbac-perm-mark--${mark}`}>
                          <span role="img" aria-label={state === null ? "Does not apply" : state ? "Allowed" : "Not allowed"}>
                            {state === null ? "–" : state ? "✓" : "✕"}
                          </span>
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
    </section>
  );
}
