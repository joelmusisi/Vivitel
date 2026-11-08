/**
 * Caller checks for operational storage (/d1/assets, /d1/bindings, …) proxied from the Worker
 * to the VPS. The VPS trusts the Worker's service key, so the Worker must decide who the
 * caller is and which tenant they may read or write before that key is attached.
 *
 * Every method needs a valid credential: there is no anonymous read. Public pages (live
 * share links) and devices use their own routes with their own scoped credentials.
 */

export type OperationalActor = { isAdmin: boolean };

export type OperationalAuthDeps = {
  /** null when the x-api-key is a valid service key or session; otherwise the 401 response. */
  authenticate: () => Promise<Response | null>;
  /**
   * The caller's rights for the region-scoped tenant id, or null when the caller may not use
   * that tenant. Called with "" when the request names no tenant.
   */
  resolveActor: (storageTenantId: string) => Promise<OperationalActor | null>;
  /** Region-scoped tenant id the Worker checks rights against (getTenantId). */
  storageTenantId: string;
  /** Tenant exactly as the caller sent it; this is what the VPS receives. */
  rawTenantId: string;
  forbidden: () => Response;
  badRequest: (message: string) => Response;
};

export type OperationalAuthResult =
  | { ok: true; tenantId: string }
  | { ok: false; response: Response };

/** Tenant as the caller sent it: header first, then ?tenant= (same order as the VPS reads). */
export function readRawOperationalTenant(request: Request, url: URL): string {
  return (
    String(request.headers.get("x-tenant-id") ?? "").trim() ||
    String(url.searchParams.get("tenant") ?? "").trim()
  );
}

export async function authorizeOperationalRequest(deps: OperationalAuthDeps): Promise<OperationalAuthResult> {
  const denied = await deps.authenticate();
  if (denied) return { ok: false, response: denied };

  const actor = await deps.resolveActor(deps.storageTenantId);
  if (!actor) return { ok: false, response: deps.forbidden() };
  // Without a tenant the VPS falls back to shared/default rows; only platform admins may do that.
  if (!deps.rawTenantId && !actor.isAdmin) {
    return { ok: false, response: deps.badRequest("A tenant (x-tenant-id or ?tenant=) is required.") };
  }
  return { ok: true, tenantId: deps.rawTenantId };
}

type GuardRequest = { method?: string; path?: string };
type GuardResponse = { status: (code: number) => { json: (body: unknown) => unknown } };

/**
 * VPS side: the VPS host is reachable from the internet, so operational storage must not
 * answer anyone who lacks the Worker's service key (or an admin session), for any method.
 * User sessions are checked (with their tenant) in the Worker, which then sends the key.
 */
export function createOperationalVpsGuard(
  isOperationalPath: (pathname: string) => boolean,
  requireKey: (req: any, res: any) => boolean
) {
  return (req: GuardRequest, res: GuardResponse, next: () => void) => {
    if (String(req.method ?? "").toUpperCase() === "OPTIONS") return next();
    if (!isOperationalPath(String(req.path ?? ""))) return next();
    if (requireKey(req, res)) return next();
    res.status(401).json({ error: "Unauthorized" });
  };
}

/**
 * Pin the checked tenant on the forwarded request so the VPS cannot read a different one
 * (header vs query disagreement, blank header, …). Returns the search string to forward.
 */
export function pinOperationalTenant(url: URL, tenantId: string): string {
  if (!tenantId) return url.search;
  const params = new URLSearchParams(url.search);
  if (params.has("tenant")) params.set("tenant", tenantId);
  const search = params.toString();
  return search ? `?${search}` : "";
}
