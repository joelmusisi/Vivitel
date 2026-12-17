/**
 * Applies a site or database move to the VPS SQLite store in one transaction:
 * the hierarchy tree, every operational row and key that belongs to the moved item, and a log row.
 * If anything fails, the transaction is rolled back and nothing changes.
 */
import {
  keyHasTenant,
  keyNamesSite,
  planScopeMove,
  rewriteJsonTenantValues,
  rewriteKeyTenant,
  scopeToken,
  tenantReplacementPairs,
  type ScopeMovePlan,
  type ScopeMoveRequest,
  type ScopeMoveTree
} from "./scopeMove";

type Statement = {
  all: (...params: any[]) => any[];
  get: (...params: any[]) => any;
  run: (...params: any[]) => { changes: number | bigint };
};
export type ScopeMoveDb = { exec: (sql: string) => void; prepare: (sql: string) => Statement };

export type ScopeMoveRunInput = {
  request: ScopeMoveRequest;
  region: string;
  dryRun: boolean;
  moveId?: string;
  actor?: string;
  /** Access-control changes made in D1 for this move, kept in the log. */
  rbac?: unknown;
};

export type ScopeMoveRunResult =
  | {
      ok: true;
      dryRun: boolean;
      moveId?: string;
      plan: Omit<ScopeMovePlan, "tree">;
      tree?: ScopeMoveTree;
      counts: Record<string, number>;
      total: number;
    }
  | { ok: false; status: number; code: string; error: string };

/** Tables the move never re-keys: the tree itself, the move log, and bookkeeping. */
const SKIPPED_TABLES = new Set(["operational_hierarchies", "scope_moves", "migrations"]);
const KEY_COLUMNS = ["k", "key"];
const JSON_COLUMNS = ["data", "value"];
const LOCATOR_LOG_LIMIT = 50_000;

export const SCOPE_MOVES_TABLE_SQL = `CREATE TABLE IF NOT EXISTS scope_moves (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  actor TEXT,
  kind TEXT NOT NULL,
  item_id TEXT NOT NULL,
  item_name TEXT,
  region TEXT,
  from_json TEXT NOT NULL,
  to_json TEXT NOT NULL,
  counts_json TEXT NOT NULL,
  rows_json TEXT,
  rbac_json TEXT,
  status TEXT NOT NULL
)`;

export function ensureScopeMoveSchema(db: ScopeMoveDb) {
  db.exec(SCOPE_MOVES_TABLE_SQL);
}

const quote = (name: string) => `"${String(name).replace(/"/g, '""')}"`;
const placeholders = (count: number) => Array.from({ length: count }, () => "?").join(", ");

type TableInfo = { name: string; columns: Set<string>; hasRowid: boolean };

function listTables(db: ScopeMoveDb): TableInfo[] {
  const rows = db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as Array<{ name: string; sql: string | null }>;
  const out: TableInfo[] = [];
  for (const row of rows) {
    const name = String(row?.name ?? "");
    if (!name || SKIPPED_TABLES.has(name) || name.startsWith("scope_move_")) continue;
    const columns = new Set(
      (db.prepare(`PRAGMA table_info(${quote(name)})`).all() as Array<{ name: string }>).map((col) => String(col.name))
    );
    out.push({ name, columns, hasRowid: !/without\s+rowid/i.test(String(row?.sql ?? "")) });
  }
  // Assets first: a site move needs the moved assets before it can find their telemetry.
  return out.sort((a, b) => (a.name === "assets" ? -1 : b.name === "assets" ? 1 : a.name.localeCompare(b.name)));
}

const keyColumnOf = (table: TableInfo) => KEY_COLUMNS.find((col) => table.columns.has(col));

function readTree(db: ScopeMoveDb, region: string): ScopeMoveTree {
  const row = db.prepare("SELECT data FROM operational_hierarchies WHERE region_id = ?").get(region) as { data?: string } | undefined;
  if (!row?.data) return { dealers: [] };
  const parsed = JSON.parse(String(row.data));
  if (!parsed || !Array.isArray(parsed.dealers)) throw new Error("Stored hierarchy is invalid.");
  return parsed;
}

type Mover = {
  counts: Record<string, number>;
  rows: Record<string, unknown[]>;
};

const bump = (mover: Mover, table: string, count: number) => {
  if (count > 0) mover.counts[table] = (mover.counts[table] ?? 0) + count;
};

