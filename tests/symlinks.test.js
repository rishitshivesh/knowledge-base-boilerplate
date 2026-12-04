import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRegistry } from "../lib/adapters/contract.js";
import { createMockAdapter } from "../lib/adapters/mock.js";
import { loadIndex } from "../lib/records.js";
import { createRunManager, listRuns } from "../lib/runs.js";
import { jsonFiles, setConfig } from "../lib/workspace.js";

const profile = {
  subject_id: "synthetic",
  display_name: "Synthetic",
  consent_confirmed: true,
};
const config = {
  device_alias: "test",
  boundary: "personal",
  destination: "synthetic-private",
  destination_approved: true,
  sources: [
    {
      id: "src-a",
      type: "other",
      scope: "synthetic scope",
      enabled: true,
      authorized: true,
    },
  ],
};
const ID = `evidence-${"a".repeat(64)}`;
const record = {
  id: ID,
  kind: "evidence",
  title: "Synthetic",
  summary: "Synthetic summary",
  classification: "public",
  publication: { approved: true },
  relations: [],
};

function dirs(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "kb-link-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, "root");
  const outside = path.join(base, "outside");
  fs.mkdirSync(root);
  fs.mkdirSync(outside);
  return { root, outside };
}

test("a data/ symlink pointing outside the root is not followed", (t) => {
  const { root, outside } = dirs(t);
  fs.writeFileSync(path.join(outside, "r.json"), JSON.stringify(record));
  fs.symlinkSync(outside, path.join(root, "data"));
  assert.deepEqual(jsonFiles(path.join(root, "data"), root), []);
  assert.equal(loadIndex(root).size, 0);
});

test("symlinked files inside data/ are skipped", (t) => {
  const { root, outside } = dirs(t);
  fs.mkdirSync(path.join(root, "data"));
  fs.writeFileSync(path.join(outside, "r.json"), JSON.stringify(record));
  fs.symlinkSync(
    path.join(outside, "r.json"),
    path.join(root, "data", "link.json"),
  );
  assert.equal(loadIndex(root).size, 0);
});

test("a local/ symlink pointing outside the root blocks run writes", (t) => {
  const { root, outside } = dirs(t);
  setConfig({ profile, config }, root);
  const real = path.join(root, "local");
  fs.cpSync(real, path.join(outside, "local"), { recursive: true });
  fs.rmSync(real, { recursive: true });
  fs.symlinkSync(path.join(outside, "local"), real);
  const runs = createRunManager({
    root,
    adapters: createRegistry([createMockAdapter()]),
  });
  assert.throws(() => runs.create({ dryRun: false }), /outside/);
  assert.equal(fs.existsSync(path.join(outside, "local", "runs")), false);
  assert.throws(() => listRuns(root), /outside/);
});
