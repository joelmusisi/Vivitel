import { createRequire } from "node:module";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../worker";
import { GROUP_SCOPES_TABLE_SQL } from "./securityGroupAccess";
import { runWorker, type WorkerRunOptions } from "./trackerax/workerTestSupport";
import { toPositionalSql } from "./vpsWorkerStorage";

// Vitest cannot import node:sqlite by name yet.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

/** Real Worker, real SQL: what a security group opens, and who may change it. */
const [HOME, SECOND, OTHER] = ["d:o:home", "d:o:second", "x:y:other"];
const [USERS, GROUPS, LIVE] = ["/Control/user-admin/users", "/Control/user-admin/security-groups", "/Track/live"];
const site = (name: string) => ({ id: `id-${name}`, name });
const tree = () => ({
  dealers: [
    {
      id: "d",
      name: "Dealer D",
      organisations: [
        {
          id: "o",
          name: "Org O",
          databases: [
            { id: "home", name: "Home", sites: [site("North"), site("South")] },
            { id: "second", name: "Second", sites: [site("East"), site("West")] }
          ]
        }
      ]
    },
    { id: "x", name: "Dealer X", organisations: [{ id: "y", name: "Org Y", databases: [{ id: "other", name: "Other", sites: [site("Far")] }] }] }
  ]
});

let db: InstanceType<typeof DatabaseSync>;
let hierarchy: ReturnType<typeof tree>;
let session = 0;

const run = (sql: string, ...params: string[]) => db.prepare(sql).run(...params);
const sql = (text: string, values: unknown[]) => {
  const { sql: statement, params } = toPositionalSql(text, values);
  const prepared = db.prepare(statement);
  if (/^\s*SELECT/i.test(statement)) return prepared.all(...(params as string[]));
  prepared.run(...(params as string[]));
  return [];
};

/** Cloudflare keeps the accounts. Here they sit in the same test database. */
const accounts = {
  prepare: (text: string) => {
    let values: unknown[] = [];
    const statement: any = {
      bind: (...next: unknown[]) => ((values = next), statement),
      all: async () => ({ results: sql(text, values) }),
      first: async () => sql(text, values)[0] ?? null,
      run: async () => (sql(text, values), { success: true, meta: { changes: 1 } })
    };
    return statement;
  },
  batch: async (list: any[]) => Promise.all(list.map((item) => item.run())),
  exec: async () => ({ count: 0, duration: 0 })
};

/** A new session each time: the Worker remembers rights for three seconds. */
const as = (userId: string, tenant: string, path: string, options: Partial<WorkerRunOptions> = {}) => {
  const token = `group-session-${++session}`;
  return runWorker(worker, {
    path,
    host: "us.vivitelematics.ca",
    headers: { "x-api-key": token, "x-tenant-id": tenant },
    storedValues: {
      "migration:rbac-to-vps:v1": "{}",
      [`auth:userSession:${token}`]: JSON.stringify({ userId, region: "us" })
    },
    env: { VIVI_D1: accounts },
    hierarchy,
    assets: (({ [HOME]: ["North", "South"], [SECOND]: ["East", "West"], [OTHER]: ["Far"] }) as Record<string, string[]>)[tenant].map((name) => ({ id: name, registration: name, site: name })),
    sqlRows: (text, params) => (/rbac_/.test(text) ? sql(text, params) : undefined),
    ...options
  });
};
const sites = async (userId: string, tenant: string) => {
  const result = await as(userId, tenant, "/d1/assets");
  return result.status === 200 ? result.body.assets.map((row: any) => row.site) : result.status;
};
const role = (tenant: string, name: string) => `${tenant}|${name}`;
const saveGroup = (by: string, body: Record<string, unknown>, method = "POST") => as(by, HOME, "/rbac/security-groups", { method, body });
const place = (scopeId: string, name: string, siteId = "") => ({ scopeId, siteId, roleIds: [role(HOME, name)] });
const treeSites = (body: any) => body.dealers.flatMap((d: any) => d.organisations.flatMap((o: any) => o.databases.flatMap((b: any) => b.sites.map((s: any) => s.name))));

