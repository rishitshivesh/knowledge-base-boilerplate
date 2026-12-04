import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { validateRecords } from "../lib/validate.js";

const FOLDER = {
  entity: "entities",
  evidence: "evidence",
  activity: "activity",
  insight: "insights",
};
const hex = (n) => n.toString(16).padStart(64, "0");

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kb-val-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
function record(kind, n, extra = {}) {
  return {
    id: `${kind}-${hex(n)}`,
    kind,
    title: "Synthetic",
    summary: "Synthetic summary",
    classification: "public",
    publication: {
      approved: true,
      destination: "synthetic",
      approval_reference: "synthetic",
    },
    provenance: [
      {
        source_type: "git",
        source_id: "s",
        observed_at: "2024-01-01T00:00:00Z",
        basis: "observed",
      },
    ],
    created_at: "2024-01-01T00:00:00Z",
    updated_at: "2024-01-01T00:00:00Z",
    relations: [],
    attributes: {},
    ...extra,
  };
}
function put(
  root,
  rec,
  { folder = FOLDER[rec.kind], name = `${rec.id}.json` } = {},
) {
  const dir = path.join(root, "data", folder);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), JSON.stringify(rec));
}
const rel = (kind, n) => ({ type: "supports", target_id: `${kind}-${hex(n)}` });

test("valid records produce structured result", (t) => {
  const root = workspace(t);
  put(root, record("evidence", 1));
  put(root, record("insight", 2, { relations: [rel("evidence", 1)] }));
  const result = validateRecords(root);
  assert.equal(result.ok, true);
  assert.equal(result.count, 2);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
});

test("empty workspace is valid", (t) => {
  assert.deepEqual(validateRecords(workspace(t)).errors, []);
});

test("malformed JSON is an error, not a crash", (t) => {
  const root = workspace(t);
  fs.mkdirSync(path.join(root, "data/evidence"), { recursive: true });
  fs.writeFileSync(path.join(root, "data/evidence/bad.json"), "{ nope");
  const result = validateRecords(root);
  assert.equal(result.ok, false);
  assert.match(result.errors[0], /invalid or unreadable JSON/);
});

test("duplicate IDs are detected", (t) => {
  const root = workspace(t);
  const rec = record("evidence", 1);
  put(root, rec);
  put(root, rec, { folder: "evidence/nested" });
  assert.ok(validateRecords(root).errors.some((e) => /Duplicate ID/.test(e)));
});

test("filename and kind mismatches are detected", (t) => {
  const root = workspace(t);
  put(root, record("evidence", 1), { name: "other.json" });
  put(root, record("activity", 2), { folder: "evidence" });
  const errors = validateRecords(root).errors.join("\n");
  assert.match(errors, /Filename mismatch: other.json/);
  assert.match(errors, /Kind mismatch/);
});

test("dangling relations and insights without evidence fail", (t) => {
  const root = workspace(t);
  put(root, record("entity", 1, { relations: [rel("entity", 99)] }));
  put(root, record("entity", 3));
  put(root, record("insight", 2, { relations: [rel("entity", 3)] }));
  const errors = validateRecords(root).errors.join("\n");
  assert.match(errors, /unresolved reference/);
  assert.match(errors, /insight requires evidence/);
});

test("classification restrictions: unknown class rejected, public cannot cite private", (t) => {
  const root = workspace(t);
  put(root, record("evidence", 1, { classification: "restricted" }));
  assert.equal(validateRecords(root).ok, false);
  const root2 = workspace(t);
  put(root2, record("evidence", 1, { classification: "personal-private" }));
  put(root2, record("entity", 2, { relations: [rel("evidence", 1)] }));
  assert.ok(
    validateRecords(root2).errors.some((e) => /restricted record/.test(e)),
  );
});

test("unapproved publication and unknown properties are rejected", (t) => {
  const root = workspace(t);
  const rec = record("evidence", 1);
  rec.publication.approved = false;
  put(root, rec);
  const rec2 = record("evidence", 2, { extra: 1 });
  put(root, rec2);
  assert.equal(validateRecords(root).errors.length, 2);
});

test("error output is bounded", (t) => {
  const root = workspace(t);
  fs.mkdirSync(path.join(root, "data/evidence"), { recursive: true });
  for (let i = 0; i < 400; i++)
    fs.writeFileSync(path.join(root, `data/evidence/b${i}.json`), "{");
  const result = validateRecords(root);
  assert.ok(result.errors.length <= 201);
  assert.match(result.errors.at(-1), /omitted/);
  assert.ok(result.output.length < 201 * 301);
});

test("large record sets validate", (t) => {
  const root = workspace(t);
  for (let i = 1; i <= 1500; i++) put(root, record("evidence", i));
  const result = validateRecords(root);
  assert.equal(result.ok, true);
  assert.equal(result.count, 1500);
});

test("oversized files, file-count limit and timeout are enforced", (t) => {
  const root = workspace(t);
  put(root, record("evidence", 1, { summary: "x".repeat(2000) }));
  assert.match(
    validateRecords(root, { maxFileBytes: 500 }).errors[0],
    /exceeds/,
  );
  assert.match(validateRecords(root, { maxFiles: 0 }).errors[0], /Too many/);
  const slow = validateRecords(root, { timeoutMs: -1 });
  assert.equal(slow.ok, false);
  assert.equal(slow.truncated, true);
});
