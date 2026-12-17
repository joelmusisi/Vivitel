/**
 * Moving a site to another database, or a database to another organisation.
 *
 * A database's data is keyed by its hierarchy path (`dealerId:orgId:dbId`, prefixed `region:<r>:`
 * outside the default region). Moving it changes that key, so every row and key under the old path
 * is re-keyed to the new one. A site's rows move from its old database's key to the new database's.
 *
 * This file holds the rules and the pure helpers; `scopeMoveStore.ts` applies them to SQLite and
 * `scopeMoveRbac.ts` to the access-control tables.
 */

export type ScopeMoveKind = "site" | "database";

export type ScopeMoveRequest = {
  kind: ScopeMoveKind;
  /** Id of the site or database being moved. */
  id: string;
  /** Database id (site move) or organisation id (database move). */
  targetId: string;
};

type TreeSite = { id: string; name: string; [key: string]: unknown };
type TreeDatabase = { id: string; name: string; sites?: TreeSite[]; [key: string]: unknown };
type TreeOrg = { id: string; name: string; databases?: TreeDatabase[]; [key: string]: unknown };
type TreeDealer = { id: string; name: string; organisations?: TreeOrg[]; [key: string]: unknown };
export type ScopeMoveTree = { dealers?: TreeDealer[]; updatedAt?: string; [key: string]: unknown };

export type ScopeMovePlace = {
  dealerId: string;
  dealerName: string;
  orgId: string;
  orgName: string;
  dbId?: string;
  dbName?: string;
};

export type ScopeMovePlan = {
  kind: ScopeMoveKind;
  itemId: string;
  itemName: string;
  from: ScopeMovePlace;
  to: ScopeMovePlace;
  /** Every stored form of the source database key, paired index-by-index with `toTenants`. */
  fromTenants: string[];
  toTenants: string[];
  /** Site moves only. */
  siteId?: string;
  siteName?: string;
  /** Sites that travel with the item (one for a site move, every site of a database). */
  sites: Array<{ id: string; name: string }>;
  /** The tree after the move. */
  tree: ScopeMoveTree;
};

export type ScopeMovePlanResult =
  | { ok: true; plan: ScopeMovePlan }
  | { ok: false; status: number; code: string; error: string };

const DEFAULT_REGION = "us";

const text = (value: unknown) => String(value ?? "").trim();
const sameName = (a: unknown, b: unknown) => text(a).toLowerCase() === text(b).toLowerCase();

/** Same token rule as `buildScopedKvKey` in scopeIsolation.ts. */
export const scopeToken = (value: string) =>
  String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

export const databaseTenantId = (dealerId: string, orgId: string, dbId: string) => [dealerId, orgId, dbId].join(":");

/** Plain path first, then the region-prefixed form used outside the default region. */
export const tenantIdVariants = (plainTenantId: string, region: string): string[] => {
  const plain = text(plainTenantId);
  const regionId = text(region).toLowerCase() || DEFAULT_REGION;
  if (!plain) return [];
  if (regionId === DEFAULT_REGION) return [plain];
  return [plain, `region:${regionId}:${plain}`];
};

const fail = (status: number, code: string, error: string): ScopeMovePlanResult => ({ ok: false, status, code, error });

const cloneTree = (tree: ScopeMoveTree): ScopeMoveTree => JSON.parse(JSON.stringify(tree ?? { dealers: [] }));

type DbHit = { dealer: TreeDealer; org: TreeOrg; db: TreeDatabase };
type OrgHit = { dealer: TreeDealer; org: TreeOrg };
type SiteHit = DbHit & { site: TreeSite };

const findDatabases = (tree: ScopeMoveTree, id: string): DbHit[] => {
  const out: DbHit[] = [];
  for (const dealer of tree.dealers ?? [])
    for (const org of dealer.organisations ?? [])
      for (const db of org.databases ?? []) if (text(db.id) === id) out.push({ dealer, org, db });
  return out;
};

const findOrganisations = (tree: ScopeMoveTree, id: string): OrgHit[] => {
  const out: OrgHit[] = [];
  for (const dealer of tree.dealers ?? [])
    for (const org of dealer.organisations ?? []) if (text(org.id) === id) out.push({ dealer, org });
  return out;
};

const findSites = (tree: ScopeMoveTree, id: string): SiteHit[] => {
  const out: SiteHit[] = [];
  for (const dealer of tree.dealers ?? [])
    for (const org of dealer.organisations ?? [])
      for (const db of org.databases ?? [])
        for (const site of db.sites ?? []) if (text(site.id) === id) out.push({ dealer, org, db, site });
  return out;
};

const place = (hit: { dealer: TreeDealer; org: TreeOrg; db?: TreeDatabase }): ScopeMovePlace => ({
  dealerId: text(hit.dealer.id),
  dealerName: text(hit.dealer.name),
  orgId: text(hit.org.id),
  orgName: text(hit.org.name),
  ...(hit.db ? { dbId: text(hit.db.id), dbName: text(hit.db.name) } : {})
});

/**
 * Check a move against the rules and return the tree after it.
 * Rules: a site goes to another database, a database to another organisation, both in the same
 * region tree; nothing moves onto a sibling with the same name; duplicated ids are refused.
 */