const logRows = (mover: Mover, table: string, locators: unknown[]) => {
  if (!locators.length) return;
  const list = (mover.rows[table] ??= []);
  for (const locator of locators) {
    if (list.length >= LOCATOR_LOG_LIMIT) break;
    list.push(locator);
  }
};

const tenantCase = (plan: ScopeMovePlan) => {
  const whens = plan.fromTenants.map(() => "WHEN ? THEN ?").join(" ");
  const params: string[] = [];
  plan.fromTenants.forEach((from, index) => params.push(from, plan.toTenants[index]));
  return { sql: `CASE tenant_id ${whens} ELSE tenant_id END`, params };
};

/** Re-key keys and JSON values of rows already given the new tenant (database move). */
function rewriteRowText(db: ScopeMoveDb, table: TableInfo, plan: ScopeMovePlan, pairs: Array<[string, string]>, dryRun: boolean) {
  const rawPairs = pairs.filter(([from]) => plan.fromTenants.includes(from));
  for (const column of JSON_COLUMNS) {
    if (!table.columns.has(column) || dryRun) continue;
    for (const [from, to] of rawPairs) {
      db.prepare(
        `UPDATE ${quote(table.name)} SET ${quote(column)} = replace(${quote(column)}, ?, ?) WHERE tenant_id IN (${placeholders(plan.toTenants.length)}) AND instr(${quote(column)}, ?) > 0`
      ).run(`"${from}"`, `"${to}"`, ...plan.toTenants, `"${from}"`);
    }
  }
  const keyColumn = keyColumnOf(table);
  if (!keyColumn || !table.hasRowid || dryRun) return;
  const filter = pairs.map(() => `instr(${quote(keyColumn)}, ?) > 0`).join(" OR ");
  const rows = db
    .prepare(
      `SELECT rowid AS loc, ${quote(keyColumn)} AS k FROM ${quote(table.name)} WHERE tenant_id IN (${placeholders(plan.toTenants.length)}) AND (${filter})`
    )
    .all(...plan.toTenants, ...pairs.map(([from]) => from)) as Array<{ loc: number; k: string }>;
  const update = db.prepare(`UPDATE ${quote(table.name)} SET ${quote(keyColumn)} = ? WHERE rowid = ?`);
  for (const row of rows) {
    const next = rewriteKeyTenant(String(row.k ?? ""), pairs);
    if (next !== row.k) update.run(next, row.loc);
  }
}

/** Tables with no tenant column but tenant-bearing keys (Worker KV, per-user settings). */
function moveKeyOnlyTable(
  db: ScopeMoveDb,
  table: TableInfo,
  plan: ScopeMovePlan,
  pairs: Array<[string, string]>,
  mover: Mover,
  dryRun: boolean
) {
  const keyColumn = keyColumnOf(table);
  if (!keyColumn || !table.hasRowid || !pairs.length) return;
  const filter = pairs.map(() => `instr(${quote(keyColumn)}, ?) > 0`).join(" OR ");
  const rows = db
    .prepare(`SELECT rowid AS loc, ${quote(keyColumn)} AS k FROM ${quote(table.name)} WHERE ${filter}`)
    .all(...pairs.map(([from]) => from)) as Array<{ loc: number; k: string }>;
  const matched = rows.filter((row) => {
    const key = String(row.k ?? "");
    if (!keyHasTenant(key, pairs)) return false;
    return plan.kind === "database" || keyNamesSite(key, plan.siteId ?? "", plan.siteName ?? "");
  });
  bump(mover, table.name, matched.length);
  logRows(mover, table.name, matched.map((row) => row.k));
  if (dryRun || !matched.length) return;
  const update = db.prepare(`UPDATE ${quote(table.name)} SET ${quote(keyColumn)} = ? WHERE rowid = ?`);
  const valueColumn = JSON_COLUMNS.find((col) => table.columns.has(col));
  const rewriteValue =
    plan.kind === "database" && valueColumn
      ? db.prepare(`UPDATE ${quote(table.name)} SET ${quote(valueColumn)} = ? WHERE rowid = ?`)
      : null;
  const readValue =
    rewriteValue && valueColumn ? db.prepare(`SELECT ${quote(valueColumn)} AS v FROM ${quote(table.name)} WHERE rowid = ?`) : null;
  for (const row of matched) {
    update.run(rewriteKeyTenant(String(row.k), pairs), row.loc);
    if (rewriteValue && readValue) {
      const current = readValue.get(row.loc) as { v?: unknown } | undefined;
      if (typeof current?.v === "string") {
        const next = rewriteJsonTenantValues(current.v, pairs.filter(([from]) => plan.fromTenants.includes(from)));
        if (next !== current.v) rewriteValue.run(next, row.loc);
      }
    }
  }
}

