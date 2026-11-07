import type { NotificationRow } from "../data/notificationLibrary";
import { callCmsv6 } from "./api";
import { cmsv6StandaloneBypassesTraccar } from "./cms808";
import { cmsv6AlarmMappingForAlert } from "./cmsv6AlarmTypes";
import { sitesEquivalent } from "./bindingResolve";
import { readActiveSiteName } from "./tenantContext";

/**
 * Configuration group compile, CMSV6 side (off the ZA server only).
 *
 * A group's assets are split by source: tracking devices keep the existing compile
 * untouched; standalone CMSV6 cameras get the group's notification binding written to
 * CMSV6 as linkage rules (Rules module), assigned to exactly those cameras.
 */

type AssetLike = Record<string, any>;

export type ConfigGroupAssetSplit<T extends AssetLike> = {
  /** Assets that keep the existing (non-CMSV6) compile path. */
  tracking: T[];
  /** Standalone CMSV6 cameras off ZA. */
  standalone: T[];
};

export function splitConfigGroupAssetsBySource<T extends AssetLike>(assets: T[]): ConfigGroupAssetSplit<T> {
  const tracking: T[] = [];
  const standalone: T[] = [];
  for (const asset of assets ?? []) {
    if (!asset) continue;
    if (cmsv6StandaloneBypassesTraccar(asset)) standalone.push(asset);
    else tracking.push(asset);
  }
  return { tracking, standalone };
}

export function standaloneCameraDeviceId(asset: AssetLike): string {
  const raw = String(asset?.cameraSerial ?? asset?.devIdno ?? asset?.imei ?? "").trim();
  if (raw) return raw.replace(/^cms808:/i, "");
  return String(asset?.id ?? "").replace(/^cms808:/i, "").trim();
}

export type Cmsv6RuleAlertPayload = {
  description: string;
  video?: { enabled?: boolean; beforeSeconds?: number; afterSeconds?: number; durationSeconds?: number; views?: string[] };
};

/** Bound, available library rows → alerts for CMSV6 (unmapped ones listed apart). */
export function cmsv6AlertsFromLibraryItems(items: NotificationRow[]): { alerts: Cmsv6RuleAlertPayload[]; unmapped: string[] } {
  const alerts: Cmsv6RuleAlertPayload[] = [];
  const unmapped: string[] = [];
  for (const row of items ?? []) {
    const description = String(row?.description ?? "").trim();
    if (!description) continue;
    if (String(row.availability ?? "").trim().toLowerCase() !== "available") continue;
    if (!cmsv6AlarmMappingForAlert(description)) {
      unmapped.push(description);
      continue;
    }
    alerts.push({ description, ...(row.notificationVideo ? { video: { ...row.notificationVideo } } : {}) });
  }
  return { alerts, unmapped };
}

export type Cmsv6GroupCompileResult = {
  ok: boolean;
  errors: string[];
  /** Alerts that stay in VIVI only (no CMSV6 alarm type). */
  unmapped: string[];
  rules: number;
  devices: string[];
};

export async function compileConfigGroupToCmsv6Rules(input: {
  groupId: string;
  site: string;
  standaloneAssets: AssetLike[];
  libraryItems: NotificationRow[];
}): Promise<Cmsv6GroupCompileResult> {
  const devices = Array.from(new Set(input.standaloneAssets.map(standaloneCameraDeviceId).filter(Boolean)));
  const { alerts, unmapped } = cmsv6AlertsFromLibraryItems(input.libraryItems);
  const active = readActiveSiteName();
  if (!sitesEquivalent(active, input.site)) {
    return {
      ok: false,
      errors: [`Select site "${input.site}" in the org ribbon to compile its standalone cameras to CMSV6.`],
      unmapped,
      rules: 0,
      devices
    };
  }
  type SyncReply = { ok?: boolean; errors?: string[]; error?: string; rules?: unknown[]; unmapped?: string[] };
  const result: SyncReply | null = await callCmsv6<SyncReply>(
    "/cmsv6/rules/sync",
    { method: "POST", body: JSON.stringify({ site: input.site, groupId: input.groupId, alerts, devIdnos: devices }) }
  ).catch((error: unknown): SyncReply => ({ ok: false, errors: [`CMSV6 rules: ${String((error as Error)?.message ?? error)}`] }));
  const errors = Array.isArray(result?.errors) ? result.errors.map(String) : [];
  if (!result?.ok && !errors.length) errors.push(String(result?.error ?? "CMSV6 did not accept the rules."));
  return {
    ok: Boolean(result?.ok),
    errors: errors.map((message) => (message.startsWith("CMSV6") ? message : `CMSV6: ${message}`)),
    unmapped: Array.from(new Set([...unmapped, ...(result?.unmapped ?? [])])),
    rules: Array.isArray(result?.rules) ? result.rules.length : 0,
    devices
  };
}

/** Group removed: delete the CMSV6 rules VIVI made for it on this site. */
export async function deleteConfigGroupCmsv6Rules(groupId: string, site: string): Promise<{ ok: boolean; errors: string[] }> {
  const result = await callCmsv6<{ ok?: boolean; errors?: string[] }>("/cmsv6/rules/delete", {
    method: "POST",
    body: JSON.stringify({ site, groupId })
  }).catch(() => ({ ok: false, errors: ["CMSV6 rules could not be removed."] }));
  return { ok: Boolean(result?.ok), errors: result?.errors ?? [] };
}
