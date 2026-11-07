import { describe, expect, it } from "vitest";
import type { Cmsv6CallResult } from "./client";
import {
  applyCmsv6CompanyPlan,
  carryCmsv6SiteRename,
  cmsv6CompanyChain,
  cmsv6CompanyRegistryKey,
  linkExistingCmsv6Company,
  parseCmsv6Companies,
  parseCmsv6CompanyRegistry,
  planCmsv6CompanyPath,
  planCmsv6VehicleMoves,
  renameCmsv6Company,
  renameCmsv6RegisteredCompanies,
  resolveCmsv6HierarchyPath,
  type Cmsv6Company,
  type Cmsv6PathNode
} from "./companyLink";
import { handleCmsv6CompanyRoute } from "./companyRoutes";
import { handleCmsv6Request } from "./handleRequest";
import { cmsv6ConfigKey, normalizeCmsv6Config, parseCmsv6Config } from "./storage";

const PLATFORM = "https://fleetscontrol.com";
const TENANT = "dealer-1:org-1:db-1";

const hierarchy = {
  dealers: [
    {
      id: "dealer-1",
      name: "AFRICA",
      organisations: [
        {
          id: "org-1",
          name: "VIVITECH",
          databases: [{ id: "db-1", name: "RIHAM UGANDA", sites: [{ id: "site-1", name: "Riham Demo" }, { id: "site-2", name: "Kampala Depot" }] }]
        }
      ]
    }
  ]
};

const path = resolveCmsv6HierarchyPath(hierarchy, TENANT, "Riham Demo") as Cmsv6PathNode[];

/** fleetscontrol-like account: top "0Myriver" with supplier batch children. */
const supplierCompanies: Cmsv6Company[] = [
  { id: 1, name: "0Myriver", parentId: 0 },
  { id: 11, name: "Batch 2026-01", parentId: 1 },
  { id: 12, name: "Batch 2026-02", parentId: 1 },
  { id: 13, name: "Riham Demo", parentId: 1 } // a batch that happens to share the site name
];

type Call = { action: string; params: Record<string, unknown> };

function fakePlatform(companies: Cmsv6Company[], options: { mergeResult?: number; nextId?: number; returnId?: boolean } = {}) {
  const calls: Call[] = [];
  let nextId = options.nextId ?? 100;
  const ok = (data: Record<string, unknown> = {}): Cmsv6CallResult => ({ ok: true, result: 0, message: "Success", action: "", data: { result: 0, ...data } });
  const refuse = (result: number): Cmsv6CallResult => ({ ok: false, result, message: "refused", action: "", data: { result } });
  const call = async (action: string, params: Record<string, unknown>) => {
    calls.push({ action, params });
    if (action === "StandardApiAction_queryUserVehicle") {
      return ok({ companys: companies.map((row) => ({ id: row.id, nm: row.name, pid: row.parentId })), vehicles: [] });
    }
    if (action === "StandardApiAction_findCompany") {
      const found = companies.find((row) => row.id === Number(params.id));
      return found ? ok({ company: { id: found.id, name: found.name, parentId: found.parentId } }) : refuse(4);
    }
    if (action === "StandardApiAction_mergeCompany") {
      if (options.mergeResult) return refuse(options.mergeResult);
      if (params.id) {
        const found = companies.find((row) => row.id === Number(params.id));
        if (found) found.name = String(params.name);
        return ok();
      }
      const id = nextId++;
      companies.push({ id, name: String(params.name), parentId: Number(params.parentId) });
      return ok(options.returnId === false ? {} : { id });
    }
    if (action === "StandardApiAction_addVehicle") return ok();
    return refuse(6);
  };
  return { call, calls, companies };
}

function memoryKv(seed: Record<string, string> = {}) {
  const store = new Map(Object.entries(seed));
  return {
    store,
    get: async (key: string) => store.get(key) ?? null,
    set: async (key: string, value: string) => {
      store.set(key, value);
    }
  };
}

