import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { inventory } from "../lib/discovery.js";

function sandbox(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "kb-disc-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, "root");
  const home = path.join(base, "home");
  fs.mkdirSync(root);
  fs.mkdirSync(home);
  return { base, root, home };
}
function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}
const SECRET = /synthetic-secret|never-run|--token|Bearer/;

test("macOS, Linux and Windows user config paths are discovered", (t) => {
  const { root, home } = sandbox(t);
  const spec = (name) =>
    JSON.stringify({
      mcpServers: {
        [name]: { command: "never-run", args: ["--token", "synthetic-secret"] },
      },
    });
  write(
    path.join(
      home,
      "Library/Application Support/Claude/claude_desktop_config.json",
    ),
    spec("mac"),
  );
  write(
    path.join(home, ".config/Claude/claude_desktop_config.json"),
    spec("linux"),
  );
  write(
    path.join(home, "AppData/Roaming/Claude/claude_desktop_config.json"),
    spec("win"),
  );
  const names = (platform) =>
    inventory(root, home, { PATH: "" }, { platform }).servers.map(
      (s) => s.name,
    );
  assert.deepEqual(names("darwin"), ["mac"]);
  assert.deepEqual(names("linux"), ["linux"]);
  assert.deepEqual(names("win32"), ["win"]);
});

test("env.APPDATA and XDG_CONFIG_HOME override defaults", (t) => {
  const { root, home, base } = sandbox(t);
  write(
    path.join(base, "xdg/Claude/claude_desktop_config.json"),
    JSON.stringify({ mcpServers: { xdg: { command: "x" } } }),
  );
  write(path.join(base, "appdata/Cursor-unused"), "");
  write(
    path.join(base, "appdata/Claude/claude_desktop_config.json"),
    JSON.stringify({ mcpServers: { appdata: { command: "x" } } }),
  );
  assert.deepEqual(
    inventory(
      root,
      home,
      { PATH: "", XDG_CONFIG_HOME: path.join(base, "xdg") },
      { platform: "linux" },
    ).servers.map((s) => s.name),
    ["xdg"],
  );
  assert.deepEqual(
    inventory(
      root,
      home,
      { PATH: "", APPDATA: path.join(base, "appdata") },
      { platform: "win32" },
    ).servers.map((s) => s.name),
    ["appdata"],
  );
});

test("Claude Code, Codex TOML, Cursor and VS Code are read as metadata only", (t) => {
  const { root, home } = sandbox(t);
  write(
    path.join(root, ".mcp.json"),
    JSON.stringify({
      mcpServers: {
        claude1: {
          url: "https://internal.example/synthetic-secret",
          headers: { Authorization: "Bearer synthetic-secret" },
        },
      },
    }),
  );
  write(
    path.join(home, ".codex/config.toml"),
    '[mcp_servers.codex1]\ncommand = "never-run"\nenv = { TOKEN = "synthetic-secret" }\n',
  );
  write(
    path.join(home, ".cursor/mcp.json"),
    JSON.stringify({
      mcpServers: { cursor1: { command: "never-run", disabled: true } },
    }),
  );
  write(
    path.join(root, ".vscode/mcp.json"),
    JSON.stringify({
      servers: { vs1: { command: "never-run", enabled: false } },
    }),
  );
  const result = inventory(root, home, { PATH: "" }, { platform: "linux" });
  const byName = Object.fromEntries(result.servers.map((s) => [s.name, s]));
  assert.equal(byName.claude1.client, "Claude Code");
  assert.equal(byName.claude1.transport, "remote");
  assert.equal(byName.codex1.client, "Codex");
  assert.equal(byName.codex1.transport, "stdio");
  assert.equal(byName.cursor1.status, "disabled");
  assert.equal(byName.vs1.client, "VS Code");
  assert.equal(byName.vs1.status, "disabled");
  assert.deepEqual(Object.keys(byName.codex1).sort(), [
    "client",
    "name",
    "scope",
    "status",
    "transport",
  ]);
  assert.doesNotMatch(JSON.stringify(result), SECRET);
});

