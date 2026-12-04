import { EXIT_OK, EXIT_USAGE, parse, USAGE, UsageError } from "./args.js";
import {
  doctor,
  gitplan,
  promptCommand,
  sources,
  status,
  validate,
} from "./basic.js";
import { exportConfig, importConfig, reset } from "./configio.js";
import { createContext } from "./context.js";
import { reportFailure } from "./errors.js";
import { menu } from "./menu.js";
import { records } from "./records.js";
import { runs } from "./runs.js";
import { web } from "./web.js";

const HANDLERS = {
  help: (ctx) => {
    ctx.out(USAGE);
    return EXIT_OK;
  },
  web,
  doctor,
  status,
  sources,
  prompt: promptCommand,
  validate,
  gitplan,
  runs,
  records,
  reset,
  config: (ctx, opts) =>
    opts.sub === "export" ? exportConfig(ctx, opts) : importConfig(ctx, opts),
};

function reportUsage(ctx, error) {
  ctx.err(`${error.message}\n\n${USAGE}`);
  return EXIT_USAGE;
}

/** Run one command line; always resolves to an exit code (never throws). */
export async function runCli(argv, overrides = {}) {
  const ctx = createContext(overrides);
  let opts;
  try {
    opts = parse(argv);
  } catch (error) {
    if (error instanceof UsageError) return reportUsage(ctx, error);
    throw error;
  }
  const execute = async (nextArgv) => runCli(nextArgv, overrides);
  try {
    if (opts.command === "menu") return await menu(ctx, opts, execute);
    return await HANDLERS[opts.command](ctx, opts);
  } catch (error) {
    if (error instanceof UsageError) return reportUsage(ctx, error);
    return reportFailure(ctx, opts, error);
  }
}
