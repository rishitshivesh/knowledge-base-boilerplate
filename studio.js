#!/usr/bin/env node
import { parseArgs } from "node:util";
import { createInterface } from "node:readline/promises";
import { spawn } from "node:child_process";
import { config, profile, check, records, prompt, MODES } from "./lib/workspace.js";
import { inventory } from "./lib/discovery.js";
import { validateRecords } from "./lib/validate.js";
import { createServer } from "./lib/server.js";

const help = "Knowledge Studio | Node.js 22+\n\nUsage: node studio.js [menu|web|doctor|status|prompt|validate] [--port 8765] [--mode incremental] [--no-open]";
function openBrowser(url) {
  const cmd = process.platform === "darwin" ? ["open", url] : process.platform === "win32" ? ["rundll32.exe", "url.dll,FileProtocolHandler", url] : ["xdg-open", url];
  const child = spawn(cmd[0], cmd.slice(1), { stdio: "ignore", detached: true, shell: false });
  child.on("error", () => console.log("Open the displayed URL manually."));
  child.unref();
}

async function web(port, noOpen) {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const url = "http://127.0.0.1:" + server.address().port;
  console.log("Knowledge Studio  |  " + url + "  |  Ctrl+C to stop");
  if (!noOpen) openBrowser(url);
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close());
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    port: { type: "string", default: "8765" }, mode: { type: "string", default: "backfill" },
    "no-open": { type: "boolean" }, help: { type: "boolean", short: "h" },
  } });
  if (values.help) return console.log(help);
  const initial = positionals[0] || "menu";
  if (positionals.length > 1 || !["menu", "web", "doctor", "status", "prompt", "validate"].includes(initial)) throw new Error(help);
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535 || !MODES.includes(values.mode)) throw new Error("Invalid port or mode");
  if (initial === "menu" && !process.stdin.isTTY) throw new Error("Interactive terminal required; use an explicit command. " + help);
  const rl = initial === "menu" ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  try {
    while (true) {
      let cmd = initial;
      if (rl) {
        console.log("\n╭─ KNOWLEDGE STUDIO ─────────────────╮\n  1  Open interactive web studio\n  2  Connection inventory\n  3  Workspace status\n  4  Generate collection prompt\n  5  Validate records\n  0  Exit\n╰────────────────────────────────────╯");
        cmd = ({ 1: "web", 2: "doctor", 3: "status", 4: "prompt", 5: "validate", 0: "exit" })[(await rl.question("Select › ")).trim()];
      }
      try {
        if (cmd === "exit") return;
        if (cmd === "web") { await web(port, values["no-open"]); return; }
        if (cmd === "doctor") console.log(JSON.stringify(inventory(), null, 2));
        if (cmd === "status") console.log(JSON.stringify({ records: records().length, sources: config().sources.length, blockers: check(config(), profile()) }, null, 2));
        if (cmd === "prompt") console.log(prompt(values.mode));
        if (cmd === "validate") {
          const result = validateRecords();
          console.log(result.output);
          if (!result.ok && !rl) process.exitCode = 1;
        }
      } catch (error) {
        console.error("Blocked:", error.message);
        if (!rl) { process.exitCode = 1; return; }
      }
      if (!rl) return;
    }
  } finally { rl?.close(); }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
