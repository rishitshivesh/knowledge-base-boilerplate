import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { createRegistry } from "../lib/adapters/contract.js";
import { createMockAdapter } from "../lib/adapters/mock.js";
import { runCli } from "../lib/cli/index.js";
import { setConfig } from "../lib/workspace.js";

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
const baseConfig = (sources = [source("src-a")]) => ({
  device_alias: "test",
  boundary: "personal",
  destination: "synthetic-private",
  destination_approved: true,
  sources,
});

function sandbox(t, { configured = false } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "kb-clic-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, "root");
  const home = path.join(base, "home");
  fs.mkdirSync(root);
  fs.mkdirSync(home);
  if (configured) setConfig({ profile, config: baseConfig() }, root);
  return { base, root, home };
}

function sink() {
  const stream = new PassThrough();
  let text = "";
  stream.on("data", (d) => {
    text += d;
  });
  return { stream, text: () => text };
}

async function cli(box, argv, extra = {}) {
  const out = sink();
  const err = sink();
  const adapters =
    extra.adapters ?? createRegistry([createMockAdapter({ totalItems: 6 })]);
  const code = await runCli(argv, {
    root: box.root,
    home: box.home,
    env: { PATH: process.env.PATH },
    stdout: out.stream,
    stderr: err.stream,
    adapters,
    ...extra,
  });
  return { code, out: out.text(), err: err.text() };
}

const json = (r) => JSON.parse(r.out);

test("sources --json lists status for configured sources", async (t) => {
  const box = sandbox(t, { configured: true });
  const r = await cli(box, ["sources", "--json"]);
  assert.equal(r.code, 0);
  assert.equal(json(r).sources[0].source_id, "src-a");
  assert.equal(json(r).sources[0].status, "authorized");
});

test("sources reports no-adapter flag with the default empty registry", async (t) => {
  const box = sandbox(t, { configured: true });
  const r = await cli(box, ["sources"], { adapters: createRegistry() });
  assert.equal(r.code, 0);
  assert.match(r.out, /no executable adapter/);
});

test("runs plan and create are dry-run by default and write nothing", async (t) => {
  const box = sandbox(t, { configured: true });
  for (const sub of ["plan", "create"]) {
    const r = await cli(box, ["runs", sub, "--json"]);
    assert.equal(r.code, 0);
    assert.equal(json(r).dry_run, true);
  }
  assert.equal(fs.existsSync(path.join(box.root, "local/runs")), false);
});

test("runs lifecycle: create, show, approve to completion, list", async (t) => {
  const box = sandbox(t, { configured: true });
  const created = json(
    await cli(box, ["runs", "create", "--no-dry-run", "--json"]),
  );
  assert.equal(created.state, "awaiting-approval");
  const shown = json(await cli(box, ["runs", "show", created.id, "--json"]));
  assert.equal(shown.id, created.id);
  const done = await cli(box, ["runs", "approve", created.id, "--json"]);
  assert.equal(done.code, 0);
  assert.equal(json(done).state, "complete");
  const list = json(await cli(box, ["runs", "list", "--json"]));
  assert.equal(list.runs.length, 1);
  assert.match((await cli(box, ["runs", "list"])).out, /complete/);
});

test("runs cancel works on an awaiting run and approve then fails cleanly", async (t) => {
  const box = sandbox(t, { configured: true });
  const created = json(
    await cli(box, ["runs", "create", "--no-dry-run", "--json"]),
  );
  const cancelled = await cli(box, ["runs", "cancel", created.id, "--json"]);
  assert.equal(cancelled.code, 0);
  assert.equal(json(cancelled).state, "cancelled");
  const approve = await cli(box, ["runs", "approve", created.id]);
  assert.equal(approve.code, 1);
  assert.match(approve.err, /Blocked:.*cancelled/);
});

test("runs pause without a live worker and resume of a missing run fail with exit 1", async (t) => {
  const box = sandbox(t, { configured: true });
  const created = json(
    await cli(box, ["runs", "create", "--no-dry-run", "--json"]),
  );
  assert.equal((await cli(box, ["runs", "pause", created.id])).code, 1);
  assert.equal(
    (await cli(box, ["runs", "resume", "run-doesnotexist1"])).code,
    1,
  );
});

