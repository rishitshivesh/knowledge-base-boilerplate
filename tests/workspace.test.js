import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { inventory } from "../lib/discovery.js";
import { createServer } from "../lib/server.js";
import { validateRecords } from "../lib/validate.js";
import {
  ConfigError,
  check,
  config,
  LIMITS,
  profile,
  prompt,
  SCHEMA_VERSION,
  setConfig,
} from "../lib/workspace.js";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kb-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
test("default workspace blocks collection", (t) => {
  const root = fixture(t);
  assert.ok(check(config(root), profile(root)).length > 0);
  assert.throws(() => prompt("backfill", root));
});
test("approved synthetic configuration persists and produces handoff", (t) => {
  const root = fixture(t);
  const p = {
    subject_id: "synthetic",
    display_name: "Synthetic",
    consent_confirmed: true,
  };
  const c = {
    device_alias: "test",
    boundary: "personal",
    destination: "synthetic-private",
    destination_approved: true,
    auto_push: true,
    sources: [
      {
        id: "git-1",
        type: "git",
        enabled: true,
        authorized: true,
        repositories: ["synthetic-repo"],
      },
    ],
  };
  setConfig({ profile: p, config: c }, root);
  assert.equal(config(root).auto_push, false);
  assert.deepEqual(check(config(root), profile(root)), []);
  assert.match(prompt("incremental", root), /incremental/);
  assert.throws(() =>
    setConfig({ profile: { ...p, token: "synthetic" }, config: c }, root),
  );
});
test("empty workspace validates and malformed record fails", (t) => {
  const root = fixture(t);
  assert.equal(validateRecords(root).ok, true);
  fs.mkdirSync(path.join(root, "data/evidence"), { recursive: true });
  fs.writeFileSync(path.join(root, "data/evidence/invalid.json"), "{}");
  assert.equal(validateRecords(root).ok, false);
});
test("MCP discovery exposes metadata, not secrets", (t) => {
  const root = fixture(t);
  fs.writeFileSync(
    path.join(root, ".mcp.json"),
    JSON.stringify({
      mcpServers: {
        sample: { command: "never-run", env: { TOKEN: "synthetic-secret" } },
      },
    }),
  );
  const result = inventory(root, root, { PATH: "" });
  assert.equal(result.servers[0].name, "sample");
  assert.doesNotMatch(JSON.stringify(result), /synthetic-secret|never-run/);
});
test("local API requires session token and write origin", async (t) => {
  const root = fixture(t);
  const server = createServer(root, () => ({
    tools: {},
    servers: [],
    errors: [],
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port;
  assert.equal((await fetch(base + "/api/state")).status, 403);
  const html = await (await fetch(base)).text();
  const token = html.match(/name="studio-token" content="([^"]+)"/)[1];
  const headers = {
    "X-Studio-Token": token,
    "Content-Type": "application/json",
  };
  assert.equal((await fetch(base + "/api/state", { headers })).status, 200);
  assert.equal(
    (await fetch(base + "/api/save", { method: "POST", headers, body: "{}" }))
      .status,
    403,
  );
  assert.equal(
    (
      await fetch(base + "/api/save", {
        method: "POST",
        headers: { ...headers, Origin: base },
        body: "{}",
      })
    ).status,
    409,
  );
});

const validProfile = {
  subject_id: "synthetic",
  display_name: "Synthetic",
  consent_confirmed: true,
};
const validConfig = () => ({
  device_alias: "test",
  boundary: "personal",
  destination: "synthetic-private",
  destination_approved: true,
  sources: [
    {
      id: "git-1",
      type: "git",
      enabled: true,
      authorized: true,
      repositories: ["synthetic-repo"],
    },
  ],
});
const save = (root, patch = {}) =>
  setConfig({ profile: validProfile, config: validConfig(), ...patch }, root);

test("local files are chmod 600 and schema_version is written", (t) => {
  const root = fixture(t);
  save(root);
  for (const name of ["profile", "sources"]) {
    const file = path.join(root, "local", name + ".json");
    if (process.platform !== "win32")
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(
      JSON.parse(fs.readFileSync(file, "utf8")).schema_version,
      SCHEMA_VERSION,
    );
  }
});

test("legacy unversioned sources.json is migrated on read and unknown fields survive save", (t) => {
  const root = fixture(t);
  fs.mkdirSync(path.join(root, "local"));
  fs.writeFileSync(
    path.join(root, "local/sources.json"),
    JSON.stringify({
      device_alias: "old",
      boundary: "other",
      sources: [],
      custom_note: "keep",
    }),
  );
  const migrated = config(root);
  assert.equal(migrated.schema_version, SCHEMA_VERSION);
  assert.equal(migrated.custom_note, "keep");
  save(root, {
    config: {
      ...validConfig(),
      custom_note: "keep",
      sources: [{ ...validConfig().sources[0], extra_field: { a: 1 } }],
    },
  });
  const written = JSON.parse(
    fs.readFileSync(path.join(root, "local/sources.json"), "utf8"),
  );
  assert.equal(written.custom_note, "keep");
  assert.deepEqual(written.sources[0].extra_field, { a: 1 });
});

test("future schema_version is refused rather than clobbered", (t) => {
  const root = fixture(t);
  fs.mkdirSync(path.join(root, "local"));
  fs.writeFileSync(
    path.join(root, "local/sources.json"),
    JSON.stringify({ schema_version: 99, sources: [] }),
  );
  assert.throws(() => config(root), ConfigError);
});

test("corrupt JSON gives a clear error and save backs it up instead of silently overwriting", (t) => {
  const root = fixture(t);
  fs.mkdirSync(path.join(root, "local"));
  fs.writeFileSync(path.join(root, "local/sources.json"), "{oops");
  assert.throws(() => config(root), /not valid JSON/);
  save(root);
  const backups = fs
    .readdirSync(path.join(root, "local"))
    .filter((name) => name.includes(".corrupt-"));
  assert.equal(backups.length, 1);
  assert.equal(
    fs.readFileSync(path.join(root, "local", backups[0]), "utf8"),
    "{oops",
  );
  assert.deepEqual(check(config(root), profile(root)), []);
});

test("stale revision is rejected with 409 and does not write", (t) => {
  const root = fixture(t);
  const first = save(root);
  const second = save(root, {
    revision: first.revision,
    config: { ...validConfig(), device_alias: "second" },
  });
  assert.notEqual(second.revision, first.revision);
  const before = fs.readFileSync(path.join(root, "local/sources.json"), "utf8");
  assert.throws(
    () =>
      save(root, {
        revision: first.revision,
        config: { ...validConfig(), device_alias: "other" },
      }),
    (error) => error instanceof ConfigError && error.status === 409,
  );
  assert.equal(
    fs.readFileSync(path.join(root, "local/sources.json"), "utf8"),
    before,
  );
  assert.throws(() => save(root, { revision: 5 }), ConfigError);
});

test("profile and sources are written transactionally", (t) => {
  const root = fixture(t);
  save(root);
  const before = fs.readFileSync(path.join(root, "local/profile.json"), "utf8");
  let calls = 0;
  const io = {
    save: (file, value) => {
      calls += 1;
      if (calls === 2) throw new Error("disk full");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(value));
    },
  };
  assert.throws(
    () =>
      setConfig(
        {
          profile: { ...validProfile, display_name: "Changed" },
          config: validConfig(),
        },
        root,
        io,
      ),
    /disk full/,
  );
  assert.equal(
    fs.readFileSync(path.join(root, "local/profile.json"), "utf8"),
    before,
  );
  const empty = fixture(t);
  calls = 0;
  assert.throws(
    () =>
      setConfig({ profile: validProfile, config: validConfig() }, empty, io),
    /disk full/,
  );
  assert.equal(fs.existsSync(path.join(empty, "local/profile.json")), false);
});

test("local profile never overwrites shared config/profile.json", (t) => {
  const root = fixture(t);
  fs.mkdirSync(path.join(root, "config"));
  const shared = JSON.stringify({
    subject_id: "shared",
    display_name: "Shared",
  });
  fs.writeFileSync(path.join(root, "config/profile.json"), shared);
  assert.equal(profile(root).subject_id, "shared");
  save(root);
  assert.equal(
    fs.readFileSync(path.join(root, "config/profile.json"), "utf8"),
    shared,
  );
  assert.equal(profile(root).subject_id, "synthetic");
});

test("input validation rejects bad types, bounds, dates, boundaries and duplicates", (t) => {
  const root = fixture(t);
  const withSource = (extra) => ({
    ...validConfig(),
    sources: [{ ...validConfig().sources[0], ...extra }],
  });
  const bad = [
    { config: { ...validConfig(), boundary: "internet" } },
    { config: { ...validConfig(), device_alias: 5 } },
    {
      config: { ...validConfig(), device_alias: "x".repeat(LIMITS.string + 1) },
    },
    { config: { ...validConfig(), destination_approved: "yes" } },
    { config: { ...validConfig(), auto_push: 1 } },
    { config: withSource({ enabled: "true" }) },
    { config: withSource({ repositories: "repo" }) },
    { config: withSource({ repositories: Array(LIMITS.array + 1).fill("r") }) },
    { config: withSource({ since: "yesterday" }) },
    { config: withSource({ since: "2024-13-45" }) },
    { config: withSource({ id: "x".repeat(LIMITS.id + 1) }) },
    {
      config: {
        ...validConfig(),
        sources: Array(LIMITS.sources + 1).fill(validConfig().sources[0]),
      },
    },
    {
      config: {
        ...validConfig(),
        sources: [validConfig().sources[0], validConfig().sources[0]],
      },
    },
    { config: withSource({ type: "nope" }) },
    { profile: { ...validProfile, consent_confirmed: "true" } },
    { profile: [] },
    { config: JSON.parse('{"sources":[],"__proto__":{"x":1}}') },
  ];
  for (const patch of bad)
    assert.throws(
      () => save(root, patch),
      ConfigError,
      JSON.stringify(patch).slice(0, 80),
    );
  assert.equal(fs.existsSync(path.join(root, "local/sources.json")), false);
  assert.doesNotThrow(() =>
    save(root, {
      config: withSource({
        since: "2024-01-31",
        until: "2024-02-01T10:00:00Z",
      }),
    }),
  );
});

test("credential keys and credential-looking values are rejected and never serialized", (t) => {
  const root = fixture(t);
  const withSource = (extra) => ({
    ...validConfig(),
    sources: [{ ...validConfig().sources[0], ...extra }],
  });
  const secrets = [
    withSource({ urls: ["https://user:hunter2@example.com/x"] }),
    withSource({
      repositories: ["https://deploy:s3cr3t@git.example.com/r.git"],
    }),
    withSource({ urls: ["https://example.com/?access_token=abcdef"] }),
    withSource({ scope: "Bearer abcdefghijklmnop" }),
    withSource({ scope: "ghp_abcdefghijklmnopqrstuvwxyz0123456789" }),
    withSource({ nested: { deep: { Password: "x" } } }),
    withSource({ cookie: "a=b" }),
    { ...validConfig(), destination: "-----BEGIN PRIVATE KEY-----" },
  ];
  for (const c of secrets)
    assert.throws(() => save(root, { config: c }), /redential/);
  assert.equal(fs.existsSync(path.join(root, "local")), false);
  assert.doesNotThrow(() =>
    save(root, {
      config: withSource({ urls: ["https://example.com/in/synthetic"] }),
    }),
  );
});
