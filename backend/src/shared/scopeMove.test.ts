import { createRequire } from "node:module";
import { beforeEach, describe, expect, it } from "vitest";
import { keyNamesSite, planScopeMove, rewriteKeyTenant, tenantReplacementPairs, type ScopeMoveTree } from "./scopeMove";
import { readScopeMove, runScopeMove, setScopeMoveStatus } from "./scopeMoveStore";
import { planRbacMove, restoreFromSnapshot, type RbacSnapshot } from "./scopeMoveRbac";
import { GROUP_SCOPES_TABLE_SQL } from "./securityGroupAccess";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

const tree = (): ScopeMoveTree => ({
  dealers: [
    {
      id: "d1",
      name: "Dealer One",
      organisations: [
        {
          id: "o1",
          name: "Org One",
          databases: [
            { id: "db1", name: "Fleet", sites: [{ id: "s1", name: "Kampala Depot" }, { id: "s2", name: "Jinja" }] },
            { id: "db2", name: "Other", sites: [{ id: "s3", name: "Mbale" }] }
          ]
        },
        { id: "o2", name: "Org Two", databases: [{ id: "db3", name: "Fleet B", sites: [{ id: "s4", name: "Jinja" }] }] }
      ]
    },
    { id: "d2", name: "Dealer Two", organisations: [{ id: "o3", name: "Org Three", databases: [{ id: "db4", name: "Fleet", sites: [] }] }] }
  ]
});

const SRC = "d1:o1:db1";
const DST = "d1:o1:db2";

describe("planScopeMove rules", () => {
  it("moves a site to another database and keeps its id and name", () => {
    const result = planScopeMove(tree(), { kind: "site", id: "s1", targetId: "db2" }, "us");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.fromTenants).toEqual([SRC]);
    expect(result.plan.toTenants).toEqual([DST]);
    const dbs = result.plan.tree.dealers![0].organisations![0].databases!;
    expect(dbs[0].sites!.map((site) => site.id)).toEqual(["s2"]);
    expect(dbs[1].sites!.map((site) => site.id)).toEqual(["s3", "s1"]);
  });

  it("refuses a site move into its own database, a name clash, unknown ids and duplicated ids", () => {
    expect(planScopeMove(tree(), { kind: "site", id: "s1", targetId: "db1" }, "us")).toMatchObject({ ok: false, code: "same_place" });
    expect(planScopeMove(tree(), { kind: "site", id: "s2", targetId: "db3" }, "us")).toMatchObject({ ok: false, code: "name_clash", status: 409 });
    expect(planScopeMove(tree(), { kind: "site", id: "nope", targetId: "db2" }, "us")).toMatchObject({ ok: false, status: 404 });
    expect(planScopeMove(tree(), { kind: "site", id: "s1", targetId: "nope" }, "us")).toMatchObject({ ok: false, code: "target_not_found" });
    const doubled = tree();
    doubled.dealers![1].organisations![0].databases![0].sites!.push({ id: "s1", name: "Copy" });
    expect(planScopeMove(doubled, { kind: "site", id: "s1", targetId: "db2" }, "us")).toMatchObject({ ok: false, code: "duplicate_id" });
  });

  it("moves a database to another organisation with all its sites, and the data key follows the path", () => {
    const result = planScopeMove(tree(), { kind: "database", id: "db2", targetId: "o3" }, "us");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.toTenants).toEqual(["d2:o3:db2"]);
    expect(result.plan.sites).toEqual([{ id: "s3", name: "Mbale" }]);
    expect(result.plan.tree.dealers![1].organisations![0].databases!.map((db) => db.id)).toEqual(["db4", "db2"]);
  });

  it("refuses a database move onto a same-named database or into its own organisation", () => {
    expect(planScopeMove(tree(), { kind: "database", id: "db1", targetId: "o3" }, "us")).toMatchObject({ ok: false, code: "name_clash" });
    expect(planScopeMove(tree(), { kind: "database", id: "db1", targetId: "o1" }, "us")).toMatchObject({ ok: false, code: "same_place" });
  });

  it("uses both stored key forms outside the default region", () => {
    const result = planScopeMove(tree(), { kind: "site", id: "s1", targetId: "db2" }, "za");
    expect(result.ok && result.plan.fromTenants).toEqual([SRC, `region:za:${SRC}`]);
  });
});

