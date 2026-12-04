import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRegistry } from "../lib/adapters/contract.js";
import { createMockAdapter } from "../lib/adapters/mock.js";
import {
  createRunManager,
  readCheckpoint,
  readLog,
  recoverRuns,
  redact,
  withRetry,
} from "../lib/runs.js";
import { setConfig, writeAtomic } from "../lib/workspace.js";

const profile = {
  subject_id: "synthetic",
  display_name: "Synthetic",
  consent_confirmed: true,
};
const source = (id, extra = {}) => ({
  id,
  type: "other",
  scope: "synthetic scope",
  enabled: true,
  authorized: true,
  ...extra,
});
const baseConfig = (sources) => ({
  device_alias: "test",
  boundary: "personal",
  destination: "synthetic-private",
  destination_approved: true,
  sources,
});

function workspace(t, sources = [source("src-a")]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kb-runs-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  setConfig({ profile, config: baseConfig(sources) }, root);
  return root;
}

const instant = async () => {};
function manager(root, options = {}, adapterOptions = {}) {
  const adapter = createMockAdapter(adapterOptions);
  const runs = createRunManager({
    root,
    adapters: createRegistry([adapter]),
    sleep: instant,
    ...options,
  });
  return { runs, adapter };
}

async function finish(runs, id) {
  await runs.whenIdle(id);
  return runs.get(id);
}

test("dry run plans enabled sources only, persists nothing, flags missing adapters", (t) => {
  const root = workspace(t, [
    source("src-a"),
    source("src-off", { enabled: false }),
    source("src-git", { type: "git", repositories: ["r"] }),
  ]);
  const { runs } = manager(root);
  const plan = runs.create({ mode: "backfill", dryRun: true });
  assert.equal(plan.state, "planned");
  assert.deepEqual(
    plan.sources.map((s) => s.source_id),
    ["src-a"],
  );
  assert.deepEqual(plan.skipped, [
    { source_id: "src-git", type: "git", reason: "no executable adapter" },
  ]);
  assert.equal(fs.existsSync(path.join(root, "local/runs")), false);
});

test("run is refused when configuration check fails or mode has no runner", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kb-runs-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { runs } = manager(root);
  assert.throws(() => runs.create({ mode: "backfill" }), /Run refused/);
  const ok = workspace(t);
  const m = manager(ok).runs;
  assert.throws(() => m.create({ mode: "enrichment" }), /no executable runner/);
  assert.throws(() => m.create({ mode: "rm -rf" }), /Invalid collection mode/);
});

test("run with only non-executable sources cannot be created (409)", (t) => {
  const root = workspace(t, [
    source("src-git", { type: "git", repositories: ["r"] }),
  ]);
  const { runs } = manager(root);
  assert.throws(
    () => runs.create({ dryRun: false }),
    (e) => e.status === 409,
  );
});

test("approval gates execution; merge happens only after approval and run completes", async (t) => {
  const root = workspace(t);
  const { runs, adapter } = manager(
    root,
    {},
    { totalItems: 10, pageSize: 4, duplicateEvery: 3 },
  );
  const run = runs.create({ dryRun: false });
  assert.equal(run.state, "awaiting-approval");
  assert.equal(adapter.calls.length, 0);
  assert.equal(
    fs.existsSync(path.join(root, "local/runs", run.id, "merged")),
    false,
  );
  runs.approve(run.id);
  const done = await finish(runs, run.id);
  assert.equal(done.state, "complete");
  assert.equal(done.sources[0].items, 10);
  assert.ok(done.sources[0].duplicates > 0);
  const mergedDir = path.join(root, "local/runs", run.id, "merged");
  const merged = JSON.parse(
    fs.readFileSync(path.join(mergedDir, fs.readdirSync(mergedDir)[0]), "utf8"),
  );
  assert.equal(merged.items.length, 10);
  assert.equal(readCheckpoint(root, "src-a").complete, true);
  assert.throws(
    () => runs.approve(run.id),
    (e) => e.status === 409,
  );
});

