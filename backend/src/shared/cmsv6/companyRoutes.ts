/**
 * /cmsv6/company routes behind the Platform card (off ZA only):
 *
 *   GET  /cmsv6/company              linked company, VIVI path, visible companies, create plan
 *   POST /cmsv6/company/create       "Create under VIVI root" (body: accept, topCompanyId)
 *   POST /cmsv6/company/link         "Link existing company" (body: companyId)
 *   POST /cmsv6/company/unlink       forget the link in VIVI (CMSV6 is not changed)
 *   POST /cmsv6/company/vehicles     move the site's standalone cameras under the company
 *                                    (body: apply=false lists, apply=true moves)
 */

import { cmsv6Call } from "./client";
import {
  applyCmsv6CompanyPlan,
  applyCmsv6VehicleMoves,
  CMSV6_VIVI_ROOT_NAME,
  cmsv6CompanyRegistryKey,
  linkExistingCmsv6Company,
  parseCmsv6Companies,
  parseCmsv6CompanyRegistry,
  planCmsv6CompanyPath,
  planCmsv6VehicleMoves,
  type Cmsv6Caller,
  type Cmsv6CompanyErrorCode,
  type Cmsv6PathNode
} from "./companyLink";
import { cmsv6CompanyIdOf, type Cmsv6CompanyLevel, type Cmsv6CompanyLink } from "./companyTypes";
import type { Cmsv6DeviceScope } from "./deviceScope";
import { cmsv6ConfigKey, normalizeCmsv6Config, parseCmsv6Config, type Cmsv6PlatformConfig } from "./storage";
import { flattenCmsv6Vehicles } from "./vehicles";

export type Cmsv6CompanyAdmin = {
  /** May change the site's company link (hierarchy / asset edit rights on the site). */
  allowed: boolean;
  /** dealer → organisation → database → site from the server's hierarchy. */
  hierarchyPath: () => Promise<Cmsv6PathNode[] | null>;
};

type RouteInput = {
  tenantId: string;
  site: string;
  kv: { get: (key: string) => Promise<string | null | undefined>; set: (key: string, value: string) => Promise<void> };
  companyAdmin?: Cmsv6CompanyAdmin;
  deviceScope?: () => Promise<Cmsv6DeviceScope>;
  /** Tests inject a fake platform. */
  call?: Cmsv6Caller;
};

type Output = { status: number; body: Record<string, unknown> };

const textOf = (value: unknown) => String(value ?? "").trim();

/**
 * Outcomes the Platform card must explain or turn into a choice (confirm a match, pick a
 * top company, fall back to "Link existing company") come back as HTTP 200 with ok:false
 * and a code, so the browser keeps the message. Real failures stay non-2xx.
 */
const STATUS_FOR: Record<Cmsv6CompanyErrorCode, number> = {
  "choose-top": 200,
  "needs-confirmation": 200,
  "invalid-choice": 200,
  "already-exists": 200,
  "name-collision": 200,
  "no-permission": 200,
  "created-no-id": 200,
  missing: 200,
  "no-login": 200,
  "platform-error": 502
};

export const isCmsv6CompanyPath = (path: string) => path === "/cmsv6/company" || path.startsWith("/cmsv6/company/");

function acceptMap(raw: unknown): Partial<Record<Cmsv6CompanyLevel, number>> {
  const out: Partial<Record<Cmsv6CompanyLevel, number>> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const level of ["root", "dealer", "organisation", "database", "site"] as Cmsv6CompanyLevel[]) {
    const id = cmsv6CompanyIdOf((raw as Record<string, unknown>)[level]);
    if (id) out[level] = id;
  }
  return out;
}

