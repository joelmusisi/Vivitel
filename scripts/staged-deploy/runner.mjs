/**
 * Staged deploy core: one module per step, in order.
 *
 *   gates (typecheck/tests/build) -> deploy -> verify (health/smoke probes) -> next module
 *
 * Stops at the first failure; later modules are never deployed and stay on the previous version.
 * The software-update notice goes on before the first module, is re-asserted after each one (the
 * flag endpoint may only exist once the VPS module is up), and is cleared only after the last
 * module passes verification. On failure the notice stays on until an operator clears it (or it
 * expires on its own).
 *
 * Everything with side effects is injected so the ordering rules are unit-tested without I/O.
 */

/**
 * @typedef {{ label: string, command: string, args?: string[], cwd?: string }} StepCommand
 * @typedef {{ label: string, url: string, expectStatus?: number[], check?: (body: any) => (string | null | Promise<string | null>), attempts?: number, delayMs?: number }} Probe
 * @typedef {{ id: string, title: string, upload: string, gates: StepCommand[], deploy: StepCommand | null, verify: Probe[] }} DeployModule
 */

const describeCommand = (step) => [step.command, ...(step.args ?? [])].join(" ");

/** Human-readable plan, one block per module. */
export function formatPlan(modules) {
  const lines = [];
  modules.forEach((mod, index) => {
    lines.push(`${index + 1}. ${mod.title} [${mod.id}]`);
    lines.push(`   upload : ${mod.upload}`);
    for (const gate of mod.gates) lines.push(`   gate   : ${gate.label} -> ${describeCommand(gate)}`);
    lines.push(`   deploy : ${mod.deploy ? `${mod.deploy.label} -> ${describeCommand(mod.deploy)}` : "(none, verify only)"}`);
    for (const probe of mod.verify) {
      lines.push(`   verify : ${probe.label} -> GET ${probe.url} expect ${(probe.expectStatus ?? [200]).join("|")}`);
    }
  });
  return lines.join("\n");
}

export function validateModules(modules) {
  const seen = new Set();
  for (const mod of modules) {
    if (!mod?.id) throw new Error("Every module needs an id.");
    if (seen.has(mod.id)) throw new Error(`Duplicate module id: ${mod.id}`);
    seen.add(mod.id);
    if (!mod.deploy && !mod.verify?.length) throw new Error(`Module ${mod.id} neither deploys nor verifies anything.`);
  }
}

/** Selects modules by --only / --from while keeping the canonical order. */
export function selectModules(modules, { only = [], from = "" } = {}) {
  const ids = modules.map((m) => m.id);
  for (const id of [...only, ...(from ? [from] : [])]) {
    if (!ids.includes(id)) throw new Error(`Unknown module "${id}". Known: ${ids.join(", ")}`);
  }
  let picked = modules;
  if (from) picked = picked.slice(ids.indexOf(from));
  if (only.length) picked = picked.filter((m) => only.includes(m.id));
  return picked;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function runProbe(probe, httpGet, wait) {
  const attempts = Math.max(1, probe.attempts ?? 5);
  const expect = probe.expectStatus ?? [200];
  let last = "";
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const { status, body } = await httpGet(probe.url);
      if (!expect.includes(status)) {
        last = `HTTP ${status} (want ${expect.join("|")})`;
      } else {
        const problem = probe.check ? await probe.check(body) : null;
        if (!problem) return { ok: true, detail: `HTTP ${status}` };
        last = problem;
      }
    } catch (error) {
      last = String(error?.message ?? error);
    }
    if (attempt < attempts) await wait(probe.delayMs ?? 3000);
  }
  return { ok: false, detail: last };
}

/**
 * @param {{
 *   modules: DeployModule[],
 *   runCommand: (step: StepCommand) => Promise<number>,
 *   httpGet: (url: string) => Promise<{ status: number, body: any }>,
 *   notice: { set: (moduleId: string) => Promise<boolean>, clear: () => Promise<boolean> },
 *   log?: (event: Record<string, unknown>) => void,
 *   requireNotice?: boolean,
 *   wait?: (ms: number) => Promise<void>,
 * }} options
 */
export async function runStagedDeploy(options) {
  const { modules, runCommand, httpGet, notice, requireNotice = false } = options;
  const log = options.log ?? (() => {});
  const wait = options.wait ?? sleep;
  validateModules(modules);

  const result = {
    ok: false,
    deployed: [],
    failed: null,
    notDeployed: modules.map((m) => m.id),
    noticeShown: false,
    noticeCleared: false
  };

  const assertNotice = async (moduleId) => {
    let ok = false;
    try {
      ok = await notice.set(moduleId);
    } catch {
      ok = false;
    }
    if (ok) result.noticeShown = true;
    log({ event: "notice.set", module: moduleId, ok });
    return ok;
  };

  if (!(await assertNotice(modules[0]?.id ?? "")) && requireNotice) {
    result.failed = { module: modules[0]?.id ?? "", stage: "notice", detail: "Could not turn on the software-update notice." };
    log({ event: "abort", ...result.failed });
    return result;
  }

  for (const mod of modules) {
    log({ event: "module.start", module: mod.id });
    if (!result.noticeShown) await assertNotice(mod.id);

    const fail = (stage, detail) => {
      result.failed = { module: mod.id, stage, detail };
      log({ event: "module.failed", module: mod.id, stage, detail });
      return result;
    };

    for (const gate of mod.gates) {
      log({ event: "gate.start", module: mod.id, label: gate.label });
      const code = await runCommand(gate);
      if (code !== 0) return fail("gate", `${gate.label} exited with ${code}`);
    }

    if (mod.deploy) {
      log({ event: "deploy.start", module: mod.id, label: mod.deploy.label });
      const code = await runCommand(mod.deploy);
      if (code !== 0) return fail("deploy", `${mod.deploy.label} exited with ${code}`);
    }

    for (const probe of mod.verify) {
      const outcome = await runProbe(probe, httpGet, wait);
      log({ event: "verify", module: mod.id, label: probe.label, ok: outcome.ok, detail: outcome.detail });
      if (!outcome.ok) return fail("verify", `${probe.label}: ${outcome.detail}`);
    }

    result.deployed.push(mod.id);
    result.notDeployed = result.notDeployed.filter((id) => id !== mod.id);
    log({ event: "module.done", module: mod.id });
    // Re-assert after each module: on the first rollout the flag endpoint only exists once the VPS is up.
    await assertNotice(mod.id);
  }

  result.ok = true;
  try {
    result.noticeCleared = await notice.clear();
  } catch {
    result.noticeCleared = false;
  }
  log({ event: "notice.clear", ok: result.noticeCleared });
  return result;
}