test("runs usage errors exit 2", async (t) => {
  const box = sandbox(t, { configured: true });
  for (const argv of [
    ["runs"],
    ["runs", "bogus"],
    ["runs", "show"],
    ["runs", "show", "not-a-run-id"],
    ["runs", "plan", "--mode", "enrichment"],
    ["runs", "create", "--dry-run", "--no-dry-run"],
    ["runs", "list", "extra"],
  ]) {
    const r = await cli(box, argv);
    assert.equal(r.code, 2, argv.join(" "));
    assert.match(r.err, /Usage:/);
  }
});

test("runs plan on an unconfigured workspace is blocked with guidance", async (t) => {
  const box = sandbox(t);
  const r = await cli(box, ["runs", "plan"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /Run refused/);
});

test("a source without an adapter yields an actionable non-dry-run failure", async (t) => {
  const box = sandbox(t, { configured: true });
  const r = await cli(box, ["runs", "create", "--no-dry-run"], {
    adapters: createRegistry(),
  });
  assert.equal(r.code, 1);
  assert.match(r.err, /prompt handoff/);
});

test("corrupt configuration reports the file and a recovery hint", async (t) => {
  const box = sandbox(t);
  fs.mkdirSync(path.join(box.root, "local"));
  fs.writeFileSync(path.join(box.root, "local/sources.json"), "{bad");
  const r = await cli(box, ["status"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /local\/sources\.json is not valid JSON/);
  assert.match(r.err, /hint:.*reset --yes/);
  const j = await cli(box, ["status", "--json"]);
  assert.equal(JSON.parse(j.err).ok, false);
});

const hid = (n) =>
  `evidence-${createHash("sha256").update(`e${n}`).digest("hex")}`;
function addRecord(box, n) {
  const id = hid(n);
  const dir = path.join(box.root, "data/evidence");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `${id}.json`),
    JSON.stringify({
      id,
      kind: "evidence",
      title: `Synthetic evidence ${n}`,
      summary: "summary",
      classification: "personal-private",
      publication: {
        approved: true,
        destination: "synthetic-private",
        approval_reference: "ref",
      },
      provenance: [
        {
          source_type: "git",
          source_id: "s1",
          observed_at: "2024-01-02T00:00:00Z",
          basis: "observed",
        },
      ],
      created_at: "2024-01-01T00:00:00Z",
      updated_at: "2024-01-01T00:00:00Z",
      relations: [],
      attributes: {},
    }),
  );
  return id;
}

test("records list, show and review", async (t) => {
  const box = sandbox(t, { configured: true });
  const id = addRecord(box, 1);
  const list = json(
    await cli(box, ["records", "list", "--q", "synthetic", "--json"]),
  );
  assert.equal(list.total, 1);
  assert.match(
    (await cli(box, ["records", "list"])).out,
    /Synthetic evidence 1/,
  );
  assert.equal(
    json(await cli(box, ["records", "show", id, "--json"])).record.id,
    id,
  );
  const review = await cli(box, [
    "records",
    "review",
    id,
    "--decision",
    "approve",
    "--json",
  ]);
  assert.equal(review.code, 0);
  assert.equal(json(review).entry.decision, "approve");
});

test("records errors: missing record exits 1, bad options exit 2", async (t) => {
  const box = sandbox(t, { configured: true });
  assert.equal((await cli(box, ["records", "show", hid(9)])).code, 1);
  assert.equal((await cli(box, ["records", "show", "bad"])).code, 1);
  for (const argv of [
    ["records", "list", "--kind", "nope"],
    ["records", "list", "--page", "0"],
    ["records", "review", hid(1)],
    ["records", "review", hid(1), "--decision", "maybe"],
  ]) {
    assert.equal((await cli(box, argv)).code, 2, argv.join(" "));
  }
});

test("gitplan reports not a git work tree for a plain directory", async (t) => {
  const box = sandbox(t);
  const r = await cli(box, ["gitplan", "--json"]);
  assert.equal(r.code, 0);
  assert.equal(json(r).read_only, true);
});

