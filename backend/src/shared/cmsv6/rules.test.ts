import { describe, expect, it } from "vitest";
import type { Cmsv6CallResult } from "./client";
import { buildCmsv6DeviceScope } from "./deviceScope";
import { cmsv6PassthroughRefused, handleCmsv6RuleRoute } from "./ruleRoutes";
import {
  buildCmsv6RuleSpecs,
  cmsv6LinkageParam,
  cmsv6RuleRegistryKey,
  deleteCmsv6GroupRules,
  isCmsv6RuleAction,
  syncCmsv6GroupRules,
  type Cmsv6RuleRegistry
} from "./rules";
import { CMSV6_DEFAULT_CONFIG } from "./storage";

const SITE = "Riham Demo";
const TENANT = "region:us:riham";
const assets = [
  { id: "a1", site: SITE, standaloneMode: "yes", cameraSerial: "052040000933" },
  { id: "a2", site: SITE, standaloneMode: "yes", cameraSerial: "053020001022" },
  { id: "o1", site: "Other Site", standaloneMode: "yes", cameraSerial: "099999999999" }
];
const scope = buildCmsv6DeviceScope(assets, SITE);

const ok = (data: Record<string, unknown> = {}): Cmsv6CallResult => ({ ok: true, result: 0, message: "", action: "", data });
const fail = (result: number): Cmsv6CallResult => ({ ok: false, result, message: `err ${result}`, action: "", data: {} });

function fakePlatform() {
  const calls: Array<{ action: string; params: Record<string, unknown> }> = [];
  const devices = new Map<string, Set<string>>();
  const rules = new Map<string, Record<string, unknown>>();
  let next = 100;
  const call = async (action: string, params: Record<string, unknown>) => {
    calls.push({ action, params });
    const id = String(params.id ?? params.ruleId ?? "");
    switch (action) {
      case "StandardApiAction_mergeRule": {
        const ruleId = String(next++);
        rules.set(ruleId, { ...params, id: ruleId });
        devices.set(ruleId, new Set());
        return ok({ id: ruleId });
      }
      case "StandardApiAction_editRule":
        if (!rules.has(id)) return fail(4);
        rules.set(id, { ...rules.get(id), ...params });
        return ok();
      case "StandardApiAction_delRule":
        if (!rules.has(id)) return fail(4);
        rules.delete(id);
        devices.delete(id);
        return ok();
      case "StandardApiAction_loadDevRuleByRuleId":
        return ok({ infos: Array.from(devices.get(id) ?? []).map((devIdno) => ({ devIdno, ruleId: id })) });
      case "StandardApiAction_devRulePermit":
        for (const dev of String(params.devIdno).split(",")) devices.get(id)?.add(dev);
        return ok();
      case "StandardApiAction_delDevRule":
        for (const dev of String(params.devIdno).split(",")) devices.get(id)?.delete(dev);
        return ok();
      default:
        return ok();
    }
  };
  return { call, calls, rules, devices };
}

function memoryRegistry(initial: Cmsv6RuleRegistry = { rules: {} }) {
  let state = JSON.parse(JSON.stringify(initial)) as Cmsv6RuleRegistry;
  return {
    read: async () => JSON.parse(JSON.stringify(state)) as Cmsv6RuleRegistry,
    write: async (next: Cmsv6RuleRegistry) => {
      state = JSON.parse(JSON.stringify(next));
    },
    get state() {
      return state;
    }
  };
}

