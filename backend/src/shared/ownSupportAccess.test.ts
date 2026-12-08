import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import worker from "../worker";
import { keepsOwnSupport } from "./rightsTenant";
import { channelNumbers } from "./trackerax/commission";
import { runWorker, type WorkerRunOptions } from "./trackerax/workerTestSupport";

// Vitest cannot import node:sqlite by name yet.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
type Database = InstanceType<typeof DatabaseSync>;

/** Real Worker, real SQL: what a signed-in user sees of a database that was given to them. */
const [HOME, GIVEN, OTHER, MOVED] = ["d:o:home", "d:o:given", "x:y:other", "old:o:home2"];
const ASSETS = ["North", "South", "East"].map((site) => ({ id: site, registration: site, site }));

const database = () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE rbac_roles (id TEXT, tenant_id TEXT, name TEXT, role_level INTEGER);
    CREATE TABLE rbac_user_roles (tenant_id TEXT, user_id TEXT, role_id TEXT);
    CREATE TABLE rbac_user_groups (tenant_id TEXT, user_id TEXT, group_id TEXT);
    CREATE TABLE rbac_group_roles (tenant_id TEXT, group_id TEXT, role_id TEXT);
    CREATE TABLE rbac_user_tenants (tenant_id TEXT, user_id TEXT);
    CREATE TABLE rbac_user_sites (tenant_id TEXT, user_id TEXT, site_id TEXT, site_name TEXT);
    CREATE TABLE rbac_role_permissions (tenant_id TEXT, role_id TEXT, page_path TEXT, can_view INTEGER, can_edit INTEGER, can_delete INTEGER);`);
  for (const tenant of [HOME, GIVEN, OTHER, MOVED]) {
    for (const [name, level, page] of [["Own Support", 20, "/Control/config/libraries"], ["Basic User", 90, "/Track/live"]] as const) {
      db.prepare("INSERT INTO rbac_roles VALUES (?,?,?,?)").run(`${tenant}|${name}`, tenant, name, level);
      db.prepare("INSERT INTO rbac_role_permissions VALUES (?,?,?,1,1,0)").run(tenant, `${tenant}|${name}`, page);
    }
  }
  const give = (tenant: string, role?: string, sites: string[] = []) => {
    db.prepare("INSERT INTO rbac_user_tenants VALUES (?,'u')").run(tenant);
    if (role) db.prepare("INSERT INTO rbac_user_roles VALUES (?,'u',?)").run(tenant, `${tenant}|${role}`);
    for (const site of sites) db.prepare("INSERT INTO rbac_user_sites VALUES (?,'u',?,?)").run(tenant, site, site);
  };
  const role = (tenant: string, name: string) => db.prepare("INSERT INTO rbac_user_roles VALUES (?,'u',?)").run(tenant, `${tenant}|${name}`);
  return { db, give, role };
};

/** Cloudflare keeps the sign-in accounts only (rbac_users). This stand-in has none and stores nothing. */
const accounts = {
  prepare: () => {
    const statement = { bind: () => statement, all: async () => ({ results: [] }), first: async () => null, run: async () => ({ success: true, meta: { changes: 0 } }) };
    return statement;
  },
  batch: async () => [],
  exec: async () => ({ count: 0, duration: 0 })
};

let session = 0;
/** A new session each time: the Worker remembers rights for three seconds. */
const as = (db: Database, tenant: string, options: Partial<WorkerRunOptions> & { path: string }) => {
  const token = `session-${++session}`;
  return runWorker(worker, {
    host: "us.vivitelematics.ca",
    headers: { "x-api-key": token, "x-tenant-id": tenant },
    storedValues: { [`auth:userSession:${token}`]: JSON.stringify({ userId: "u", region: "us" }) },
    env: { VIVI_D1: accounts },
    assets: ASSETS.map((row) => ({ ...row })),
    sqlRows: (sql, params) => (/^\s*SELECT/i.test(sql) && /rbac_(roles|user_roles|user_groups|user_tenants|user_sites|role_permissions)/.test(sql) && !/rbac_users/.test(sql) ? db.prepare(sql).all(...(params as string[])) : undefined),
    ...options
  });
};
const sites = async (db: Database, tenant: string) => {
  const result = await as(db, tenant, { path: "/d1/assets" });
  return result.status === 200 ? result.body.assets.map((row: any) => row.site) : result.status;
};

describe("people above a site see what is saved on it", () => {
  it("shows Own Support every site of a database they were given without the role", async () => {
    const { db, give } = database();
    give(HOME, "Own Support");
    give(GIVEN, undefined, ["North"]);
    expect(await sites(db, GIVEN)).toEqual(["North", "South", "East"]);
  });

  it("also when the role stayed at the old address of a moved database", async () => {
    const { db, give, role } = database();
    role(MOVED, "Own Support");
    give(GIVEN, undefined, ["North"]);
    expect(await sites(db, GIVEN)).toEqual(["North", "South", "East"]);
  });

  it("opens no database that was not given, and leaves a smaller role as it is", async () => {
    const { db, give } = database();
    give(HOME, "Own Support");
    give(GIVEN, "Basic User", ["North"]);
    expect(await sites(db, OTHER)).toBe(403);
    expect(await sites(db, GIVEN)).toEqual(["North"]);
  });

  it("keeps ordinary users on their own sites", async () => {
    const { db, give } = database();
    give(HOME, "Basic User");
    give(GIVEN, undefined, ["North"]);
    expect(await sites(db, GIVEN)).toEqual(["North"]);
  });

  it("stays on the chosen database and gives the pages of its own Own Support role", async () => {
    const { db, give } = database();
    give(HOME, "Own Support");
    give(GIVEN, undefined, ["North"]);
    const me = await as(db, GIVEN, { path: "/auth/me" });
    expect(me.body).toMatchObject({ tenantId: GIVEN, principal: { isOwnSupport: true, roleNames: ["Own Support"] } });
    expect(me.body.permissions.rows).toContainEqual({ pagePath: "/Control/config/libraries", view: true, edit: true, delete: false });
    expect(me.body.permissions.rows.every((row: any) => row.pagePath.startsWith("/Control/config/libraries"))).toBe(true);
  });
});

describe("rules", () => {
  it("needs the grant, the role elsewhere and no role here", () => {
    const base = { tenantId: GIVEN, hasRoleHere: false, grantedTenants: [GIVEN], ownSupportTenants: [HOME] };
    expect(keepsOwnSupport(base)).toBe(true);
    expect(keepsOwnSupport({ ...base, grantedTenants: ["d:o"] })).toBe(true);
    expect(keepsOwnSupport({ ...base, hasRoleHere: true })).toBe(false);
    expect(keepsOwnSupport({ ...base, grantedTenants: [HOME, `${GIVEN}:x`] })).toBe(false);
    expect(keepsOwnSupport({ ...base, ownSupportTenants: [] })).toBe(false);
  });

  it("reads camera channels however they are written", () => {
    for (const value of [[1, 2], ["1", "2"], "[1,2]", "1,2"]) expect(channelNumbers(value)).toEqual([1, 2]);
    for (const value of [null, undefined, {}, "", [0, 9, "x"]]) expect(channelNumbers(value)).toEqual([]);
  });
});