test("config export is sanitized and import previews before applying", async (t) => {
  const box = sandbox(t, { configured: true });
  const exp = await cli(box, ["config", "export"]);
  assert.equal(exp.code, 0);
  const payload = JSON.parse(exp.out);
  assert.equal(payload.config.sources[0].id, "src-a");
  const file = path.join(box.base, "export.json");
  payload.config.sources.push({ ...source("src-b"), enabled: false });
  payload.config.destination = "other-destination";
  fs.writeFileSync(file, JSON.stringify(payload));

  const second = sandbox(t);
  const previewed = await cli(second, ["config", "import", file, "--json"]);
  assert.equal(previewed.code, 0);
  assert.equal(json(previewed).applied, false);
  assert.deepEqual(json(previewed).sources_added.sort(), ["src-a", "src-b"]);
  assert.equal(
    fs.existsSync(path.join(second.root, "local/sources.json")),
    false,
  );

  const applied = await cli(second, [
    "config",
    "import",
    file,
    "--apply",
    "--json",
  ]);
  assert.equal(applied.code, 0);
  const saved = JSON.parse(
    fs.readFileSync(path.join(second.root, "local/sources.json"), "utf8"),
  );
  assert.equal(saved.sources.length, 2);
  assert.ok(saved.sources.every((s) => s.authorized === false));
  assert.equal(saved.destination_approved, false);
  const prof = JSON.parse(
    fs.readFileSync(path.join(second.root, "local/profile.json"), "utf8"),
  );
  assert.equal(prof.consent_confirmed, false);
});

test("config export --out refuses overwrite without --force", async (t) => {
  const box = sandbox(t, { configured: true });
  const file = path.join(box.base, "out.json");
  assert.equal((await cli(box, ["config", "export", "--out", file])).code, 0);
  assert.equal((await cli(box, ["config", "export", "--out", file])).code, 2);
  assert.equal(
    (await cli(box, ["config", "export", "--out", file, "--force"])).code,
    0,
  );
});

test("config import rejects credentials, placeholders, bad JSON and missing files", async (t) => {
  const box = sandbox(t);
  const write = (name, content) => {
    const f = path.join(box.base, name);
    fs.writeFileSync(f, content);
    return f;
  };
  const secret = write(
    "secret.json",
    JSON.stringify({
      profile: {},
      config: { sources: [], destination: "https://u:pw@example.test/x" },
    }),
  );
  const r = await cli(box, ["config", "import", secret, "--apply"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /Credential/);
  for (const f of [
    write(
      "red.json",
      '{"profile":{},"config":{"sources":[],"x":"[redacted]"}}',
    ),
    write("bad.json", "{nope"),
    write("shape.json", "[]"),
    path.join(box.base, "missing.json"),
  ])
    assert.equal((await cli(box, ["config", "import", f])).code, 1, f);
});

test("reset requires --yes and removes only local state", async (t) => {
  const box = sandbox(t, { configured: true });
  const id = addRecord(box, 1);
  assert.equal((await cli(box, ["reset"])).code, 2);
  assert.ok(fs.existsSync(path.join(box.root, "local/sources.json")));
  const r = await cli(box, ["reset", "--yes", "--json"]);
  assert.equal(r.code, 0);
  assert.ok(json(r).removed.includes("local/sources.json"));
  assert.equal(fs.existsSync(path.join(box.root, "local/sources.json")), false);
  assert.ok(fs.existsSync(path.join(box.root, "data/evidence", `${id}.json`)));
  assert.match((await cli(box, ["reset", "--yes"])).out, /Nothing to reset/);
});

// ---- interactive menu ----

function interactive(box, lines, extra = {}) {
  const stdin = new PassThrough();
  stdin.isTTY = true;
  const out = sink();
  out.stream.isTTY = false;
  const run = runCli([], {
    root: box.root,
    home: box.home,
    env: { PATH: process.env.PATH },
    stdin,
    stdout: out.stream,
    stderr: sink().stream,
    interactive: true,
    adapters: createRegistry(),
    ...extra,
  });
  for (const line of lines) stdin.write(`${line}\n`);
  if (extra.keepOpen !== true) stdin.end();
  return { run, out };
}

test("menu loops across several actions until quit", async (t) => {
  const box = sandbox(t);
  const { run, out } = interactive(box, ["3", "bogus", "2", "q", "3"]);
  assert.equal(await run, 0);
  const text = out.text();
  assert.equal(text.match(/KNOWLEDGE STUDIO/g).length, 4);
  assert.equal(text.match(/Approved records: 0/g).length, 1);
  assert.match(text, /Unknown selection: bogus/);
  assert.match(text, /MCP servers/);
});

test("menu exits cleanly on EOF and survives a failing action", async (t) => {
  const box = sandbox(t);
  const { run, out } = interactive(box, ["7", "3"]);
  assert.equal(await run, 0);
  assert.match(out.text(), /Approved records: 0/);
});

test("menu emits no ANSI escapes without a color-capable terminal", async (t) => {
  const box = sandbox(t);
  const { run, out } = interactive(box, ["3", "0"]);
  await run;
  assert.ok(!out.text().includes(String.fromCharCode(27)));
});
