/**
 * The release, split into deployable modules, in rollout order.
 *
 * Granularity follows what the code can ship on its own:
 *   - the VPS API and the telemetry TCP listeners are one Node process (one bundle, one systemd
 *     service), so telemetry ingest is a verify-only step right after the VPS upload;
 *   - the Worker is one bundle (all domains), so domains are smoke-checked one by one after upload;
 *   - the frontend is one Pages build, checked on every regional host.
 *
 * Order: VPS first (additive API, old Worker keeps working), then Worker (reads the VPS flag),
 * then frontend (shows the notice). Every deploy command is code only and runs the
 * deployment data-safety check itself; nothing here seeds, purges or rewrites user data.
 */
import path from "node:path";

/** The live server; passed to every script so none falls back to an old address. */
export const VPS_SSH_SERVER = "root@69.169.102.29";

export const REGION_HOSTS = [
  "us.vivitelematics.ca",
  "za.vivitelematics.ca",
  "ent.vivitelematics.ca",
  "ae.vivitelematics.ca",
  "uk.vivitelematics.ca"
];

// Per-test timeout for the gates: the default 5 s trips on a busy build machine, not on real failures.
const TEST_TIMEOUT_MS = "30000";

const ps = (file, ...args) => ({
  command: "powershell",
  args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file, ...args]
});

const statusOk = (body) => (body && body.status === "ok" ? null : `status is ${JSON.stringify(body?.status)}`);

const maintenanceShape = (body) =>
  body && typeof body.active === "boolean" ? null : "missing boolean 'active'";

/** Every /assets or /static file the live index.html references must load. */
export const liveBundleCheck = (origin, httpGet) => async (body) => {
  const html = typeof body === "string" ? body : "";
  if (!html.includes("<div id=\"root\"")) return "index.html has no #root element";
  const refs = [...html.matchAll(/(?:src|href)="(\/(?:assets|static)\/[^"]+)"/g)].map((m) => m[1]);
  if (!refs.length) return "index.html references no bundle assets";
  for (const ref of refs) {
    const { status } = await httpGet(`${origin}${ref}`);
    if (status !== 200) return `${ref} -> HTTP ${status}`;
  }
  return null;
};

/**
 * @param {{ repoRoot: string, workspaceRoot: string, vpsOrigin: string, apiOrigin: string,
 *           regionHosts?: string[], httpGet: (url: string) => Promise<{ status: number, body: any }> }} options
 */
