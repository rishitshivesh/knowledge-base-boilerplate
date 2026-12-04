import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRegistry } from "../lib/adapters/contract.js";
import { createMockAdapter } from "../lib/adapters/mock.js";
import { createRunManager, readCheckpoint, redact } from "../lib/runs.js";
import { setConfig, writeAtomic } from "../lib/workspace.js";

const profile = {
  subject_id: "synthetic",
  display_name: "Synthetic",
  consent_confirmed: true,
};
const source = (id) => ({
  id,
  type: "other",
  scope: "synthetic scope",
  enabled: true,
  authorized: true,
});
const config = {
  device_alias: "test",
  boundary: "personal",
  destination: "synthetic-private",
  destination_approved: true,
  sources: [source("src-a")],
};

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kb-harden-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  setConfig({ profile, config }, root);
  return root;
}

const instant = async () => {};
const finish = async (runs, id) => {
  await runs.whenIdle(id);
  return runs.get(id);
};

/** Mock adapter whose first page can report truncated history. */
function flaggedAdapter(state, mockOptions = {}) {
  const inner = createMockAdapter(mockOptions);
  return {
    ...inner,
    async collect(args) {
      const page = await inner.collect(args);
      if (state.firstPageIncomplete && !args.cursor)
        return { ...page, history: { complete: false, reason: "first page" } };
      return page;
    },
  };
}

test("resume keeps an earlier incomplete-history flag from the checkpoint", async (t) => {
  const root = workspace(t);
  const state = { firstPageIncomplete: true };
  let started;
  const startedP = new Promise((r) => {
    started = r;
  });
  const adapter = flaggedAdapter(state, {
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
  });
  const runs = createRunManager({
    root,
    sleep: instant,
    adapters: createRegistry([adapter]),
  });
  const run = runs.create({ dryRun: false });
  runs.approve(run.id);
  await startedP;
  await runs.pause(run.id);
  runs.resume(run.id);
  const done = await finish(runs, run.id);
  assert.equal(done.state, "partial");
  assert.equal(done.sources[0].incomplete_history, true);
  const cp = readCheckpoint(root, "src-a");
  assert.equal(cp.history_complete, false);
  assert.equal(cp.completed_at, null);
});

test("resume resets stale incomplete flags so a complete re-fetch completes", async (t) => {
  const root = workspace(t);
  const state = { firstPageIncomplete: true };
  const runs = createRunManager({
    root,
    sleep: instant,
    adapters: createRegistry([flaggedAdapter(state)]),
  });
  const run = runs.create({ dryRun: false });
  runs.approve(run.id);
  const first = await finish(runs, run.id);
  assert.equal(first.state, "partial");
  state.firstPageIncomplete = false;
  runs.resume(run.id);
  const done = await finish(runs, run.id);
  assert.equal(done.state, "complete");
  assert.equal(done.sources[0].incomplete_history, false);
  assert.ok(readCheckpoint(root, "src-a").completed_at);
});

test("a failing merge fails the run, saves it and never advances completed_at", async (t) => {
  const root = workspace(t);
  const io = {
    writeAtomic: (file, content) => {
      if (file.includes(`${path.sep}merged${path.sep}`))
        throw new Error("disk full");
      return writeAtomic(file, content);
    },
  };
  const runs = createRunManager({
    root,
    sleep: instant,
    adapters: createRegistry([createMockAdapter()]),
    io,
  });
  const run = runs.create({ dryRun: false });
  runs.approve(run.id);
  const done = await finish(runs, run.id);
  assert.notEqual(done.state, "running");
  assert.notEqual(done.state, "complete");
  assert.equal(done.sources[0].state, "failed");
  assert.equal(done.sources[0].error.code, "merge");
  assert.equal(readCheckpoint(root, "src-a").completed_at, null);
});

test("redact normalizes key names and substring-matches credential keys", () => {
  const out = redact({
    accessToken: "a",
    "x-api-key": "b",
    clientSecret: "c",
    Set_Cookie: "d",
    authorized: true,
    id: "src-a",
    type: "git",
  });
  assert.equal(out.accessToken, "[redacted]");
  assert.equal(out["x-api-key"], "[redacted]");
  assert.equal(out.clientSecret, "[redacted]");
  assert.equal(out.Set_Cookie, "[redacted]");
  assert.equal(out.authorized, true);
  assert.equal(out.id, "src-a");
  assert.equal(out.type, "git");
});

test("redact replaces content beyond the depth limit and short bearer tokens", () => {
  let deep = { secretish: "leak-me" };
  for (let i = 0; i < 7; i += 1) deep = { level: deep };
  assert.equal(JSON.stringify(redact(deep)).includes("leak-me"), false);
  assert.equal(redact("Authorization: Bearer abc").includes("abc"), false);
  assert.equal(redact("Bearer abc").includes("abc"), false);
});