function moveDatabaseTable(db: ScopeMoveDb, table: TableInfo, plan: ScopeMovePlan, pairs: Array<[string, string]>, mover: Mover, dryRun: boolean) {
  const inFrom = `tenant_id IN (${placeholders(plan.fromTenants.length)})`;
  const count = Number((db.prepare(`SELECT COUNT(*) AS n FROM ${quote(table.name)} WHERE ${inFrom}`).get(...plan.fromTenants) as any)?.n ?? 0);
  bump(mover, table.name, count);
  if (dryRun || !count) return;
  const tenant = tenantCase(plan);
  db.prepare(`UPDATE ${quote(table.name)} SET tenant_id = ${tenant.sql} WHERE ${inFrom}`).run(...tenant.params, ...plan.fromTenants);
  if (table.columns.has("scope_id")) {
    plan.fromTenants.forEach((from, index) => {
      db.prepare(`UPDATE ${quote(table.name)} SET scope_id = ? WHERE scope_id = ?`).run(plan.toTenants[index], from);
    });
  }
  rewriteRowText(db, table, plan, pairs, dryRun);
}

type SiteSets = { assetIds: string[]; imeis: string[] };

/** SQL that is true for a row of the moved site. Uses temp tables of the moved assets. */
function siteRowPredicate(table: TableInfo, plan: ScopeMovePlan): { sql: string; params: unknown[] } | null {
  const name = String(plan.siteName ?? "").trim().toLowerCase();
  const id = String(plan.siteId ?? "").trim();
  const token = scopeToken(plan.siteName ?? "");
  const siteValues = [...new Set([name, id.toLowerCase(), token].filter(Boolean))];
  const parts: string[] = [];
  const params: unknown[] = [];
  if (table.columns.has("site")) {
    parts.push(`lower(trim(site)) IN (${placeholders(siteValues.length)})`);
    params.push(...siteValues);
  }
  if (table.columns.has("site_id")) {
    parts.push("site_id = ?");
    params.push(id);
  }
  if (table.columns.has("imei")) parts.push("CAST(imei AS TEXT) IN (SELECT imei FROM temp.scope_move_imeis)");
  if (table.columns.has("asset_id") && table.name !== "assets") parts.push("CAST(asset_id AS TEXT) IN (SELECT id FROM temp.scope_move_assets)");
  if (!parts.length && table.columns.has("data")) {
    parts.push(
      `(CASE WHEN json_valid(data) THEN (
        lower(trim(json_extract(data, '$.site'))) IN (${placeholders(siteValues.length)})
        OR json_extract(data, '$.siteId') = ?
        OR lower(trim(json_extract(data, '$.siteName'))) IN (${placeholders(siteValues.length)})
        OR CAST(json_extract(data, '$.imei') AS TEXT) IN (SELECT imei FROM temp.scope_move_imeis)
      ) ELSE 0 END)`
    );
    params.push(...siteValues, id, ...siteValues);
  }
  if (!parts.length) return null;
  return { sql: `(${parts.join(" OR ")})`, params };
}

