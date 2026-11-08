/**
 * VIVI hierarchy → CMSV6 company tree (off the ZA server only).
 *
 *   account top company
 *     └─ VIVI                (root, created once per account)
 *         └─ dealer
 *             └─ organisation
 *                 └─ database
 *                     └─ site   ← the site's standalone cameras sit here
 *
 * Rules:
 * - Ids are stored, never names. A name match is only ever offered as a suggestion that
 *   the user confirms; it is never adopted silently.
 * - Nothing is created automatically. The Platform card asks first.
 * - Supplier "batch" companies (e.g. the children of "0Myriver") are never reused unless
 *   the user picks one explicitly with "Link existing company".
 * - Renames go by id, and only for companies VIVI created or the user linked.
 */

import { buildScopedKvKey } from "../scopeIsolation";
import type { Cmsv6CallResult } from "./client";
import {
  cmsv6CompanyIdOf,
  normalizeCmsv6CompanyLink,
  type Cmsv6CompanyLevel,
  type Cmsv6CompanyLink,
  type Cmsv6CompanyOrigin
} from "./companyTypes";
import { md5Hex } from "./deviceControl";
import { cmsv6ScopeHasDevice, type Cmsv6DeviceScope } from "./deviceScope";
import { CMSV6_KV_BASE, cmsv6ConfigKey, parseCmsv6Config, type Cmsv6PlatformConfig } from "./storage";
import type { Cmsv6VehicleDevice } from "./vehicles";

export const CMSV6_VIVI_ROOT_NAME = "VIVI";
const ROOT_VIVI_ID = "vivi-root";

/** Device type for MR700-class video cameras in addVehicle (7 video, 5 GPS). */
const VIDEO_DEVICE_TYPE = 7;

export type Cmsv6Company = { id: number; name: string; parentId: number };

export type Cmsv6PathNode = { level: Exclude<Cmsv6CompanyLevel, "root">; id: string; name: string };

export type Cmsv6Caller = (action: string, params: Record<string, unknown>) => Promise<Cmsv6CallResult>;

export type Cmsv6KvLike = {
  get: (key: string) => Promise<string | null | undefined>;
  set: (key: string, value: string) => Promise<void>;
};

const textOf = (value: unknown) => String(value ?? "").trim();

export const sameCmsv6CompanyName = (left: unknown, right: unknown) => {
  const norm = (value: unknown) => textOf(value).normalize("NFKC").replace(/\s+/g, " ").toLowerCase();
  const a = norm(left);
  return Boolean(a) && a === norm(right);
};

/** CMSV6 company names are limited in length on the platform; keep VIVI names inside it. */
const companyNameFor = (name: string) => textOf(name).replace(/\s+/g, " ").slice(0, 64);

export const cmsv6PlatformKey = (baseUrl: unknown) => textOf(baseUrl).replace(/\/+$/, "").toLowerCase();

// ---------------------------------------------------------------------------
// Platform company list
// ---------------------------------------------------------------------------

/** Companies from queryUserVehicle (`companys: [{ id, nm, pid }]`) or findCompany rows. */
export function parseCmsv6Companies(data: unknown): Cmsv6Company[] {
  const root = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  const rows = Array.isArray(root.companys)
    ? root.companys
    : Array.isArray(root.companies)
      ? root.companies
      : Array.isArray(data)
        ? data
        : [];
  const seen = new Set<number>();
  const out: Cmsv6Company[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const item = row as Record<string, unknown>;
    const id = cmsv6CompanyIdOf(item.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: textOf(item.nm ?? item.name), parentId: cmsv6CompanyIdOf(item.pid ?? item.parentId) });
  }
  return out;
}

/** Companies with no visible parent: the account's own top (a sub-account may see several). */
export function cmsv6TopCompanies(companies: Cmsv6Company[]) {
  const ids = new Set(companies.map((row) => row.id));
  return companies.filter((row) => !row.parentId || !ids.has(row.parentId));
}