describe("key rewrites", () => {
  const pairs = tenantReplacementPairs({ fromTenants: ["a:b:c"], toTenants: ["x:y:c"] });

  it("matches whole key segments only", () => {
    expect(rewriteKeyTenant("hierarchy:assign:a:b:c", pairs)).toBe("hierarchy:assign:x:y:c");
    expect(rewriteKeyTenant("hierarchy:assign:a:b:c2", pairs)).toBe("hierarchy:assign:a:b:c2");
    expect(rewriteKeyTenant("libraries:notification:tenant:a_b_c:site:depot", pairs)).toBe("libraries:notification:tenant:x_y_c:site:depot");
    expect(rewriteKeyTenant("region:za:a:b:c:settings", pairs)).toBe("region:za:x:y:c:settings");
  });

  it("finds keys of a site by id or name token", () => {
    expect(keyNamesSite("libraries:location:tenant:a_b_c:site:kampala_depot", "s1", "Kampala Depot")).toBe(true);
    expect(keyNamesSite("vivi:infohub:a:b:c:user1:s1", "s1", "Kampala Depot")).toBe(true);
    expect(keyNamesSite("libraries:location:tenant:a_b_c:site:jinja", "s1", "Kampala Depot")).toBe(false);
  });
});

const createStore = () => {
  const db = new DatabaseSync(":memory:") as any;
  db.exec(`
    CREATE TABLE operational_hierarchies (region_id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE assets (id TEXT, tenant_id TEXT, data TEXT, updated_at TEXT, PRIMARY KEY (id, tenant_id));
    CREATE TABLE bindings (id TEXT, tenant_id TEXT NOT NULL, type TEXT, data TEXT, updated_at TEXT, PRIMARY KEY (id, tenant_id, type));
    CREATE TABLE telemetry_events (id TEXT, tenant_id TEXT, type TEXT, asset_id TEXT, imei TEXT, created_at TEXT, data TEXT, PRIMARY KEY (id, tenant_id));
    CREATE TABLE alerts (id TEXT, tenant_id TEXT, data TEXT, updated_at TEXT, PRIMARY KEY (id, tenant_id));
    CREATE TABLE report_archives (report_id TEXT, tenant_id TEXT NOT NULL, site TEXT, PRIMARY KEY (report_id, tenant_id));
    CREATE TABLE site_asset_seq (site TEXT NOT NULL, tenant_id TEXT NOT NULL, next_seq INTEGER, PRIMARY KEY (site, tenant_id));
    CREATE TABLE device_reporting_settings (tenant_id TEXT PRIMARY KEY, data TEXT, updated_at TEXT);
    CREATE TABLE kv_store (k TEXT, tenant_id TEXT, data TEXT, updated_at TEXT, PRIMARY KEY (k, tenant_id));
    CREATE TABLE worker_kv (k TEXT PRIMARY KEY, value TEXT, encoding TEXT, metadata TEXT, expiration INTEGER, updated_at TEXT);
  `);
  db.prepare("INSERT INTO operational_hierarchies VALUES ('us', ?, '')").run(JSON.stringify(tree()));
  const put = (sql: string, ...params: unknown[]) => db.prepare(sql).run(...params);
  const asset = (id: string, tenant: string, site: string, imei: string) =>
    put("INSERT INTO assets VALUES (?, ?, ?, '')", id, tenant, JSON.stringify({ id, site, imei, tenantId: tenant }));
  asset("a1", SRC, "Kampala Depot", "111");
  asset("a2", SRC, "Jinja", "222");
  asset("a3", DST, "Mbale", "333");
  asset("x1", "d1:o1:db1x", "Kampala Depot", "999");
  put("INSERT INTO bindings VALUES ('b1', ?, 'devices', ?, '')", SRC, JSON.stringify({ site: "kampala depot" }));
  put("INSERT INTO bindings VALUES ('b2', ?, 'devices', ?, '')", SRC, JSON.stringify({ site: "Jinja" }));
  put("INSERT INTO telemetry_events VALUES ('e1', ?, 'pos', 'a1', '111', '', '{}')", SRC);
  put("INSERT INTO telemetry_events VALUES ('e2', ?, 'pos', 'a2', '222', '', '{}')", SRC);
  put("INSERT INTO alerts VALUES ('al1', ?, ?, '')", SRC, JSON.stringify({ imei: 111 }));
  put("INSERT INTO alerts VALUES ('al2', ?, ?, '')", SRC, JSON.stringify({ imei: "222" }));
  put("INSERT INTO report_archives VALUES ('r1', ?, 'Kampala Depot')", SRC);
  put("INSERT INTO site_asset_seq VALUES ('kampala depot', ?, 4)", SRC);
  put("INSERT INTO device_reporting_settings VALUES (?, '{}', '')", SRC);
  put("INSERT INTO kv_store VALUES ('libraries:location:tenant:d1_o1_db1:site:kampala_depot', ?, '{}', '')", SRC);
  put("INSERT INTO kv_store VALUES ('libraries:location:tenant:d1_o1_db1:site:jinja', ?, '{}', '')", SRC);
  put("INSERT INTO worker_kv (k, value) VALUES ('hierarchy:assign:d1:o1:db1', ?)", JSON.stringify({ tenantId: SRC }));
  put("INSERT INTO worker_kv (k, value) VALUES ('vivi:infohub:d1:o1:db1:u1:kampala_depot', '{}')");
  put("INSERT INTO worker_kv (k, value) VALUES ('hierarchy:assign:d1:o1:db1x', '{}')");
  return db;
};

