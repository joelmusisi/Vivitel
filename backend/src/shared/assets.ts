import { parseStoredJson } from "./json";

// Global state - initialized by vps_server.ts
declare let db: any;

let assetMirror:
  | {
      mirrorAssetUpsert: (args: { tenantId: string; assetId: string; updatedAt: string; assetData: Record<string, unknown> }) => Promise<void>;
    }
  | null = null;

export function configureAssetMirror(mirror: {
  mirrorAssetUpsert: (args: { tenantId: string; assetId: string; updatedAt: string; assetData: Record<string, unknown> }) => Promise<void>;
} | null) {
  assetMirror = mirror;
}

export function nextAvailableNumericId(used: number[]): number {
  const set = new Set(
    used
      .filter((n) => Number.isFinite(n) && n > 0)
      .map((n) => Math.floor(n))
  );
  let candidate = 1;
  while (set.has(candidate)) candidate += 1;
  return candidate;
}

/** Asset IDs are numbered per site; assets with no site share one "unset" sequence. */
export function assetSiteKey(data: unknown): string {
  return String((data as any)?.site ?? "").trim().toLowerCase() || "__unset__";
}

/**
 * Numeric asset IDs in use. With `site`, only that site's assets (asset IDs run 1, 2, 3… per site).
 */
export function listAssetIdsForTenant(tenant: string, rawTenant?: string, site?: unknown): number[] {
  try {
    const t = tenant || "";
    const r = String(rawTenant ?? "").trim();
    const rows = r && r !== t
      ? db.prepare("SELECT data FROM assets WHERE tenant_id = ? OR tenant_id = ?").all(t, r)
      : db.prepare("SELECT data FROM assets WHERE tenant_id = ?").all(t);
    const siteKey = site === undefined ? null : assetSiteKey({ site });
    const ids: number[] = [];
    for (const row of rows as any[]) {
      try {
        const parsed = JSON.parse(String((row as any).data ?? "{}"));
        if (siteKey !== null && assetSiteKey(parsed) !== siteKey) continue;
        const n = Number((parsed as any).assetId ?? 0);
        if (n > 0) ids.push(n);
      } catch {
        // ignore
      }
    }
    return ids;
  } catch {
    return [];
  }
}

type NumberableAsset = { id: string; data: Record<string, unknown>; updatedAt: string };

const validAssetId = (data: unknown): number => {
  const n = Math.floor(Number((data as any)?.assetId ?? 0));
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/**
 * Asset IDs are permanent: an asset keeps the ID it got at creation for its whole life
 * (edits, site moves and deletions of other assets never change it).
 * Only assets with no ID yet get one: the next number in their site, after the highest ID
 * in that site and never below the site's stored counter (`nextBySite`), so deleted IDs are not reused.
 * Returns the rows to write and each touched site's next counter value.
 */
export function planMissingAssetIds(
  rows: NumberableAsset[],
  nextBySite: Map<string, number> = new Map()
): { updates: NumberableAsset[]; nextBySite: Map<string, number> } {
  const bySite = new Map<string, NumberableAsset[]>();
  for (const row of rows) {
    const key = assetSiteKey(row.data);
    const list = bySite.get(key) ?? [];
    list.push(row);
    bySite.set(key, list);
  }
  const updates: NumberableAsset[] = [];
  const nextOut = new Map<string, number>();
  for (const [key, list] of bySite) {
    const missing = list
      .filter((row) => !validAssetId(row.data))
      .sort((a, b) => String(a.updatedAt).localeCompare(String(b.updatedAt)) || a.id.localeCompare(b.id));
    if (!missing.length) continue;
    const highest = list.reduce((max, row) => Math.max(max, validAssetId(row.data)), 0);
    let next = Math.max(highest + 1, Math.floor(Number(nextBySite.get(key) ?? 0)) || 0);
    for (const row of missing) {
      updates.push({ ...row, data: { ...row.data, assetId: next } });
      next += 1;
    }
    nextOut.set(key, next);
  }
  return { updates, nextBySite: nextOut };
}

const readSiteAssetCounters = (tenant: string): Map<string, number> => {
  const counters = new Map<string, number>();
  try {
    const rows = db.prepare("SELECT site, next_seq FROM site_asset_seq WHERE tenant_id = ?").all(tenant) as Array<any>;
    for (const row of rows ?? []) counters.set(String(row?.site ?? ""), Number(row?.next_seq ?? 0) || 0);
  } catch {
    // Counter table unavailable (in-memory mode): fall back to highest ID + 1.
  }
  return counters;
};

const writeSiteAssetCounters = (tenant: string, counters: Map<string, number>) => {
  try {
    const stmt = db.prepare(
      "INSERT INTO site_asset_seq (site, tenant_id, next_seq) VALUES (?, ?, ?) ON CONFLICT(site, tenant_id) DO UPDATE SET next_seq = MAX(next_seq, excluded.next_seq)"
    );
    for (const [site, next] of counters) stmt.run(site, tenant, next);
  } catch {
    // ignore: IDs already written stay; the counter only prevents reuse after deletions
  }
};

/** Gives an Asset ID to assets that have none. Never changes an existing Asset ID. */
export function normalizeAssetIdsForTenant(tenant: string) {
  try {
    const rows = db.prepare("SELECT id, data, updated_at FROM assets WHERE tenant_id = ?").all(tenant) as Array<any>;
    if (!rows.length) return;

    const numberable: NumberableAsset[] = [];
    for (const row of rows) {
      const id = String(row?.id ?? "").trim();
      if (!id) continue;
      const parsed = parseStoredJson(row?.data) ?? {};
      numberable.push({
        id,
        data: { ...(parsed as any), id },
        updatedAt: String(row?.updated_at ?? "") || new Date().toISOString()
      });
    }

    const { updates, nextBySite } = planMissingAssetIds(numberable, readSiteAssetCounters(tenant));
    if (!updates.length) return;
    const stmt = db.prepare("INSERT OR REPLACE INTO assets (id, tenant_id, data, updated_at) VALUES (?, ?, ?, ?)");
    for (const u of updates) {
      stmt.run(u.id, tenant, JSON.stringify(u.data), u.updatedAt);
      void assetMirror?.mirrorAssetUpsert({ tenantId: tenant, assetId: u.id, updatedAt: u.updatedAt, assetData: u.data });
    }
    writeSiteAssetCounters(tenant, nextBySite);
  } catch {
    // ignore normalization failures
  }
}