/** Ids from the top visible company down to `companyId` (inclusive). */
export function cmsv6CompanyChain(companies: Cmsv6Company[], companyId: number) {
  const byId = new Map(companies.map((row) => [row.id, row]));
  const chain: number[] = [];
  let current = byId.get(companyId);
  if (!current) return [companyId];
  const seen = new Set<number>();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    chain.unshift(current.id);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return chain;
}

const childrenNamed = (companies: Cmsv6Company[], parentId: number, name: string) =>
  companies.filter((row) => row.parentId === parentId && sameCmsv6CompanyName(row.name, name));

// ---------------------------------------------------------------------------
// VIVI hierarchy path
// ---------------------------------------------------------------------------

type MiniSite = { id?: unknown; name?: unknown };
type MiniDatabase = { id?: unknown; name?: unknown; sites?: MiniSite[] };
type MiniOrg = { id?: unknown; name?: unknown; databases?: MiniDatabase[] };
type MiniDealer = { id?: unknown; name?: unknown; organisations?: MiniOrg[] };
export type Cmsv6MiniHierarchy = { dealers?: MiniDealer[] };

const siteToken = (value: unknown) => textOf(value).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

/**
 * dealer → organisation → database → site for a database tenant ("dealerId:orgId:dbId",
 * optionally region-prefixed) and a site name. Read from the server's hierarchy, never
 * from names the browser sends.
 */
export function resolveCmsv6HierarchyPath(
  hierarchy: Cmsv6MiniHierarchy | null | undefined,
  tenantId: string,
  siteName: string
): Cmsv6PathNode[] | null {
  const parts = textOf(tenantId).split(":").filter(Boolean);
  if (parts.length < 3 || !textOf(siteName)) return null;
  const [dealerId, orgId, dbId] = parts.slice(-3);
  const dealer = (hierarchy?.dealers ?? []).find((row) => textOf(row?.id) === dealerId);
  const org = (dealer?.organisations ?? []).find((row) => textOf(row?.id) === orgId);
  const db = (org?.databases ?? []).find((row) => textOf(row?.id) === dbId);
  const wanted = siteToken(siteName);
  const site = (db?.sites ?? []).find((row) => siteToken(row?.name) === wanted);
  if (!dealer || !org || !db || !site) return null;
  return [
    { level: "dealer", id: textOf(dealer.id), name: textOf(dealer.name) },
    { level: "organisation", id: textOf(org.id), name: textOf(org.name) },
    { level: "database", id: textOf(db.id), name: textOf(db.name) },
    { level: "site", id: textOf(site.id), name: textOf(site.name) }
  ];
}

// ---------------------------------------------------------------------------
// Registry: companies VIVI created or the user confirmed for the levels above a site.
// One per database tenant (the sites of a database share their parent chain).
// ---------------------------------------------------------------------------

export type Cmsv6RegistryNode = {
  /** CMSV6 system (base URL); ids from one platform mean nothing on another. */
  platform: string;
  level: Exclude<Cmsv6CompanyLevel, "site">;
  viviId: string;
  name: string;
  companyId: number;
  parentId: number;
  origin: Cmsv6CompanyOrigin;
  account?: string;
  /** Site whose platform login created / confirmed it; used again for renames. */
  viaSiteId?: string;
  updatedAt: string;
};

export type Cmsv6CompanyRegistry = { nodes: Cmsv6RegistryNode[] };

export function cmsv6CompanyRegistryKey(tenantId: string) {
  return `${buildScopedKvKey(CMSV6_KV_BASE, tenantId, "")}:companies`;
}