beforeEach(() => {
  hierarchy = tree();
  db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE rbac_users (id TEXT PRIMARY KEY, name TEXT, email TEXT UNIQUE, password_hash TEXT, status TEXT, created_at TEXT, updated_at TEXT, last_login_at TEXT, created_by_user_id TEXT, rights_updated_at TEXT);
    CREATE TABLE rbac_roles (id TEXT PRIMARY KEY, tenant_id TEXT, name TEXT, description TEXT, status TEXT, created_at TEXT, updated_at TEXT, role_level INTEGER, standard_role_key TEXT, is_system INTEGER, UNIQUE (tenant_id, name));
    CREATE TABLE rbac_security_groups (id TEXT PRIMARY KEY, tenant_id TEXT, name TEXT, description TEXT, status TEXT, created_at TEXT, updated_at TEXT, UNIQUE (tenant_id, name));
    CREATE TABLE rbac_user_roles (tenant_id TEXT, user_id TEXT, role_id TEXT, PRIMARY KEY (tenant_id, user_id, role_id));
    CREATE TABLE rbac_user_groups (tenant_id TEXT, user_id TEXT, group_id TEXT, PRIMARY KEY (tenant_id, user_id, group_id));
    CREATE TABLE rbac_group_roles (tenant_id TEXT, group_id TEXT, role_id TEXT, PRIMARY KEY (tenant_id, group_id, role_id));
    CREATE TABLE rbac_user_tenants (tenant_id TEXT, user_id TEXT, created_at TEXT, PRIMARY KEY (tenant_id, user_id));
    CREATE TABLE rbac_user_sites (tenant_id TEXT, user_id TEXT, site_id TEXT, site_name TEXT, created_at TEXT, updated_at TEXT, PRIMARY KEY (tenant_id, user_id, site_id));
    CREATE TABLE rbac_role_permissions (tenant_id TEXT, role_id TEXT, page_path TEXT, can_view INTEGER, can_edit INTEGER, can_delete INTEGER, PRIMARY KEY (tenant_id, role_id, page_path));
    CREATE TABLE rbac_user_regions (user_id TEXT, region TEXT, created_at TEXT, PRIMARY KEY (user_id, region));
    ${GROUP_SCOPES_TABLE_SQL};`);
  for (const id of ["boss", "member", "manager"]) run("INSERT INTO rbac_users (id, name, email, status, updated_at) VALUES (?,?,?,'active','')", id, id, `${id}@test.com`);
  for (const tenant of [HOME, SECOND, OTHER]) {
    for (const [name, level, pages] of [
      ["Admin", "10", [USERS, GROUPS, LIVE]],
      ["Database Support", "40", [USERS, GROUPS, LIVE]],
      ["Viewer", "90", [LIVE]]
    ] as Array<[string, string, string[]]>) {
      run("INSERT INTO rbac_roles (id, tenant_id, name, status, role_level) VALUES (?,?,?,'active',?)", role(tenant, name), tenant, name, level);
      for (const page of pages) run("INSERT INTO rbac_role_permissions VALUES (?,?,?,1,1,1)", tenant, role(tenant, name), page);
    }
  }
  for (const [user, tenant, name] of [["boss", HOME, "Admin"], ["boss", SECOND, "Admin"], ["manager", HOME, "Database Support"]]) {
    run("INSERT INTO rbac_user_tenants VALUES (?,?,'')", tenant, user);
    run("INSERT INTO rbac_user_roles VALUES (?,?,?)", tenant, user, role(tenant, name));
  }
});

describe("a security group holds the access of its members", () => {
  it("opens one site, with the role given there, and nothing else", async () => {
    expect((await saveGroup("boss", { name: "East", permissions: [place(SECOND, "Viewer", "id-East")], userIds: ["member"] })).status).toBe(200);
    expect(await sites("member", SECOND)).toEqual(["East"]);
    expect(await sites("member", HOME)).toBe(403);
    expect(await sites("member", OTHER)).toBe(403);
    const me = await as("member", SECOND, "/auth/me");
    expect(me.body).toMatchObject({ tenantId: SECOND, allowedTenants: [SECOND], principal: { roleNames: ["Viewer"], siteNames: ["East"] } });
    expect(me.body.permissions.rows.map((row: any) => row.pagePath).filter((path: string) => !path.includes("#"))).toEqual([LIVE]);
    expect(treeSites((await as("member", SECOND, "/b2/hierarchy")).body)).toEqual(["East"]);
  });

  it("opens every database under a dealer, including one added later", async () => {
    await saveGroup("boss", { name: "Dealer", permissions: [place("d", "Viewer")], userIds: ["member"] });
    expect((await as("member", HOME, "/auth/me")).body.allowedTenants.sort()).toEqual([HOME, SECOND]);
    expect(await sites("member", SECOND)).toEqual(["East", "West"]);
    hierarchy.dealers[0].organisations[0].databases.push({ id: "third", name: "Third", sites: [site("New")] });
    expect((await as("member", HOME, "/auth/me")).body.allowedTenants).toContain("d:o:third");
    expect(treeSites((await as("member", HOME, "/b2/hierarchy")).body)).toEqual(["North", "South", "East", "West", "New"]);
    expect(await sites("member", OTHER)).toBe(403);
  });

  it("adds to the sites given on the user and never hides them", async () => {
    run("INSERT INTO rbac_user_tenants VALUES (?, 'member', '')", HOME);
    run("INSERT INTO rbac_user_roles VALUES (?, 'member', ?)", HOME, role(HOME, "Viewer"));
    await saveGroup("boss", { name: "East", permissions: [place(SECOND, "Viewer", "id-East")], userIds: ["member"] });
    expect(await sites("member", HOME)).toEqual(["North", "South"]);
    expect(treeSites((await as("member", HOME, "/b2/hierarchy")).body)).toEqual(["North", "South", "East"]);
    run("INSERT INTO rbac_user_sites VALUES (?, 'member', 'id-North', 'North', '', '')", HOME);
    expect(await sites("member", HOME)).toEqual(["North"]);
    await saveGroup("boss", { name: "South", permissions: [place(HOME, "Viewer", "id-South")], userIds: ["member"] });
    expect(await sites("member", HOME)).toEqual(["North", "South"]);
  });

  it("takes the access away with the membership, the permission or the status", async () => {
    const { id } = (await saveGroup("boss", { name: "G", permissions: [place(SECOND, "Viewer")], userIds: ["member"] })).body;
    // Opening the Users list repairs old accounts. It must not turn group access into access on the user.
    await as("boss", HOME, "/rbac/users");
    await as("member", SECOND, "/auth/me");
    expect(db.prepare("SELECT * FROM rbac_user_tenants WHERE user_id = 'member'").all()).toEqual([]);
    expect(await sites("member", SECOND)).toEqual(["East", "West"]);
    await saveGroup("boss", { id, name: "G", status: "inactive", userIds: ["member"] }, "PUT");
    expect(await sites("member", SECOND)).toBe(403);
    await saveGroup("boss", { id, name: "G", status: "active", userIds: ["member"] }, "PUT");
    expect(await sites("member", SECOND)).toEqual(["East", "West"]);
    await saveGroup("boss", { id, name: "G", permissions: [], userIds: ["member"] }, "PUT");
    expect(await sites("member", SECOND)).toBe(403);
    await saveGroup("boss", { id, name: "G", permissions: [place(SECOND, "Viewer")], userIds: [] }, "PUT");
    expect(await sites("member", SECOND)).toBe(403);
  });

  it("keeps groups from before working: their roles apply on the member's own databases only", async () => {
    run("INSERT INTO rbac_user_tenants VALUES (?, 'member', '')", HOME);
    run("INSERT INTO rbac_user_sites VALUES (?, 'member', 'id-North', 'North', '', '')", HOME);
    expect((await saveGroup("boss", { name: "Old", roleIds: [role(HOME, "Viewer")], userIds: ["member"] })).status).toBe(200);
    expect(await sites("member", HOME)).toEqual(["North"]);
    expect(await sites("member", SECOND)).toBe(403);
    expect((await as("member", HOME, "/auth/me")).body.permissions.rows.map((row: any) => row.pagePath).filter((path: string) => !path.includes("#"))).toEqual([LIVE]);
  });
});

describe("who may change a security group", () => {
  it("refuses roles and places above the editor, and joining a wider group", async () => {
    expect((await saveGroup("manager", { name: "A", permissions: [place(HOME, "Admin")] })).status).toBe(403);
    expect((await saveGroup("manager", { name: "B", permissions: [place(SECOND, "Viewer")] })).status).toBe(403);
    expect((await saveGroup("manager", { name: "C", permissions: [place("d", "Viewer")] })).status).toBe(403);
    expect((await saveGroup("manager", { name: "D", permissions: [place(HOME, "Viewer", "id-North")] })).status).toBe(200);
    const { id } = (await saveGroup("boss", { name: "Wide", permissions: [place("d", "Viewer")] })).body;
    expect((await saveGroup("manager", { id, name: "Wide", userIds: ["manager"] }, "PUT")).status).toBe(403);
    const joined = await as("manager", HOME, "/rbac/assignments", { method: "PUT", body: { userId: "manager", roleIds: [role(HOME, "Database Support")], groupIds: [id] } });
    expect(joined.status).toBe(403);
    expect(await sites("manager", SECOND)).toBe(403);
    expect(await sites("manager", HOME)).toEqual(["North", "South"]);
  });

  it("stops an Admin at the databases where they are Admin", async () => {
    expect((await saveGroup("boss", { name: "Elsewhere", permissions: [place(OTHER, "Viewer")] })).status).toBe(403);
    expect((await saveGroup("boss", { name: "Dealer X", permissions: [place("x", "Viewer")], userIds: ["boss"] })).status).toBe(403);
    run("INSERT INTO rbac_user_tenants VALUES (?, 'boss', '')", OTHER);
    run("INSERT INTO rbac_user_roles VALUES (?, 'boss', ?)", OTHER, role(OTHER, "Viewer"));
    expect((await saveGroup("boss", { name: "Above own role", permissions: [place(OTHER, "Admin")] })).status).toBe(403);
    expect((await saveGroup("boss", { name: "Same role", permissions: [place(OTHER, "Viewer")] })).status).toBe(200);
    expect((await as("boss", HOME, "/rbac/users", { method: "POST", body: { name: "N", email: "n@test.com", roleName: "Viewer", roleId: role(HOME, "Viewer"), assignment: { tenantIds: [HOME, OTHER] } } })).status).toBe(403);
  });

  it("refuses unknown places, permissions without a role, support roles on one site and a used name", async () => {
    for (const permission of [place("d:o:gone", "Viewer"), { scopeId: HOME, roleIds: [] }, place(HOME, "Database Support", "id-North")]) {
      expect((await saveGroup("boss", { name: "X", permissions: [permission] })).status).toBe(400);
    }
    expect((await saveGroup("boss", { name: "Same" })).status).toBe(200);
    expect((await saveGroup("boss", { name: "Same" })).status).toBe(409);
  });
});

describe("users and security groups", () => {
  it("creates a user whose whole access comes from a group, and shows it on the user", async () => {
    const { id } = (await saveGroup("boss", { name: "East", permissions: [place(SECOND, "Viewer", "id-East")] })).body;
    const body = { name: "New", email: "new@test.com", password: "Test-1234", accessFromGroupsOnly: true, groupTenantId: HOME, groupIds: [id] };
    const created = await as("boss", HOME, "/rbac/users", { method: "POST", body });
    expect(created.status).toBe(200);
    const userId = created.body.id;
    expect(await sites(userId, SECOND)).toEqual(["East"]);
    expect(await sites(userId, HOME)).toBe(403);
    const assignments = (await as("boss", HOME, `/rbac/assignments?userId=${userId}`)).body;
    expect(assignments).toMatchObject({ groupIds: [id], groupGrants: [{ groupName: "East", scopeId: SECOND, siteName: "East", roleName: "Viewer" }] });
    expect((await as("boss", HOME, `/rbac/users?userId=${userId}`)).body.user).toMatchObject({ ownTenantIds: [], siteAssignments: [] });
    // The Users list of the database the group opens shows them too, although the group is kept elsewhere.
    const listed = await as("boss", SECOND, "/rbac/users");
    expect(listed.body.users.map((user: any) => user.id)).toContain(userId);
  });

  it("needs somewhere to go: a group without places is not enough on its own", async () => {
    const { id } = (await saveGroup("boss", { name: "Roles only", roleIds: [role(HOME, "Viewer")] })).body;
    const body = { name: "New", email: "new@test.com", password: "Test-1234", accessFromGroupsOnly: true, groupIds: [id] };
    expect((await as("boss", HOME, "/rbac/users", { method: "POST", body })).status).toBe(400);
  });

  it("moves a user to group access only, and leaves groups alone when they are not sent", async () => {
    run("INSERT INTO rbac_user_tenants VALUES (?, 'member', '')", HOME);
    run("INSERT INTO rbac_user_roles VALUES (?, 'member', ?)", HOME, role(HOME, "Viewer"));
    const { id } = (await saveGroup("boss", { name: "East", permissions: [place(SECOND, "Viewer", "id-East")] })).body;
    const put = (body: Record<string, unknown>) => as("boss", HOME, "/rbac/users", { method: "PUT", body: { id: "member", ...body } });
    expect((await put({ groupTenantId: HOME, groupIds: [id] })).status).toBe(200);
    expect(await sites("member", HOME)).toEqual(["North", "South"]);
    expect((await put({ accessFromGroupsOnly: true, groupTenantId: HOME, groupIds: [id] })).status).toBe(200);
    expect(await sites("member", HOME)).toBe(403);
    expect(await sites("member", SECOND)).toEqual(["East"]);
    expect((await put({ name: "Renamed" })).status).toBe(200);
    expect(await sites("member", SECOND)).toEqual(["East"]);
  });

  it("keeps a whole database whole when another one is limited to a site", async () => {
    const body = {
      name: "Mixed",
      email: "mixed@test.com",
      password: "Test-1234",
      roleId: role(HOME, "Viewer"),
      roleName: "Viewer",
      assignment: { tenantId: HOME, tenantIds: [HOME, SECOND], siteAssignments: [{ tenantId: HOME, siteId: "id-North", siteName: "North" }] }
    };
    const created = await as("boss", HOME, "/rbac/users", { method: "POST", body });
    expect(created.body).toMatchObject({ id: expect.any(String) });
    expect(await sites(created.body.id, HOME)).toEqual(["North"]);
    expect(await sites(created.body.id, SECOND)).toEqual(["East", "West"]);
    expect(treeSites((await as(created.body.id, HOME, "/b2/hierarchy")).body)).toEqual(["North", "East", "West"]);
  });
});

describe("each user admin page works on its own", () => {
  const onlyPage = (page: string) =>
    db.prepare("DELETE FROM rbac_role_permissions WHERE role_id = ? AND page_path <> ?").run(role(HOME, "Database Support"), page);

  it("lets someone who only edits users choose roles and groups, without opening those pages for changes", async () => {
    onlyPage(USERS);
    for (const path of ["/rbac/users", "/rbac/roles", "/rbac/security-groups"]) expect((await as("manager", HOME, path)).status, path).toBe(200);
    expect((await saveGroup("manager", { name: "No", permissions: [] })).status).toBe(403);
  });

  it("lets someone who only edits groups choose users and roles", async () => {
    onlyPage(GROUPS);
    for (const path of ["/rbac/users", "/rbac/roles", "/rbac/security-groups"]) expect((await as("manager", HOME, path)).status, path).toBe(200);
    expect((await as("manager", HOME, "/rbac/users", { method: "PUT", body: { id: "member", name: "No" } })).status).toBe(403);
  });

  it("gives someone with neither right nothing", async () => {
    onlyPage(LIVE);
    for (const path of ["/rbac/users", "/rbac/roles", "/rbac/security-groups"]) expect((await as("manager", HOME, path)).status, path).toBe(403);
  });
});