describe("VIVI hierarchy path → CMSV6 companies", () => {
  it("resolves dealer → organisation → database → site from the server hierarchy", () => {
    expect(path.map((node) => `${node.level}:${node.name}`)).toEqual([
      "dealer:AFRICA",
      "organisation:VIVITECH",
      "database:RIHAM UGANDA",
      "site:Riham Demo"
    ]);
    expect(resolveCmsv6HierarchyPath(hierarchy, `region:us:${TENANT}`, "riham demo")?.[3].id).toBe("site-1");
    expect(resolveCmsv6HierarchyPath(hierarchy, TENANT, "Unknown site")).toBeNull();
    expect(resolveCmsv6HierarchyPath(hierarchy, "dealer-1", "Riham Demo")).toBeNull();
  });

  it("parses companys from queryUserVehicle and walks parent chains", () => {
    const companies = parseCmsv6Companies({ companys: [{ id: 1, nm: "top", pid: 0 }, { id: 2, nm: "child", pid: 1 }, { id: 2, nm: "dup" }] });
    expect(companies).toEqual([
      { id: 1, name: "top", parentId: 0 },
      { id: 2, name: "child", parentId: 1 }
    ]);
    expect(cmsv6CompanyChain(companies, 2)).toEqual([1, 2]);
  });

  it("plans the whole tree as new under the top company and never reuses supplier batch companies", () => {
    const plan = planCmsv6CompanyPath({ path, companies: supplierCompanies, registry: { nodes: [] }, platform: PLATFORM });
    expect(plan.topCompanyId).toBe(1);
    expect(plan.steps.map((step) => `${step.level}:${step.status}`)).toEqual([
      "root:create",
      "dealer:create",
      "organisation:create",
      "database:create",
      "site:create" // the batch "Riham Demo" sits directly under 0Myriver, not under VIVI → not matched
    ]);
  });

  it("asks which top company to use when a sub-account sees several", () => {
    const companies = [
      { id: 5, name: "Branch A", parentId: 99 },
      { id: 6, name: "Branch B", parentId: 98 }
    ];
    const plan = planCmsv6CompanyPath({ path, companies, registry: { nodes: [] }, platform: PLATFORM });
    expect(plan.steps[0].status).toBe("choose-top");
    expect(plan.topCandidates.map((row) => row.id)).toEqual([5, 6]);
  });
});

