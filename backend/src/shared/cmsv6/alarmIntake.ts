import type { Cmsv6ServerLogin } from "./storage";
import { allMappedCmsv6ArmTypes, cmsv6AlarmMappingsForArmType, cmsv6ArmTypeLabel } from "./alarmTypes";
import { siteScopesMatch } from "../scopeIsolation";
import { cmsv6ConfigKey } from "./storage";
import { loadPlatformConfig, parseCmsInstantMs } from "./assetRefresh";
import { cmsv6Call, type Cmsv6CallResult } from "./client";
import { cmsv6ObjectRows } from "./rows";
import { isCmsv6StandaloneAssetRecord, normalizeCmsv6DeviceId, padCmsv6DeviceId } from "./standalone";

/**
 * CMSV6 alarms for standalone cameras (off ZA) → VIVI notification events.
 *
 * The Worker's CMSV6 poll reads each site's alarms (queryAlarmDetail) since the last poll
 * and stores one cmsv6_alarm_events row per alarm, under the asset's own
 * tenant. The id is stable (same alarm → same row), so overlapping polls never duplicate.
 */

const text = (value: unknown) => String(value ?? "").trim();
const EAT_OFFSET_MS = 3 * 60 * 60 * 1000;
const FIRST_WINDOW_MS = 30 * 60 * 1000;
const MAX_WINDOW_MS = 24 * 60 * 60 * 1000;
const OVERLAP_MS = 2 * 60 * 1000;
const pad = (value: number) => String(value).padStart(2, "0");

