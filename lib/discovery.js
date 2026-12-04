import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse } from "smol-toml";
import { ROOT, readJson } from "./workspace.js";

function installed(name, env) {
  const extensions = process.platform === "win32" ? (env.PATHEXT || ".EXE;.CMD;.BAT").split(";") : [""];
  for (const directory of (env.PATH || env.Path || "").split(path.delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      try {
        const file = path.join(directory, name + extension);
        if (fs.statSync(file).isFile()) {
          fs.accessSync(file, fs.constants.X_OK);
          return true;
        }
      } catch { /* not installed here */ }
    }
  }
  return false;
}

export function inventory(root = ROOT, home = os.homedir(), env = process.env) {
  const paths = [
    ["Claude Code", path.join(home, ".claude.json")],
    ["Claude project", path.join(root, ".mcp.json")],
    ["Claude Desktop", path.join(home, "Library/Application Support/Claude/claude_desktop_config.json")],
    ["Claude Desktop", path.join(env.APPDATA || path.join(home, ".config"), "Claude/claude_desktop_config.json")],
    ["VS Code", path.join(root, ".vscode/mcp.json")],
    ["Cursor", path.join(home, ".cursor/mcp.json")],
    ["Cursor project", path.join(root, ".cursor/mcp.json")],
  ];
  const servers = [], errors = [];
  function add(client, scope, group) {
    if (!group || typeof group !== "object" || Array.isArray(group)) return;
    for (const [name, spec] of Object.entries(group)) {
      if (!spec || typeof spec !== "object") continue;
      servers.push({
        client, name, scope,
        transport: spec.url ? "remote" : "local/configured",
        status: spec.enabled === false || spec.disabled === true ? "disabled" : "configured; not tested",
      });
    }
  }
  for (const [client, file] of paths) {
    if (!fs.existsSync(file)) continue;
    try {
      const d = readJson(file);
      add(client, "default", d.mcpServers || d.servers || {});
      for (const [project, settings] of Object.entries(d.projects || {})) {
        if (path.resolve(project) === path.resolve(root)) add(client, "project", settings?.mcpServers);
      }
    } catch { errors.push(client + ": configuration could not be parsed"); }
  }
  for (const file of [path.join(home, ".codex/config.toml"), path.join(root, ".codex/config.toml")]) {
    if (!fs.existsSync(file)) continue;
    try {
      add("Codex", "configured", parse(fs.readFileSync(file, "utf8")).mcp_servers);
    } catch { errors.push("Codex: configuration could not be parsed"); }
  }
  const tools = Object.fromEntries(["git", "az", "gh", "claude", "codex", "node", "npm", "docker"].map((name) => [name, installed(name, env)]));
  return { tools, servers, errors };
}