export async function handleCmsv6CompanyRoute(
  input: RouteInput,
  config: Cmsv6PlatformConfig,
  path: string,
  method: string,
  payload: Record<string, unknown>
): Promise<Output> {
  const admin = input.companyAdmin;
  if (!admin) return { status: 404, body: { ok: false, error: "CMSV6 company links are not used on this server." } };
  const site = textOf(input.site);
  if (!site) return { status: 400, body: { ok: false, error: "Select the site first." } };

  const configKey = cmsv6ConfigKey(input.tenantId, site);
  const stored = parseCmsv6Config(await input.kv.get(configKey));
  const link: Cmsv6CompanyLink | null = stored?.companyLink ?? null;
  const saveLink = async (next: Cmsv6CompanyLink | null) => {
    // A site on the server login has no stored row yet; the link starts one (no credentials in it).
    const base =
      stored ??
      (config.credentialsHidden
        ? normalizeCmsv6Config({ site, enabled: true, baseUrl: config.baseUrl, mediaHost: config.mediaHost, mediaPort: config.mediaPort })
        : null);
    if (!base) return;
    const { companyLink: _old, tenantId: _tenant, ...rest } = base;
    await input.kv.set(configKey, JSON.stringify(next ? { ...rest, companyLink: next } : rest));
  };
  const call: Cmsv6Caller = input.call ?? ((action, params) => cmsv6Call(config, action, params));
  const listAccount = async () => call("StandardApiAction_queryUserVehicle", { language: config.language || "en" });

  if (method === "GET" && path === "/cmsv6/company") {
    // Other customers' company names are not shown to users who cannot manage the link.
    if (!admin.allowed) return { status: 200, body: { ok: true, link, canManage: false } };
    const viviPath = await admin.hierarchyPath();
    const listed = await listAccount();
    if (!listed.ok) {
      return {
        status: 200,
        body: { ok: true, link, canManage: true, path: viviPath, companies: [], plan: null, listError: listed.message || "CMSV6 did not return its companies." }
      };
    }
    const companies = parseCmsv6Companies(listed.data);
    const registry = parseCmsv6CompanyRegistry(await input.kv.get(cmsv6CompanyRegistryKey(input.tenantId)));
    const plan = viviPath
      ? planCmsv6CompanyPath({ path: viviPath, companies, registry, platform: config.baseUrl, topCompanyId: cmsv6CompanyIdOf(payload.topCompanyId) || null, existingLink: link })
      : null;
    return {
      status: 200,
      body: {
        ok: true,
        link,
        linkVisible: link ? companies.some((row) => row.id === link.companyId) : null,
        canManage: true,
        rootName: CMSV6_VIVI_ROOT_NAME,
        path: viviPath,
        companies,
        plan
      }
    };
  }

  if (method !== "POST") return { status: 405, body: { ok: false, error: "Use GET or POST." } };
  if (!admin.allowed) return { status: 403, body: { ok: false, error: "Edit rights on this site are needed to change its CMSV6 company." } };

  if (path === "/cmsv6/company/unlink") {
    await saveLink(null);
    return { status: 200, body: { ok: true, link: null } };
  }

  const listed = await listAccount();
  if (!listed.ok) return { status: 502, body: { ok: false, result: listed.result, error: listed.message || "CMSV6 did not return its companies." } };
  const companies = parseCmsv6Companies(listed.data);

  if (path === "/cmsv6/company/link") {
    const viviPath = await admin.hierarchyPath();
    const linked = linkExistingCmsv6Company({
      companyId: payload.companyId,
      companies,
      viviSiteId: viviPath?.find((node) => node.level === "site")?.id
    });
    if (!linked.ok) return { status: STATUS_FOR[linked.code], body: { ok: false, code: linked.code, error: linked.message } };
    await saveLink(linked.link);
    return { status: 200, body: { ok: true, link: linked.link } };
  }

  if (path === "/cmsv6/company/create") {
    const viviPath = await admin.hierarchyPath();
    if (!viviPath) return { status: 409, body: { ok: false, error: "This site was not found in the VIVI hierarchy." } };
    const registryKey = cmsv6CompanyRegistryKey(input.tenantId);
    const registry = parseCmsv6CompanyRegistry(await input.kv.get(registryKey));
    const result = await applyCmsv6CompanyPlan({
      path: viviPath,
      companies,
      registry,
      platform: config.baseUrl,
      topCompanyId: cmsv6CompanyIdOf(payload.topCompanyId) || null,
      existingLink: link,
      accept: acceptMap(payload.accept),
      call,
      relist: async () => {
        const again = await listAccount();
        return again.ok ? parseCmsv6Companies(again.data) : companies;
      }
    });
    // Companies made before a stop are remembered, so a retry carries on instead of duplicating them.
    await input.kv.set(registryKey, JSON.stringify(result.registry));
    if (!result.ok) {
      return {
        status: STATUS_FOR[result.code],
        body: { ok: false, code: result.code, error: result.message, level: result.level, candidates: result.candidates, steps: result.steps }
      };
    }
    await saveLink(result.link);
    return { status: 200, body: { ok: true, link: result.link, steps: result.steps } };
  }

  if (path === "/cmsv6/company/vehicles") {
    if (!link) return { status: 409, body: { ok: false, error: "Link or create the site's CMSV6 company first." } };
    const scope = input.deviceScope ? await input.deviceScope() : { deviceIds: new Set<string>(), plates: new Set<string>() };
    const plan = planCmsv6VehicleMoves({ vehicles: flattenCmsv6Vehicles(listed.data), scope, link, companies });
    if (!plan.ok) return { status: STATUS_FOR[plan.code], body: { ok: false, code: plan.code, error: plan.message } };
    const apply = payload.apply === true || textOf(payload.apply).toLowerCase() === "true";
    if (!apply) return { status: 200, body: { ok: true, companyName: plan.companyName, moves: plan.moves, alreadyThere: plan.alreadyThere } };
    const done = await applyCmsv6VehicleMoves(call, plan);
    return { status: 200, body: { ok: done.failed.length === 0, companyName: plan.companyName, ...done, alreadyThere: plan.alreadyThere } };
  }

  return { status: 404, body: { ok: false, error: "Unknown CMSV6 company route." } };
}
