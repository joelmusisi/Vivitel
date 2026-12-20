import type { HierarchyRoot } from "./api";

export type MoveKind = "site" | "database";

export type MoveSelection = { kind: MoveKind; id: string; dbId: string };

export type MoveTarget = {
  id: string;
  label: string;
  group: string;
  /** "current": the item is already there. "name": a sibling there has the same name. */
  blocked: "" | "current" | "name";
};

const text = (value: unknown) => String(value ?? "").trim();
const same = (a: unknown, b: unknown) => text(a).toLowerCase() === text(b).toLowerCase();

export type LocatedItem = {
  kind: MoveKind;
  id: string;
  name: string;
  dealerId: string;
  dealerName: string;
  orgId: string;
  orgName: string;
  dbId: string;
  dbName: string;
};

export function locateHierarchyItem(hierarchy: HierarchyRoot | null, kind: MoveKind, id: string): LocatedItem | null {
  for (const dealer of hierarchy?.dealers ?? []) {
    for (const org of dealer.organisations ?? []) {
      for (const db of org.databases ?? []) {
        const base = {
          dealerId: dealer.id,
          dealerName: text(dealer.name),
          orgId: org.id,
          orgName: text(org.name),
          dbId: db.id,
          dbName: text(db.name)
        };
        if (kind === "database" && db.id === id) return { kind, id, name: text(db.name), ...base };
        if (kind === "site") {
          const site = (db.sites ?? []).find((row) => row.id === id);
          if (site) return { kind, id, name: text(site.name), ...base };
        }
      }
    }
  }
  return null;
}

/** Where the item may go: databases for a site, organisations for a database. Same rules as the server. */
export function moveTargets(hierarchy: HierarchyRoot | null, item: LocatedItem | null): MoveTarget[] {
  if (!item) return [];
  const out: MoveTarget[] = [];
  for (const dealer of hierarchy?.dealers ?? []) {
    for (const org of dealer.organisations ?? []) {
      if (item.kind === "database") {
        out.push({
          id: org.id,
          label: text(org.name),
          group: text(dealer.name),
          blocked:
            org.id === item.orgId
              ? "current"
              : (org.databases ?? []).some((db) => same(db.name, item.name))
                ? "name"
                : ""
        });
        continue;
      }
      for (const db of org.databases ?? []) {
        out.push({
          id: db.id,
          label: text(db.name),
          group: [text(dealer.name), text(org.name)].filter(Boolean).join(" › "),
          blocked:
            db.id === item.dbId ? "current" : (db.sites ?? []).some((site) => same(site.name, item.name)) ? "name" : ""
        });
      }
    }
  }
  return out;
}

/** Bookkeeping rows that move with their assets but are not things a user would count. */
const UNCOUNTED = new Set(["site_asset_seq", "asset_meta", "asset_identities", "asset_latest_state"]);

const COUNT_LABELS: Record<string, string> = {
  assets: "Assets",
  bindings: "Bindings",
  telemetry_events: "Telemetry",
  telemetry_archives: "Telemetry",
  traccar_webhook_logs: "Telemetry",
  alerts: "Alerts",
  cmsv6_alarm_events: "Alerts",
  trips: "Trips",
  drivers: "Drivers",
  cameras: "Cameras",
  camera_health: "Cameras",
  camera_clips: "Cameras",
  configuration_groups: "Configuration groups",
  device_reporting_settings: "Configuration groups",
  report_archives: "Reports",
  warehouses: "Warehouses",
  kv_store: "Settings and libraries",
  worker_kv: "Settings and libraries",
  user_settings_kv: "Settings and libraries",
  operational_realtime_state: "Settings and libraries"
};

const titleCase = (table: string) =>
  table
    .replace(/^rbac_/, "")
    .split("_")
    .filter(Boolean)
    .map((part, index) => (index === 0 ? part.charAt(0).toUpperCase() + part.slice(1) : part))
    .join(" ");

/** Per-table counts folded into the rows the confirmation shows. */
export function moveCountRows(counts: Record<string, number> | undefined): Array<{ label: string; count: number }> {
  const totals = new Map<string, number>();
  for (const [table, value] of Object.entries(counts ?? {})) {
    const count = Number(value) || 0;
    if (count <= 0 || UNCOUNTED.has(table)) continue;
    const label = COUNT_LABELS[table] ?? (table.startsWith("rbac_") ? "User rights" : titleCase(table));
    totals.set(label, (totals.get(label) ?? 0) + count);
  }
  return [...totals.entries()].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

/** Browser tenant key of a database path. */
export const placeTenantId = (place: { dealerId?: string; orgId?: string; dbId?: string } | undefined) =>
  [place?.dealerId, place?.orgId, place?.dbId].map(text).filter(Boolean).join(":");
