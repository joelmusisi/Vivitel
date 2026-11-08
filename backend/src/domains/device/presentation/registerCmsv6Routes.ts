import type { Express, Request, Response } from "express";
import { handleCmsv6Request, resolveLiveStreamFromCmsv6 } from "../../../shared/cmsv6/handleRequest";
import { cmsv6ConfigKey, type Cmsv6ServerLogin } from "../../../shared/cmsv6/storage";
import { cmsv6StoredConfigEnabled } from "../../../shared/cmsv6/standalone";
import { buildCmsv6DeviceScope, type Cmsv6DeviceScope } from "../../../shared/cmsv6/deviceScope";

type Cmsv6Kv = {
  get: (key: string) => Promise<string | null | undefined>;
  set: (key: string, value: string) => Promise<void>;
};

interface RegisterCmsv6RoutesDeps {
  app: Express;
  db?: any;
  requireApiKey: (req: any, res: any) => boolean;
  readTenant: (req: any) => { raw: string; tenant: string };
  valkeyGet: (key: string) => Promise<string | null>;
  valkeySet: (key: string, value: string, ttlSec?: number) => Promise<void>;
}

/** The CMSV6 login for tenants off the ZA server. Environment only; never sent to a browser. */
export function vpsCmsv6ServerLogin(): Cmsv6ServerLogin {
  return { account: process.env.CMSV6_ACCOUNT, password: process.env.CMSV6_PASSWORD, baseUrl: process.env.CMSV6_BASE_URL };
}

function readSite(req: Request) {
  return String(
    req.header("x-site-name")
    ?? req.query.site
    ?? (req.body as any)?.site
    ?? ""
  ).trim();
}

function queryRecord(req: Request) {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(req.query ?? {})) {
    if (Array.isArray(value)) out[key] = String(value[0] ?? "");
    else if (value != null) out[key] = String(value);
  }
  return out;
}

export function registerCmsv6Routes(deps: RegisterCmsv6RoutesDeps): void {
  const { app, db, requireApiKey, readTenant, valkeyGet, valkeySet } = deps;
  const kv: Cmsv6Kv = {
    get: async (key) => {
      const cached = await valkeyGet(key);
      if (cached) return cached;
      if (!db) return null;
      try {
        const row = db.prepare("SELECT data FROM kv_store WHERE k = ? ORDER BY updated_at DESC LIMIT 1").get(key) as { data?: string } | undefined;
        return String(row?.data ?? "") || null;
      } catch {
        return null;
      }
    },
    set: async (key, value) => {
      try {
        await valkeySet(key, value, 60 * 60 * 24 * 400);
      } catch {
        // sqlite is the durable store
      }
      if (!db) return;
      try {
        db.prepare("INSERT OR REPLACE INTO kv_store (k, tenant_id, data, updated_at) VALUES (?, ?, ?, ?)").run(
          key,
          "cmsv6",
          value,
          new Date().toISOString()
        );
      } catch {
        // ignore
      }
    }
  };

  const readTelemetryRows = async (tenantId: string, assetIds: string[]) => {
    if (!db || !assetIds.length) return [];
    try {
      const ids = assetIds.slice(0, 4);
      return db
        .prepare(
          `SELECT id, created_at, data FROM telemetry_events WHERE tenant_id = ? AND asset_id IN (${ids.map(() => "?").join(", ")}) AND id LIKE 'cms808:%' ORDER BY created_at DESC LIMIT 40`
        )
        .all(tenantId, ...ids);
    } catch {
      return [];
    }
  };

  // Off ZA: the site's own standalone devices from sqlite.
  const loadSiteScope = async (tenantId: string, site: string): Promise<Cmsv6DeviceScope> => {
    const empty: Cmsv6DeviceScope = { deviceIds: new Set(), plates: new Set() };
    if (!db || !site) return empty;
    try {
      const rows = db
        .prepare(`SELECT data FROM assets WHERE tenant_id = ? AND data LIKE '%"standaloneMode":"yes"%'`)
        .all(tenantId) as Array<{ data?: string }>;
      const assets = rows.map((row) => {
        try {
          return JSON.parse(String(row.data ?? "{}")) as Record<string, unknown>;
        } catch {
          return {};
        }
      });
      return buildCmsv6DeviceScope(assets, site);
    } catch {
      return empty;
    }
  };

  app.all(/^\/cmsv6(\/.*)?$/, async (req: Request, res: Response) => {
    if (!requireApiKey(req, res)) return;
    const { tenant } = readTenant(req as any);
    const pathname = String(req.path || "/cmsv6").replace(/\/+$/, "") || "/cmsv6";
    const tenantId = String(tenant || "default").trim() || "default";
    const site = readSite(req);
    // ZA (Karongo) tenants keep the old open behaviour. Others: enabled site platform + device scope.
    const zaTenant = tenantId === "default" || /^region:za:/i.test(tenantId);
    const siteHasStandaloneCamera = !zaTenant && (await loadSiteScope(tenantId, site)).deviceIds.size > 0;
    if (!zaTenant && !siteHasStandaloneCamera && pathname !== "/cmsv6/config" && pathname !== "/cmsv6/catalog") {
      const raw = site ? await kv.get(cmsv6ConfigKey(tenantId, site)) : null;
      if (!cmsv6StoredConfigEnabled(raw)) {
        return res.status(404).json({ ok: false, error: "CMSV6 is not enabled for this site. Save an asset as a Standalone camera." });
      }
    }
    const result = await handleCmsv6Request({
      method: req.method,
      pathname,
      query: queryRecord(req),
      body: (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>,
      tenantId,
      site,
      telemetryRows: (assetIds) => readTelemetryRows(tenantId, assetIds),
      ...(zaTenant
        ? {}
        : { allowDefaultLogin: false, serverLogin: vpsCmsv6ServerLogin(), siteHasStandaloneCamera, deviceScope: () => loadSiteScope(tenantId, site) }),
      actor: {
        userId: String(req.header("x-vivi-user-id") ?? "").trim() || undefined,
        email: String(req.header("x-vivi-user-email") ?? "").trim() || undefined,
        name: String(req.header("x-vivi-user-name") ?? "").trim() || undefined
      },
      kv
    });
    return res.status(result.status).json(result.body);
  });
}

export { resolveLiveStreamFromCmsv6 };
