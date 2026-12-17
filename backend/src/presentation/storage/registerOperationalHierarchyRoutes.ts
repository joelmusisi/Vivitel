import type { Express } from "express";
import { isRegionId } from "../../shared/regionServers";
import { readScopeMove, runScopeMove, setScopeMoveStatus } from "../../shared/scopeMoveStore";

interface RegisterOperationalHierarchyRoutesDeps {
  app: Express;
  db: any;
  requireApiKey: (req: any, res: any) => boolean;
  /** Valkey delete; lists cached per database are dropped after a move so they show the new place at once. */
  cacheDel?: (...keys: string[]) => Promise<void>;
}

/** Cached per-database lists a move makes stale. */
export function scopeMoveCacheKeys(tenants: string[]): string[] {
  const keys = new Set<string>();
  const list = tenants.filter(Boolean);
  for (const tenant of list) {
    for (const suffix of ["cameras", "cfg-groups", "device-reporting-settings"]) keys.add(`vivi:${tenant}:${suffix}`);
    for (const raw of ["", ...list]) {
      keys.add(`vivi:${tenant}:${raw}:assets`);
      keys.add(`vivi:${raw}:${tenant}:assets`);
    }
  }
  return [...keys];
}

export function registerOperationalHierarchyRoutes(
  deps: RegisterOperationalHierarchyRoutesDeps,
): void {
  const { app, db, requireApiKey, cacheDel } = deps;

  app.get("/operational/hierarchy", (req, res) => {
    if (!requireApiKey(req, res))
      return res.status(401).json({ error: "Unauthorized" });
    const region = String(req.header("x-vivi-region") ?? "")
      .trim()
      .toLowerCase();
    if (!isRegionId(region))
      return res
        .status(400)
        .json({ error: "A valid x-vivi-region is required." });

    const row = db
      .prepare(
        "SELECT data, updated_at FROM operational_hierarchies WHERE region_id = ?",
      )
      .get(region);
    if (!row) return res.json({ hierarchy: null });

    try {
      return res.json({
        hierarchy: JSON.parse(String(row.data ?? "")),
        updatedAt: row.updated_at,
      });
    } catch {
      return res
        .status(500)
        .json({ error: "Stored operational hierarchy is invalid JSON." });
    }
  });

  app.put("/operational/hierarchy", (req, res) => {
    if (!requireApiKey(req, res))
      return res.status(401).json({ error: "Unauthorized" });
    const region = String(req.header("x-vivi-region") ?? "")
      .trim()
      .toLowerCase();
    if (!isRegionId(region))
      return res
        .status(400)
        .json({ error: "A valid x-vivi-region is required." });

    const hierarchy = req.body?.hierarchy;
    if (
      !hierarchy ||
      typeof hierarchy !== "object" ||
      !Array.isArray(hierarchy.dealers)
    ) {
      return res
        .status(400)
        .json({ error: "hierarchy.dealers must be an array." });
    }

    const updatedAt = new Date().toISOString();
    db.prepare(
      "INSERT INTO operational_hierarchies (region_id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(region_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at",
    ).run(region, JSON.stringify(hierarchy), updatedAt);
    return res.json({ stored: true, region, updatedAt });
  });

  /** Preview or apply a site/database move: tree, data and log in one SQLite transaction. */
  app.post("/operational/hierarchy/move", (req, res) => {
    if (!requireApiKey(req, res))
      return res.status(401).json({ error: "Unauthorized" });
    const region = String(req.header("x-vivi-region") ?? "")
      .trim()
      .toLowerCase();
    if (!isRegionId(region))
      return res
        .status(400)
        .json({ error: "A valid x-vivi-region is required." });
    const body = req.body ?? {};
    const result = runScopeMove(db, {
      request: {
        kind: body.kind,
        id: String(body.id ?? ""),
        targetId: String(body.targetId ?? ""),
      },
      region,
      dryRun: body.dryRun !== false,
      moveId: String(body.moveId ?? "").trim() || undefined,
      actor: String(body.actor ?? "").trim() || undefined,
      rbac: body.rbac,
    });
    if (!result.ok)
      return res
        .status(result.status)
        .json({ ok: false, code: result.code, error: result.error });
    if (!result.dryRun && cacheDel) {
      void cacheDel(...scopeMoveCacheKeys([...result.plan.fromTenants, ...result.plan.toTenants])).catch(() => undefined);
    }
    return res.json(result);
  });

  app.get("/operational/hierarchy/move", (req, res) => {
    if (!requireApiKey(req, res))
      return res.status(401).json({ error: "Unauthorized" });
    const move = readScopeMove(db, String(req.query?.id ?? ""));
    if (!move) return res.status(404).json({ ok: false, error: "Move not found." });
    return res.json({ ok: true, move });
  });

  app.post("/operational/hierarchy/move/status", (req, res) => {
    if (!requireApiKey(req, res))
      return res.status(401).json({ error: "Unauthorized" });
    const status = String(req.body?.status ?? "");
    if (status !== "complete" && status !== "reverted")
      return res.status(400).json({ ok: false, error: "status must be complete or reverted" });
    const changed = setScopeMoveStatus(db, String(req.body?.id ?? ""), status);
    return res.json({ ok: true, changed });
  });
}