test("Claude Code per-project servers match only the current root", (t) => {
  const { root, home } = sandbox(t);
  write(
    path.join(home, ".claude.json"),
    JSON.stringify({
      projects: {
        [root]: { mcpServers: { mine: { command: "x" } } },
        "/elsewhere": { mcpServers: { other: { command: "x" } } },
      },
    }),
  );
  const names = inventory(
    root,
    home,
    { PATH: "" },
    { platform: "linux" },
  ).servers.map((s) => s.name);
  assert.deepEqual(names, ["mine"]);
});

test("malformed configs are reported without leaking content and others continue", (t) => {
  const { root, home } = sandbox(t);
  write(
    path.join(root, ".mcp.json"),
    '{ "mcpServers": { "a": synthetic-secret ',
  );
  write(path.join(home, ".codex/config.toml"), "= synthetic-secret [[");
  write(
    path.join(home, ".cursor/mcp.json"),
    JSON.stringify({ mcpServers: { ok: { command: "x" } } }),
  );
  const result = inventory(root, home, { PATH: "" }, { platform: "linux" });
  assert.equal(result.errors.length, 2);
  assert.deepEqual(
    result.servers.map((s) => s.name),
    ["ok"],
  );
  assert.ok(result.hints.some((h) => /syntax/.test(h)));
  assert.doesNotMatch(JSON.stringify(result), /synthetic-secret/);
});

test("absent configs give empty inventory with a hint, no errors", (t) => {
  const { root, home } = sandbox(t);
  const result = inventory(root, home, { PATH: "" }, { platform: "linux" });
  assert.deepEqual(result.servers, []);
  assert.deepEqual(result.errors, []);
  assert.ok(result.hints.some((h) => /No MCP servers/.test(h)));
});

test("user-selected config files are read; missing selection is an error", (t) => {
  const { root, home, base } = sandbox(t);
  const custom = path.join(base, "custom.toml");
  write(custom, '[mcp_servers.picked]\nurl = "https://x.example"\n');
  const ok = inventory(
    root,
    home,
    { PATH: "" },
    { platform: "linux", extraConfigs: [custom] },
  );
  assert.equal(ok.servers[0].name, "picked");
  assert.equal(ok.servers[0].client, "Custom");
  const missing = inventory(
    root,
    home,
    { PATH: "" },
    { platform: "linux", extraConfigs: [path.join(base, "nope.json")] },
  );
  assert.equal(missing.errors.length, 1);
});

test("oversized and non-object configs are rejected safely", (t) => {
  const { root, home } = sandbox(t);
  write(path.join(root, ".mcp.json"), "[]");
  write(
    path.join(home, ".cursor/mcp.json"),
    `{"pad":"${"x".repeat(3 * 1024 * 1024)}"}`,
  );
  const result = inventory(root, home, { PATH: "" }, { platform: "linux" });
  assert.equal(result.errors.length, 2);
});

test("tool detection scans PATH without executing and gives remediation", (t) => {
  const { root, home, base } = sandbox(t);
  const bin = path.join(base, "bin");
  fs.mkdirSync(bin);
  const marker = path.join(base, "executed");
  write(path.join(bin, "git"), `#!/bin/sh\ntouch ${marker}\n`);
  fs.chmodSync(path.join(bin, "git"), 0o755);
  write(path.join(bin, "node"), "not executable");
  fs.chmodSync(path.join(bin, "node"), 0o644);
  const result = inventory(root, home, { PATH: bin }, { platform: "linux" });
  assert.equal(result.tools.git, true);
  assert.equal(result.tools.node, false);
  assert.equal(result.tools.claude, false);
  assert.equal(fs.existsSync(marker), false);
  assert.ok(result.hints.some((h) => /Claude Code CLI not found/.test(h)));
});

test("Windows tool detection honours PATHEXT", (t) => {
  const { root, home, base } = sandbox(t);
  write(path.join(base, "bin", "claude.CMD"), "");
  const result = inventory(
    root,
    home,
    { PATH: path.join(base, "bin"), PATHEXT: ".EXE;.CMD" },
    { platform: "win32" },
  );
  assert.equal(result.tools.claude, true);
});
