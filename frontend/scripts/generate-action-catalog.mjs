#!/usr/bin/env node
/**
 * Builds src/utils/actionCatalog.generated.ts: every action button on every
 * role-managed page, so the role editor can grant each one.
 *
 * Route paths come from src/modules/<module>/routes.tsx. Each page component and
 * the local components it imports (two levels) are scanned for <button> labels
 * and `{ label: "...", icon }` row-menu entries. Labels that are UI chrome
 * (close, cancel, tabs, pickers, zoom) are dropped; the rest are classified as
 * view, edit or delete actions.
 *
 * Run after adding buttons:  node scripts/generate-action-catalog.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, "../src");
const outFile = path.join(src, "utils/actionCatalog.generated.ts");

const resolveImport = (fromFile, spec) => {
  if (!spec.startsWith(".")) return null;
  const base = path.resolve(path.dirname(fromFile), spec);
  for (const cand of [base, `${base}.tsx`, `${base}.ts`, path.join(base, "index.tsx")]) {
    if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
  }
  return null;
};

// Detail routes are granted through their list page (see rbacCanonicalPath).
const canonicalRoute = (route) => {
  for (const base of ["/Control/user-admin/users", "/Control/user-admin/roles", "/Control/user-admin/security-groups"]) {
    if (route === base || route.startsWith(`${base}/`)) return base;
  }
  return route;
};

const routeToFiles = new Map();
const modulesDir = path.join(src, "modules");
for (const mod of fs.readdirSync(modulesDir)) {
  const file = path.join(modulesDir, mod, "routes.tsx");
  if (!fs.existsSync(file)) continue;
  const text = fs.readFileSync(file, "utf8");
  const lazyMap = {};
  for (const m of text.matchAll(/const (\w+) = lazy\(\(\) => import\("([^"]+)"\)/g)) {
    lazyMap[m[1]] = resolveImport(file, m[2]);
  }
  for (const m of text.matchAll(/"(\/(?:Track|Control|Analyze|Deliver)[^"]*)":\s*(\w+)/g)) {
    const entry = lazyMap[m[2]];
    if (!entry) continue;
    const route = canonicalRoute(m[1]);
    const files = routeToFiles.get(route) ?? new Set();
    files.add(entry);
    routeToFiles.set(route, files);
  }
}

// User admin pages are routed through a nested router, not routes.tsx entries.
const userAdminDir = path.join(src, "pages/manage/userAdmin");
const userAdminPages = {
  "/Control/user-admin/users": ["UsersListPage.tsx", "UserEditorPage.tsx"],
  "/Control/user-admin/roles": ["RolesListPage.tsx", "RoleEditorPage.tsx"],
  "/Control/user-admin/security-groups": ["SecurityGroupsListPage.tsx", "SecurityGroupEditorPage.tsx"]
};
for (const [route, names] of Object.entries(userAdminPages)) {
  routeToFiles.set(route, new Set(names.map((name) => path.join(userAdminDir, name))));
}

const SHARED_SKIP = /components[\\/](OrgRibbon|TopNav|DropdownMenu|AdaAssistant|demo|mobile|IntercomSessionPopup|PageShell|VTLoader)|pages[\\/]manage[\\/]UserAdmin\.tsx$/;

const collectFiles = (entry, depth = 2, seen = new Set()) => {
  if (!entry || seen.has(entry) || SHARED_SKIP.test(entry)) return seen;
  seen.add(entry);
  if (depth <= 0) return seen;
  const text = fs.readFileSync(entry, "utf8");
  for (const m of text.matchAll(/from\s+"(\.[^"]+)"/g)) {
    const resolved = resolveImport(entry, m[1]);
    if (resolved && resolved.endsWith(".tsx")) collectFiles(resolved, depth - 1, seen);
  }
  return seen;
};

// Drop balanced {...} so arrow functions and nested JSX cannot end a tag early.
const stripExpressions = (s) => {
  let out = "";
  let depth = 0;
  for (const ch of s) {
    if (ch === "{") {
      if (depth === 0) out += " ";
      depth += 1;
    } else if (ch === "}") {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0) out += ch;
  }
  return out;
};

const tidy = (s) =>
  s
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z]+;/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[^A-Za-z0-9+]+/, "")
    .trim();

const labelsIn = (text) => {
  const out = new Set();
  for (const start of text.matchAll(/<button\b/g)) {
    let i = start.index + 7;
    let depth = 0;
    for (; i < text.length; i += 1) {
      const ch = text[i];
      if (ch === "{") depth += 1;
      else if (ch === "}") depth -= 1;
      else if (ch === ">" && depth === 0) break;
    }
    const attrs = stripExpressions(text.slice(start.index + 7, i));
    if (attrs.trim().endsWith("/")) continue;
    const close = text.indexOf("</button>", i);
    if (close < 0) continue;
    const aria = attrs.match(/aria-label="([^"]+)"/)?.[1] ?? "";
    const title = attrs.match(/\btitle="([^"]+)"/)?.[1] ?? "";
    const body = tidy(stripExpressions(text.slice(i + 1, close)));
    const label = (/[A-Za-z]{2,}/.test(body) ? body : "") || tidy(aria) || tidy(title);
    if (label && label.length <= 48) out.add(label);
  }
  for (const m of text.matchAll(/\{\s*label:\s*"([^"]+)",\s*icon:/g)) out.add(tidy(m[1]));
  return out;
};

/** Same normalisation the runtime gate applies to a rendered button. */
const actionKey = (label) =>
  label
    .toLowerCase()
    .replace(/[^a-z\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const DELETE_RE = /^(delete|remove|unbind|decommission|deactivate|clear all for)\b/;
const VIEW_RE =
  /^(download|export|print|view|show on|play|live preview|playback|trip replay|load trail|diagnostics|ios list|device health|fuel tacho|tacho data|timeline report|copy link|request current position|refresh gps|snapshot|record|start streaming|stop streaming|remote access|chat|start conversation|run)\b/;
const EDIT_RE =
  /^(add|create|new|save|edit|update|duplicate|import|upload|assign|auto assign|bind|commission|activate|resend|send|submit|place order|register|request|restart|format|calibrate|compile|configure|setup|schedule|plan|confirm (delivery|data)|mark|re open|reopen|resolve|escalate|ack|complete|receive|report incident|impersonate|make available|make unavailable|make un available|suspend|share live|change password|change username|top up|agree and save|fill from|attach|reply|use as base|fresh route|from previous route|draw|finish drawing|immobilizer|insert token|undock|dock stream|customise|timeline settings|enable|disable|clear all$)\b/;

// Single words that are tabs, filters or toggles rather than actions.
// "Add permissions" only fills in the security group editor; saving the group is what needs the right.
const CHROME = new Set(["enable", "disable", "add permissions"]);

const classify = (key) => {
  if (!key || CHROME.has(key)) return null;
  if (DELETE_RE.test(key)) return "delete";
  if (VIEW_RE.test(key)) return "view";
  if (EDIT_RE.test(key)) return "edit";
  return null;
};

const navPaths = new Set();
const navText = fs.readFileSync(path.join(src, "navData.ts"), "utf8");
for (const m of navText.matchAll(/path:\s*"([^"]+)"/g)) navPaths.add(m[1]);

const catalog = {};
for (const [route, entries] of [...routeToFiles.entries()].sort(([a], [b]) => a.localeCompare(b))) {
  if (!navPaths.has(route)) continue;
  const files = new Set();
  for (const entry of entries) collectFiles(entry, 2, files);
  const byKey = new Map();
  for (const file of files) {
    for (const label of labelsIn(fs.readFileSync(file, "utf8"))) {
      const key = actionKey(label);
      const base = classify(key);
      if (!base || byKey.has(key)) continue;
      byKey.set(key, { key, label, base });
    }
  }
  const actions = [...byKey.values()].sort((a, b) => a.label.localeCompare(b.label));
  if (actions.length) catalog[route] = actions;
}

const total = Object.values(catalog).reduce((sum, rows) => sum + rows.length, 0);
const body = `// Generated by scripts/generate-action-catalog.mjs. Do not edit by hand.
// ${Object.keys(catalog).length} pages, ${total} action buttons.
import type { ActionDef } from "./actionAccess";

export const ACTION_CATALOG: Record<string, ActionDef[]> = ${JSON.stringify(catalog, null, 2)};
`;
fs.writeFileSync(outFile, body);
console.log(`Wrote ${path.relative(process.cwd(), outFile)}: ${Object.keys(catalog).length} pages, ${total} actions`);
