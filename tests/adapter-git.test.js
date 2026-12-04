import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AdapterError, validatePage } from "../lib/adapters/contract.js";
import { createGitAdapter } from "../lib/adapters/git.js";
import { defaultAdapters } from "../lib/adapters/index.js";

const ME = "me@example.test";
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "gitadapter-"));
const git = (cwd, args, env = {}) =>
  execFileSync("git", args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: "pipe",
  }).toString();

function makeRepo(commits = 3) {
  const dir = tmp();
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.name", "Me"]);
  git(dir, ["config", "user.email", ME]);
  git(dir, ["config", "commit.gpgsign", "false"]);
  for (let i = 0; i < commits; i += 1)
    git(dir, ["commit", "-q", "--allow-empty", "-m", `commit ${i}`]);
  return dir;
}

const src = (dir) => ({ id: "s", type: "git", repositories: [dir] });
const adapter = (o = {}) => createGitAdapter({ identityAliases: [ME], ...o });

test("collects matching commits with stable restricted records", async () => {
  const dir = makeRepo(3);
  const a = await adapter().collect({ source: src(dir) });
  validatePage(a);
  assert.equal(a.items.length, 3);
  const b = await adapter().collect({ source: src(dir) });
  assert.deepEqual(
    a.items.map((i) => i.id),
    b.items.map((i) => i.id),
  );
  const [item] = a.items;
  assert.equal(item.classification, "restricted");
  assert.equal(item.publication.approved, false);
  assert.deepEqual(item.provenance.roles, ["author", "committer"]);
  assert.ok(!JSON.stringify(item).includes(ME));
});

test("paginates with cursor", async () => {
  const dir = makeRepo(5);
  const ad = adapter({ pageSize: 2 });
  const ids = [];
  let cursor = null;
  let pages = 0;
  do {
    const p = await ad.collect({ source: src(dir), cursor });
    ids.push(...p.items.map((i) => i.id));
    cursor = p.nextCursor;
    pages += 1;
  } while (cursor);
  assert.equal(pages, 3);
  assert.equal(new Set(ids).size, 5);
});

test("distinguishes author from committer and skips others", async () => {
  const dir = makeRepo(1);
  git(dir, ["commit", "-q", "--allow-empty", "-m", "other"], {
    GIT_AUTHOR_EMAIL: "x@example.test",
    GIT_AUTHOR_NAME: "X",
  });
  git(dir, ["commit", "-q", "--allow-empty", "-m", "stranger"], {
    GIT_AUTHOR_EMAIL: "x@example.test",
    GIT_AUTHOR_NAME: "X",
    GIT_COMMITTER_EMAIL: "y@example.test",
    GIT_COMMITTER_NAME: "Y",
  });
  const p = await adapter().collect({ source: src(dir) });
  assert.equal(p.items.length, 2);
  const roles = p.items.map((i) => i.provenance.roles.join());
  assert.ok(roles.includes("committer"));
  assert.ok(roles.includes("author,committer"));
});

test("requires identity aliases", async () => {
  const dir = makeRepo(1);
  await assert.rejects(
    createGitAdapter().collect({ source: src(dir) }),
    (e) => e instanceof AdapterError && e.code === "fatal",
  );
});

test("empty repository yields no items", async () => {
  const dir = tmp();
  git(dir, ["init", "-q"]);
  const p = await adapter().collect({ source: src(dir) });
  assert.deepEqual(p.items, []);
  assert.equal(p.nextCursor, null);
});

test("non-repo path and missing path are fatal", async () => {
  const dir = tmp();
  await assert.rejects(adapter().collect({ source: src(dir) }), /not a Git/);
  await assert.rejects(
    adapter().collect({ source: src(path.join(dir, "nope")) }),
    /does not exist/,
  );
});

test("missing git binary is fatal", async () => {
  const dir = makeRepo(1);
  await assert.rejects(
    adapter({ gitBinary: "git-does-not-exist-xyz" }).collect({
      source: src(dir),
    }),
    /git binary not found/,
  );
});

test("merge commits are marked", async () => {
  const dir = makeRepo(1);
  git(dir, ["checkout", "-q", "-b", "f"]);
  git(dir, ["commit", "-q", "--allow-empty", "-m", "f1"]);
  git(dir, ["checkout", "-q", "main"]);
  git(dir, ["commit", "-q", "--allow-empty", "-m", "m1"]);
  git(dir, ["merge", "-q", "--no-ff", "-m", "merge f", "f"]);
  const p = await adapter().collect({ source: src(dir) });
  assert.equal(p.items.filter((i) => i.provenance.is_merge).length, 1);
});

test("shallow clone reports incomplete history", async () => {
  const origin = makeRepo(3);
  const dir = path.join(tmp(), "clone");
  git(os.tmpdir(), ["clone", "-q", "--depth", "1", `file://${origin}`, dir]);
  git(dir, ["config", "user.email", ME]);
  const p = await adapter().collect({ source: src(dir) });
  assert.equal(p.history.complete, false);
  assert.match(p.history.reason, /incomplete_history/);
});

test("honors abort signal and since", async () => {
  const dir = tmp();
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.name", "Me"]);
  git(dir, ["config", "user.email", ME]);
  git(dir, ["commit", "-q", "--allow-empty", "-m", "old"], {
    GIT_AUTHOR_DATE: "2001-01-01T00:00:00Z",
    GIT_COMMITTER_DATE: "2001-01-01T00:00:00Z",
  });
  git(dir, ["commit", "-q", "--allow-empty", "-m", "new1"]);
  git(dir, ["commit", "-q", "--allow-empty", "-m", "new2"]);
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    adapter().collect({ source: src(dir), signal: ac.signal }),
    /Aborted/,
  );
  const p = await adapter().collect({
    source: src(dir),
    since: "2020-01-01T00:00:00Z",
  });
  assert.equal(p.items.length, 2);
});

test("defaultAdapters exposes git", () => {
  assert.deepEqual(
    defaultAdapters().map((a) => a.id),
    ["git"],
  );
});
