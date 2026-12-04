import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const STUDIO = fileURLToPath(new URL("../studio.js", import.meta.url));
const ESC = String.fromCharCode(27);
const VALIDATE = fileURLToPath(
  new URL("../scripts/validate.js", import.meta.url),
);

function sandbox(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "kb-cli-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, "root");
  const home = path.join(base, "home");
  fs.mkdirSync(root);
  fs.mkdirSync(home);
  return {
    base,
    root,
    home,
    env: { PATH: process.env.PATH, STUDIO_ROOT: root, STUDIO_HOME: home },
  };
}
function run(env, args, input = "") {
  return spawnSync(process.execPath, [STUDIO, ...args], {
    env,
    input,
    encoding: "utf8",
    timeout: 20000,
  });
}

test("help prints usage and exits 0", (t) => {
  const { env } = sandbox(t);
  for (const args of [["help"], ["--help"], ["-h"]]) {
    const r = run(env, args);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /Usage:/);
  }
});

test("invalid arguments exit 2 with usage", (t) => {
  const { env } = sandbox(t);
  for (const args of [
    ["bogus"],
    ["status", "extra"],
    ["web", "--port", "70000"],
    ["web", "--port", "abc"],
    ["prompt", "--mode", "nope"],
    ["--unknown"],
    ["doctor", "--config"],
  ]) {
    const r = run(env, args);
    assert.equal(r.status, 2, args.join(" "));
    assert.match(r.stderr, /Usage:/);
  }
});

test("menu without a TTY or on EOF prints help and exits 0", (t) => {
  const { env } = sandbox(t);
  const r = run(env, [], "");
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Usage:/);
});

test("status --json reports blockers for an unconfigured workspace", (t) => {
  const { env } = sandbox(t);
  const r = run(env, ["status", "--json"]);
  assert.equal(r.status, 0);
  const data = JSON.parse(r.stdout);
  assert.equal(data.records, 0);
  assert.ok(data.blockers.length > 0);
});