export function parseCmsv6CompanyRegistry(raw: string | null | undefined): Cmsv6CompanyRegistry {
  if (!raw) return { nodes: [] };
  try {
    const parsed = JSON.parse(raw) as { nodes?: unknown };
    const nodes = (Array.isArray(parsed?.nodes) ? parsed.nodes : [])
      .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object")
      .map((row) => ({
        platform: cmsv6PlatformKey(row.platform),
        level: textOf(row.level) as Cmsv6RegistryNode["level"],
        viviId: textOf(row.viviId),
        name: textOf(row.name),
        companyId: cmsv6CompanyIdOf(row.companyId),
        parentId: cmsv6CompanyIdOf(row.parentId),
        origin: (row.origin === "created" ? "created" : "linked") as Cmsv6CompanyOrigin,
        ...(textOf(row.account) ? { account: textOf(row.account) } : {}),
        ...(textOf(row.viaSiteId) ? { viaSiteId: textOf(row.viaSiteId) } : {}),
        updatedAt: textOf(row.updatedAt)
      }))
      .filter((row) => row.platform && row.viviId && row.companyId && ["root", "dealer", "organisation", "database"].includes(row.level));
    return { nodes };
  } catch {
    return { nodes: [] };
  }
}

const findNode = (registry: Cmsv6CompanyRegistry, platform: string, level: string, viviId: string) =>
  registry.nodes.find((row) => row.platform === platform && row.level === level && row.viviId === viviId);

function upsertNode(registry: Cmsv6CompanyRegistry, node: Cmsv6RegistryNode): Cmsv6CompanyRegistry {
  const rest = registry.nodes.filter((row) => !(row.platform === node.platform && row.level === node.level && row.viviId === node.viviId));
  return { nodes: [...rest, node] };
}

// ---------------------------------------------------------------------------
// Plan: what "Create under VIVI root" would do. Read only.
// ---------------------------------------------------------------------------

export type Cmsv6PlanStatus = "registered" | "suggested" | "ambiguous" | "create" | "choose-top";

export type Cmsv6PlanStep = {
  level: Cmsv6CompanyLevel;
  viviId: string;
  name: string;
  status: Cmsv6PlanStatus;
  companyId?: number;
  candidates: Cmsv6Company[];
};

export type Cmsv6CompanyPlan = {
  topCompanyId: number | null;
  topCandidates: Cmsv6Company[];
  steps: Cmsv6PlanStep[];
};

type PlanInput = {
  path: Cmsv6PathNode[];
  companies: Cmsv6Company[];
  registry: Cmsv6CompanyRegistry;
  platform: string;
  topCompanyId?: number | null;
  existingLink?: Cmsv6CompanyLink | null;
};

function resolveTop(companies: Cmsv6Company[], requested?: number | null) {
  const tops = cmsv6TopCompanies(companies);
  const wanted = cmsv6CompanyIdOf(requested);
  if (wanted && companies.some((row) => row.id === wanted)) return { top: wanted, tops };
  if (!companies.length) return { top: 0, tops };
  return { top: tops.length === 1 ? tops[0].id : null, tops };
}

export function planCmsv6CompanyPath(input: PlanInput): Cmsv6CompanyPlan {
  const platform = cmsv6PlatformKey(input.platform);
  const { top, tops } = resolveTop(input.companies, input.topCompanyId);
  const visible = (id: number) => !input.companies.length || input.companies.some((row) => row.id === id);
  const levels: Array<{ level: Cmsv6CompanyLevel; viviId: string; name: string }> = [
    { level: "root", viviId: ROOT_VIVI_ID, name: CMSV6_VIVI_ROOT_NAME },
    ...input.path.map((node) => ({ level: node.level, viviId: node.id, name: node.name }))
  ];
  // Parent for the next level: a known company id, or null when it does not exist yet.
  let parent: number | null = top;
  const steps: Cmsv6PlanStep[] = [];
  for (const entry of levels) {
    const registeredId =
      entry.level === "site"
        ? input.existingLink?.companyId ?? 0
        : findNode(input.registry, platform, entry.level, entry.viviId)?.companyId ?? 0;
    if (registeredId && visible(registeredId)) {
      steps.push({ ...entry, status: "registered", companyId: registeredId, candidates: [] });
      parent = registeredId;
      continue;
    }
    if (parent === null) {
      steps.push({ ...entry, status: entry.level === "root" ? "choose-top" : "create", candidates: entry.level === "root" ? tops : [] });
      continue;
    }
    const matches = childrenNamed(input.companies, parent, entry.name);
    if (matches.length === 1) {
      steps.push({ ...entry, status: "suggested", companyId: matches[0].id, candidates: matches });
      parent = matches[0].id;
    } else if (matches.length > 1) {
      steps.push({ ...entry, status: "ambiguous", candidates: matches });
      parent = null;
    } else {
      steps.push({ ...entry, status: "create", candidates: [] });
      parent = null;
    }
  }
  return { topCompanyId: top, topCandidates: tops, steps };
}

