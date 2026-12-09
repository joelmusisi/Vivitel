import { AnalyzeNav, ControlNav, DeliverNav, TrackNav, type NavItem } from "../../../navData";
import {
  ACTION_PATH_SEPARATOR,
  BUTTONS_CONFIGURED_KEY,
  INHERIT_KEY_PREFIX,
  actionPermissionPath,
  actionsForPage,
  type ActionDef
} from "../../../utils/actionAccess";
import { rbacCanonicalPath } from "../../../utils/pageAccess";
import { STANDARD_ROLES } from "../../../utils/standardRoles";
import type { RolePermRow } from "./types";

export type PageFlags = { view: boolean; edit: boolean; delete: boolean };
export type ButtonDraft = Record<string, boolean>;
export type RoleGrants = { pages: Record<string, PageFlags>; buttons: Record<string, ButtonDraft> };

/** Columns shown in the role editor and list. Create and Update both come from the page's edit right. */
export type PermissionColumn = "access" | "create" | "update" | "delete";
export const PERMISSION_COLUMNS: PermissionColumn[] = ["access", "create", "update", "delete"];
export const COLUMN_LABEL: Record<PermissionColumn, string> = {
  access: "Access",
  create: "Create",
  update: "Update",
  delete: "Delete"
};

export const NO_FLAGS: PageFlags = { view: false, edit: false, delete: false };

/** Create tick for a page with no create buttons, stored as its own "<page>#@create" row. */
export const PAGE_CREATE_KEY = `${INHERIT_KEY_PREFIX}create`;

const CREATE_RE = /^(add|create|new|import|duplicate|upload|register|place order|fresh route|from previous route|use as base)\b/;

export const columnForAction = (action: ActionDef): PermissionColumn => {
  if (action.base === "view") return "access";
  if (action.base === "delete") return "delete";
  return CREATE_RE.test(action.key) ? "create" : "update";
};

export type PermissionRowDef =
  | { kind: "page"; id: string; path: string; label: string; createActions: ActionDef[] }
  | { kind: "button"; id: string; path: string; label: string; action: ActionDef; column: PermissionColumn };

export type PermissionCategory = { id: string; area: string; title: string; pages: string[]; rows: PermissionRowDef[] };

const AREAS: Array<[string, NavItem[]]> = [
  ["Track", TrackNav],
  ["Control", ControlNav],
  ["Analyze", AnalyzeNav],
  ["Deliver", DeliverNav]
];

/** Menu groups become categories; each page is a row followed by one row per button on it. */
export const buildPermissionCategories = (): PermissionCategory[] => {
  const seen = new Set<string>();
  const out: PermissionCategory[] = [];
  for (const [area, groups] of AREAS) {
    for (const group of groups) {
      const rows: PermissionRowDef[] = [];
      const pages: string[] = [];
      for (const item of group.items) {
        // A page that shares another page's right gets no row of its own.
        if (seen.has(item.path) || rbacCanonicalPath(item.path) !== item.path) continue;
        seen.add(item.path);
        pages.push(item.path);
        const actions = actionsForPage(item.path);
        rows.push({
          kind: "page",
          id: item.path,
          path: item.path,
          label: item.label,
          createActions: actions.filter((a) => columnForAction(a) === "create")
        });
        for (const action of actions) {
          rows.push({
            kind: "button",
            id: actionPermissionPath(item.path, action.key),
            path: item.path,
            label: `${item.label} - ${action.label}`,
            action,
            column: columnForAction(action)
          });
        }
      }
      if (rows.length) out.push({ id: `${area}:${group.title}`, area, title: group.title, pages, rows });
    }
  }
  return out;
};

export const allRolePagePaths = (categories: PermissionCategory[]) => categories.flatMap((c) => c.pages);

/** Buttons a page right covers, for roles whose buttons were never ticked one by one. */
export const buttonsFromFlags = (actions: ActionDef[], flags: PageFlags): ButtonDraft =>
  Object.fromEntries(actions.map((a) => [a.key, !a.explicit && Boolean(flags[a.base])]));

/** What a stored role grants, page by page and button by button. */
export const resolveRoleGrants = (rows: RolePermRow[], pagePaths: string[]): RoleGrants => {
  const pages: Record<string, PageFlags> = {};
  const ticked: Record<string, Set<string>> = {};
  for (const path of pagePaths) pages[path] = { ...NO_FLAGS };
  for (const row of rows) {
    const path = String(row.pagePath ?? "");
    const sep = path.indexOf(ACTION_PATH_SEPARATOR);
    if (sep >= 0) {
      if (Number(row.canView) !== 1) continue;
      (ticked[path.slice(0, sep)] ??= new Set()).add(path.slice(sep + 1));
      continue;
    }
    pages[path] = { view: Number(row.canView) === 1, edit: Number(row.canEdit) === 1, delete: Number(row.canDelete) === 1 };
  }
  const buttons: Record<string, ButtonDraft> = {};
  for (const path of pagePaths) {
    const actions = actionsForPage(path);
    const pageTicks = ticked[path];
    buttons[path] = pageTicks?.has(BUTTONS_CONFIGURED_KEY)
      ? Object.fromEntries(actions.map((a) => [a.key, pageTicks.has(a.key)]))
      : buttonsFromFlags(actions, pages[path] ?? NO_FLAGS);
    buttons[path][PAGE_CREATE_KEY] = Boolean(pageTicks?.has(PAGE_CREATE_KEY));
  }
  return { pages, buttons };
};