describe("Create under VIVI root", () => {
  it("creates root → site with parentId chaining and stores ids, not names", async () => {
    const platform = fakePlatform([...supplierCompanies]);
    const result = await applyCmsv6CompanyPlan({
      path,
      companies: [...supplierCompanies],
      registry: { nodes: [] },
      platform: PLATFORM,
      call: platform.call,
      random: () => "abcdef0123456789",
      now: "2026-11-06T00:00:00.000Z"
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const merges = platform.calls.filter((row) => row.action === "StandardApiAction_mergeCompany");
    expect(merges.map((row) => [row.params.name, row.params.parentId])).toEqual([
      ["VIVI", 1],
      ["AFRICA", 100],
      ["VIVITECH", 101],
      ["RIHAM UGANDA", 102],
      ["Riham Demo", 103]
    ]);
    expect(merges.every((row) => String(row.params.account).startsWith("vivi") && String(row.params.encryptPwd).length === 32)).toBe(true);
    expect(result.link).toMatchObject({ companyId: 104, parentId: 103, chain: [1, 100, 101, 102, 103, 104], origin: "created", viviSiteId: "site-1" });
    expect(result.registry.nodes.map((row) => `${row.level}:${row.companyId}:${row.origin}`)).toEqual([
      "root:100:created",
      "dealer:101:created",
      "organisation:102:created",
      "database:103:created"
    ]);
  });

  it("reuses registered parents for a second site of the same database", async () => {
    const companies = [...supplierCompanies];
    const platform = fakePlatform(companies);
    const first = await applyCmsv6CompanyPlan({ path, companies: [...companies], registry: { nodes: [] }, platform: PLATFORM, call: platform.call });
    if (!first.ok) throw new Error(first.message);
    const secondPath = resolveCmsv6HierarchyPath(hierarchy, TENANT, "Kampala Depot") as Cmsv6PathNode[];
    platform.calls.length = 0;
    const second = await applyCmsv6CompanyPlan({ path: secondPath, companies: [...companies], registry: first.registry, platform: PLATFORM, call: platform.call });
    expect(second.ok).toBe(true);
    const merges = platform.calls.filter((row) => row.action === "StandardApiAction_mergeCompany");
    expect(merges.map((row) => [row.params.name, row.params.parentId])).toEqual([["Kampala Depot", 103]]);
    if (second.ok) expect(second.steps.slice(0, 4).every((step) => step.action === "kept")).toBe(true);
  });

  it("does not trust registered ids from another CMSV6 platform", () => {
    const plan = planCmsv6CompanyPath({
      path,
      companies: supplierCompanies,
      registry: { nodes: [{ platform: "https://other.example", level: "root", viviId: "vivi-root", name: "VIVI", companyId: 11, parentId: 1, origin: "created", updatedAt: "" }] },
      platform: PLATFORM
    });
    expect(plan.steps[0].status).toBe("create");
  });

  it("stops on a name match until the user confirms it, then links it", async () => {
    const companies = [...supplierCompanies, { id: 50, name: "vivi", parentId: 1 }];
    const platform = fakePlatform([...companies]);
    const stopped = await applyCmsv6CompanyPlan({ path, companies, registry: { nodes: [] }, platform: PLATFORM, call: platform.call });
    expect(stopped.ok).toBe(false);
    if (stopped.ok) return;
    expect(stopped.code).toBe("needs-confirmation");
    expect(stopped.level).toBe("root");
    expect(stopped.candidates.map((row) => row.id)).toEqual([50]);
    expect(platform.calls.some((row) => row.action === "StandardApiAction_mergeCompany")).toBe(false);

    const confirmed = await applyCmsv6CompanyPlan({ path, companies, registry: { nodes: [] }, platform: PLATFORM, call: platform.call, accept: { root: 50 } });
    expect(confirmed.ok).toBe(true);
    if (confirmed.ok) {
      expect(confirmed.registry.nodes[0]).toMatchObject({ level: "root", companyId: 50, origin: "linked" });
      expect(confirmed.link.chain[0]).toBe(1);
    }
  });

  it("reports duplicate names under one parent as a choice, and rejects an id from elsewhere", async () => {
    const companies = [...supplierCompanies, { id: 50, name: "VIVI", parentId: 1 }, { id: 51, name: "VIVI", parentId: 1 }];
    const platform = fakePlatform([...companies]);
    const plan = planCmsv6CompanyPath({ path, companies, registry: { nodes: [] }, platform: PLATFORM });
    expect(plan.steps[0].status).toBe("ambiguous");
    const wrong = await applyCmsv6CompanyPlan({ path, companies, registry: { nodes: [] }, platform: PLATFORM, call: platform.call, accept: { root: 11 } });
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.code).toBe("invalid-choice");
  });

  it("explains result 2 (no permission, e.g. a sub-account like test2)", async () => {
    const platform = fakePlatform([...supplierCompanies], { mergeResult: 2 });
    const result = await applyCmsv6CompanyPlan({ path, companies: supplierCompanies, registry: { nodes: [] }, platform: PLATFORM, call: platform.call });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("no-permission");
      expect(result.message).toContain("Link existing company");
    }
  });

  it("explains result 3 (already exists) and offers the matching companies", async () => {
    const companies = [...supplierCompanies];
    const platform = fakePlatform(companies, { mergeResult: 3 });
    // The platform shows the clash only after a refresh (e.g. made meanwhile on CMS-WEB).
    const relist = async () => [...companies, { id: 70, name: "VIVI", parentId: 1 }];
    const result = await applyCmsv6CompanyPlan({ path, companies, registry: { nodes: [] }, platform: PLATFORM, call: platform.call, relist });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("already-exists");
      expect(result.candidates.map((row) => row.id)).toEqual([70]);
    }
  });

  it("keeps companies made before a failure so a retry does not duplicate them", async () => {
    const companies = [...supplierCompanies];
    const platform = fakePlatform(companies);
    let merges = 0;
    const flaky = async (action: string, params: Record<string, unknown>) => {
      if (action === "StandardApiAction_mergeCompany" && ++merges === 3) {
        return { ok: false, result: 5, message: "timeout", action, data: {} } as Cmsv6CallResult;
      }
      return platform.call(action, params);
    };
    const failed = await applyCmsv6CompanyPlan({ path, companies: [...companies], registry: { nodes: [] }, platform: PLATFORM, call: flaky });
    expect(failed.ok).toBe(false);
    if (failed.ok) return;
    expect(failed.registry.nodes.map((row) => row.level)).toEqual(["root", "dealer"]);
    platform.calls.length = 0;
    const retry = await applyCmsv6CompanyPlan({ path, companies: [...companies], registry: failed.registry, platform: PLATFORM, call: platform.call });
    expect(retry.ok).toBe(true);
    expect(platform.calls.filter((row) => row.action === "StandardApiAction_mergeCompany").map((row) => row.params.name)).toEqual([
      "VIVITECH",
      "RIHAM UGANDA",
      "Riham Demo"
    ]);
  });

  it("finds the new id by listing when mergeCompany returns none", async () => {
    const companies = [...supplierCompanies];
    const platform = fakePlatform(companies, { returnId: false });
    const result = await applyCmsv6CompanyPlan({
      path,
      companies: [...supplierCompanies],
      registry: { nodes: [] },
      platform: PLATFORM,
      call: platform.call,
      relist: async () => [...companies]
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.link.companyId).toBe(104);
  });
});