// ---------------------------------------------------------------------------
// mergeCompany result codes
// ---------------------------------------------------------------------------

export type Cmsv6CompanyErrorCode =
  | "choose-top"
  | "needs-confirmation"
  | "invalid-choice"
  | "no-permission"
  | "already-exists"
  | "created-no-id"
  | "missing"
  | "no-login"
  | "name-collision"
  | "platform-error";

export function describeCmsv6CompanyResult(result: number, name: string): { code: Cmsv6CompanyErrorCode; message: string } {
  if (result === 2) {
    return {
      code: "no-permission",
      message:
        "This CMSV6 login has no permission to create or rename companies (it may be a sub-account). " +
        "Use \"Link existing company\" to pick one it can see, or ask the CMSV6 account owner."
    };
  }
  if (result === 3) {
    return {
      code: "already-exists",
      message: `CMSV6 already has a company or master account called "${name}". Pick the existing company with "Link existing company", or rename one of them.`
    };
  }
  if (result === 4) return { code: "missing", message: "That CMSV6 company no longer exists." };
  return { code: "platform-error", message: `CMSV6 refused the request (result ${result}).` };
}

// ---------------------------------------------------------------------------
// Apply the plan (user clicked "Create under VIVI root")
// ---------------------------------------------------------------------------

export type Cmsv6ApplyStep = { level: Cmsv6CompanyLevel; companyId: number; action: "kept" | "linked" | "created" };

export type Cmsv6ApplyResult =
  | { ok: true; link: Cmsv6CompanyLink; registry: Cmsv6CompanyRegistry; steps: Cmsv6ApplyStep[] }
  | {
      ok: false;
      code: Cmsv6CompanyErrorCode;
      message: string;
      level?: Cmsv6CompanyLevel;
      candidates: Cmsv6Company[];
      /** Companies made before the stop are kept so a retry carries on from there. */
      registry: Cmsv6CompanyRegistry;
      steps: Cmsv6ApplyStep[];
    };

export type Cmsv6ApplyInput = PlanInput & {
  /** Suggested / ambiguous levels the user confirmed: level → company id. */
  accept?: Partial<Record<Cmsv6CompanyLevel, number>>;
  call: Cmsv6Caller;
  /** Fresh company list after a create (to find an id the platform did not return). */
  relist?: () => Promise<Cmsv6Company[]>;
  now?: string;
  /** Random token source (tests pass a fixed one). */
  random?: () => string;
};

function randomToken() {
  const bytes = new Uint8Array(8);
  (globalThis as any).crypto?.getRandomValues?.(bytes);
  if (bytes.every((value) => value === 0)) for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
}

