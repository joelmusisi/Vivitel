import { test } from "node:test";
import assert from "node:assert/strict";
import { formatPlan, runStagedDeploy, selectModules, validateModules } from "./runner.mjs";
import { buildModules, liveBundleCheck } from "./modules.mjs";

const mod = (id, extra = {}) => ({
  id,
  title: id,
  upload: `${id} bundle`,
  gates: [{ label: `${id} typecheck`, command: "gate", args: [id] }],
  deploy: { label: `${id} deploy`, command: "deploy", args: [id] },
  verify: [{ label: `${id} health`, url: `https://${id}/health`, attempts: 1 }],
  ...extra
});

const harness = ({ failCommand = null, failUrl = null, noticeOk = true } = {}) => {
  const calls = [];
  return {
    calls,
    options: {
      runCommand: async (step) => {
        calls.push(`${step.command}:${step.args[0]}`);
        return step.label === failCommand ? 1 : 0;
      },
      httpGet: async (url) => {
        calls.push(`get:${url}`);
        return { status: url === failUrl ? 503 : 200, body: { status: "ok" } };
      },
      notice: {
        set: async (id) => {
          calls.push(`notice:on:${id}`);
          return typeof noticeOk === "function" ? noticeOk(id) : noticeOk;
        },
        clear: async () => {
          calls.push("notice:off");
          return true;
        }
      },
      wait: async () => {}
    }
  };
};

test("runs modules strictly one after another: gate, deploy, verify, then the next", async () => {
  const h = harness();
  const result = await runStagedDeploy({ modules: [mod("a"), mod("b")], ...h.options });
  assert.equal(result.ok, true);
  assert.deepEqual(result.deployed, ["a", "b"]);
  assert.deepEqual(h.calls, [
    "notice:on:a",
    "gate:a", "deploy:a", "get:https://a/health", "notice:on:a",
    "gate:b", "deploy:b", "get:https://b/health", "notice:on:b",
    "notice:off"
  ]);
  assert.equal(result.noticeCleared, true);
});

test("a failed gate stops before that module uploads; later modules are untouched", async () => {
  const h = harness({ failCommand: "b typecheck" });
  const result = await runStagedDeploy({ modules: [mod("a"), mod("b"), mod("c")], ...h.options });
  assert.equal(result.ok, false);
  assert.deepEqual(result.deployed, ["a"]);
  assert.deepEqual(result.notDeployed, ["b", "c"]);
  assert.deepEqual(result.failed, { module: "b", stage: "gate", detail: "b typecheck exited with 1" });
  assert.ok(!h.calls.includes("deploy:b"));
  assert.ok(!h.calls.some((c) => c.endsWith(":c")));
});

test("a failed upload stops the run", async () => {
  const h = harness({ failCommand: "a deploy" });
  const result = await runStagedDeploy({ modules: [mod("a"), mod("b")], ...h.options });
  assert.equal(result.failed.stage, "deploy");
  assert.deepEqual(result.deployed, []);
  assert.ok(!h.calls.includes("gate:b"));
});

test("a failed health check stops the run and keeps the notice on", async () => {
  const h = harness({ failUrl: "https://a/health" });
  const result = await runStagedDeploy({ modules: [mod("a"), mod("b")], ...h.options });
  assert.equal(result.failed.stage, "verify");
  assert.match(result.failed.detail, /HTTP 503/);
  assert.ok(!h.calls.includes("notice:off"));
  assert.equal(result.noticeCleared, false);
});

test("probes retry before failing (services restart during a deploy)", async () => {
  let hits = 0;
  const h = harness();
  h.options.httpGet = async () => ({ status: ++hits < 3 ? 502 : 200, body: {} });
  const result = await runStagedDeploy({
    modules: [mod("a", { verify: [{ label: "up", url: "u", attempts: 3 }] })],
    ...h.options
  });
  assert.equal(result.ok, true);
  assert.equal(hits, 3);
});

