import { parseArgs } from "node:util";
import { COLLECT_MODES } from "../runs.js";
import { MODES } from "../workspace.js";

export class UsageError extends Error {}

export const EXIT_OK = 0;
export const EXIT_FAILURE = 1;
export const EXIT_USAGE = 2;

/** command -> allowed subcommands (with required argument count) or required argument count. */
export const COMMAND_SHAPES = {
  menu: 0,
  help: 0,
  web: 0,
  doctor: 0,
  status: 0,
  prompt: 0,
  validate: 0,
  sources: 0,
  gitplan: 0,
  reset: 0,
  runs: {
    plan: 0,
    create: 0,
    list: 0,
    show: 1,
    approve: 1,
    pause: 1,
    resume: 1,
    cancel: 1,
  },
  records: { list: 0, show: 1, review: 1 },
  config: { export: 0, import: 1 },
};

export const KINDS = ["evidence", "activity", "entity", "insight"];
export const CLASSIFICATIONS = ["public", "personal-private"];
export const DECISIONS = ["approve", "reject", "revoke", "correct"];

export const USAGE = `Knowledge Studio | Node.js 22+

Usage: node studio.js [command] [options]

Commands:
  menu                  Interactive menu (default; needs a terminal; loops until 0/q)
  web                   Start the local web Studio on 127.0.0.1
  doctor                Show tools and MCP configuration metadata (nothing is executed)
  status                Show workspace readiness
  sources               Show per-source status derived from config, runs and checkpoints
  prompt                Print the collection handoff prompt
  validate              Validate approved records
  gitplan               Read-only plan of the data/ diff (never stages, commits or pushes)
  runs plan             Dry-run plan (nothing written)
  runs create           Dry-run by default; --no-dry-run persists a run awaiting approval
  runs list             List runs
  runs show <id>        Show a run with recent log entries
  runs approve <id>     Approve and execute a run (blocks until it finishes)
  runs pause <id>       Pause a run that has a live worker in this process
  runs resume <id>      Resume a paused, partial or failed run
  runs cancel <id>      Cancel a run
  records list          Browse approved records (--q --kind --classification --page --limit)
  records show <id>     Show one record with relations
  records review <id>   Record a review decision (--decision --destination [--note])
  config export         Print sanitized configuration (or --out FILE); no secrets
  config import <file>  Preview an import; --apply writes it (authorizations are reset)
  reset --yes           Delete local configuration, runs, checkpoints and reviews
  help                  Show this help

Options:
  --port N              Web port, 0-65535 (default 8765; 0 picks a free port)
  --mode MODE           backfill | incremental for runs (prompt also: ${MODES.slice(2).join(" | ")})
  --no-open             Do not open a browser
  --config FILE         Extra MCP config file to inspect (repeatable)
  --json                Machine-readable output
  --dry-run             runs create: plan only (default)
  --no-dry-run          runs create: persist the run
  --apply, --yes        Confirm config import / reset
  --out FILE            config export destination (refuses to overwrite without --force)
  --force               Allow --out to overwrite
  -h, --help            Show this help

Exit codes: 0 ok, 1 failed or blocked, 2 invalid usage.
Environment: NO_COLOR disables color; STUDIO_ROOT and STUDIO_HOME override the workspace and home directory.
Studio never pushes, never runs agent CLIs, and ships no real source adapters yet.`;

const OPTIONS = {
  port: { type: "string", default: "8765" },
  mode: { type: "string", default: "backfill" },
  config: { type: "string", multiple: true },
  json: { type: "boolean" },
  "no-open": { type: "boolean" },
  help: { type: "boolean", short: "h" },
  "dry-run": { type: "boolean" },
  "no-dry-run": { type: "boolean" },
  apply: { type: "boolean" },
  yes: { type: "boolean" },
  force: { type: "boolean" },
  out: { type: "string" },
  q: { type: "string" },
  kind: { type: "string" },
  classification: { type: "string" },
  page: { type: "string" },
  limit: { type: "string" },
  decision: { type: "string" },
  destination: { type: "string" },
  note: { type: "string" },
};

function positiveInt(value, name) {
  if (value === undefined) return undefined;
  if (!/^\d{1,6}$/.test(value) || Number(value) < 1)
    throw new UsageError(
      `Invalid ${name}: ${value} (expected a positive integer)`,
    );
  return Number(value);
}

function oneOf(value, allowed, name) {
  if (value !== undefined && !allowed.includes(value))
    throw new UsageError(
      `Invalid ${name}: ${value} (expected ${allowed.join(" | ")})`,
    );
  return value;
}

function resolveShape(command, positionals) {
  const shape = COMMAND_SHAPES[command];
  if (typeof shape === "number") {
    if (positionals.length > shape)
      throw new UsageError(`Unexpected argument: ${positionals[shape]}`);
    return { sub: null, args: [] };
  }
  const sub = positionals[0];
  if (!sub || !Object.hasOwn(shape, sub))
    throw new UsageError(
      `${command} needs a subcommand: ${Object.keys(shape).join(" | ")}`,
    );
  const want = shape[sub];
  const args = positionals.slice(1);
  if (args.length < want)
    throw new UsageError(
      `${command} ${sub} requires an <id> or <file> argument`,
    );
  if (args.length > want)
    throw new UsageError(`Unexpected argument: ${args[want]}`);
  return { sub, args };
}

export function parse(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: OPTIONS,
    });
  } catch (error) {
    throw new UsageError(error.message);
  }
  const { values, positionals } = parsed;
  const command = values.help ? "help" : positionals[0] || "menu";
  if (!Object.hasOwn(COMMAND_SHAPES, command))
    throw new UsageError(`Unknown command: ${command}`);
  const { sub, args } = resolveShape(
    command,
    values.help ? [] : positionals.slice(1),
  );
  if (!/^\d{1,5}$/.test(values.port) || Number(values.port) > 65535)
    throw new UsageError(`Invalid port: ${values.port}`);
  if (values["dry-run"] && values["no-dry-run"])
    throw new UsageError("--dry-run and --no-dry-run are mutually exclusive");
  const allowedModes = command === "runs" ? COLLECT_MODES : MODES;
  oneOf(values.mode, allowedModes, "mode");
  return {
    command,
    sub,
    args,
    port: Number(values.port),
    mode: values.mode,
    json: Boolean(values.json),
    noOpen: Boolean(values["no-open"]),
    extra: values.config || [],
    dryRun: !values["no-dry-run"],
    apply: Boolean(values.apply),
    yes: Boolean(values.yes),
    force: Boolean(values.force),
    out: values.out,
    q: values.q,
    kind: oneOf(values.kind, KINDS, "kind"),
    classification: oneOf(
      values.classification,
      CLASSIFICATIONS,
      "classification",
    ),
    page: positiveInt(values.page, "page"),
    limit: positiveInt(values.limit, "limit"),
    decision: oneOf(values.decision, DECISIONS, "decision"),
    destination: values.destination,
    note: values.note,
  };
}