function moveSiteTable(db: ScopeMoveDb, table: TableInfo, plan: ScopeMovePlan, pairs: Array<[string, string]>, mover: Mover, dryRun: boolean, sets: SiteSets) {
  const inFrom = `tenant_id IN (${placeholders(plan.fromTenants.length)})`;
  const keyColumn = keyColumnOf(table);

  // Keyed stores: the key says which site a row belongs to; whole-database keys stay.
  if (keyColumn) {
    if (!table.hasRowid) return;
    const rows = db
      .prepare(`SELECT rowid AS loc, ${quote(keyColumn)} AS k FROM ${quote(table.name)} WHERE ${inFrom}`)
      .all(...plan.fromTenants) as Array<{ loc: number; k: string }>;
    const matched = rows.filter((row) => keyNamesSite(String(row.k ?? ""), plan.siteId ?? "", plan.siteName ?? ""));
    bump(mover, table.name, matched.length);
    logRows(mover, table.name, matched.map((row) => row.k));
    if (dryRun || !matched.length) return;
    const tenant = tenantCase(plan);
    const update = db.prepare(`UPDATE ${quote(table.name)} SET tenant_id = ${tenant.sql}, ${quote(keyColumn)} = ? WHERE rowid = ?`);
    for (const row of matched) update.run(...tenant.params, rewriteKeyTenant(String(row.k), pairs), row.loc);
    return;
  }

  const predicate = siteRowPredicate(table, plan);
  if (!predicate) return;
  const where = `${inFrom} AND ${predicate.sql}`;
  const whereParams = [...plan.fromTenants, ...predicate.params];

  if (table.name === "assets") {
    const assets = db.prepare(`SELECT id, data FROM assets WHERE ${where}`).all(...whereParams) as Array<{ id: string; data: string }>;
    for (const asset of assets) {
      sets.assetIds.push(String(asset.id));
      try {
        const imei = String(JSON.parse(String(asset.data ?? "{}"))?.imei ?? "").trim();
        if (imei) sets.imeis.push(imei);
      } catch {
        // An asset with unreadable data still moves; it just has no imei to follow.
      }
    }
    const insertAsset = db.prepare("INSERT INTO temp.scope_move_assets (id) VALUES (?)");
    for (const id of sets.assetIds) insertAsset.run(id);
    const insertImei = db.prepare("INSERT OR IGNORE INTO temp.scope_move_imeis (imei) VALUES (?)");
    for (const imei of sets.imeis) insertImei.run(imei);
  }

  const locators = table.hasRowid
    ? (db.prepare(`SELECT rowid AS loc FROM ${quote(table.name)} WHERE ${where}`).all(...whereParams) as Array<{ loc: number }>).map((row) => row.loc)
    : [];
  const count = table.hasRowid
    ? locators.length
    : Number((db.prepare(`SELECT COUNT(*) AS n FROM ${quote(table.name)} WHERE ${where}`).get(...whereParams) as any)?.n ?? 0);
  bump(mover, table.name, count);
  logRows(mover, table.name, locators);
  if (dryRun || !count) return;
  const tenant = tenantCase(plan);
  db.prepare(`UPDATE ${quote(table.name)} SET tenant_id = ${tenant.sql} WHERE ${where}`).run(...tenant.params, ...whereParams);
}

const publicPlan = (plan: ScopeMovePlan): Omit<ScopeMovePlan, "tree"> => {
  const { tree: _tree, ...rest } = plan;
  return rest;
};

/**
 * Preview (dryRun) or apply a move. Apply runs in one transaction: a failure anywhere,
 * including a row that already exists under the target's key, rolls everything back.
 */
