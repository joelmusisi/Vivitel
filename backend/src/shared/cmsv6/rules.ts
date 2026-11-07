import { cmsv6ConfigKey } from "./storage";
import { cmsv6AlarmMappingForAlert } from "./alarmTypes";
import type { Cmsv6CallResult } from "./client";
import type { Cmsv6DeviceScope } from "./deviceScope";
import { cmsv6ScopeHasDevice } from "./deviceScope";
import { normalizeCmsv6DeviceId, padCmsv6DeviceId } from "./standalone";

/**
 * VIVI notification bindings → CMSV6 linkage rules (Rules module), off the ZA server only.
 *
 * One CMSV6 login sees every company's rules, so VIVI only ever touches rules it created
 * for this tenant + site. Their ids are kept in a per-site registry (scoped KV); edit,
 * delete and device assignment refuse any id that is not in it. Devices must be the site's
 * own standalone cameras.
 */

/** CMSV6 rule type for linkage alarms ("Fixed transmission 13" in the web API docs). */
export const CMSV6_LINKAGE_RULE_TYPE = 13;

/** CMSV6 actions that change rules. Only the /cmsv6/rules routes may call them off ZA. */
export const CMSV6_RULE_WRITE_ACTIONS = [
  "StandardApiAction_mergeRule",
  "StandardApiAction_editRule",
  "StandardApiAction_delRule",
  "StandardApiAction_devRulePermit",
  "StandardApiAction_delDevRule",
  "StandardApiAction_loadRules",
  "StandardApiAction_loadDevRuleByRuleId",
  "StandardApiAction_queryRuleList"
] as const;

export function isCmsv6RuleAction(action: unknown): boolean {
  const needle = String(action ?? "").trim().replace(/\.action$/i, "").toLowerCase();
  if (!needle) return false;
  return CMSV6_RULE_WRITE_ACTIONS.some((name) => {
    const lower = name.toLowerCase();
    return lower === needle || lower.endsWith(`_${needle}`);
  });
}

export type Cmsv6RuleAlertInput = {
  description: string;
  video?: { enabled?: boolean; beforeSeconds?: number; afterSeconds?: number; durationSeconds?: number; views?: string[] };
};

export type Cmsv6RuleSpec = {
  key: string;
  groupId: string;
  alertName: string;
  armType: number;
  name: string;
  text: string;
  param: string;
  begintime: string;
  endtime: string;
};

export type Cmsv6RuleRegistryEntry = {
  id: string;
  groupId: string;
  alertName: string;
  armType: number;
  name: string;
  devices: string[];
  updatedAt: string;
};

export type Cmsv6RuleRegistry = { rules: Record<string, Cmsv6RuleRegistryEntry> };

const text = (value: unknown) => String(value ?? "").trim();

function shortHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0").slice(0, 6);
}

const CHANNEL_MASK_LENGTH = 16;

function channelMask(views: string[] | undefined): string {
  const bits = new Array(CHANNEL_MASK_LENGTH).fill("0");
  const list = (views ?? []).map((view) => text(view).toLowerCase()).filter(Boolean);
  // MR700: channel 1 road, channel 2 cabin. No views given → both.
  const road = !list.length || list.some((view) => /road|front|ch ?1|adas/.test(view));
  const cabin = !list.length || list.some((view) => /cabin|driver|inside|ch ?2|dms/.test(view));
  if (road) bits[0] = "1";
  if (cabin) bits[1] = "1";
  return bits.join("");
}

/** Linkage "param": P1 photo, P2 photo channels, P3 video seconds, P4 video channels, P5 phone, P6 email. */
export function cmsv6LinkageParam(video?: Cmsv6RuleAlertInput["video"]): string {
  const off = "0".repeat(CHANNEL_MASK_LENGTH);
  if (!video?.enabled) return `0,${off},0,${off},,`;
  const duration = Number(video.durationSeconds);
  const window = Number.isFinite(duration) && duration > 0
    ? duration
    : (Number(video.beforeSeconds) || 0) + (Number(video.afterSeconds) || 0);
  const seconds = Math.max(0, Math.min(1800, Math.round(window || 10)));
  const mask = channelMask(video.views);
  return `1,${mask},${seconds},${mask},,`;
}

