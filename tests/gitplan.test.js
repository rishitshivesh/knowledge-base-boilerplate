import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { gitPlan, parseNumstat, parseStatus } from "../lib/gitplan.js";

const env = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_SYSTEM: os.devNull,
};
const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, env, encoding: "utf8" });

function repo(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kb-git-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-q");
  fs.mkdirSync(path.join(root, "data/entities"), { recursive: true });
  fs.writeFileSync(path.join(root, "data/entities/a.json"), "{}\n");
  fs.writeFileSync(path.join(root, "data/entities/b.json"), "{}\n");
  fs.writeFileSync(path.join(root, "README.md"), "x\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "init");
  return root;
}

test("non-git directory yields a plain git:false plan", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kb-nogit-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const plan = await gitPlan(dir);
  assert.equal(plan.git, false);
});

test("summarises staged, unstaged, untracked data changes and flags outside paths", async (t) => {
  const root = repo(t);
  fs.writeFileSync(path.join(root, "data/entities/a.json"), '{"a":1}\n');
  git(root, "add", "data/entities/a.json");
  fs.writeFileSync(
    path.join(root, "data/entities/b.json"),
    '{"b":1}\n{"c":2}\n',
  );
  fs.writeFileSync(path.join(root, "data/entities/c with space.json"), "{}\n");
  fs.writeFileSync(path.join(root, "README.md"), "changed\n");
  fs.mkdirSync(path.join(root, "local"));
  fs.writeFileSync(path.join(root, "local/secret.json"), "{}");
  git(root, "add", "-f", "local/secret.json");
  const head = git(root, "rev-parse", "HEAD");
  const plan = await gitPlan(root);
  assert.equal(plan.git, true);
  assert.deepEqual(
    plan.data.staged.map((r) => r.path),
    ["data/entities/a.json"],
  );
  assert.equal(plan.data.staged[0].additions, 1);
  assert.deepEqual(
    plan.data.unstaged.map((r) => r.path),
    ["data/entities/b.json"],
  );
  assert.deepEqual(
    plan.data.untracked.map((r) => r.path),
    ["data/entities/c with space.json"],
  );
  assert.ok(plan.outside_data.some((o) => o.path === "README.md"));
  assert.ok(
    plan.flags.some((f) =>
      f.includes("restricted runtime path staged: local/secret.json"),
    ),
  );
  assert.equal(plan.review_required, true);
  assert.equal(git(root, "rev-parse", "HEAD"), head);
  assert.match(git(root, "status", "--porcelain"), /M\s+README.md/);
});

test("uses only fixed read-only git arguments with no shell", async (t) => {
  const root = repo(t);
  const seen = [];
  await gitPlan(root, async (args) => {
    seen.push(args);
    return {
      code: 0,
      stdout:
        args[0] === "rev-parse" && args[1] === "--is-inside-work-tree"
          ? "true\n"
          : "",
      truncated: false,
    };
  });
  const allowed = new Set(["rev-parse", "status", "diff"]);
  for (const args of seen) assert.ok(allowed.has(args[0]), args.join(" "));
  assert.equal(
    seen
      .flat()
      .some((a) => /^(commit|push|add|reset|checkout|fetch|pull)$/.test(a)),
    false,
  );
});

test("parsers handle renames and binary stats", () => {
  const entries = parseStatus("R  new.json\0old.json\0 M data/x.json\0?? y\0");
  assert.deepEqual(
    entries.map((e) => [e.x, e.y, e.path, e.from]),
    [
      ["R", " ", "new.json", "old.json"],
      [" ", "M", "data/x.json", null],
      ["?", "?", "y", null],
    ],
  );
  const stats = parseNumstat("1\t2\ta.json\0-\t-\tbin.dat\0");
  assert.deepEqual(stats.get("bin.dat"), { additions: null, deletions: null });
});

test("truncated output is flagged", async (t) => {
  const root = repo(t);
  const plan = await gitPlan(root, async (args) => ({
    code: 0,
    stdout: args[1] === "--is-inside-work-tree" ? "true" : "",
    truncated: args[0] === "status",
  }));
  assert.ok(plan.flags.some((f) => f.includes("truncated")));
});