const tenantOf = (db: any, table: string, where: string, ...params: unknown[]) =>
  (db.prepare(`SELECT tenant_id AS t FROM ${table} WHERE ${where}`).get(...params) as any)?.t;
const keys = (db: any, table: string) => (db.prepare(`SELECT k FROM ${table} ORDER BY k`).all() as any[]).map((row) => row.k);
const storedTree = (db: any) => JSON.parse((db.prepare("SELECT data FROM operational_hierarchies").get() as any).data);

describe("runScopeMove on the store", () => {
  let db: any;
  beforeEach(() => {
    db = createStore();
  });

  it("previews a site move without changing anything", () => {
    const result = runScopeMove(db, { request: { kind: "site", id: "s1", targetId: "db2" }, region: "us", dryRun: true });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.counts).toEqual({
      assets: 1,
      bindings: 1,
      telemetry_events: 1,
      alerts: 1,
      report_archives: 1,
      site_asset_seq: 1,
      kv_store: 1,
      worker_kv: 1
    });
    expect(tenantOf(db, "assets", "id = 'a1'")).toBe(SRC);
    expect(storedTree(db).dealers[0].organisations[0].databases[0].sites).toHaveLength(2);
  });

  it("moves a site with everything attached and leaves the rest of the database alone", () => {
    const result = runScopeMove(db, { request: { kind: "site", id: "s1", targetId: "db2" }, region: "us", dryRun: false, moveId: "m1", actor: "admin@x" });
    expect(result.ok).toBe(true);
    for (const [table, where] of [
      ["assets", "id = 'a1'"],
      ["bindings", "id = 'b1'"],
      ["telemetry_events", "id = 'e1'"],
      ["alerts", "id = 'al1'"],
      ["report_archives", "report_id = 'r1'"],
      ["site_asset_seq", "site = 'kampala depot'"]
    ]) {
      expect(tenantOf(db, table, where), table).toBe(DST);
    }
    for (const [table, where] of [
      ["assets", "id = 'a2'"],
      ["bindings", "id = 'b2'"],
      ["telemetry_events", "id = 'e2'"],
      ["alerts", "id = 'al2'"],
      ["device_reporting_settings", "1 = 1"]
    ]) {
      expect(tenantOf(db, table, where), table).toBe(SRC);
    }
    expect(tenantOf(db, "assets", "id = 'x1'")).toBe("d1:o1:db1x");
    expect(keys(db, "kv_store")).toEqual([
      "libraries:location:tenant:d1_o1_db1:site:jinja",
      "libraries:location:tenant:d1_o1_db2:site:kampala_depot"
    ]);
    expect(tenantOf(db, "kv_store", "k LIKE '%kampala%'")).toBe(DST);
    expect(keys(db, "worker_kv")).toContain("vivi:infohub:d1:o1:db2:u1:kampala_depot");
    expect(keys(db, "worker_kv")).toContain("hierarchy:assign:d1:o1:db1");
    const dbs = storedTree(db).dealers[0].organisations[0].databases;
    expect(dbs[1].sites.map((site: any) => site.id)).toEqual(["s3", "s1"]);
    expect(readScopeMove(db, "m1")).toMatchObject({ kind: "site", itemId: "s1", status: "complete", actor: "admin@x" });
  });

  it("moves a database: every row and key under the old path follows, other databases untouched", () => {
    const result = runScopeMove(db, { request: { kind: "database", id: "db1", targetId: "o2" }, region: "us", dryRun: false, moveId: "m2", rbac: { statements: [] } });
    // db3 in o2 is named "Fleet B", so "Fleet" may move there.
    expect(result.ok).toBe(true);
    const next = "d1:o2:db1";
    expect(tenantOf(db, "assets", "id = 'a1'")).toBe(next);
    expect(tenantOf(db, "assets", "id = 'a2'")).toBe(next);
    expect(tenantOf(db, "device_reporting_settings", "1 = 1")).toBe(next);
    expect(tenantOf(db, "assets", "id = 'x1'")).toBe("d1:o1:db1x");
    expect(JSON.parse((db.prepare("SELECT data FROM assets WHERE id = 'a1'").get() as any).data).tenantId).toBe(next);
    expect(keys(db, "kv_store")).toEqual([
      "libraries:location:tenant:d1_o2_db1:site:jinja",
      "libraries:location:tenant:d1_o2_db1:site:kampala_depot"
    ]);
    expect(keys(db, "worker_kv")).toEqual([
      "hierarchy:assign:d1:o1:db1x",
      "hierarchy:assign:d1:o2:db1",
      "vivi:infohub:d1:o2:db1:u1:kampala_depot"
    ]);
    expect(JSON.parse((db.prepare("SELECT value FROM worker_kv WHERE k = 'hierarchy:assign:d1:o2:db1'").get() as any).value).tenantId).toBe(next);
    expect(storedTree(db).dealers[0].organisations[1].databases.map((item: any) => item.id)).toEqual(["db3", "db1"]);
    expect(readScopeMove(db, "m2")?.status).toBe("rbac_pending");
    expect(setScopeMoveStatus(db, "m2", "complete")).toBe(true);
    expect(setScopeMoveStatus(db, "m2", "reverted")).toBe(false);
  });

  it("changes nothing when a row already exists under the target", () => {
    db.prepare("INSERT INTO assets VALUES ('a1', ?, '{}', '')").run(DST);
    const before = storedTree(db);
    const result = runScopeMove(db, { request: { kind: "site", id: "s1", targetId: "db2" }, region: "us", dryRun: false, moveId: "m3" });
    expect(result).toMatchObject({ ok: false, status: 409, code: "target_rows_exist" });
    expect(storedTree(db)).toEqual(before);
    expect(tenantOf(db, "bindings", "id = 'b1'")).toBe(SRC);
    expect(keys(db, "kv_store")).toContain("libraries:location:tenant:d1_o1_db1:site:kampala_depot");
    expect(readScopeMove(db, "m3")).toBeNull();
  });

  it("moving back restores the site and its rows", () => {
    expect(runScopeMove(db, { request: { kind: "site", id: "s1", targetId: "db2" }, region: "us", dryRun: false, moveId: "m4" }).ok).toBe(true);
    expect(runScopeMove(db, { request: { kind: "site", id: "s1", targetId: "db1" }, region: "us", dryRun: false, moveId: "m5" }).ok).toBe(true);
    expect(tenantOf(db, "assets", "id = 'a1'")).toBe(SRC);
    expect(tenantOf(db, "alerts", "id = 'al1'")).toBe(SRC);
    expect(keys(db, "kv_store")).toContain("libraries:location:tenant:d1_o1_db1:site:kampala_depot");
  });
});

