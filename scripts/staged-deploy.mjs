#!/usr/bin/env node
/**
 * Staged deploy: one module at a time, each tested, uploaded and verified before the next.
 *
 *   node scripts/staged-deploy.mjs                 # print the plan only (default, uploads nothing)
 *   node scripts/staged-deploy.mjs --execute       # run it
 *   node scripts/staged-deploy.mjs --execute --from worker-api
 *   node scripts/staged-deploy.mjs --execute --only frontend
 *   node scripts/staged-deploy.mjs --set-notice    # show the software-update notice now
 *   (add --best-effort so a deploy goes on when the notice cannot be switched)
 *   node scripts/staged-deploy.mjs --clear-notice  # hide it (e.g. after fixing a failed run)
 *
 * Needs VIVI_VPS_API_KEY in the environment to switch the notice (never logged or passed on the
 * command line). Every deploy is code only: see DEPLOYMENT_DATA_SAFETY.md.
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildModules, VPS_SSH_SERVER } from "./staged-deploy/modules.mjs";
import { formatPlan, runStagedDeploy, selectModules, validateModules } from "./staged-deploy/runner.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const parseArgs = (argv) => {
  const out = { execute: false, only: [], from: "", requireNotice: false, noticeMinutes: 180 };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => argv[++i] ?? "";
    if (arg === "--execute") out.execute = true;
    else if (arg === "--only") out.only = next().split(",").map((s) => s.trim()).filter(Boolean);
    else if (arg === "--from") out.from = next().trim();
    else if (arg === "--require-notice") out.requireNotice = true;
    else if (arg === "--notice-minutes") out.noticeMinutes = Number(next());
    else if (arg === "--set-notice") out.setNotice = true;
    else if (arg === "--clear-notice") out.clearNotice = true;
    else if (arg === "--best-effort") out.bestEffort = true;
    else if (arg === "--vps-origin") out.vpsOrigin = next();
    else if (arg === "--api-origin") out.apiOrigin = next();
    else if (arg === "--workspace") out.workspace = next();
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return out;
};

/** The deploy-*.ps1 scripts live in the folder that contains the vivi_telematic checkout. */
const findWorkspaceRoot = (start) => {
  let dir = start;
  for (;;) {
    const parent = path.dirname(dir);
    if (parent === dir) return path.dirname(start);
    if (fs.existsSync(path.join(parent, "deploy-vps-backend-safe.ps1"))) return parent;
    dir = parent;
  }
};

const httpGet = async (url) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(url, { signal: controller.signal, headers: { "cache-control": "no-cache" } });
    const text = await response.text();
    let body = text;
    try {
      body = JSON.parse(text);
    } catch {
      // HTML or plain text
    }
    return { status: response.status, body };
  } finally {
    clearTimeout(timer);
  }
};

// The deploy-*.ps1 scripts call Windows tar.exe/ssh.exe. Launched from Git Bash, PATH would pick
// GNU tar first, which reads "C:\..." as a remote host; put System32 first on Windows.
const childEnv = () => {
  const base = { ...process.env, VIVI_STAGED_DEPLOY: "1" };
  if (process.platform !== "win32") return base;
  const system32 = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  const key = Object.keys(process.env).find((name) => name.toLowerCase() === "path") ?? "Path";
  return { ...base, [key]: [system32, path.join(system32, "OpenSSH"), process.env[key] ?? ""].join(path.delimiter) };
};

const runCommand = (step) =>
  new Promise((resolve) => {
    console.log(`\n> ${step.label}: ${[step.command, ...(step.args ?? [])].join(" ")}`);
    const child = spawn(step.command, step.args ?? [], {
      cwd: step.cwd ?? repoRoot,
      stdio: "inherit",
      shell: process.platform === "win32",
      env: childEnv()
    });
    child.on("error", () => resolve(127));
    child.on("close", (code) => resolve(code ?? 1));
  });

/**
 * Without VIVI_VPS_API_KEY, the flag is switched on the VPS itself over SSH (same server and
 * identity as deploy-vps-backend-safe.ps1): the key is read from the server's .env.vps there and
 * never leaves the server.
 */
const SSH_SERVER = VPS_SSH_SERVER;
const SSH_IDENTITY = path.join(process.env.USERPROFILE ?? process.env.HOME ?? "", ".ssh", "interserver_ed25519");

export const remoteNoticeCommand = (body) => {
  const payload = JSON.stringify(body);
  if (payload.includes("'")) throw new Error("Notice payload must not contain single quotes.");
  return [
    "cd /opt/Vivitel/backend",
    "K=$(sed -n 's/^API_KEY=//p' .env.vps | head -1 | tr -d '\"\\r')",
    `curl -fsS -o /dev/null --max-time 10 -X POST http://127.0.0.1:8787/system/maintenance -H 'content-type: application/json' -H "x-api-key: $K" --data '${payload}'`
  ].join(" && ");
};

const postOverSsh = (body) =>
  new Promise((resolve) => {
    const child = spawn(
      "ssh",
      ["-i", SSH_IDENTITY, "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", SSH_SERVER, remoteNoticeCommand(body)],
      { stdio: ["ignore", "ignore", "ignore"] }
    );
    child.on("error", () => resolve(false));
    child.on("close", (code) => resolve(code === 0));
  });