describe("Link existing company and id persistence", () => {
  it("links a company the user picked, including a supplier batch when chosen explicitly", () => {
    const linked = linkExistingCmsv6Company({ companyId: 13, companies: supplierCompanies, viviSiteId: "site-1", now: "t" });
    expect(linked).toEqual({
      ok: true,
      link: { companyId: 13, companyName: "Riham Demo", parentId: 1, chain: [1, 13], origin: "linked", viviSiteId: "site-1", linkedAt: "t", updatedAt: "t" }
    });
    expect(linkExistingCmsv6Company({ companyId: 999, companies: supplierCompanies }).ok).toBe(false);
  });

  it("keeps the link through config parse and later settings saves", () => {
    const link = { companyId: 104, companyName: "Riham Demo", parentId: 103, chain: [1, 104], origin: "created", linkedAt: "t", updatedAt: "t" };
    const stored = parseCmsv6Config(JSON.stringify({ site: "Riham Demo", enabled: true, baseUrl: PLATFORM, account: "a", password: "p", companyLink: link }));
    expect(stored?.companyLink?.companyId).toBe(104);
    const saved = normalizeCmsv6Config({ account: "b" }, stored);
    expect(saved.companyLink?.companyId).toBe(104);
    expect(normalizeCmsv6Config({ companyLink: null }, stored).companyLink).toBeUndefined();
  });

  it("ignores a companyLink sent with a /cmsv6/config save", async () => {
    const link = { companyId: 104, companyName: "Riham Demo", parentId: 103, chain: [104], origin: "created" };
    const key = cmsv6ConfigKey(TENANT, "Riham Demo");
    const kv = memoryKv({ [key]: JSON.stringify({ site: "Riham Demo", enabled: true, baseUrl: PLATFORM, account: "a", password: "p", companyLink: link }) });
    const result = await handleCmsv6Request({
      method: "POST",
      pathname: "/cmsv6/config",
      query: {},
      body: { site: "Riham Demo", account: "a", companyLink: { companyId: 7, origin: "linked" } },
      tenantId: TENANT,
      site: "Riham Demo",
      kv,
      allowDefaultLogin: false
    });
    expect(result.status).toBe(200);
    expect(parseCmsv6Config(kv.store.get(key))?.companyLink?.companyId).toBe(104);
  });
});

