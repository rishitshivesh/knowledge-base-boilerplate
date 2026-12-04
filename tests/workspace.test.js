import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { config, profile, setConfig, check, prompt } from "../lib/workspace.js";
import { validateRecords } from "../lib/validate.js";
import { createServer } from "../lib/server.js";
import { inventory } from "../lib/discovery.js";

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
  const p = { subject_id: "synthetic", display_name: "Synthetic", consent_confirmed: true };
  const c = { device_alias: "test", boundary: "personal", destination: "synthetic-private", destination_approved: true, auto_push: true, sources: [{ id: "git-1", type: "git", enabled: true, authorized: true, repositories: ["synthetic-repo"] }] };
  setConfig({ profile: p, config: c }, root);
  assert.equal(config(root).auto_push, false);
  assert.deepEqual(check(config(root), profile(root)), []);
  assert.match(prompt("incremental", root), /incremental/);
  assert.throws(() => setConfig({ profile: { ...p, token: "synthetic" }, config: c }, root));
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
  fs.writeFileSync(path.join(root, ".mcp.json"), JSON.stringify({ mcpServers: { sample: { command: "never-run", env: { TOKEN: "synthetic-secret" } } } }));
  const result = inventory(root, root, { PATH: "" });
  assert.equal(result.servers[0].name, "sample");
  assert.doesNotMatch(JSON.stringify(result), /synthetic-secret|never-run/);
});
test("local API requires session token and write origin", async (t) => {
  const root = fixture(t);
  const server = createServer(root, () => ({ tools: {}, servers: [], errors: [] }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port;
  assert.equal((await fetch(base + "/api/state")).status, 403);
  const html = await (await fetch(base)).text();
  const token = html.match(/name="studio-token" content="([^"]+)"/)[1];
  const headers = { "X-Studio-Token": token, "Content-Type": "application/json" };
  assert.equal((await fetch(base + "/api/state", { headers })).status, 200);
  assert.equal((await fetch(base + "/api/save", { method: "POST", headers, body: "{}" })).status, 403);
  assert.equal((await fetch(base + "/api/save", { method: "POST", headers: { ...headers, Origin: base }, body: "{}" })).status, 400);
});