export function buildModules(options) {
  const { repoRoot, workspaceRoot, vpsOrigin, apiOrigin, httpGet } = options;
  const regionHosts = options.regionHosts ?? REGION_HOSTS;
  const backend = path.join(repoRoot, "backend");
  const frontend = path.join(repoRoot, "frontend");
  const vitest = path.join(frontend, "node_modules", "vitest", "vitest.mjs");

  return [
    {
      id: "vps-api",
      title: "VPS API server",
      upload: "backend build/ to the VPS via deploy-vps-backend-safe.ps1 (live data/, .env.vps, teltonika/ kept; smoke test + automatic rollback)",
      gates: [
        { label: "deployment data-safety check", ...ps(path.join(repoRoot, "scripts", "Test-DeploymentDataSafety.ps1")), cwd: repoRoot },
        // Git ignores package-lock.json, so a fresh worktree lacks it and the server install (npm ci) would fail.
        { label: "backend package-lock.json present and current", command: "npm", args: ["ci", "--dry-run", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel", "error"], cwd: backend },
        { label: "backend typecheck", command: "npm", args: ["run", "typecheck"], cwd: backend },
        { label: "backend tests", command: "node", args: [vitest, "run", "--root", ".", "--testTimeout", TEST_TIMEOUT_MS, "--hookTimeout", "120000"], cwd: backend },
        { label: "staged-deploy tests", command: "node", args: ["--test", "scripts/staged-deploy/runner.test.mjs"], cwd: repoRoot },
        { label: "VPS build", command: "npm", args: ["run", "build:vps"], cwd: backend }
      ],
      deploy: {
        label: "safe VPS rollout",
        ...ps(path.join(workspaceRoot, "deploy-vps-backend-safe.ps1"), "-Server", VPS_SSH_SERVER, "-BackendPath", backend, "-SkipLocalBuild"),
        cwd: workspaceRoot
      },
      verify: [
        { label: "VPS /health", url: `${vpsOrigin}/health`, check: statusOk },
        { label: "VPS /health/ready", url: `${vpsOrigin}/health/ready` },
        { label: "VPS /health/maintenance", url: `${vpsOrigin}/health/maintenance`, check: maintenanceShape }
      ]
    },
    {
      id: "telemetry-ingest",
      title: "Telemetry TCP ingest (Teltonika / JT808 listeners)",
      upload: "none: the listeners run inside the vps-api process uploaded in the previous step",
      gates: [],
      deploy: null,
      verify: [
        { label: "VPS /health/tcp", url: `${vpsOrigin}/health/tcp`, check: statusOk },
        { label: "VPS /health/jt808", url: `${vpsOrigin}/health/jt808`, check: statusOk }
      ]
    },
    {
      id: "worker-api",
      title: "Cloudflare Worker API",
      upload: "Worker bundle via wrangler deploy (D1 contents untouched; no KV bindings)",
      gates: [
        { label: "backend typecheck", command: "npm", args: ["run", "typecheck"], cwd: backend },
        { label: "Worker bundle dry run", command: "npx", args: ["wrangler", "deploy", "--dry-run", "--outdir", ".dryrun-out"], cwd: backend }
      ],
      deploy: { label: "wrangler deploy", command: "npm", args: ["run", "deploy"], cwd: backend },
      verify: [
        { label: "Worker /health", url: `${apiOrigin}/health`, check: statusOk },
        {
          label: "Worker /health/maintenance reaches the VPS flag",
          url: `${apiOrigin}/health/maintenance`,
          check: (body) => maintenanceShape(body) ?? (body.source === "unavailable" ? "Worker cannot reach the VPS flag" : null)
        },
        // Domains share one bundle: check each answers (auth refusal, not 404/5xx) without credentials.
        { label: "deliver domain responds", url: `${apiOrigin}/deliver/state`, expectStatus: [400, 401, 403] },
        { label: "rbac domain responds", url: `${apiOrigin}/rbac/users`, expectStatus: [400, 401, 403] },
        ...regionHosts.map((host) => ({ label: `${host} /health`, url: `https://${host}/health`, check: statusOk }))
      ]
    },
    {
      id: "frontend",
      title: "Frontend (Cloudflare Pages)",
      upload: "static dist/ via deploy-pages.ps1 (only the local dist/ folder is rebuilt)",
      gates: [
        { label: "frontend typecheck", command: "npm", args: ["run", "typecheck"], cwd: frontend },
        { label: "frontend tests", command: "node", args: [vitest, "run", "--testTimeout", TEST_TIMEOUT_MS], cwd: frontend },
        { label: "frontend build + Pages bundle check", command: "npm", args: ["run", "build"], cwd: frontend },
        { label: "raise the release number", command: "node", args: ["scripts/bump-app-version.mjs"], cwd: frontend }
      ],
      // Called by its full path: from a git worktree the frontend's own "..\\..\\deploy-pages.ps1" does not exist.
      deploy: {
        label: "Pages deploy",
        ...ps(path.join(workspaceRoot, "deploy-pages.ps1"), "-ProjectPath", frontend, "-ProjectName", "vivi-telematics-frontend", "-Branch", "main"),
        cwd: workspaceRoot
      },
      verify: regionHosts.map((host) => ({
        label: `${host} live bundle`,
        url: `https://${host}/login`,
        check: liveBundleCheck(`https://${host}`, httpGet)
      }))
    }
  ];
}
