import os from "node:os";
import path from "node:path";
import { createRegistry } from "../adapters/contract.js";
import { defaultAdapters } from "../adapters/index.js";
import { createRunManager } from "../runs.js";
import { ROOT } from "../workspace.js";

/**
 * Everything a command needs from its environment. Injectable so commands can
 * be tested in-process with synthetic streams, roots and adapters.
 */
export function createContext(overrides = {}) {
  const env = overrides.env ?? process.env;
  const stdout = overrides.stdout ?? process.stdout;
  const stderr = overrides.stderr ?? process.stderr;
  const stdin = overrides.stdin ?? process.stdin;
  const root = overrides.root
    ? path.resolve(overrides.root)
    : env.STUDIO_ROOT
      ? path.resolve(env.STUDIO_ROOT)
      : ROOT;
  const home = overrides.home
    ? path.resolve(overrides.home)
    : env.STUDIO_HOME
      ? path.resolve(env.STUDIO_HOME)
      : os.homedir();
  const color = Boolean(stdout.isTTY) && !env.NO_COLOR;
  const adapters = overrides.adapters ?? createRegistry(defaultAdapters());
  return {
    env,
    stdout,
    stderr,
    stdin,
    root,
    home,
    color,
    adapters,
    interactive: overrides.interactive ?? Boolean(stdin.isTTY),
    openBrowser: overrides.openBrowser ?? null,
    out: (text = "") => stdout.write(`${text}\n`),
    err: (text = "") => stderr.write(`${text}\n`),
    bold: (text) => (color ? `\x1b[1m${text}\x1b[0m` : text),
    manager: () => createRunManager({ root, adapters }),
  };
}

/** Print JSON when --json, otherwise the text renderer's output. */
export function emit(ctx, opts, data, text) {
  ctx.out(opts.json ? JSON.stringify(data, null, 2) : text());
}