export async function applyCmsv6CompanyPlan(input: Cmsv6ApplyInput): Promise<Cmsv6ApplyResult> {
  const platform = cmsv6PlatformKey(input.platform);
  const now = input.now || new Date().toISOString();
  const random = input.random || randomToken;
  const plan = planCmsv6CompanyPath(input);
  let companies = [...input.companies];
  let registry: Cmsv6CompanyRegistry = { nodes: [...input.registry.nodes] };
  const steps: Cmsv6ApplyStep[] = [];
  let parent: number | null = plan.topCompanyId;
  const siteId = input.path.find((node) => node.level === "site")?.id;
  const fail = (code: Cmsv6CompanyErrorCode, message: string, level?: Cmsv6CompanyLevel, candidates: Cmsv6Company[] = []): Cmsv6ApplyResult => ({
    ok: false,
    code,
    message,
    level,
    candidates,
    registry,
    steps
  });

  let siteLink: Cmsv6CompanyLink | null = null;
  for (const step of plan.steps) {
    let companyId = 0;
    let origin: Cmsv6CompanyOrigin = "linked";
    let account: string | undefined;
    let action: Cmsv6ApplyStep["action"] = "linked";

    if (step.status === "registered" && step.companyId) {
      companyId = step.companyId;
      action = "kept";
      const existing = step.level === "site" ? input.existingLink : findNode(registry, platform, step.level, step.viviId);
      origin = existing?.origin ?? "linked";
      account = existing?.account;
    } else if (step.status === "choose-top" || parent === null) {
      return fail("choose-top", "This CMSV6 login sees more than one top company. Choose which one the VIVI root goes under.", step.level, plan.topCandidates);
    } else {
      const candidates = childrenNamed(companies, parent, step.name);
      const accepted = cmsv6CompanyIdOf(input.accept?.[step.level]);
      if (accepted) {
        if (!candidates.some((row) => row.id === accepted)) {
          return fail("invalid-choice", `Company ${accepted} is not a "${step.name}" under the expected parent.`, step.level, candidates);
        }
        companyId = accepted;
      } else if (candidates.length) {
        return fail(
          "needs-confirmation",
          `CMSV6 already has "${step.name}" here. Confirm it is the same ${step.level} before VIVI links it.`,
          step.level,
          candidates
        );
      } else {
        const name = companyNameFor(step.name);
        account = `vivi${random().slice(0, 10)}`;
        const created = await input.call("StandardApiAction_mergeCompany", {
          name,
          parentId: parent,
          account,
          // A random master password VIVI does not keep; reset it on CMS-WEB if that login is wanted.
          encryptPwd: md5Hex(random())
        });
        if (created.result !== 0) {
          const described = describeCmsv6CompanyResult(created.result, name);
          let found: Cmsv6Company[] = [];
          if (created.result === 3 && input.relist) {
            companies = await input.relist().catch(() => companies);
            found = childrenNamed(companies, parent, name);
          }
          return fail(described.code, described.message, step.level, found);
        }
        companyId = cmsv6CompanyIdOf(created.data.id ?? created.data.companyId ?? (created.data.company as any)?.id);
        if (!companyId && input.relist) {
          const before = new Set(companies.map((row) => row.id));
          companies = await input.relist().catch(() => companies);
          const fresh = childrenNamed(companies, parent, name).filter((row) => !before.has(row.id));
          if (fresh.length === 1) companyId = fresh[0].id;
        }
        if (!companyId) {
          return fail("created-no-id", `CMSV6 created "${name}" but did not return its id. Use "Link existing company" to pick it.`, step.level);
        }
        if (!companies.some((row) => row.id === companyId)) companies.push({ id: companyId, name, parentId: parent });
        origin = "created";
        action = "created";
      }
    }

    const parentId = parent ?? 0;
    if (step.level === "site") {
      siteLink = {
        companyId,
        companyName: companies.find((row) => row.id === companyId)?.name || step.name,
        parentId,
        chain: cmsv6CompanyChain(companies, companyId),
        origin,
        ...(account ? { account } : {}),
        ...(siteId ? { viviSiteId: siteId } : {}),
        linkedAt: input.existingLink?.companyId === companyId ? input.existingLink.linkedAt : now,
        updatedAt: now
      };
    } else if (action !== "kept") {
      registry = upsertNode(registry, {
        platform,
        level: step.level,
        viviId: step.viviId,
        name: step.name,
        companyId,
        parentId,
        origin,
        ...(account ? { account } : {}),
        ...(siteId ? { viaSiteId: siteId } : {}),
        updatedAt: now
      });
    }
    steps.push({ level: step.level, companyId, action });
    parent = companyId;
  }
  if (!siteLink) return fail("platform-error", "The VIVI site was not found in the hierarchy.", "site");
  return { ok: true, link: siteLink, registry, steps };
}

