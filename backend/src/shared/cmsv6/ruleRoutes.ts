import { cmsv6Call } from "./client";
import { cmsv6ScopeHasDevice, type Cmsv6DeviceScope } from "./deviceScope";
import {
  deleteCmsv6GroupRules,
  isCmsv6RuleAction,
  listCmsv6GroupRules,
  syncCmsv6GroupRules,
  type Cmsv6RuleAlertInput,
  type Cmsv6RuleRegistryStore
} from "./rules";
import { normalizeCmsv6DeviceId } from "./standalone";
import type { Cmsv6PlatformConfig } from "./storage";

/**
 * /cmsv6/rules/* and /cmsv6/alarm-events (off ZA only; the Worker passes `rules` /
 * `alarmEvents` only there). Rule routes work on VIVI's own per-site rule registry and the
 * site's own standalone devices, never on other companies' rules.
 */

export const CMSV6_RULE_PATHS = new Set(["/cmsv6/rules", "/cmsv6/rules/sync", "/cmsv6/rules/delete", "/cmsv6/alarm-events"]);

export type Cmsv6RuleRouteContext = {
  rules?: { allowed: boolean; registry: Cmsv6RuleRegistryStore };
  alarmEvents?: (devIdno: string, fromIso: string, toIso: string) => Promise<Array<Record<string, unknown>>>;
};

type Output = { status: number; body: Record<string, unknown> };

const text = (value: unknown) => String(value ?? "").trim();

const list = (value: unknown): string[] =>
  Array.isArray(value) ? value.map(text).filter(Boolean) : text(value).split(",").map((item) => item.trim()).filter(Boolean);

/** The generic passthrough must not reach rule actions when a site scope applies. */
export function cmsv6PassthroughRefused(path: string, payload: Record<string, unknown>, scoped: boolean): Output | null {
  if (!scoped || path !== "/cmsv6/call") return null;
  const action = text(payload.action ?? payload.api);
  if (!isCmsv6RuleAction(action)) return null;
  return { status: 403, body: { ok: false, error: "CMSV6 rules are managed from Configuration Groups." } };
}

export async function handleCmsv6RuleRoute(input: {
  path: string;
  method: string;
  payload: Record<string, unknown>;
  tenantId: string;
  site: string;
  config: Cmsv6PlatformConfig;
  scope: Cmsv6DeviceScope | null;
  context: Cmsv6RuleRouteContext;
}): Promise<Output | null> {
  const { path, method, payload, context } = input;
  if (!CMSV6_RULE_PATHS.has(path)) return null;
  if (!input.scope) return { status: 404, body: { ok: false, error: "Not available on this server." } };

  if (path === "/cmsv6/alarm-events") {
    if (!context.alarmEvents) return { status: 404, body: { ok: false, error: "Not available on this server." } };
    const devIdno = text(payload.devIdno ?? payload.deviceId);
    if (!devIdno || !cmsv6ScopeHasDevice(input.scope, devIdno)) {
      return { status: 403, body: { ok: false, error: "This device is not a standalone camera of the selected site." } };
    }
    const to = text(payload.to) || new Date().toISOString();
    const from = text(payload.from) || new Date(Date.parse(to) - 24 * 60 * 60 * 1000).toISOString();
    const events = await context.alarmEvents(normalizeCmsv6DeviceId(devIdno), from, to).catch(() => []);
    return { status: 200, body: { ok: true, events } };
  }

  if (!context.rules) return { status: 404, body: { ok: false, error: "Not available on this server." } };
  const registry = context.rules.registry;
  const groupId = text(payload.groupId);

  if (path === "/cmsv6/rules" && method === "GET") {
    return { status: 200, body: { ok: true, rules: listCmsv6GroupRules(await registry.read(), groupId) } };
  }
  if (!context.rules.allowed) {
    return { status: 403, body: { ok: false, error: "Configuration group edit rights on this site are needed." } };
  }
  const call = (action: string, params: Record<string, unknown>) => cmsv6Call(input.config, action, params);

  if (path === "/cmsv6/rules/sync" && method === "POST") {
    const alerts = (Array.isArray(payload.alerts) ? payload.alerts : [])
      .filter((row): row is Cmsv6RuleAlertInput => Boolean(row && typeof row === "object" && text((row as any).description)));
    const result = await syncCmsv6GroupRules({
      call,
      registry,
      scope: input.scope,
      tenantId: input.tenantId,
      site: input.site,
      groupId,
      alerts,
      devIdnos: list(payload.devIdnos)
    });
    const refused = result.errors.includes("This device is not a standalone camera of the selected site.");
    return { status: refused ? 403 : result.ok ? 200 : 502, body: { ...result } };
  }

  if (path === "/cmsv6/rules/delete" && method === "POST") {
    if (!groupId) return { status: 400, body: { ok: false, error: "groupId is required." } };
    const result = await deleteCmsv6GroupRules({ call, registry, groupId });
    return { status: result.ok ? 200 : 502, body: { ...result } };
  }

  return { status: 405, body: { ok: false, error: "Unsupported method." } };
}
