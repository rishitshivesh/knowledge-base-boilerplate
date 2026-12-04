import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse } from "smol-toml";
import { ROOT } from "./workspace.js";

const TOOLS = [
  "git",
  "az",
  "gh",
  "claude",
  "codex",
  "cursor",
  "code",
  "node",
  "npm",
  "docker",
];
const MAX_CONFIG_BYTES = 2 * 1024 * 1024;
const MAX_NAME_LENGTH = 120;
const TOOL_HINTS = {
  claude:
    "Claude Code CLI not found on PATH; install it from the official Claude Code documentation if you use it.",
  codex:
    "Codex CLI not found on PATH; install it from the official Codex documentation if you use it.",
  cursor:
    "Cursor CLI not found on PATH; use 'Install cursor command' inside Cursor if you use it.",
  code: "VS Code CLI not found on PATH; use 'Shell Command: Install code command' inside VS Code if you use it.",
  git: "git not found on PATH; install git to collect repository evidence.",
  az: "Azure CLI not found on PATH; install it to collect Azure DevOps evidence.",
  gh: "GitHub CLI not found on PATH; install it to collect GitHub evidence.",
};

export function toolInstalled(
  name,
  env = process.env,
  platform = process.platform,
) {
  const isWindows = platform === "win32";
  const extensions = isWindows
    ? (env.PATHEXT || ".EXE;.CMD;.BAT").split(";")
    : [""];
  const delimiter = isWindows ? ";" : ":";
  for (const directory of (env.PATH || env.Path || "")
    .split(delimiter)
    .filter(Boolean)) {
    for (const extension of extensions) {
      try {
        const file = path.join(directory, name + extension);
        if (!fs.statSync(file).isFile()) continue;
        if (!isWindows) fs.accessSync(file, fs.constants.X_OK);
        return true;
      } catch {
        /* not installed here */
      }
    }
  }
  return false;
}

function userConfigDirs(home, platform, env) {
  if (platform === "win32")
    return [env.APPDATA || path.join(home, "AppData", "Roaming")];
  if (platform === "darwin")
    return [path.join(home, "Library", "Application Support")];
  return [env.XDG_CONFIG_HOME || path.join(home, ".config")];
}

export function configLocations(root, home, platform, env) {
  const dirs = userConfigDirs(home, platform, env);
  const locations = [
    {
      client: "Claude Code",
      scope: "user",
      format: "json",
      file: path.join(home, ".claude.json"),
    },
    {
      client: "Claude Code",
      scope: "project",
      format: "json",
      file: path.join(root, ".mcp.json"),
    },
    {
      client: "Codex",
      scope: "user",
      format: "toml",
      file: path.join(
        env.CODEX_HOME || path.join(home, ".codex"),
        "config.toml",
      ),
    },
    {
      client: "Codex",
      scope: "project",
      format: "toml",
      file: path.join(root, ".codex", "config.toml"),
    },
    {
      client: "Cursor",
      scope: "user",
      format: "json",
      file: path.join(home, ".cursor", "mcp.json"),
    },
    {
      client: "Cursor",
      scope: "project",
      format: "json",
      file: path.join(root, ".cursor", "mcp.json"),
    },
    {
      client: "VS Code",
      scope: "project",
      format: "json",
      file: path.join(root, ".vscode", "mcp.json"),
    },
  ];
  for (const dir of dirs) {
    locations.push({
      client: "Claude Desktop",
      scope: "user",
      format: "json",
      file: path.join(dir, "Claude", "claude_desktop_config.json"),
    });
    locations.push({
      client: "VS Code",
      scope: "user",
      format: "json",
      file: path.join(dir, "Code", "User", "mcp.json"),
    });
  }
  return locations;
}

const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const safeName = (name) =>
  String(name)
    .replace(/[^\p{L}\p{N} ._:@/-]/gu, "?")
    .slice(0, MAX_NAME_LENGTH);

function describeServers(client, scope, group, servers) {
  if (!isObject(group)) return;
  for (const [name, spec] of Object.entries(group)) {
    if (!isObject(spec)) continue;
    const remote =
      typeof spec.url === "string" || typeof spec.serverUrl === "string";
    servers.push({
      client,
      name: safeName(name),
      scope,
      transport: remote ? "remote" : spec.command ? "stdio" : "unknown",
      status:
        spec.enabled === false || spec.disabled === true
          ? "disabled"
          : "configured; not tested",
    });
  }
}

function readConfig(file, format) {
  const stat = fs.statSync(file);
  if (!stat.isFile()) throw new Error("not a file");
  if (stat.size > MAX_CONFIG_BYTES) throw new Error("too large");
  const text = fs.readFileSync(file, "utf8");
  return format === "toml" ? parse(text) : JSON.parse(text);
}

function collectFrom(location, root, data, servers) {
  const { client, scope } = location;
  if (location.format === "toml") {
    describeServers(client, scope, data.mcp_servers, servers);
    return;
  }
  describeServers(client, scope, data.mcpServers || data.servers, servers);
  if (!isObject(data.projects)) return;
  for (const [project, settings] of Object.entries(data.projects)) {
    if (path.resolve(project) === path.resolve(root))
      describeServers(client, "project", settings?.mcpServers, servers);
  }
}

export function inventory(
  root = ROOT,
  home = os.homedir(),
  env = process.env,
  options = {},
) {
  const platform = options.platform || process.platform;
  const locations = configLocations(root, home, platform, env);
  for (const file of options.extraConfigs || []) {
    const format = String(file).toLowerCase().endsWith(".toml")
      ? "toml"
      : "json";
    locations.push({
      client: "Custom",
      scope: "selected",
      format,
      file: path.resolve(String(file)),
      explicit: true,
    });
  }
  const servers = [];
  const errors = [];
  const hints = [];
  const sources = [];
  for (const location of locations) {
    let data;
    try {
      data = readConfig(location.file, location.format);
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") {
        if (location.explicit) {
          errors.push(
            `${location.client}: selected configuration file was not found`,
          );
          hints.push("Check the path of the selected MCP configuration file.");
        }
        continue;
      }
      errors.push(`${location.client}: configuration could not be parsed`);
      hints.push(
        `Fix the syntax of the ${location.client} (${location.scope}) MCP configuration file; it was skipped.`,
      );
      continue;
    }
    if (!isObject(data)) {
      errors.push(`${location.client}: configuration could not be parsed`);
      continue;
    }
    sources.push({ client: location.client, scope: location.scope });
    collectFrom(location, root, data, servers);
  }
  const tools = Object.fromEntries(
    TOOLS.map((name) => [name, toolInstalled(name, env, platform)]),
  );
  for (const [name, found] of Object.entries(tools))
    if (!found && TOOL_HINTS[name]) hints.push(TOOL_HINTS[name]);
  if (!servers.length)
    hints.push(
      "No MCP servers found in supported locations; hosted or live agent tools are only visible inside an agent session.",
    );
  return { tools, servers, errors, hints: [...new Set(hints)], sources };
}