/** CMSV6 API times are platform-local (UTC+3, as for positions). */
export function formatCmsv6AlarmTime(ms: number): string {
  const d = new Date(ms + EAT_OFFSET_MS);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

export type Cmsv6AlarmEvent = {
  id: string;
  tenantId: string;
  assetId: string;
  imei: string;
  createdAt: string;
  data: {
    id: string;
    type: "alarm";
    source: "cmsv6";
    assetId: string;
    site: string;
    createdAt: string;
    alarm: {
      armType: number;
      label: string;
      alertKeys: string[];
      devIdno: string;
      info: string;
      guid: string;
      lat?: number;
      lng?: number;
      speed?: number;
      location: string;
    };
  };
};

function coord(value: unknown): number | undefined {
  const raw = Number(value);
  if (!Number.isFinite(raw) || raw === 0) return undefined;
  if (Math.abs(raw) > 180) {
    const scaled = raw / 1_000_000;
    return Math.abs(scaled) <= 180 ? scaled : undefined;
  }
  return raw;
}

export function cmsv6AlarmEventId(assetId: string, armType: number, atIso: string, guid = ""): string {
  return guid ? `cms808-alarm:${assetId}:${guid}` : `cms808-alarm:${assetId}:${armType}:${atIso}`;
}

/** One platform alarm row → event, or null when VIVI does not map its alarm type. */
export function cmsv6AlarmEventFromRow(input: {
  tenantId: string;
  asset: Record<string, unknown>;
  row: Record<string, unknown>;
}): Cmsv6AlarmEvent | null {
  const { row, asset } = input;
  const armType = Number(row.armType ?? row.alarmType ?? row.atp ?? row.type);
  if (!Number.isFinite(armType) || !cmsv6AlarmMappingsForArmType(armType).length) return null;
  const atMs = parseCmsInstantMs(row.bTime ?? row.time ?? row.armTime ?? row.gpsTime ?? row.gt ?? row.stm);
  if (!Number.isFinite(atMs)) return null;
  const assetId = text(asset.id);
  if (!assetId) return null;
  const atIso = new Date(atMs).toISOString();
  const guid = text(row.guid ?? row.armGuid);
  const id = cmsv6AlarmEventId(assetId, armType, atIso, guid);
  const devIdno = padCmsv6DeviceId(row.devIdno ?? row.DevIDNO ?? row.did ?? asset.cameraSerial ?? asset.imei);
  const speedRaw = Number(row.sp ?? row.speed);
  return {
    id,
    tenantId: input.tenantId,
    assetId,
    imei: text(asset.imei),
    createdAt: atIso,
    data: {
      id,
      type: "alarm",
      source: "cmsv6",
      assetId,
      site: text(asset.site),
      createdAt: atIso,
      alarm: {
        armType,
        label: cmsv6ArmTypeLabel(armType),
        alertKeys: cmsv6AlarmMappingsForArmType(armType).map((mapping) => mapping.key),
        devIdno,
        info: text(row.info ?? row.desc ?? row.armInfo),
        guid,
        lat: coord(row.mlat ?? row.lat ?? row.weiDu),
        lng: coord(row.mlng ?? row.lng ?? row.jingDu),
        // CMSV6 speeds are km/h × 10 on most rows.
        speed: Number.isFinite(speedRaw) ? speedRaw / 10 : undefined,
        location: text(row.pos ?? row.address)
      }
    }
  };
}

export type Cmsv6AlarmCursor = {
  read: () => Promise<number | null>;
  write: (ms: number) => Promise<void>;
};

/**
 * Poll one site's standalone cameras for new alarms and persist them. Bounded: 8 devices,
 * one page of 100 rows each, a window of at most 24 h. The cursor only moves when every
 * device answered, so a failed poll is retried next run.
 */
export async function pollCmsv6SiteAlarms(input: {
  tenantId: string;
  site: string;
  assets: Array<Record<string, unknown>>;
  call: (action: string, params: Record<string, unknown>) => Promise<Cmsv6CallResult>;
  cursor: Cmsv6AlarmCursor;
  persist: (event: Cmsv6AlarmEvent) => Promise<void>;
  now?: number;
}): Promise<{ stored: number; failed: number; window: { from: number; to: number } }> {
  const now = input.now ?? Date.now();
  const last = await input.cursor.read().catch(() => null);
  const from = Math.max(now - MAX_WINDOW_MS, (last && Number.isFinite(last) ? last : now - FIRST_WINDOW_MS) - OVERLAP_MS);
  const window = { from, to: now };
  const targets = input.assets
    .filter((asset) => isCmsv6StandaloneAssetRecord(asset) && siteScopesMatch(text(asset.site), input.site))
    .slice(0, 8);
  let stored = 0;
  let failed = 0;
  const armType = allMappedCmsv6ArmTypes().join(",");
  for (const asset of targets) {
    const devIdno = padCmsv6DeviceId(asset.cameraSerial ?? asset.devIdno ?? asset.imei);
    if (!normalizeCmsv6DeviceId(devIdno)) continue;
    const result = await input
      .call("StandardApiAction_queryAlarmDetail", {
        devIdno,
        begintime: formatCmsv6AlarmTime(from),
        endtime: formatCmsv6AlarmTime(now),
        armType,
        currentPage: 1,
        pageRecords: 100
      })
      .catch(() => null);
    if (!result || !result.ok) {
      failed += 1;
      continue;
    }
    for (const row of cmsv6ObjectRows(result.data)) {
      const event = cmsv6AlarmEventFromRow({ tenantId: input.tenantId, asset, row });
      if (!event) continue;
      try {
        await input.persist(event);
        stored += 1;
      } catch {
        // one bad row must not stop the others
      }
    }
  }
  if (!failed) await input.cursor.write(now).catch(() => undefined);
  return { stored, failed, window };
}

type IntakeKv = {
  get: (key: string) => Promise<string | null | undefined>;
  set: (key: string, value: string) => Promise<void>;
};

/** Per tenant + site poll cursor (scoped KV key). */
export function cmsv6AlarmCursorKey(tenantId: string, site: string): string {
  return `${cmsv6ConfigKey(tenantId, site)}:alarm-cursor`;
}

/**
 * Cron entry point: every enabled site's alarms for one tenant (off ZA; the caller's
 * tenant list already excludes ZA). Sites without a stored login are skipped.
 */
export async function pollCmsv6TenantAlarms(input: {
  kv: IntakeKv;
  tenantId: string;
  sites: string[];
  assets: Array<Record<string, unknown>>;
  persist: (event: Cmsv6AlarmEvent) => Promise<void>;
  serverLogin?: Cmsv6ServerLogin;
}): Promise<{ stored: number }> {
  let stored = 0;
  for (const site of input.sites.slice(0, 6)) {
    try {
      const config = await loadPlatformConfig(input.kv, input.tenantId, site, undefined, input.serverLogin);
      if (!config) continue;
      const key = cmsv6AlarmCursorKey(input.tenantId, site);
      const result = await pollCmsv6SiteAlarms({
        tenantId: input.tenantId,
        site,
        assets: input.assets,
        call: (action, params) => cmsv6Call(config, action, params),
        cursor: {
          read: async () => {
            const raw = Number(await input.kv.get(key));
            return Number.isFinite(raw) && raw > 0 ? raw : null;
          },
          write: (ms) => input.kv.set(key, String(ms))
        },
        persist: input.persist
      });
      stored += result.stored;
    } catch {
      // one site must not stop the others
    }
  }
  return { stored };
}

/**
 * Own table, so alarm rows never become an asset's "latest fix" in telemetry_events.
 * Additive only (CREATE IF NOT EXISTS); deploys never drop or reset it.
 */
export const CMSV6_ALARM_EVENTS_TABLE_SQL =
  "CREATE TABLE IF NOT EXISTS cmsv6_alarm_events (id TEXT NOT NULL, tenant_id TEXT NOT NULL, site TEXT, asset_id TEXT, arm_type INTEGER, created_at TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (id, tenant_id))";

export const CMSV6_ALARM_EVENT_UPSERT_SQL =
  "INSERT OR REPLACE INTO cmsv6_alarm_events (id, tenant_id, site, asset_id, arm_type, created_at, data) VALUES (?, ?, ?, ?, ?, ?, ?)";

export function cmsv6AlarmEventParams(event: Cmsv6AlarmEvent): unknown[] {
  return [event.id, event.tenantId, event.data.site, event.assetId, event.data.alarm.armType, event.createdAt, JSON.stringify(event.data)];
}