describe("Rename by id", () => {
  it("renames by id with the stored parent and master account", async () => {
    const companies = [...supplierCompanies, { id: 104, name: "Riham Demo", parentId: 103 }];
    const platform = fakePlatform(companies);
    const result = await renameCmsv6Company({ call: platform.call, companyId: 104, name: "Riham HQ", origin: "created", account: "viviabc" });
    expect(result.ok).toBe(true);
    const merge = platform.calls.find((row) => row.action === "StandardApiAction_mergeCompany");
    expect(merge?.params).toEqual({ id: 104, name: "Riham HQ", parentId: 103, account: "viviabc" });
  });

  it("never calls mergeCompany for an id that no longer exists (it would create a company)", async () => {
    const platform = fakePlatform([...supplierCompanies]);
    const result = await renameCmsv6Company({ call: platform.call, companyId: 104, name: "Riham HQ", origin: "linked" });
    expect(result).toMatchObject({ ok: false, code: "missing" });
    expect(platform.calls.some((row) => row.action === "StandardApiAction_mergeCompany")).toBe(false);
  });

  it("skips companies VIVI neither created nor linked, and reports no permission", async () => {
    const platform = fakePlatform([...supplierCompanies, { id: 104, name: "x", parentId: 1 }], { mergeResult: 2 });
    expect((await renameCmsv6Company({ call: platform.call, companyId: 104, name: "y" })).code).toBe("skipped");
    expect((await renameCmsv6Company({ call: platform.call, companyId: 104, name: "y", origin: "linked" })).code).toBe("no-permission");
  });

  it("moves site settings to the new site name and renames the linked company", async () => {
    const companies = [...supplierCompanies, { id: 104, name: "Riham Demo", parentId: 103 }];
    const platform = fakePlatform(companies);
    const oldKey = cmsv6ConfigKey(TENANT, "Riham Demo");
    const newKey = cmsv6ConfigKey(TENANT, "Riham HQ");
    const kv = memoryKv({
      [oldKey]: JSON.stringify({
        site: "Riham Demo",
        enabled: true,
        baseUrl: PLATFORM,
        account: "test2",
        password: "secret",
        companyLink: { companyId: 104, companyName: "Riham Demo", parentId: 103, chain: [104], origin: "created" }
      })
    });
    const result = await carryCmsv6SiteRename({ kv, tenantId: TENANT, oldName: "Riham Demo", newName: "Riham HQ", callFor: () => platform.call });
    expect(result).toMatchObject({ moved: true, renamed: true });
    const moved = parseCmsv6Config(kv.store.get(newKey));
    expect(moved).toMatchObject({ site: "Riham HQ", enabled: true, password: "secret" });
    expect(moved?.companyLink).toMatchObject({ companyId: 104, companyName: "Riham HQ" });
    const left = parseCmsv6Config(kv.store.get(oldKey));
    expect(left).toMatchObject({ enabled: false, password: "" });
    expect(left?.companyLink).toBeUndefined();
    expect(companies.find((row) => row.id === 104)?.name).toBe("Riham HQ");
  });

  it("does not overwrite another site's enabled settings on rename", async () => {
    const kv = memoryKv({
      [cmsv6ConfigKey(TENANT, "A")]: JSON.stringify({ site: "A", enabled: true, password: "p" }),
      [cmsv6ConfigKey(TENANT, "B")]: JSON.stringify({ site: "B", enabled: true, password: "q" })
    });
    const result = await carryCmsv6SiteRename({ kv, tenantId: TENANT, oldName: "A", newName: "B" });
    expect(result.code).toBe("target-exists");
    expect(parseCmsv6Config(kv.store.get(cmsv6ConfigKey(TENANT, "B")))?.password).toBe("q");
  });

  it("renames a database company by id using a site login of that database", async () => {
    const companies = [...supplierCompanies, { id: 103, name: "RIHAM UGANDA", parentId: 102 }];
    const platform = fakePlatform(companies);
    const kv = memoryKv({
      [cmsv6ConfigKey(TENANT, "Kampala Depot")]: JSON.stringify({ site: "Kampala Depot", enabled: true, baseUrl: PLATFORM, account: "a", password: "p" }),
      [cmsv6CompanyRegistryKey(TENANT)]: JSON.stringify({
        nodes: [{ platform: PLATFORM, level: "database", viviId: "db-1", name: "RIHAM UGANDA", companyId: 103, parentId: 102, origin: "created", viaSiteId: "site-1" }]
      })
    });
    let usedSite = "";
    const result = await renameCmsv6RegisteredCompanies({
      kv,
      level: "database",
      viviId: "db-1",
      newName: "RIHAM KENYA",
      databases: [{ tenantId: TENANT, sites: [{ id: "site-1", name: "Riham Demo" }, { id: "site-2", name: "Kampala Depot" }] }],
      callFor: (config) => {
        usedSite = config.site;
        return platform.call;
      }
    });
    expect(result).toEqual({ renamed: 1, errors: [] });
    expect(usedSite).toBe("Kampala Depot");
    expect(companies.find((row) => row.id === 103)?.name).toBe("RIHAM KENYA");
    expect(parseCmsv6CompanyRegistry(kv.store.get(cmsv6CompanyRegistryKey(TENANT))).nodes[0].name).toBe("RIHAM KENYA");
  });
});

describe("Vehicles under the site company", () => {
  const link = { companyId: 104, companyName: "Riham Demo", parentId: 103, chain: [104], origin: "created" as const, linkedAt: "", updatedAt: "" };
  const scope = { deviceIds: new Set(["20262202629", "20262202630"]), plates: new Set<string>() };
  const vehicles = [
    { vehiIdno: "020262202629", vehicleId: "1", company: "", companyId: "13", devIdno: "020262202629", deviceId: "", channels: 2, channelNames: [] },
    { vehiIdno: "020262202630", vehicleId: "2", company: "", companyId: "104", devIdno: "020262202630", deviceId: "", channels: 2, channelNames: [] },
    { vehiIdno: "OTHER", vehicleId: "3", company: "", companyId: "11", devIdno: "099999999999", deviceId: "", channels: 2, channelNames: [] }
  ];

  it("moves only this site's cameras that are elsewhere", () => {
    const companies = [...supplierCompanies.filter((row) => row.id !== 13), { id: 104, name: "Riham Demo", parentId: 103 }];
    const plan = planCmsv6VehicleMoves({ vehicles, scope, link, companies });
    expect(plan).toEqual({
      ok: true,
      companyName: "Riham Demo",
      moves: [{ vehiIdno: "020262202629", devIdno: "020262202629", fromCompanyId: 13 }],
      alreadyThere: 1
    });
  });

  it("refuses when the company name collides (addVehicle matches by name)", () => {
    const companies = [...supplierCompanies, { id: 104, name: "Riham Demo", parentId: 103 }];
    const plan = planCmsv6VehicleMoves({ vehicles, scope, link, companies });
    expect(plan).toMatchObject({ ok: false, code: "name-collision" });
  });
});

