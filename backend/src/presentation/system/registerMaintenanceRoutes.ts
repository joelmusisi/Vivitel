import type { Express } from "express";
import {
  buildMaintenanceState,
  INACTIVE_MAINTENANCE,
  MAINTENANCE_KV_KEY,
  MAINTENANCE_KV_TENANT,
  parseMaintenanceState,
  publicMaintenanceView,
  type MaintenanceState
} from "../../shared/maintenanceNotice";

interface RegisterMaintenanceRoutesDeps {
  app: Express;
  db: any;
  requireApiKey: (req: any, res: any) => boolean;
}

export function createMaintenanceStore(db: any) {
  return {
    read(): MaintenanceState {
      try {
        const row = db
          ?.prepare("SELECT data FROM kv_store WHERE k = ? AND tenant_id = ?")
          .get(MAINTENANCE_KV_KEY, MAINTENANCE_KV_TENANT) as { data?: string } | undefined;
        return parseMaintenanceState(row?.data ?? null);
      } catch {
        return { ...INACTIVE_MAINTENANCE };
      }
    },
    write(state: MaintenanceState) {
      // Single platform row, upserted in place; no other kv_store rows are touched.
      db.prepare("INSERT OR REPLACE INTO kv_store (k, tenant_id, data, updated_at) VALUES (?, ?, ?, ?)").run(
        MAINTENANCE_KV_KEY,
        MAINTENANCE_KV_TENANT,
        JSON.stringify(state),
        state.updatedAt ?? new Date().toISOString()
      );
    }
  };
}

export function registerMaintenanceRoutes(deps: RegisterMaintenanceRoutesDeps): void {
  const { app, db, requireApiKey } = deps;
  const store = createMaintenanceStore(db);
  // requireApiKey may answer itself (503 when unconfigured) or just return false.
  const authorized = (req: any, res: any) => {
    if (requireApiKey(req, res)) return true;
    if (!res.headersSent) res.status(401).json({ error: "Unauthorized" });
    return false;
  };

  // Public: the login page reads this before anyone signs in.
  app.get("/health/maintenance", (_req, res) => {
    res.set("cache-control", "no-store");
    res.json(publicMaintenanceView(store.read()));
  });

  // Staged deploy only (service API key).
  app.get("/system/maintenance", (req, res) => {
    if (!authorized(req, res)) return;
    res.json(store.read());
  });

  app.post("/system/maintenance", (req, res) => {
    if (!authorized(req, res)) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (typeof body.active !== "boolean") {
      res.status(400).json({ error: "active (boolean) is required" });
      return;
    }
    try {
      const next = buildMaintenanceState(body, store.read());
      store.write(next);
      res.json(next);
    } catch (error: any) {
      res.status(500).json({ error: "Could not save maintenance flag", message: String(error?.message ?? error) });
    }
  });
}