const rbacDb = () => {
  const db = new DatabaseSync(":memory:") as any;
  db.exec(`
    CREATE TABLE rbac_user_tenants (tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (tenant_id, user_id));
    CREATE TABLE rbac_user_sites (tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, site_id TEXT NOT NULL, site_name TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (tenant_id, user_id, site_id));
    CREATE TABLE rbac_user_roles (tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, role_id TEXT NOT NULL, PRIMARY KEY (tenant_id, user_id, role_id));
    ${GROUP_SCOPES_TABLE_SQL};
  `);
  return db;
};

const sitePlan = () => {
  const planned = planScopeMove(tree(), { kind: "site", id: "s1", targetId: "db2" }, "us");
  if (!planned.ok) throw new Error("plan failed");
  return planned.plan;
};

const snapshotOf = (db: any): RbacSnapshot => ({
  userTenants: db.prepare("SELECT tenant_id, user_id, created_at FROM rbac_user_tenants").all(),
  userSites: db.prepare("SELECT tenant_id, user_id, site_id, site_name, created_at, updated_at FROM rbac_user_sites").all(),
  userRoles: db.prepare("SELECT tenant_id, user_id, role_id FROM rbac_user_roles").all(),
  groupScopes: db.prepare("SELECT tenant_id, group_id, scope_id, site_id, site_name, role_id, created_at FROM rbac_group_scopes").all()
});

const run = (db: any, statements: Array<{ sql: string; params: unknown[] }>) => {
  for (const statement of statements) db.prepare(statement.sql).run(...statement.params);
};

const rows = (db: any, sql: string) => (db.prepare(sql).all() as any[]).map((row) => Object.values(row).join("|")).sort();