test("transient and rate-limit errors are retried with backoff; auth errors are not", async (t) => {
  const root = workspace(t);
  const delays = [];
  const { runs, adapter } = manager(
    root,
    { sleep: async (ms) => delays.push(ms) },
    {
      transient: { page: 1, times: 2 },
      rateLimit: { page: 2, times: 1, retryAfterMs: 77 },
    },
  );
  const run = runs.create({ dryRun: false });
  runs.approve(run.id);
  const done = await finish(runs, run.id);
  assert.equal(done.state, "complete");
  assert.deepEqual(delays, [10, 20, 77]);
  assert.ok(adapter.calls.length > 3);
  const auth = manager(workspace(t), {}, { authFailure: true });
  const r = auth.runs.create({ dryRun: false });
  auth.runs.approve(r.id);
  const failed = await finish(auth.runs, r.id);
  assert.equal(failed.state, "failed");
  assert.equal(failed.sources[0].error.code, "auth");
  assert.equal(auth.adapter.calls.length, 1);
});

test("withRetry gives up after maxRetries", async () => {
  let calls = 0;
  await assert.rejects(
    withRetry(
      async () => {
        calls += 1;
        const { AdapterError } = await import("../lib/adapters/contract.js");
        throw new AdapterError("transient", "x");
      },
      { maxRetries: 2, baseMs: 1, sleep: instant },
    ),
    /x/,
  );
  assert.equal(calls, 3);
});

test("incomplete history and permanent failure never report complete", async (t) => {
  const inc = manager(workspace(t), {}, { incompleteHistory: true });
  const r1 = inc.runs.create({ dryRun: false });
  inc.runs.approve(r1.id);
  const d1 = await finish(inc.runs, r1.id);
  assert.equal(d1.state, "partial");
  assert.equal(d1.sources[0].state, "partial");
  assert.equal(d1.sources[0].incomplete_history, true);

  const root = workspace(t, [source("src-a"), source("src-b")]);
  const mixed = createRunManager({
    root,
    sleep: instant,
    adapters: createRegistry([createMockAdapter({ id: "m", fatalAtPage: 1 })]),
  });
  const r2 = mixed.create({ dryRun: false });
  mixed.approve(r2.id);
  const d2 = await finish(mixed, r2.id);
  assert.equal(d2.state, "failed");
  assert.equal(d2.sources[0].items, 4);
});

test("skipped sources keep an otherwise-successful run partial", async (t) => {
  const root = workspace(t, [
    source("src-a"),
    source("src-git", { type: "git", repositories: ["r"] }),
  ]);
  const { runs } = manager(root);
  const run = runs.create({ dryRun: false });
  runs.approve(run.id);
  assert.equal((await finish(runs, run.id)).state, "partial");
});

test("pause stops at a page boundary and resume continues from the checkpoint", async (t) => {
  const root = workspace(t);
  let started;
  const startedP = new Promise((resolve) => {
    started = resolve;
  });
  const { runs, adapter } = manager(
    root,
    {},
    {
      totalItems: 12,
      pageSize: 4,
      beforePage: async (index, signal) => {
        if (index === 1 && !signal.aborted) {
          started();
          await new Promise((r) =>
            signal.addEventListener("abort", r, { once: true }),
          );
        }
      },
    },
  );
  const run = runs.create({ dryRun: false });
  runs.approve(run.id);
  await startedP;
  const paused = await runs.pause(run.id);
  assert.equal(paused.state, "paused");
  const cp = readCheckpoint(root, "src-a");
  assert.equal(cp.complete, false);
  const before = adapter.calls.length;
  runs.resume(run.id);
  const done = await finish(runs, run.id);
  assert.equal(done.state, "complete");
  assert.equal(done.sources[0].items, 12);
  assert.equal(adapter.calls[before].cursor, cp.cursor);
});

test("cancel via AbortSignal ends the run as cancelled and keeps no merged output", async (t) => {
  const root = workspace(t);
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let started;
  const startedP = new Promise((resolve) => {
    started = resolve;
  });
  const { runs } = manager(
    root,
    {},
    {
      beforePage: async (index, signal) => {
        if (index === 1) {
          started();
          await Promise.race([
            gate,
            new Promise((r) =>
              signal.addEventListener("abort", r, { once: true }),
            ),
          ]);
        }
      },
    },
  );
  const run = runs.create({ dryRun: false });
  runs.approve(run.id);
  await startedP;
  const cancelled = await runs.cancel(run.id);
  release();
  assert.equal(cancelled.state, "cancelled");
  assert.equal(
    fs.existsSync(path.join(root, "local/runs", run.id, "merged")),
    false,
  );
  assert.throws(
    () => runs.resume(run.id),
    (e) => e.status === 409,
  );
});