/** Several roles together: whatever any of them opens is open. */
export const mergeRoleGrants = (list: RoleGrants[]): RoleGrants => {
  const merged: RoleGrants = { pages: {}, buttons: {} };
  for (const grants of list) {
    for (const [path, flags] of Object.entries(grants.pages)) {
      const current = merged.pages[path] ?? NO_FLAGS;
      merged.pages[path] = {
        view: current.view || flags.view,
        edit: current.edit || flags.edit,
        delete: current.delete || flags.delete
      };
    }
    for (const [path, buttons] of Object.entries(grants.buttons)) {
      const current = (merged.buttons[path] ??= {});
      for (const [key, on] of Object.entries(buttons)) current[key] = Boolean(current[key]) || on;
    }
  }
  return merged;
};

/** Whether a row grants a column; null when the row has no checkbox in that column. */
export const rowColumnState = (row: PermissionRowDef, grants: RoleGrants, column: PermissionColumn): boolean | null => {
  const flags = grants.pages[row.path] ?? NO_FLAGS;
  if (row.kind === "button") return row.column === column ? Boolean(grants.buttons[row.path]?.[row.action.key]) : null;
  if (column === "access") return flags.view;
  if (column === "update") return flags.edit;
  if (column === "delete") return flags.delete;
  if (!row.createActions.length) return Boolean(grants.buttons[row.path]?.[PAGE_CREATE_KEY]);
  return row.createActions.every((a) => grants.buttons[row.path]?.[a.key]);
};

export type ColumnSummary = "all" | "some" | "none";

/** List-page summary: modules and features granted, and how fully each column is granted within them. */
export const summariseRole = (grants: RoleGrants, categories: PermissionCategory[]) => {
  let modules = 0;
  let features = 0;
  const counts: Record<PermissionColumn, { on: number; total: number }> = {
    access: { on: 0, total: 0 },
    create: { on: 0, total: 0 },
    update: { on: 0, total: 0 },
    delete: { on: 0, total: 0 }
  };
  for (const category of categories) {
    const open = category.pages.some((path) => grants.pages[path]?.view);
    if (!open) continue;
    modules += 1;
    for (const row of category.rows) {
      let any = false;
      for (const column of PERMISSION_COLUMNS) {
        const state = rowColumnState(row, grants, column);
        if (state === null) continue;
        counts[column].total += 1;
        if (state) {
          counts[column].on += 1;
          any = true;
        }
      }
      if (any) features += 1;
    }
  }
  const summary = Object.fromEntries(
    PERMISSION_COLUMNS.map((column) => {
      const { on, total } = counts[column];
      const state: ColumnSummary = on === 0 ? "none" : on >= total ? "all" : "some";
      return [column, state];
    })
  ) as Record<PermissionColumn, ColumnSummary>;
  return { modules, features, summary };
};

/** Rows to send to the server: page rights, plus each page's ticked buttons and its "ticked one by one" marker. */
export const grantsToPermissionRows = (grants: RoleGrants) => {
  const out: Array<{ pagePath: string; view: boolean; edit: boolean; delete: boolean }> = [];
  for (const [pagePath, row] of Object.entries(grants.pages)) {
    if (!row.view && !row.edit && !row.delete) continue;
    out.push({ pagePath, view: row.view, edit: row.edit, delete: row.delete });
    if (grants.buttons[pagePath]?.[PAGE_CREATE_KEY]) {
      out.push({ pagePath: actionPermissionPath(pagePath, PAGE_CREATE_KEY), view: true, edit: false, delete: false });
    }
    const actions = actionsForPage(pagePath);
    if (!actions.length) continue;
    out.push({ pagePath: actionPermissionPath(pagePath, BUTTONS_CONFIGURED_KEY), view: true, edit: false, delete: false });
    for (const action of actions) {
      if (grants.buttons[pagePath]?.[action.key]) {
        out.push({ pagePath: actionPermissionPath(pagePath, action.key), view: true, edit: false, delete: false });
      }
    }
  }
  return out;
};

/** Profiles are the standard roles; a role's profile follows its role level. */
export const ROLE_PROFILES = [...STANDARD_ROLES].sort((a, b) => a.roleLevel - b.roleLevel);

export const profileForRole = (role: { roleLevel?: number; standardRoleKey?: string }) => {
  const key = String(role.standardRoleKey ?? "").trim().toLowerCase();
  const byKey = ROLE_PROFILES.find((p) => p.key === key);
  if (byKey) return byKey;
  const level = Number(role.roleLevel ?? 100);
  return ROLE_PROFILES.find((p) => p.roleLevel === level) ?? [...ROLE_PROFILES].reverse().find((p) => p.roleLevel <= level) ?? ROLE_PROFILES[ROLE_PROFILES.length - 1];
};