describe("user rights on a site move", () => {
  it("carries each kind of user correctly and never widens anyone's access", () => {
    const db = rbacDb();
    const t = (tenant: string, user: string) => db.prepare("INSERT INTO rbac_user_tenants VALUES (?, ?, 'then')").run(tenant, user);
    const s = (tenant: string, user: string, site: string) => db.prepare("INSERT INTO rbac_user_sites VALUES (?, ?, ?, ?, 'then', 'then')").run(tenant, user, site, site);
    const r = (tenant: string, user: string, role: string) => db.prepare("INSERT INTO rbac_user_roles VALUES (?, ?, ?)").run(tenant, user, role);
    // only: limited to the moved site.  multi: limited to s1 and s2.  whole: whole source.
    // both: whole source and whole target.  limitedDst: whole source, limited to s3 in the target.  dstOnly: target only.
    t(SRC, "only"); s(SRC, "only", "s1"); r(SRC, "only", "viewer");
    t(SRC, "multi"); s(SRC, "multi", "s1"); s(SRC, "multi", "s2"); r(SRC, "multi", "viewer");
    t(SRC, "whole"); r(SRC, "whole", "manager");
    t(SRC, "both"); t(DST, "both"); r(DST, "both", "admin");
    t(SRC, "limitedDst"); t(DST, "limitedDst"); s(DST, "limitedDst", "s3"); r(DST, "limitedDst", "viewer");
    t(DST, "dstOnly"); s(DST, "dstOnly", "s3");
    db.prepare("INSERT INTO rbac_group_scopes VALUES ('g', 'G1', ?, 's1', 'Kampala Depot', 'viewer', 'then')").run(SRC);
    db.prepare("INSERT INTO rbac_group_scopes VALUES ('g', 'G2', ?, '', NULL, 'manager', 'then')").run(SRC);

    const before = snapshotOf(db);
    const plan = planRbacMove(sitePlan(), { snapshot: before, now: "now" });
    run(db, plan.statements);

    expect(rows(db, "SELECT tenant_id, user_id FROM rbac_user_tenants")).toEqual(
      [`${DST}|both`, `${DST}|dstOnly`, `${DST}|limitedDst`, `${DST}|multi`, `${DST}|only`, `${DST}|whole`, `${SRC}|both`, `${SRC}|limitedDst`, `${SRC}|multi`, `${SRC}|whole`].sort()
    );
    expect(rows(db, "SELECT tenant_id, user_id, site_id FROM rbac_user_sites")).toEqual(
      [`${DST}|dstOnly|s3`, `${DST}|limitedDst|s1`, `${DST}|limitedDst|s3`, `${DST}|multi|s1`, `${DST}|only|s1`, `${DST}|whole|s1`, `${SRC}|multi|s2`].sort()
    );
    // Roles follow into the target only where the user had none there.
    expect(rows(db, "SELECT tenant_id, user_id, role_id FROM rbac_user_roles")).toEqual(
      [`${DST}|both|admin`, `${DST}|limitedDst|viewer`, `${DST}|multi|viewer`, `${DST}|only|viewer`, `${DST}|whole|manager`, `${SRC}|multi|viewer`, `${SRC}|whole|manager`].sort()
    );
    expect(rows(db, "SELECT group_id, scope_id, site_id, role_id FROM rbac_group_scopes")).toEqual(
      [`G1|${DST}|s1|viewer`, `G2|${DST}|s1|manager`, `G2|${SRC}||manager`].sort()
    );
    expect(plan.summary).toMatchObject({ usersRemovedFromSource: 1, groupPlaces: 2 });

    // The restore statements put every row back exactly.
    run(db, restoreFromSnapshot(sitePlan(), before));
    expect(snapshotOf(db)).toEqual(before);
  });

  it("re-keys every rights table on a database move, and back", () => {
    const planned = planScopeMove(tree(), { kind: "database", id: "db1", targetId: "o2" }, "us");
    if (!planned.ok) throw new Error("plan failed");
    const plan = planRbacMove(planned.plan, { databaseCounts: { rbac_user_tenants: 3 } });
    expect(plan.statements).toContainEqual({ sql: "UPDATE rbac_user_tenants SET tenant_id = ?1 WHERE tenant_id = ?2", params: ["d1:o2:db1", SRC] });
    expect(plan.statements).toContainEqual({ sql: "UPDATE rbac_group_scopes SET scope_id = ?1 WHERE scope_id = ?2", params: ["d1:o2:db1", SRC] });
    expect(plan.restore).toContainEqual({ sql: "UPDATE rbac_user_tenants SET tenant_id = ?1 WHERE tenant_id = ?2", params: [SRC, "d1:o2:db1"] });
    expect(plan.summary.usersMoved).toBe(3);
  });
});