export function runScopeMove(db: ScopeMoveDb, input: ScopeMoveRunInput): ScopeMoveRunResult {
  const region = String(input.region ?? "").trim().toLowerCase();
  if (!region) return { ok: false, status: 400, code: "missing_region", error: "region is required" };
  ensureScopeMoveSchema(db);

  const dryRun = Boolean(input.dryRun);
  if (!dryRun) db.exec("BEGIN IMMEDIATE");
  let tempCreated = false;
  try {
    const planned = planScopeMove(readTree(db, region), input.request, region);
    if (!planned.ok) {
      if (!dryRun) db.exec("ROLLBACK");
      return planned;
    }
    const plan = planned.plan;
    const pairs = tenantReplacementPairs(plan);
    const mover: Mover = { counts: {}, rows: {} };
    const sets: SiteSets = { assetIds: [], imeis: [] };

    db.exec("CREATE TEMP TABLE IF NOT EXISTS scope_move_assets (id TEXT)");
    db.exec("CREATE TEMP TABLE IF NOT EXISTS scope_move_imeis (imei TEXT PRIMARY KEY)");
    db.exec("DELETE FROM temp.scope_move_assets");
    db.exec("DELETE FROM temp.scope_move_imeis");
    tempCreated = true;

    for (const table of listTables(db)) {
      if (table.columns.has("tenant_id")) {
        if (plan.kind === "database") moveDatabaseTable(db, table, plan, pairs, mover, dryRun);
        // Site rights are planned from D1 (scopeMoveRbac.ts); a group scope's tenant_id is the group's, not the site's.
        else if (!table.name.startsWith("rbac_")) moveSiteTable(db, table, plan, pairs, mover, dryRun, sets);
      } else {
        moveKeyOnlyTable(db, table, plan, pairs, mover, dryRun);
      }
    }

    const total = Object.values(mover.counts).reduce((sum, value) => sum + value, 0);
    if (!dryRun) {
      const now = new Date().toISOString();
      db.prepare(
        "INSERT INTO operational_hierarchies (region_id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(region_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at"
      ).run(region, JSON.stringify(plan.tree), now);
      db.prepare(
        `INSERT INTO scope_moves (id, created_at, actor, kind, item_id, item_name, region, from_json, to_json, counts_json, rows_json, rbac_json, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        String(input.moveId ?? `move-${Date.now()}`),
        now,
        String(input.actor ?? ""),
        plan.kind,
        plan.itemId,
        plan.itemName,
        region,
        JSON.stringify({ ...plan.from, tenants: plan.fromTenants }),
        JSON.stringify({ ...plan.to, tenants: plan.toTenants }),
        JSON.stringify(mover.counts),
        JSON.stringify(mover.rows),
        input.rbac === undefined ? null : JSON.stringify(input.rbac),
        input.rbac === undefined ? "complete" : "rbac_pending"
      );
      db.exec("COMMIT");
    }
    return {
      ok: true,
      dryRun,
      ...(dryRun ? {} : { moveId: String(input.moveId ?? "") }),
      plan: publicPlan(plan),
      ...(dryRun ? {} : { tree: plan.tree }),
      counts: mover.counts,
      total
    };
  } catch (error) {
    if (!dryRun) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // Already rolled back by SQLite.
      }
    }
    const message = String((error as Error)?.message ?? error);
    const clash = /UNIQUE constraint failed/i.test(message);
    return {
      ok: false,
      status: clash ? 409 : 500,
      code: clash ? "target_rows_exist" : "move_failed",
      error: clash ? `Rows already exist under the target: ${message.replace(/^.*UNIQUE constraint failed:\s*/i, "")}` : message
    };
  } finally {
    if (tempCreated) {
      try {
        db.exec("DELETE FROM temp.scope_move_assets");
        db.exec("DELETE FROM temp.scope_move_imeis");
      } catch {
        // Temp tables vanish with the connection anyway.
      }
    }
  }
}

export type ScopeMoveLogRow = {
  id: string;
  createdAt: string;
  actor: string;
  kind: string;
  itemId: string;
  itemName: string;
  region: string;
  from: unknown;
  to: unknown;
  counts: Record<string, number>;
  rbac: unknown;
  status: string;
};

const parseJson = (value: unknown) => {
  try {
    return value == null ? null : JSON.parse(String(value));
  } catch {
    return null;
  }
};

export function readScopeMove(db: ScopeMoveDb, id: string): ScopeMoveLogRow | null {
  ensureScopeMoveSchema(db);
  const row = db
    .prepare("SELECT id, created_at, actor, kind, item_id, item_name, region, from_json, to_json, counts_json, rbac_json, status FROM scope_moves WHERE id = ?")
    .get(String(id ?? "")) as any;
  if (!row) return null;
  return {
    id: String(row.id),
    createdAt: String(row.created_at ?? ""),
    actor: String(row.actor ?? ""),
    kind: String(row.kind ?? ""),
    itemId: String(row.item_id ?? ""),
    itemName: String(row.item_name ?? ""),
    region: String(row.region ?? ""),
    from: parseJson(row.from_json),
    to: parseJson(row.to_json),
    counts: parseJson(row.counts_json) ?? {},
    rbac: parseJson(row.rbac_json),
    status: String(row.status ?? "")
  };
}

/** Status moves forward only: rbac_pending -> complete | reverted. */
export function setScopeMoveStatus(db: ScopeMoveDb, id: string, status: "complete" | "reverted"): boolean {
  ensureScopeMoveSchema(db);
  const result = db.prepare("UPDATE scope_moves SET status = ? WHERE id = ? AND status = 'rbac_pending'").run(status, String(id ?? ""));
  return Number(result.changes ?? 0) > 0;
}