describe("/cmsv6/company routes", () => {
  const configJson = JSON.stringify({ site: "Riham Demo", enabled: true, baseUrl: PLATFORM, account: "test2", password: "p" });
  const config = parseCmsv6Config(configJson)!;

  it("is not available on ZA (no companyAdmin passed)", async () => {
    const kv = memoryKv();
    const out = await handleCmsv6CompanyRoute({ tenantId: TENANT, site: "Riham Demo", kv }, config, "/cmsv6/company", "GET", {});
    expect(out.status).toBe(404);
  });

  it("hides the account's company list from users who cannot manage the link", async () => {
    const platform = fakePlatform([...supplierCompanies]);
    const kv = memoryKv({ [cmsv6ConfigKey(TENANT, "Riham Demo")]: configJson });
    const admin = { allowed: false, hierarchyPath: async () => path };
    const out = await handleCmsv6CompanyRoute({ tenantId: TENANT, site: "Riham Demo", kv, companyAdmin: admin, call: platform.call }, config, "/cmsv6/company", "GET", {});
    expect(out.body).toEqual({ ok: true, link: null, canManage: false });
    const post = await handleCmsv6CompanyRoute({ tenantId: TENANT, site: "Riham Demo", kv, companyAdmin: admin, call: platform.call }, config, "/cmsv6/company/link", "POST", { companyId: 13 });
    expect(post.status).toBe(403);
  });

  it("creates, persists the link and registry, then unlinks without touching CMSV6", async () => {
    const platform = fakePlatform([...supplierCompanies]);
    const key = cmsv6ConfigKey(TENANT, "Riham Demo");
    const kv = memoryKv({ [key]: configJson });
    const input = { tenantId: TENANT, site: "Riham Demo", kv, companyAdmin: { allowed: true, hierarchyPath: async () => path }, call: platform.call };
    const preview = await handleCmsv6CompanyRoute(input, config, "/cmsv6/company", "GET", {});
    expect((preview.body.plan as any).steps.map((step: any) => step.status)).toEqual(["create", "create", "create", "create", "create"]);
    expect(platform.calls.some((row) => row.action === "StandardApiAction_mergeCompany")).toBe(false);

    const created = await handleCmsv6CompanyRoute(input, config, "/cmsv6/company/create", "POST", {});
    expect(created.status).toBe(200);
    expect(parseCmsv6Config(kv.store.get(key))?.companyLink?.companyId).toBe(104);
    expect(parseCmsv6CompanyRegistry(kv.store.get(cmsv6CompanyRegistryKey(TENANT))).nodes).toHaveLength(4);

    const merges = platform.calls.length;
    const unlinked = await handleCmsv6CompanyRoute(input, config, "/cmsv6/company/unlink", "POST", {});
    expect(unlinked.status).toBe(200);
    expect(parseCmsv6Config(kv.store.get(key))?.companyLink).toBeUndefined();
    expect(parseCmsv6Config(kv.store.get(key))?.password).toBe("p");
    expect(platform.calls.length).toBe(merges);
  });

  it("returns result 2 as a readable no-permission outcome (HTTP 200, ok false)", async () => {
    const platform = fakePlatform([...supplierCompanies], { mergeResult: 2 });
    const kv = memoryKv({ [cmsv6ConfigKey(TENANT, "Riham Demo")]: configJson });
    const out = await handleCmsv6CompanyRoute(
      { tenantId: TENANT, site: "Riham Demo", kv, companyAdmin: { allowed: true, hierarchyPath: async () => path }, call: platform.call },
      config,
      "/cmsv6/company/create",
      "POST",
      {}
    );
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ ok: false, code: "no-permission" });
  });
});