describe("CMSV6 linkage rules from a notification binding", () => {
  it("builds one rule per alarm type and lists the alerts CMSV6 cannot take", () => {
    const { specs, unmapped } = buildCmsv6RuleSpecs({
      tenantId: TENANT,
      site: SITE,
      groupId: "g1",
      alerts: [{ description: "Over speeding" }, { description: "Power cut" }, { description: "Device moving" }]
    });
    expect(specs.map((spec) => spec.armType)).toEqual([11, 161, 206]);
    expect(unmapped).toEqual(["Device moving"]);
    expect(specs[0].name).toMatch(/^VIVI Over speeding 11 [0-9a-f]{6}$/);
    expect(specs.every((spec) => spec.begintime === "00:00:00" && spec.endtime === "23:59:59")).toBe(true);
  });

  it("encodes event video as the linkage param", () => {
    expect(cmsv6LinkageParam(undefined)).toBe("0,0000000000000000,0,0000000000000000,,");
    expect(cmsv6LinkageParam({ enabled: true, beforeSeconds: 10, afterSeconds: 10 })).toBe(
      "1,1100000000000000,20,1100000000000000,,"
    );
    expect(cmsv6LinkageParam({ enabled: true, durationSeconds: 5000, views: ["road"] })).toBe(
      "1,1000000000000000,1800,1000000000000000,,"
    );
  });

  it("creates rules, assigns the site's devices, then edits in place on recompile", async () => {
    const platform = fakePlatform();
    const registry = memoryRegistry();
    const first = await syncCmsv6GroupRules({
      call: platform.call,
      registry,
      scope,
      tenantId: TENANT,
      site: SITE,
      groupId: "g1",
      alerts: [{ description: "Over speeding" }, { description: "VIVI Driver Fatigue" }],
      devIdnos: ["052040000933", "53020001022"]
    });
    expect(first.ok).toBe(true);
    expect(first.created).toBe(4);
    expect(first.assigned).toBe(8);
    const merge = platform.calls.find((c) => c.action === "StandardApiAction_mergeRule")!;
    expect(merge.params).toMatchObject({ type: 13, alarmType: 11 });
    for (const set of platform.devices.values()) expect(Array.from(set).sort()).toEqual(["052040000933", "053020001022"]);

    platform.calls.length = 0;
    const second = await syncCmsv6GroupRules({
      call: platform.call,
      registry,
      scope,
      tenantId: TENANT,
      site: SITE,
      groupId: "g1",
      alerts: [{ description: "Over speeding" }],
      devIdnos: ["052040000933"]
    });
    expect(second.ok).toBe(true);
    expect(second.created).toBe(0);
    expect(second.updated).toBe(1);
    expect(second.deleted).toBe(3);
    expect(second.unassigned).toBe(1);
    expect(platform.rules.size).toBe(1);
    expect(Object.values(registry.state.rules).map((row) => row.armType)).toEqual([11]);
  });

  it("refuses devices of another site and touches nothing", async () => {
    const platform = fakePlatform();
    const result = await syncCmsv6GroupRules({
      call: platform.call,
      registry: memoryRegistry(),
      scope,
      tenantId: TENANT,
      site: SITE,
      groupId: "g1",
      alerts: [{ description: "Over speeding" }],
      devIdnos: ["052040000933", "099999999999"]
    });
    expect(result.ok).toBe(false);
    expect(platform.calls).toEqual([]);
  });

  it("recreates a rule deleted on the platform and only deletes its own group's rules", async () => {
    const platform = fakePlatform();
    const registry = memoryRegistry({
      rules: {
        "g1|11": { id: "7", groupId: "g1", alertName: "Over speeding", armType: 11, name: "x", devices: [], updatedAt: "" },
        "g2|27": { id: "8", groupId: "g2", alertName: "Geofence entered", armType: 27, name: "y", devices: [], updatedAt: "" }
      }
    });
    const result = await syncCmsv6GroupRules({
      call: platform.call,
      registry,
      scope,
      tenantId: TENANT,
      site: SITE,
      groupId: "g1",
      alerts: [{ description: "Over speeding" }],
      devIdnos: []
    });
    expect(result.created).toBe(1);
    expect(registry.state.rules["g2|27"].id).toBe("8");
    const removed = await deleteCmsv6GroupRules({ call: platform.call, registry, groupId: "g1" });
    expect(removed.deleted).toBe(1);
    expect(Object.keys(registry.state.rules)).toEqual(["g2|27"]);
  });

  it("keeps a per-site registry key", () => {
    expect(cmsv6RuleRegistryKey(TENANT, SITE)).not.toBe(cmsv6RuleRegistryKey(TENANT, "Other Site"));
    expect(cmsv6RuleRegistryKey(TENANT, SITE)).toMatch(/^platform:cmsv6:.*:rules$/);
  });
});

describe("rule routes", () => {
  const config = { ...CMSV6_DEFAULT_CONFIG, site: SITE, enabled: true };
  const registry = memoryRegistry();

  it("are not available without a site scope (ZA / VPS)", async () => {
    const out = await handleCmsv6RuleRoute({
      path: "/cmsv6/rules/sync",
      method: "POST",
      payload: {},
      tenantId: TENANT,
      site: SITE,
      config,
      scope: null,
      context: { rules: { allowed: true, registry } }
    });
    expect(out?.status).toBe(404);
  });

  it("need configuration group edit rights to write", async () => {
    const out = await handleCmsv6RuleRoute({
      path: "/cmsv6/rules/sync",
      method: "POST",
      payload: { groupId: "g1", alerts: [], devIdnos: [] },
      tenantId: TENANT,
      site: SITE,
      config,
      scope,
      context: { rules: { allowed: false, registry } }
    });
    expect(out?.status).toBe(403);
  });

  it("refuse another site's device for stored alarm events", async () => {
    const out = await handleCmsv6RuleRoute({
      path: "/cmsv6/alarm-events",
      method: "GET",
      payload: { devIdno: "099999999999" },
      tenantId: TENANT,
      site: SITE,
      config,
      scope,
      context: { alarmEvents: async () => [{ id: "leak" }] }
    });
    expect(out?.status).toBe(403);
  });

  it("ignore other paths", async () => {
    const out = await handleCmsv6RuleRoute({
      path: "/cmsv6/alarms",
      method: "GET",
      payload: {},
      tenantId: TENANT,
      site: SITE,
      config,
      scope,
      context: {}
    });
    expect(out).toBeNull();
  });

  it("block rule actions through the generic passthrough when scoped", () => {
    expect(isCmsv6RuleAction("StandardApiAction_delRule")).toBe(true);
    expect(isCmsv6RuleAction("delRule.action")).toBe(true);
    expect(isCmsv6RuleAction("StandardApiAction_queryAlarmDetail")).toBe(false);
    expect(cmsv6PassthroughRefused("/cmsv6/call", { action: "StandardApiAction_delRule", devIdno: "052040000933" }, true)?.status).toBe(403);
    expect(cmsv6PassthroughRefused("/cmsv6/call", { action: "StandardApiAction_delRule" }, false)).toBeNull();
    expect(cmsv6PassthroughRefused("/cmsv6/call", { action: "StandardApiAction_getDeviceStatus" }, true)).toBeNull();
  });
});