test("cancel and pause validate state", (t) => {
  const root = workspace(t);
  const { runs } = manager(root);
  const run = runs.create({ dryRun: false });
  assert.rejects(runs.pause(run.id), /only running/);
  return runs.cancel(run.id).then(async (c) => {
    assert.equal(c.state, "cancelled");
    await assert.rejects(runs.cancel(run.id), /cannot be cancelled/);
  });
});

test("crash recovery turns orphaned running runs into resumable partial runs", async (t) => {
  const root = workspace(t);
  const { runs } = manager(root);
  const run = runs.create({ dryRun: false });
  const file = path.join(root, "local/runs", run.id, "run.json");
  const crashed = JSON.parse(fs.readFileSync(file, "utf8"));
  crashed.state = "running";
  crashed.approved = true;
  crashed.sources[0].state = "running";
  fs.writeFileSync(file, JSON.stringify(crashed));
  const fresh = manager(root).runs;
  assert.deepEqual(fresh.recover(), [run.id]);
  const recovered = fresh.get(run.id);
  assert.equal(recovered.state, "partial");
  assert.equal(recovered.interrupted, true);
  assert.equal(recovered.sources[0].state, "partial");
  fresh.resume(run.id);
  assert.equal((await finish(fresh, run.id)).state, "complete");
  assert.deepEqual(recoverRuns(root), []);
});

test("checkpoint is not advanced when the staging write fails", async (t) => {
  const root = workspace(t);
  const failing = {
    writeAtomic: (file, content) => {
      if (file.includes("staging")) throw new Error("disk full");
      return writeAtomic(file, content);
    },
  };
  const real = createRunManager({
    root,
    sleep: instant,
    adapters: createRegistry([createMockAdapter()]),
    io: failing,
  });
  const run = real.create({ dryRun: false });
  real.approve(run.id);
  const done = await finish(real, run.id);
  assert.equal(done.sources[0].state, "failed");
  assert.equal(done.sources[0].error.code, "storage");
  assert.equal(readCheckpoint(root, "src-a"), null);
  assert.notEqual(done.state, "complete");
});

test("incremental mode uses the completed checkpoint with overlap", async (t) => {
  const root = workspace(t);
  const { runs, adapter } = manager(root);
  const first = runs.create({ dryRun: false });
  runs.approve(first.id);
  await finish(runs, first.id);
  const completed = readCheckpoint(root, "src-a").completed_at;
  const plan = runs.create({ mode: "incremental" });
  assert.equal(
    Date.parse(completed) - Date.parse(plan.sources[0].since),
    3600000,
  );
  assert.ok(adapter.calls.length);
});

test("logs are redacted and workers write only to their own staging directory", async (t) => {
  const root = workspace(t, [source("src-a"), source("src-b")]);
  const { runs } = manager(root, {}, { fatalAtPage: 5 });
  const run = runs.create({ dryRun: false });
  runs.approve(run.id);
  await finish(runs, run.id);
  const stagingRoot = path.join(root, "local/runs", run.id, "staging");
  const dirs = fs.readdirSync(stagingRoot);
  assert.equal(dirs.length, 2);
  for (const dir of dirs) {
    const items = fs
      .readdirSync(path.join(stagingRoot, dir))
      .flatMap(
        (n) =>
          JSON.parse(fs.readFileSync(path.join(stagingRoot, dir, n), "utf8"))
            .items,
      );
    assert.equal(new Set(items.map((i) => i.id.split(":")[0])).size, 1);
  }
  assert.ok(readLog(root, run.id).length > 0);
  const text = redact(
    "failed at https://user:pw@host/x?token=abc123 Bearer abcdefghijkl ghp_abcdefghijklmnop password=hunter2",
  );
  for (const leak of ["pw@", "abc123", "abcdefghijkl", "ghp_abc", "hunter2"])
    assert.equal(text.includes(leak), false, leak);
  assert.equal(redact({ token: "x", ok: "y" }).token, "[redacted]");
});

test("run IDs are validated against traversal", (t) => {
  const { runs } = manager(workspace(t));
  assert.throws(
    () => runs.get("../../etc"),
    (e) => e.status === 400,
  );
  assert.throws(
    () => runs.get("run-doesnotexist1"),
    (e) => e.status === 404,
  );
});