test("a body check can fail a probe that returned 200", async () => {
  const h = harness();
  const result = await runStagedDeploy({
    modules: [mod("a", { verify: [{ label: "status", url: "u", attempts: 1, check: () => "status is \"degraded\"" }] })],
    ...h.options
  });
  assert.equal(result.failed.detail, 'status: status is "degraded"');
});

test("notice that cannot be set yet (first rollout) does not block; it is retried after each module", async () => {
  const h = harness({ noticeOk: (id) => id !== "a" || h.calls.filter((c) => c === "notice:on:a").length > 1 });
  const result = await runStagedDeploy({ modules: [mod("a"), mod("b")], ...h.options });
  assert.equal(result.ok, true);
  assert.equal(result.noticeShown, true);
});

test("requireNotice aborts before any upload when the notice cannot be shown", async () => {
  const h = harness({ noticeOk: false });
  const result = await runStagedDeploy({ modules: [mod("a")], ...h.options, requireNotice: true });
  assert.equal(result.ok, false);
  assert.equal(result.failed.stage, "notice");
  assert.deepEqual(h.calls, ["notice:on:a"]);
});

test("the notice is cleared only after the last module verifies", async () => {
  const h = harness();
  await runStagedDeploy({ modules: [mod("a"), mod("b")], ...h.options });
  assert.equal(h.calls.at(-1), "notice:off");
  assert.ok(h.calls.indexOf("get:https://b/health") < h.calls.indexOf("notice:off"));
});

test("selectModules keeps rollout order and rejects unknown ids", () => {
  const all = [mod("a"), mod("b"), mod("c")];
  assert.deepEqual(selectModules(all, { from: "b" }).map((m) => m.id), ["b", "c"]);
  assert.deepEqual(selectModules(all, { only: ["c", "a"] }).map((m) => m.id), ["a", "c"]);
  assert.throws(() => selectModules(all, { only: ["x"] }), /Unknown module/);
});

test("validateModules rejects duplicates and empty modules", () => {
  assert.throws(() => validateModules([mod("a"), mod("a")]), /Duplicate/);
  assert.throws(() => validateModules([mod("a", { deploy: null, verify: [] })]), /neither/);
});

test("release modules: VPS, then ingest checks, then Worker, then frontend", () => {
  const modules = buildModules({
    repoRoot: "/r/vivi_telematic",
    workspaceRoot: "/r",
    vpsOrigin: "https://vps",
    apiOrigin: "https://api",
    httpGet: async () => ({ status: 200, body: "" })
  });
  validateModules(modules);
  assert.deepEqual(modules.map((m) => m.id), ["vps-api", "telemetry-ingest", "worker-api", "frontend"]);
  const urls = modules.flatMap((m) => m.verify.map((p) => p.url));
  for (const url of ["https://vps/health", "https://vps/health/ready", "https://vps/health/jt808", "https://api/health/maintenance"]) {
    assert.ok(urls.includes(url), url);
  }
  // Deploy commands are code only.
  const text = formatPlan(modules);
  assert.doesNotMatch(text, /\b(d1 (delete|execute)|DROP TABLE|TRUNCATE|DELETE FROM|purge|seed)\b/i);
  assert.match(text, /-SkipLocalBuild/);
  assert.match(text, /-Server root@69\.169\.102\.29/);
});

test("live bundle check fails when an asset the page references is missing", async () => {
  const html = '<div id="root"></div><script src="/assets/index-abc.js"></script><link href="/assets/index-abc.css">';
  const ok = liveBundleCheck("https://h", async () => ({ status: 200 }));
  assert.equal(await ok(html), null);
  const missing = liveBundleCheck("https://h", async (url) => ({ status: url.endsWith(".css") ? 404 : 200 }));
  assert.equal(await missing(html), "/assets/index-abc.css -> HTTP 404");
  assert.match(await ok("<html></html>"), /no #root/);
});