test("prompt is blocked until configured (exit 1)", (t) => {
  const { env } = sandbox(t);
  const r = run(env, ["prompt"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Blocked/);
});

test("prompt --json emits the handoff when configured", (t) => {
  const { env, root } = sandbox(t);
  fs.mkdirSync(path.join(root, "local"));
  fs.writeFileSync(
    path.join(root, "local/profile.json"),
    JSON.stringify({
      subject_id: "s",
      display_name: "S",
      consent_confirmed: true,
    }),
  );
  fs.writeFileSync(
    path.join(root, "local/sources.json"),
    JSON.stringify({
      device_alias: "d",
      boundary: "personal",
      destination: "x",
      destination_approved: true,
      sources: [
        {
          id: "g",
          type: "git",
          enabled: true,
          authorized: true,
          repositories: ["r"],
        },
      ],
    }),
  );
  const r = run(env, ["prompt", "--mode", "incremental", "--json"]);
  assert.equal(r.status, 0);
  assert.match(JSON.parse(r.stdout).prompt, /incremental/);
});

test("doctor --json never prints secrets and reads only injected home", (t) => {
  const { env, root, home } = sandbox(t);
  fs.writeFileSync(
    path.join(root, ".mcp.json"),
    JSON.stringify({
      mcpServers: {
        s1: { command: "never-run", env: { T: "synthetic-secret" } },
      },
    }),
  );
  fs.mkdirSync(path.join(home, ".cursor"));
  fs.writeFileSync(path.join(home, ".cursor/mcp.json"), "{bad");
  const r = run(env, ["doctor", "--json"]);
  assert.equal(r.status, 0);
  assert.doesNotMatch(r.stdout, /synthetic-secret|never-run/);
  const data = JSON.parse(r.stdout);
  assert.equal(data.servers[0].name, "s1");
  assert.equal(data.errors.length, 1);
});

test("doctor text output has no ANSI color when piped or NO_COLOR is set", (t) => {
  const { env } = sandbox(t);
  assert.ok(!run(env, ["doctor"]).stdout.includes(ESC));
  assert.ok(!run({ ...env, NO_COLOR: "1" }, ["status"]).stdout.includes(ESC));
});

test("validate and npm validate script use exit codes 0 and 1", (t) => {
  const { env, root } = sandbox(t);
  assert.equal(run(env, ["validate", "--json"]).status, 0);
  assert.equal(
    spawnSync(process.execPath, [VALIDATE], { env, encoding: "utf8" }).status,
    0,
  );
  fs.mkdirSync(path.join(root, "data/evidence"), { recursive: true });
  fs.writeFileSync(path.join(root, "data/evidence/x.json"), "{}");
  const r = run(env, ["validate", "--json"]);
  assert.equal(r.status, 1);
  assert.equal(JSON.parse(r.stdout).ok, false);
  assert.equal(
    spawnSync(process.execPath, [VALIDATE], { env, encoding: "utf8" }).status,
    1,
  );
});

function startWeb(env, port) {
  const child = spawn(
    process.execPath,
    [STUDIO, "web", "--no-open", "--port", String(port), "--json"],
    { env, stdio: ["ignore", "pipe", "pipe"] },
  );
  let out = "";
  let err = "";
  child.stdout.on("data", (d) => {
    out += d;
  });
  child.stderr.on("data", (d) => {
    err += d;
  });
  const exited = new Promise((resolve) =>
    child.once("exit", (code, signal) => resolve({ code, signal })),
  );
  const ready = new Promise((resolve) => {
    const timer = setInterval(() => {
      if (out.includes("\n")) {
        clearInterval(timer);
        resolve(JSON.parse(out.split("\n")[0]));
      }
    }, 25);
    exited.then(() => {
      clearInterval(timer);
      resolve(null);
    });
  });
  return { child, ready, exited, err: () => err };
}

test("web --port 0 serves on loopback and shuts down cleanly on SIGINT", async (t) => {
  const { env } = sandbox(t);
  const web = startWeb(env, 0);
  t.after(() => web.child.kill("SIGKILL"));
  const info = await web.ready;
  assert.ok(info.port > 0);
  assert.match(info.url, /^http:\/\/127\.0\.0\.1:/);
  assert.equal((await fetch(info.url)).status, 200);
  web.child.kill("SIGINT");
  const result = await web.exited;
  assert.equal(result.code, 0);
});

test("web reports a port conflict clearly", async (t) => {
  const { env } = sandbox(t);
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => blocker.close(resolve)));
  const web = startWeb(env, blocker.address().port);
  t.after(() => web.child.kill("SIGKILL"));
  const result = await web.exited;
  assert.equal(result.code, 1);
  assert.match(web.err(), /already in use/);
});

test("new commands honor exit codes through the real entry point", (t) => {
  const { env } = sandbox(t);
  assert.equal(run(env, ["sources", "--json"]).status, 0);
  assert.equal(run(env, ["runs", "list", "--json"]).status, 0);
  assert.equal(run(env, ["runs", "show", "bad"]).status, 2);
  assert.equal(run(env, ["reset"]).status, 2);
  assert.equal(run(env, ["records", "list", "--json"]).status, 0);
  assert.equal(run(env, ["config", "export"]).status, 0);
});

test("a missing dependency module yields guidance instead of a stack trace", (t) => {
  const { base, env } = sandbox(t);
  const dir = path.join(base, "broken");
  fs.mkdirSync(dir);
  fs.copyFileSync(STUDIO, path.join(dir, "studio.js"));
  fs.writeFileSync(path.join(dir, "package.json"), '{"type":"module"}');
  const r = spawnSync(process.execPath, [path.join(dir, "studio.js")], {
    env,
    encoding: "utf8",
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /npm install/);
  assert.doesNotMatch(r.stderr, /at .*\(file:/);
});