// ---------------------------------------------------------------------------
// Link existing company (user picked it)
// ---------------------------------------------------------------------------

export function linkExistingCmsv6Company(input: {
  companyId: unknown;
  companies: Cmsv6Company[];
  viviSiteId?: string;
  now?: string;
}): { ok: true; link: Cmsv6CompanyLink } | { ok: false; code: Cmsv6CompanyErrorCode; message: string } {
  const id = cmsv6CompanyIdOf(input.companyId);
  const company = input.companies.find((row) => row.id === id);
  if (!company) {
    return { ok: false, code: "missing", message: "That company is not visible to this CMSV6 login." };
  }
  const now = input.now || new Date().toISOString();
  return {
    ok: true,
    link: {
      companyId: company.id,
      companyName: company.name,
      parentId: company.parentId,
      chain: cmsv6CompanyChain(input.companies, company.id),
      origin: "linked",
      ...(input.viviSiteId ? { viviSiteId: input.viviSiteId } : {}),
      linkedAt: now,
      updatedAt: now
    }
  };
}

// ---------------------------------------------------------------------------
// Rename by id
// ---------------------------------------------------------------------------

/**
 * Rename a company by id. mergeCompany with an id it cannot find CREATES a new company,
 * so the id is checked with findCompany first.
 */
export async function renameCmsv6Company(input: {
  call: Cmsv6Caller;
  companyId: number;
  name: string;
  origin?: Cmsv6CompanyOrigin;
  account?: string;
}): Promise<{ ok: boolean; code?: Cmsv6CompanyErrorCode | "skipped"; message: string }> {
  const companyId = cmsv6CompanyIdOf(input.companyId);
  const name = companyNameFor(input.name);
  if (!companyId || !name) return { ok: false, code: "skipped", message: "Nothing to rename." };
  if (input.origin !== "created" && input.origin !== "linked") {
    return { ok: false, code: "skipped", message: "Only companies VIVI created or the user linked are renamed." };
  }
  const found = await input.call("StandardApiAction_findCompany", { id: companyId });
  const company = (found.data.company ?? null) as Record<string, unknown> | null;
  if (found.result !== 0 || !company || cmsv6CompanyIdOf(company.id) !== companyId) {
    if (found.result === 2) return { ok: false, ...describeCmsv6CompanyResult(2, name) };
    return { ok: false, code: "missing", message: `CMSV6 company ${companyId} was not found; nothing renamed.` };
  }
  if (sameCmsv6CompanyName(company.name, name)) return { ok: true, message: "Already has this name." };
  const result = await input.call("StandardApiAction_mergeCompany", {
    id: companyId,
    name,
    parentId: cmsv6CompanyIdOf(company.parentId),
    ...(input.account ? { account: input.account } : {})
  });
  if (result.result === 0) return { ok: true, message: `Renamed CMSV6 company ${companyId} to "${name}".` };
  return { ok: false, ...describeCmsv6CompanyResult(result.result, name) };
}

export type Cmsv6CallerFor = (config: Cmsv6PlatformConfig) => Cmsv6Caller;

/**
 * A VIVI site was renamed. CMSV6 settings are stored under the site name, so they move to
 * the new name (the old key keeps a disabled copy with no login), then the linked company
 * is renamed by id.
 */