export function planScopeMove(tree: ScopeMoveTree, request: ScopeMoveRequest, region: string): ScopeMovePlanResult {
  const kind = request?.kind;
  const id = text(request?.id);
  const targetId = text(request?.targetId);
  if (kind !== "site" && kind !== "database") return fail(400, "bad_kind", "type must be site or database");
  if (!id || !targetId) return fail(400, "missing_id", "id and targetId are required");

  const next = cloneTree(tree);

  if (kind === "site") {
    const sources = findSites(next, id);
    if (!sources.length) return fail(404, "not_found", "Site not found.");
    if (sources.length > 1) return fail(409, "duplicate_id", "This site appears more than once in the hierarchy.");
    const targets = findDatabases(next, targetId);
    if (!targets.length) return fail(404, "target_not_found", "Target database not found.");
    if (targets.length > 1) return fail(409, "duplicate_target", "The target database appears more than once in the hierarchy.");
    const source = sources[0];
    const target = targets[0];
    if (text(source.db.id) === text(target.db.id)) return fail(409, "same_place", "The site is already in this database.");
    if ((target.db.sites ?? []).some((site) => sameName(site.name, source.site.name))) {
      return fail(409, "name_clash", `${text(target.db.name)} already has a site named ${text(source.site.name)}.`);
    }
    const fromPlain = databaseTenantId(text(source.dealer.id), text(source.org.id), text(source.db.id));
    const toPlain = databaseTenantId(text(target.dealer.id), text(target.org.id), text(target.db.id));
    const plan: ScopeMovePlan = {
      kind,
      itemId: id,
      itemName: text(source.site.name),
      from: place(source),
      to: place(target),
      fromTenants: tenantIdVariants(fromPlain, region),
      toTenants: tenantIdVariants(toPlain, region),
      siteId: id,
      siteName: text(source.site.name),
      sites: [{ id, name: text(source.site.name) }],
      tree: next
    };
    source.db.sites = (source.db.sites ?? []).filter((site) => text(site.id) !== id);
    target.db.sites = [...(target.db.sites ?? []), source.site];
    next.updatedAt = new Date().toISOString();
    return { ok: true, plan };
  }

  const sources = findDatabases(next, id);
  if (!sources.length) return fail(404, "not_found", "Database not found.");
  if (sources.length > 1) return fail(409, "duplicate_id", "This database appears more than once in the hierarchy.");
  const targets = findOrganisations(next, targetId);
  if (!targets.length) return fail(404, "target_not_found", "Target organisation not found.");
  if (targets.length > 1) return fail(409, "duplicate_target", "The target organisation appears more than once in the hierarchy.");
  const source = sources[0];
  const target = targets[0];
  if (text(source.org.id) === text(target.org.id)) return fail(409, "same_place", "The database is already in this organisation.");
  if ((target.org.databases ?? []).some((db) => sameName(db.name, source.db.name))) {
    return fail(409, "name_clash", `${text(target.org.name)} already has a database named ${text(source.db.name)}.`);
  }
  // The new path must be unused, or two databases would share one data key.
  const toPlain = databaseTenantId(text(target.dealer.id), text(target.org.id), text(source.db.id));
  const fromPlain = databaseTenantId(text(source.dealer.id), text(source.org.id), text(source.db.id));
  const plan: ScopeMovePlan = {
    kind,
    itemId: id,
    itemName: text(source.db.name),
    from: place(source),
    to: { ...place(target), dbId: text(source.db.id), dbName: text(source.db.name) },
    fromTenants: tenantIdVariants(fromPlain, region),
    toTenants: tenantIdVariants(toPlain, region),
    sites: (source.db.sites ?? []).map((site) => ({ id: text(site.id), name: text(site.name) })),
    tree: next
  };
  source.org.databases = (source.org.databases ?? []).filter((db) => text(db.id) !== id);
  target.org.databases = [...(target.org.databases ?? []), source.db];
  next.updatedAt = new Date().toISOString();
  return { ok: true, plan };
}

/** Pairs of [old, new] strings, longest first, in raw and token form. */
export function tenantReplacementPairs(plan: Pick<ScopeMovePlan, "fromTenants" | "toTenants">): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];
  plan.fromTenants.forEach((from, index) => {
    const to = plan.toTenants[index];
    if (!from || !to || from === to) return;
    pairs.push([from, to]);
    const fromToken = scopeToken(from);
    const toToken = scopeToken(to);
    if (fromToken && fromToken !== from) pairs.push([fromToken, toToken]);
  });
  return pairs.sort((a, b) => b[0].length - a[0].length);
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Replace a key's tenant part. Only whole `:`-separated segments match, so `a:b:c` never
 * matches inside `a:b:c2`; a region-prefixed form is matched before the plain form.
 */
export function rewriteKeyTenant(key: string, pairs: Array<[string, string]>): string {
  let out = String(key ?? "");
  for (const [from, to] of pairs) {
    out = out.replace(new RegExp(`(^|:)${escapeRegExp(from)}(?=:|$)`, "g"), `$1${to}`);
  }
  return out;
}

export function keyHasTenant(key: string, pairs: Array<[string, string]>): boolean {
  return pairs.some(([from]) => new RegExp(`(^|:)${escapeRegExp(from)}(?=:|$)`).test(key));
}

/** True when the key names the site: a `site:<token>` pair or a segment equal to the site id or token. */
export function keyNamesSite(key: string, siteId: string, siteName: string): boolean {
  const segments = String(key ?? "").split(":");
  const token = scopeToken(siteName);
  const id = text(siteId);
  return segments.some((segment) => (id && segment === id) || (token && segment === token));
}

/** Replace JSON string values equal to an old tenant id. */
export function rewriteJsonTenantValues(json: string, pairs: Array<[string, string]>): string {
  let out = String(json ?? "");
  for (const [from, to] of pairs) out = out.split(`"${from}"`).join(`"${to}"`);
  return out;
}
