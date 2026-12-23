import { ACTION_CATALOG } from "./actionCatalog.generated";
import { canAccessPage, rbacCanonicalPath, rbacPathAliases, type PageAccessMode, type PageAccessRow } from "./pageAccess";

/**
 * Button rights live beside page rights, keyed "<pagePath>#<actionKey>".
 * See backend/src/shared/buttonPermissions.ts for how sessions receive them.
 */
export type ActionBase = "view" | "edit" | "delete";
export type ActionDef = {
  key: string;
  label: string;
  base: ActionBase;
  /** Granted only when ticked on a role; page-level rights do not include it. */
  explicit?: boolean;
};

export const ACTION_PATH_SEPARATOR = "#";
export const BUTTONS_CONFIGURED_KEY = "!";
export const INHERIT_KEY_PREFIX = "@";

/** Buttons the scanner cannot read from JSX (checkbox toggles, conditional menus). */
const EXTRA_ACTIONS: Record<string, ActionDef[]> = {
  "/Control/user-admin/users": [
    { key: "access", label: "Access", base: "edit" },
    { key: "activate demo", label: "Activate demo", base: "edit", explicit: true }
  ],
  // Device Health Status: sends a command to the tracker; never implied by page rights.
  "/Control/config/Vivi-d-Track-configuration": [
    { key: "read server ip", label: "Read server IP", base: "edit", explicit: true },
    { key: "send device command", label: "Send device command", base: "edit", explicit: true }
  ],
  "/Track/tracking/live": [
    // Follows Live Tracking view rights; roles with ticked buttons can still switch it off.
    { key: "fuel tacho", label: "Fuel Tacho", base: "view" },
    { key: "device health", label: "Device Health", base: "view", explicit: true }
  ]
};

/** Lower-case words only, so "🗑 Delete (3)" and "Delete" share a key. */
export const actionKeyFromLabel = (label: string) =>
  String(label ?? "")
    .toLowerCase()
    .replace(/[^a-z\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export const actionPermissionPath = (pagePath: string, key: string) => `${pagePath}${ACTION_PATH_SEPARATOR}${key}`;
export const isActionPermissionPath = (pagePath: string) => String(pagePath ?? "").includes(ACTION_PATH_SEPARATOR);

const catalogCache = new Map<string, ActionDef[]>();

/** Every grantable button on a page (detail routes resolve to their list page). */
export const actionsForPage = (pagePath: string): ActionDef[] => {
  const page = rbacCanonicalPath(pagePath);
  const cached = catalogCache.get(page);
  if (cached) return cached;
  const byKey = new Map<string, ActionDef>();
  for (const alias of rbacPathAliases(page)) {
    for (const def of [...(ACTION_CATALOG[alias] ?? []), ...(EXTRA_ACTIONS[alias] ?? [])]) {
      const existing = byKey.get(def.key);
      byKey.set(def.key, existing ? { ...existing, ...def } : def);
    }
  }
  const list = [...byKey.values()].sort((a, b) => a.label.localeCompare(b.label));
  catalogCache.set(page, list);
  return list;
};

export const findAction = (pagePath: string, key: string) => actionsForPage(pagePath).find((def) => def.key === key) ?? null;

export const pagesWithActions = () => Object.keys({ ...ACTION_CATALOG, ...EXTRA_ACTIONS });

/**
 * A button is allowed when it is ticked on one of the account's roles, or the
 * role has never had its buttons ticked and grants the page right the button
 * needs (view, edit or delete). Buttons outside the catalogue follow page view.
 */
export const canAccessAction = (input: {
  pagePath: string;
  actionKey: string;
  principalKind?: string;
  impersonating?: boolean;
  mode: PageAccessMode;
  loaded: boolean;
  rows: PageAccessRow[];
}) => {
  const page = rbacCanonicalPath(input.pagePath);
  const pageAccess = (action: ActionBase) => canAccessPage({ ...input, pagePath: page, action });
  const principalKind = String(input.principalKind ?? "").trim().toLowerCase();
  if (!input.impersonating && principalKind === "admin") return true;
  if (!input.loaded || input.mode === "not-loaded") return false;

  const def = findAction(page, input.actionKey);
  if (!def) return pageAccess("view");

  const granted = new Set<string>();
  let pageHasButtonRows = false;
  const aliases = rbacPathAliases(page);
  for (const row of input.rows) {
    const path = String(row?.pagePath ?? "").trim();
    if (!row?.view || !isActionPermissionPath(path)) continue;
    const [rowPage] = path.split(ACTION_PATH_SEPARATOR);
    if (!aliases.includes(rowPage)) continue;
    pageHasButtonRows = true;
    granted.add(path.slice(rowPage.length + 1));
  }

  if (granted.has(def.key)) return true;
  if (def.explicit) return false;
  if (granted.has(`${INHERIT_KEY_PREFIX}${def.base}`)) return true;
  // Session issued by a backend without button rights: page rights decide.
  if (!pageHasButtonRows) return pageAccess(def.base);
  return false;
};