export async function carryCmsv6SiteRename(input: {
  kv: Cmsv6KvLike;
  tenantId: string;
  oldName: string;
  newName: string;
  callFor?: Cmsv6CallerFor;
  now?: string;
}): Promise<{ moved: boolean; renamed: boolean; code?: string; message?: string }> {
  const oldKey = cmsv6ConfigKey(input.tenantId, input.oldName);
  const newKey = cmsv6ConfigKey(input.tenantId, input.newName);
  const oldRaw = await input.kv.get(oldKey);
  const config = parseCmsv6Config(oldRaw ?? null);
  if (!config) return { moved: false, renamed: false };
  const now = input.now || new Date().toISOString();
  let moved = false;
  if (oldKey !== newKey) {
    const existing = parseCmsv6Config((await input.kv.get(newKey)) ?? null);
    if (existing?.enabled) {
      return { moved: false, renamed: false, code: "target-exists", message: `"${input.newName}" already has its own CMSV6 settings; nothing moved.` };
    }
    await input.kv.set(newKey, JSON.stringify({ ...config, site: input.newName, tenantId: undefined, updatedAt: now }));
    // The old name keeps no login and no company link, so a future site with that name starts clean.
    const { companyLink: _link, tenantId: _tenant, ...rest } = config;
    await input.kv.set(oldKey, JSON.stringify({ ...rest, enabled: false, password: "", jsession: "", movedTo: input.newName, updatedAt: now }));
    moved = true;
  }
  const link = config.companyLink;
  if (!link || !config.enabled || !input.callFor) return { moved, renamed: false };
  const renamed = await renameCmsv6Company({
    call: input.callFor({ ...config, site: input.newName, tenantId: input.tenantId }),
    companyId: link.companyId,
    name: input.newName,
    origin: link.origin,
    account: link.account
  });
  if (renamed.ok) {
    const nextLink = normalizeCmsv6CompanyLink({ ...link, companyName: companyNameFor(input.newName), updatedAt: now });
    await input.kv.set(newKey, JSON.stringify({ ...config, site: input.newName, tenantId: undefined, companyLink: nextLink, updatedAt: now }));
  }
  return { moved, renamed: renamed.ok, code: renamed.code, message: renamed.message };
}

/**
 * A dealer, organisation or database was renamed: rename its registered company (by id)
 * in every database under it, once per platform company, using a site login of that database.
 */
export async function renameCmsv6RegisteredCompanies(input: {
  kv: Cmsv6KvLike;
  level: "dealer" | "organisation" | "database";
  viviId: string;
  newName: string;
  databases: Array<{ tenantId: string; sites: Array<{ id: string; name: string }> }>;
  callFor: Cmsv6CallerFor;
  now?: string;
}): Promise<{ renamed: number; errors: string[] }> {
  const done = new Set<string>();
  const errors: string[] = [];
  let renamed = 0;
  const now = input.now || new Date().toISOString();
  for (const database of input.databases) {
    const registryKey = cmsv6CompanyRegistryKey(database.tenantId);
    let registry = parseCmsv6CompanyRegistry(await input.kv.get(registryKey));
    const nodes = registry.nodes.filter((row) => row.level === input.level && row.viviId === input.viviId);
    if (!nodes.length) continue;
    let changed = false;
    for (const node of nodes) {
      const doneKey = `${node.platform}|${node.companyId}`;
      if (done.has(doneKey)) {
        registry = upsertNode(registry, { ...node, name: input.newName, updatedAt: now });
        changed = true;
        continue;
      }
      const sites = [...database.sites].sort((a, b) => Number(b.id === node.viaSiteId) - Number(a.id === node.viaSiteId));
      let config: Cmsv6PlatformConfig | null = null;
      for (const site of sites) {
        const candidate = parseCmsv6Config((await input.kv.get(cmsv6ConfigKey(database.tenantId, site.name))) ?? null);
        if (candidate?.enabled && textOf(candidate.password) && cmsv6PlatformKey(candidate.baseUrl) === node.platform) {
          config = { ...candidate, site: site.name, tenantId: database.tenantId };
          break;
        }
      }
      if (!config) {
        errors.push(`No saved CMSV6 login in this database can rename company ${node.companyId}.`);
        continue;
      }
      const result = await renameCmsv6Company({
        call: input.callFor(config),
        companyId: node.companyId,
        name: input.newName,
        origin: node.origin,
        account: node.account
      });
      if (!result.ok) {
        errors.push(result.message);
        continue;
      }
      done.add(doneKey);
      renamed += 1;
      registry = upsertNode(registry, { ...node, name: input.newName, updatedAt: now });
      changed = true;
    }
    if (changed) await input.kv.set(registryKey, JSON.stringify(registry));
  }
  return { renamed, errors };
}

