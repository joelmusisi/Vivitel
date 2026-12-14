/**
 * Walls between customers and between people, for routes that only asked "is someone signed
 * in?". Pure rules: worker.ts looks up who is calling and hands the answer in.
 */

/** Traccar sections that list or change people, sessions or the server itself. */
const PLATFORM_ONLY = /^\/api\/(?:users|session|password|oidc|statistics|audit|commands|reverse|debug)(?:\/|$)/i;

const TENANT_ROUTES = [
  "/share/live",
  "/share/live/active",
  "/device/settings",
  "/device/push-settings",
  "/device/artifacts",
  "/b2/libraries/routes",
  "/libraries/routes",
  "/admin/traccar/repair-site-groups"
];

/** Run for every customer at once. */
const PLATFORM_ROUTES = [
  "/admin/notification-sync/run",
  "/admin/region/migrate-za-karongo",
  "/admin/device-sync/run",
  "/admin/device-sync/status"
];

/** What a route needs beyond a valid session. Public share links (/share/live/{token}) are not listed. */
export function routeRequirement(pathname: string): "platform" | "tenant" | null {
  const path = String(pathname ?? "").replace(/\/+$/, "").toLowerCase();
  if (PLATFORM_ROUTES.includes(path)) return "platform";
  return TENANT_ROUTES.includes(path) ? "tenant" : null;
}

export type TraccarCall = { pathname: string; params: URLSearchParams };

/** The path as Traccar will read it, or null when it is written to slip past a rule. */
export function parseTraccarCall(path: string): TraccarCall | null {
  try {
    const url = new URL(String(path ?? ""), "http://traccar.local");
    if (url.host !== "traccar.local" || !url.pathname.startsWith("/api/")) return null;
    const pathname = decodeURIComponent(url.pathname);
    if (/\/\/|[;\\%]|\/\.{1,2}(?:\/|$)/.test(pathname)) return null;
    return { pathname, params: url.searchParams };
  } catch {
    return null;
  }
}

const numberOf = (value: unknown) => {
  const id = Number(value);
  return Number.isFinite(id) && id > 0 ? id : 0;
};

const deviceInPath = (pathname: string) => numberOf(/^\/api\/devices\/(\d+)(?:\/|$)/i.exec(pathname)?.[1]);

/** Devices a call names, so the caller can refresh its list before refusing a new one. */
export function devicesNamed(call: TraccarCall, method: string, body: unknown): number[] {
  const ids = [deviceInPath(call.pathname), ...call.params.getAll("deviceId").map(numberOf)];
  if (method !== "GET") {
    for (const row of Array.isArray(body) ? body : [body]) {
      if (!row || typeof row !== "object") continue;
      ids.push(numberOf((row as any).deviceId));
      if (/^\/api\/devices(?:\/|$)/i.test(call.pathname)) ids.push(numberOf((row as any).id));
    }
  }
  return Array.from(new Set(ids.filter(Boolean)));
}

/** null when this caller may send the call, else why not. */
export function traccarCallDenial(
  call: TraccarCall | null,
  method: string,
  body: unknown,
  allowed: ReadonlySet<number>
): string | null {
  if (!call) return "This path is not allowed.";
  if (PLATFORM_ONLY.test(call.pathname)) return "Platform administrators only.";
  if (method !== "GET" && /^\/api\/server(?:\/|$)/i.test(call.pathname)) return "Platform administrators only.";
  if (call.params.has("userId")) return "Platform administrators only.";
  const rows = Array.isArray(body) ? body : [body];
  if (method !== "GET" && rows.some((row) => row && typeof row === "object" && ("userId" in row || "managedUserId" in row))) {
    return "Platform administrators only.";
  }
  if (devicesNamed(call, method, body).some((id) => !allowed.has(id))) return "This vehicle belongs to another database.";
  // A group report as a file cannot be narrowed row by row.
  if (/^\/api\/reports\//i.test(call.pathname) && call.params.has("groupId") && /xlsx|mail/i.test(call.pathname)) {
    return "Choose the vehicles for this export.";
  }
  return null;
}

/** Drops rows about vehicles the caller does not hold. */
export function filterTraccarBody(call: TraccarCall, body: unknown, allowed: ReadonlySet<number>): unknown {
  const isDevices = /^\/api\/devices(?:\/|$)/i.test(call.pathname);
  const perDevice = isDevices || /^\/api\/(?:positions|events|reports)(?:\/|$)/i.test(call.pathname);
  if (!perDevice || !body || typeof body !== "object") return body;
  const keep = (row: any) => allowed.has(numberOf(isDevices ? row?.id : row?.deviceId));
  if (Array.isArray(body)) return body.filter(keep);
  if ((body as any).id === undefined && (body as any).deviceId === undefined) return body;
  return keep(body) ? body : null;
}

/** The same for the live feed: `live` rows carry deviceId. */
export function filterLivePayload<T extends { live?: unknown; count?: unknown }>(payload: T, allowed: ReadonlySet<number>): T {
  if (!Array.isArray(payload?.live)) return payload;
  const live = payload.live.filter((row: any) => allowed.has(numberOf(row?.deviceId)));
  return { ...payload, live, count: live.length };
}

export type TokenOwner = { userId: string; email: string; name: string };

/** Access tokens belong to the person who made them; older ones carry only a user name. */
export function ownsAccessToken(token: { ownerId?: string; username?: string }, owner: TokenOwner): boolean {
  if (token.ownerId) return token.ownerId === owner.userId;
  const username = String(token.username ?? "").trim().toLowerCase();
  return Boolean(username) && username === owner.email.trim().toLowerCase();
}

/** The share token inside a live-location link, so only a link made here can be mailed. */
export function shareTokenFromUrl(shareUrl: string): string {
  return /[0-9a-f]{64}/i.exec(String(shareUrl ?? ""))?.[0] ?? "";
}