/**
 * One CMSV6 rule per (alert, alarm type). Alerts with no CMSV6 alarm type are returned
 * in `unmapped` and stay VIVI-only.
 */
export function buildCmsv6RuleSpecs(input: {
  tenantId: string;
  site: string;
  groupId: string;
  alerts: Cmsv6RuleAlertInput[];
}): { specs: Cmsv6RuleSpec[]; unmapped: string[] } {
  const groupId = text(input.groupId);
  const tag = shortHash(`${text(input.tenantId).toLowerCase()}|${text(input.site).toLowerCase()}|${groupId}`);
  const specs: Cmsv6RuleSpec[] = [];
  const unmapped: string[] = [];
  const seen = new Set<string>();
  for (const alert of input.alerts ?? []) {
    const alertName = text(alert?.description);
    if (!alertName) continue;
    const mapping = cmsv6AlarmMappingForAlert(alertName);
    if (!mapping) {
      if (!unmapped.includes(alertName)) unmapped.push(alertName);
      continue;
    }
    for (const armType of mapping.armTypes) {
      const key = `${groupId}|${armType}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const label = alertName.length > 32 ? `${alertName.slice(0, 31)}…` : alertName;
      specs.push({
        key,
        groupId,
        alertName,
        armType,
        name: `VIVI ${label} ${armType} ${tag}`,
        text: alertName,
        param: cmsv6LinkageParam(alert.video),
        begintime: "00:00:00",
        endtime: "23:59:59"
      });
    }
  }
  return { specs, unmapped };
}

export function parseCmsv6RuleRegistry(raw: string | null | undefined): Cmsv6RuleRegistry {
  if (!raw) return { rules: {} };
  try {
    const parsed = JSON.parse(raw) as Cmsv6RuleRegistry;
    if (parsed && typeof parsed === "object" && parsed.rules && typeof parsed.rules === "object") return { rules: { ...parsed.rules } };
  } catch {
    // a damaged registry starts empty; rules VIVI cannot name are never touched
  }
  return { rules: {} };
}

export type Cmsv6RuleCall = (action: string, params: Record<string, unknown>) => Promise<Cmsv6CallResult>;

export type Cmsv6RuleRegistryStore = {
  read: () => Promise<Cmsv6RuleRegistry>;
  write: (registry: Cmsv6RuleRegistry) => Promise<void>;
};

export type Cmsv6RuleSyncResult = {
  ok: boolean;
  created: number;
  updated: number;
  deleted: number;
  assigned: number;
  unassigned: number;
  unmapped: string[];
  errors: string[];
  rules: Array<{ id: string; alertName: string; armType: number; devices: string[] }>;
};

/** Rule and association rows sit under different list keys per version: take the first array of objects. */
export function cmsv6AnyRows(value: unknown, depth = 0): Record<string, unknown>[] {
  if (depth > 4 || value == null || typeof value !== "object") return [];
  if (Array.isArray(value)) {
    return value.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object" && !Array.isArray(item)));
  }
  for (const nested of Object.values(value as Record<string, unknown>)) {
    if (!nested || typeof nested !== "object") continue;
    const rows = cmsv6AnyRows(nested, depth + 1);
    if (rows.length) return rows;
  }
  return [];
}

function pickRuleId(data: Record<string, unknown>): string {
  for (const key of ["id", "ruleId", "ruleID"]) {
    const value = text(data[key]);
    if (value && value !== "0") return value;
  }
  const nested = data.rule && typeof data.rule === "object" ? (data.rule as Record<string, unknown>) : null;
  return nested ? text(nested.id) : "";
}

async function findRuleIdByName(call: Cmsv6RuleCall, name: string): Promise<string> {
  const listed = await call("StandardApiAction_loadRules", {
    ruleType: CMSV6_LINKAGE_RULE_TYPE,
    name,
    currentPage: 1,
    pageRecords: 50
  });
  if (!listed.ok) return "";
  const row = cmsv6AnyRows(listed.data).find((item) => text(item.name) === name);
  return row ? text(row.id ?? row.ruleId) : "";
}

async function ruleDevices(call: Cmsv6RuleCall, ruleId: string): Promise<string[] | null> {
  const listed = await call("StandardApiAction_loadDevRuleByRuleId", { ruleId, currentPage: 1, pageRecords: 200 });
  if (!listed.ok) return null;
  return cmsv6AnyRows(listed.data)
    .map((row) => normalizeCmsv6DeviceId(row.devIdno ?? row.did ?? row.devIDNO ?? row.deviceId))
    .filter(Boolean);
}

const failure = (label: string, result: Cmsv6CallResult) =>
  `${label}: ${result.message || `CMSV6 result ${result.result}`}`;

/**
 * Make CMSV6 hold exactly this group's rules on exactly these devices. Every device must
 * be in the site's scope; registry rules of the group that are no longer wanted are deleted.
 */
export async function syncCmsv6GroupRules(input: {
  call: Cmsv6RuleCall;
  registry: Cmsv6RuleRegistryStore;
  scope: Cmsv6DeviceScope;
  tenantId: string;
  site: string;
  groupId: string;
  alerts: Cmsv6RuleAlertInput[];
  devIdnos: string[];
  now?: () => string;
}): Promise<Cmsv6RuleSyncResult> {
  const now = input.now ?? (() => new Date().toISOString());
  const result: Cmsv6RuleSyncResult = { ok: true, created: 0, updated: 0, deleted: 0, assigned: 0, unassigned: 0, unmapped: [], errors: [], rules: [] };
  const groupId = text(input.groupId);
  if (!groupId) return { ...result, ok: false, errors: ["A configuration group id is required."] };

  const wanted = Array.from(new Set((input.devIdnos ?? []).map((id) => normalizeCmsv6DeviceId(id)).filter(Boolean)));
  const outside = wanted.filter((id) => !cmsv6ScopeHasDevice(input.scope, id));
  if (outside.length) {
    return { ...result, ok: false, errors: ["This device is not a standalone camera of the selected site."] };
  }

  const { specs, unmapped } = buildCmsv6RuleSpecs({ tenantId: input.tenantId, site: input.site, groupId, alerts: input.alerts });
  result.unmapped = unmapped;
  const registry = await input.registry.read();
  const wantedKeys = new Set(specs.map((spec) => spec.key));

  // Rules of this group VIVI made before and no longer wants.
  for (const [key, entry] of Object.entries(registry.rules)) {
    if (entry.groupId !== groupId || wantedKeys.has(key)) continue;
    const removed = await input.call("StandardApiAction_delRule", { id: entry.id });
    if (removed.ok || removed.result === 4) {
      delete registry.rules[key];
      result.deleted += 1;
    } else {
      result.errors.push(failure(`Delete rule ${entry.name}`, removed));
    }
  }

  for (const spec of specs) {
    const existing = registry.rules[spec.key];
    let ruleId = existing?.id ?? "";
    if (ruleId) {
      const edited = await input.call("StandardApiAction_editRule", {
        id: ruleId,
        name: spec.name,
        begintime: spec.begintime,
        endtime: spec.endtime,
        param: spec.param,
        text: spec.text
      });
      if (edited.ok) result.updated += 1;
      else if (edited.result === 4) ruleId = "";
      else {
        result.errors.push(failure(`Edit rule ${spec.name}`, edited));
        continue;
      }
    }
    if (!ruleId) {
      const created = await input.call("StandardApiAction_mergeRule", {
        name: spec.name,
        type: CMSV6_LINKAGE_RULE_TYPE,
        alarmType: spec.armType,
        begintime: spec.begintime,
        endtime: spec.endtime,
        param: spec.param,
        text: spec.text
      });
      if (!created.ok && created.result !== 3) {
        result.errors.push(failure(`Create rule ${spec.name}`, created));
        continue;
      }
      ruleId = (created.ok ? pickRuleId(created.data) : "") || (await findRuleIdByName(input.call, spec.name));
      if (!ruleId) {
        result.errors.push(`Create rule ${spec.name}: CMSV6 returned no rule id.`);
        continue;
      }
      result.created += 1;
    }

    const current = (await ruleDevices(input.call, ruleId)) ?? [];
    const missing = wanted.filter((id) => !current.includes(id));
    // A rule VIVI owns holds only this group's devices.
    const extra = current.filter((id) => !wanted.includes(id));
    if (missing.length) {
      const permit = await input.call("StandardApiAction_devRulePermit", {
        ruleId,
        devIdno: missing.map((id) => padCmsv6DeviceId(id)).join(",")
      });
      if (permit.ok) result.assigned += missing.length;
      else result.errors.push(failure(`Assign devices to ${spec.name}`, permit));
    }
    if (extra.length) {
      const removed = await input.call("StandardApiAction_delDevRule", {
        ruleId,
        devIdno: extra.map((id) => padCmsv6DeviceId(id)).join(",")
      });
      if (removed.ok) result.unassigned += extra.length;
      else result.errors.push(failure(`Remove devices from ${spec.name}`, removed));
    }

    registry.rules[spec.key] = {
      id: ruleId,
      groupId,
      alertName: spec.alertName,
      armType: spec.armType,
      name: spec.name,
      devices: wanted.map((id) => padCmsv6DeviceId(id)),
      updatedAt: now()
    };
    result.rules.push({ id: ruleId, alertName: spec.alertName, armType: spec.armType, devices: wanted.map((id) => padCmsv6DeviceId(id)) });
  }

  await input.registry.write(registry);
  result.ok = result.errors.length === 0;
  return result;
}

/** Delete every rule VIVI made for this group (group deleted, or no standalone assets left). */
export async function deleteCmsv6GroupRules(input: {
  call: Cmsv6RuleCall;
  registry: Cmsv6RuleRegistryStore;
  groupId: string;
}): Promise<{ ok: boolean; deleted: number; errors: string[] }> {
  const groupId = text(input.groupId);
  const registry = await input.registry.read();
  const errors: string[] = [];
  let deleted = 0;
  for (const [key, entry] of Object.entries(registry.rules)) {
    // The group's own rules and its cameras with an override binding ("<group>~<asset>").
    if (entry.groupId !== groupId && !entry.groupId.startsWith(`${groupId}~`)) continue;
    const removed = await input.call("StandardApiAction_delRule", { id: entry.id });
    if (removed.ok || removed.result === 4) {
      delete registry.rules[key];
      deleted += 1;
    } else {
      errors.push(failure(`Delete rule ${entry.name}`, removed));
    }
  }
  await input.registry.write(registry);
  return { ok: errors.length === 0, deleted, errors };
}

/** The group's rules as VIVI recorded them (no platform call). */
export function listCmsv6GroupRules(registry: Cmsv6RuleRegistry, groupId: string) {
  const id = text(groupId);
  return Object.values(registry.rules).filter((entry) => !id || entry.groupId === id);
}

/** Per tenant + site registry of the rules VIVI created on CMSV6 (scoped KV key). */
export function cmsv6RuleRegistryKey(tenantId: string, site: string): string {
  return `${cmsv6ConfigKey(tenantId, site)}:rules`;
}

/** Registry store on a KV-like object. */
export function cmsv6RuleRegistryStore(
  kv: { get: (key: string) => Promise<string | null | undefined>; set: (key: string, value: string) => Promise<void> },
  tenantId: string,
  site: string
): Cmsv6RuleRegistryStore {
  const key = cmsv6RuleRegistryKey(tenantId, site);
  return {
    read: async () => parseCmsv6RuleRegistry(await kv.get(key)),
    write: (registry) => kv.set(key, JSON.stringify(registry))
  };
}