// ---------------------------------------------------------------------------
// Vehicles: put the site's standalone cameras under its company
// ---------------------------------------------------------------------------

export type Cmsv6VehicleMovePlan =
  | { ok: true; companyName: string; moves: Array<{ vehiIdno: string; devIdno: string; fromCompanyId: number }>; alreadyThere: number }
  | { ok: false; code: Cmsv6CompanyErrorCode; message: string };

/**
 * addVehicle has no companyId: it takes companyName (and creates the company if that name
 * is unknown). So the move only runs when the linked company's name is unique among the
 * companies this login can see.
 */
export function planCmsv6VehicleMoves(input: {
  vehicles: Cmsv6VehicleDevice[];
  scope: Cmsv6DeviceScope;
  link: Cmsv6CompanyLink;
  companies: Cmsv6Company[];
}): Cmsv6VehicleMovePlan {
  const company = input.companies.find((row) => row.id === input.link.companyId);
  if (!company || !textOf(company.name)) {
    return { ok: false, code: "missing", message: "The linked CMSV6 company is not visible to this login." };
  }
  const sameName = input.companies.filter((row) => sameCmsv6CompanyName(row.name, company.name));
  if (sameName.length > 1) {
    return {
      ok: false,
      code: "name-collision",
      message: `${sameName.length} CMSV6 companies are called "${company.name}". CMSV6 moves vehicles by company name, so rename one of them first.`
    };
  }
  const moves: Array<{ vehiIdno: string; devIdno: string; fromCompanyId: number }> = [];
  let alreadyThere = 0;
  const seen = new Set<string>();
  for (const vehicle of input.vehicles) {
    if (!cmsv6ScopeHasDevice(input.scope, vehicle.devIdno) && !cmsv6ScopeHasDevice(input.scope, vehicle.deviceId)) continue;
    const devIdno = textOf(vehicle.devIdno || vehicle.deviceId);
    const vehiIdno = textOf(vehicle.vehiIdno);
    if (!devIdno || !vehiIdno || seen.has(vehiIdno)) continue;
    seen.add(vehiIdno);
    const fromCompanyId = cmsv6CompanyIdOf(vehicle.companyId);
    if (fromCompanyId === company.id) {
      alreadyThere += 1;
      continue;
    }
    moves.push({ vehiIdno, devIdno, fromCompanyId });
  }
  return { ok: true, companyName: company.name, moves, alreadyThere };
}

export async function applyCmsv6VehicleMoves(
  call: Cmsv6Caller,
  plan: Extract<Cmsv6VehicleMovePlan, { ok: true }>
): Promise<{ moved: string[]; failed: Array<{ vehiIdno: string; message: string }> }> {
  const moved: string[] = [];
  const failed: Array<{ vehiIdno: string; message: string }> = [];
  for (const move of plan.moves) {
    // addVehicle on an existing plate modifies it; the company is matched by name (checked unique above).
    const result = await call("StandardApiAction_addVehicle", {
      vehiIdno: move.vehiIdno,
      devIdno: move.devIdno,
      devType: VIDEO_DEVICE_TYPE,
      factoryType: 0,
      companyName: plan.companyName
    });
    if (result.result === 0) moved.push(move.vehiIdno);
    else failed.push({ vehiIdno: move.vehiIdno, message: describeCmsv6CompanyResult(result.result, plan.companyName).message });
  }
  return { moved, failed };
}