const createNoticeClient = (vpsOrigin, minutes) => {
  const key = String(process.env.VIVI_VPS_API_KEY ?? "").trim();
  const viaSsh = !key && fs.existsSync(SSH_IDENTITY);
  const post = async (body) => {
    if (viaSsh) return postOverSsh(body);
    if (!key) return false;
    try {
      const response = await fetch(`${vpsOrigin}/system/maintenance`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": key },
        body: JSON.stringify(body)
      });
      return response.ok;
    } catch {
      return false;
    }
  };
  return {
    hasKey: Boolean(key) || viaSsh,
    transport: key ? "api key" : viaSsh ? `ssh ${SSH_SERVER}` : "none",
    set: (moduleId) => post({ active: true, module: moduleId, expiresInMinutes: minutes }),
    clear: () => post({ active: false })
  };
};

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const workspaceRoot = args.workspace ? path.resolve(args.workspace) : findWorkspaceRoot(repoRoot);
  const vpsOrigin = (args.vpsOrigin ?? "https://vps-api.vivitelematics.ca").replace(/\/+$/, "");
  const apiOrigin = (args.apiOrigin ?? "https://api.vivitelematics.ca").replace(/\/+$/, "");
  const notice = createNoticeClient(vpsOrigin, args.noticeMinutes);

  if (args.setNotice || args.clearNotice) {
    // A single deploy inside a staged run leaves the notice to that run, which clears it at the very end.
    if (args.bestEffort && process.env.VIVI_STAGED_DEPLOY === "1") return;
    if (!notice.hasKey && args.bestEffort) {
      console.warn("WARNING: the software-update notice cannot be switched from this computer.");
      return;
    }
    if (!notice.hasKey) throw new Error("Set VIVI_VPS_API_KEY (or provide the VPS SSH key) to switch the notice.");
    const ok = args.setNotice ? await notice.set("manual") : await notice.clear();
    console.log(`Software-update notice ${args.setNotice ? "on" : "off"}: ${ok ? "OK" : "FAILED"}`);
    process.exit(ok || args.bestEffort ? 0 : 1);
  }

  const all = buildModules({ repoRoot, workspaceRoot, vpsOrigin, apiOrigin, httpGet });
  validateModules(all);
  const modules = selectModules(all, { only: args.only, from: args.from });

  console.log(`Repository : ${repoRoot}`);
  console.log(`Workspace  : ${workspaceRoot}`);
  console.log(`VPS origin : ${vpsOrigin}`);
  console.log(`API origin : ${apiOrigin}`);
  console.log(`Notice via : ${notice.transport}\n`);
  console.log(formatPlan(modules));
  console.log("\nStops at the first failed gate, upload or check; later modules stay on the previous version.");

  if (!args.execute) {
    console.log("\nDry run: nothing was uploaded. Re-run with --execute to deploy.");
    return;
  }
  if (!notice.hasKey) {
    const message = "VIVI_VPS_API_KEY is not set: the software-update notice cannot be shown.";
    if (args.requireNotice) throw new Error(message);
    console.warn(`WARNING: ${message}`);
  }

  const logDir = path.join(repoRoot, "deploy", "logs");
  fs.mkdirSync(logDir, { recursive: true });
  const logPath = path.join(logDir, `staged-deploy-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`);
  const log = (event) => {
    const row = { at: new Date().toISOString(), ...event };
    fs.appendFileSync(logPath, `${JSON.stringify(row)}\n`);
    if (event.event === "verify") console.log(`  [${event.ok ? "PASS" : "FAIL"}] ${event.label} (${event.detail})`);
    else if (event.event === "notice.set" && !event.ok) console.warn(`  notice not set (${event.module}); continuing`);
    else if (event.event.startsWith("module.")) console.log(`\n=== ${event.event.slice(7).toUpperCase()}: ${event.module}${event.detail ? ` - ${event.detail}` : ""}`);
  };

  const result = await runStagedDeploy({ modules, runCommand, httpGet, notice, log, requireNotice: args.requireNotice });
  log({ event: "summary", ...result });

  console.log("\n=== SUMMARY ===");
  console.log(`Deployed     : ${result.deployed.join(", ") || "(none)"}`);
  console.log(`Not deployed : ${result.notDeployed.join(", ") || "(none)"}`);
  if (result.failed) {
    console.log(`Failed       : ${result.failed.module} at ${result.failed.stage}: ${result.failed.detail}`);
    console.log(
      result.noticeShown
        ? `The software-update notice stays on. After fixing, resume with --from ${result.failed.module}, or hide it with --clear-notice.`
        : `The software-update notice was never shown. After fixing, resume with --from ${result.failed.module}.`
    );
  } else {
    console.log(`Notice       : ${result.noticeCleared ? "cleared" : "NOT cleared - run --clear-notice"}`);
  }
  console.log(`Log          : ${logPath}`);
  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((error) => {
  console.error(String(error?.message ?? error));
  process.exit(1);
});
