import { parseMaintenanceState, publicMaintenanceView } from "./maintenanceNotice";

/**
 * Worker side of GET /health/maintenance. The flag lives on the VPS, which restarts during the
 * VPS module of a staged deploy, so the Worker keeps the last good answer (isolate memory, then
 * the colo Cache API) and serves it while the VPS is unreachable. Never throws.
 */

const FRESH_MS = 15_000;
const VPS_TIMEOUT_MS = 2_500;
const CACHE_URL = "https://maintenance.vivi.internal/health/maintenance";
const CACHE_SECONDS = 12 * 60 * 60;

type CacheLike = {
  match(request: Request | string): Promise<Response | undefined>;
  put(request: Request | string, response: Response): Promise<void>;
};

export type MaintenanceReadDeps = {
  vpsOrigin: string;
  fetchImpl?: typeof fetch;
  cache?: CacheLike | null;
  now?: () => number;
  timeoutMs?: number;
};

let memory: { raw: unknown; at: number } | null = null;

export function resetMaintenanceReadCacheForTests() {
  memory = null;
}

const view = (raw: unknown, now: number, source: "vps" | "cache" | "unavailable") => ({
  ...publicMaintenanceView(parseMaintenanceState(raw, now)),
  source
});

export async function readMaintenanceForWorker(deps: MaintenanceReadDeps) {
  const now = deps.now ?? Date.now;
  const started = now();
  if (memory && started - memory.at < FRESH_MS) return view(memory.raw, started, "vps");

  const origin = String(deps.vpsOrigin ?? "").trim().replace(/\/+$/, "");
  if (origin) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? VPS_TIMEOUT_MS);
    try {
      const response = await (deps.fetchImpl ?? fetch)(`${origin}/health/maintenance`, {
        headers: { accept: "application/json", "x-vivi-forwarded-by": "worker-maintenance" },
        signal: controller.signal
      });
      if (response.ok) {
        const raw = await response.json();
        memory = { raw, at: now() };
        try {
          await deps.cache?.put(
            CACHE_URL,
            new Response(JSON.stringify(raw), {
              headers: { "content-type": "application/json", "cache-control": `max-age=${CACHE_SECONDS}` }
            })
          );
        } catch {
          // Cache API is optional.
        }
        return view(raw, now(), "vps");
      }
    } catch {
      // Fall through to the last good answer.
    } finally {
      clearTimeout(timer);
    }
  }

  if (memory) return view(memory.raw, now(), "cache");
  try {
    const cached = await deps.cache?.match(CACHE_URL);
    if (cached) return view(await cached.json(), now(), "cache");
  } catch {
    // ignore
  }
  return view(null, now(), "unavailable");
}
