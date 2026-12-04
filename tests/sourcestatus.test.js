import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRegistry } from "../lib/adapters/contract.js";
import { createMockAdapter } from "../lib/adapters/mock.js";
import { createRunManager } from "../lib/runs.js";
import {
  deriveSourceStatuses,
  NO_ADAPTER,
  sourceStatuses,
} from "../lib/sourcestatus.js";
import { setConfig } from "../lib/workspace.js";

const profile = { subject_id: "s", display_name: "S", consent_confirmed: true };
const src = (id, extra = {}) => ({
  id,
  type: "other",
  scope: "x",
  enabled: true,
  authorized: true,
  ...extra,
});
const registry = createRegistry([createMockAdapter({ types: ["other"] })]);

test("derives statuses from configuration without evidence", () => {
  const statuses = deriveSourceStatuses({
    adapters: registry,
    config: {
      sources: [
        src("a"),
        src("b", { scope: "" }),
        src("c", { authorized: false }),
        src("d", { type: "git", repositories: ["r"] }),
      ],
    },
  });
  const by = Object.fromEntries(statuses.map((s) => [s.source_id, s]));
  assert.equal(by.a.status, "authorized");
  assert.equal(by.b.status, "not-configured");
  assert.equal(by.c.status, "configured");
  assert.equal(by.d.status, "unavailable");
  assert.deepEqual(by.d.flags, [NO_ADAPTER]);
  assert.equal(by.a.executable, true);
});

test("unauthorized but complete source is configured, not authorized", () => {
  const [s] = deriveSourceStatuses({
    adapters: registry,
    config: { sources: [src("c", { authorized: false })] },
  });
  assert.equal(s.status, "configured");
});

test("run evidence drives collecting/partial/complete/failed", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kb-st-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  setConfig(
    {
      profile,
      config: {
        device_alias: "t",
        boundary: "personal",
        destination: "d",
        destination_approved: true,
        sources: [src("ok")],
      },
    },
    root,
  );
  assert.equal(sourceStatuses(root, registry)[0].status, "authorized");
  const runs = createRunManager({
    root,
    adapters: registry,
    sleep: async () => {},
  });
  const run = runs.create({ dryRun: false });
  runs.approve(run.id);
  await runs.whenIdle(run.id);
  const [done] = sourceStatuses(root, registry);
  assert.equal(done.status, "complete");
  assert.equal(done.evidence.run_id, run.id);
  const failing = createRegistry([createMockAdapter({ authFailure: true })]);
  const r2 = createRunManager({
    root,
    adapters: failing,
    sleep: async () => {},
  });
  const run2 = r2.create({ dryRun: false });
  r2.approve(run2.id);
  await r2.whenIdle(run2.id);
  assert.equal(sourceStatuses(root, failing)[0].status, "failed");
});
