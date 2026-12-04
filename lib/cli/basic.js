import { inventory } from "../discovery.js";
import { gitPlan } from "../gitplan.js";
import { sourceStatuses } from "../sourcestatus.js";
import { validateRecords } from "../validate.js";
import { check, config, profile, prompt, records } from "../workspace.js";
import { EXIT_FAILURE, EXIT_OK } from "./args.js";
import { emit } from "./context.js";

const discover = (ctx, opts) =>
  inventory(ctx.root, ctx.home, ctx.env, { extraConfigs: opts.extra });

function doctorText(ctx, inv) {
  const tools = Object.entries(inv.tools).map(
    ([name, found]) => `  ${found ? "ok     " : "missing"} ${name}`,
  );
  const servers = inv.servers.map(
    (s) =>
      `  ${s.name} | ${s.client} (${s.scope}) | ${s.transport} | ${s.status}`,
  );
  return [
    ctx.bold("Tools"),
    ...tools,
    ctx.bold("MCP servers (configuration only, not tested)"),
    ...(servers.length ? servers : ["  none found"]),
    ...inv.errors.map((e) => `error: ${e}`),
    ...inv.hints.map((h) => `hint: ${h}`),
  ].join("\n");
}

export const doctor = (ctx, opts) => {
  const inv = discover(ctx, opts);
  emit(ctx, opts, inv, () => doctorText(ctx, inv));
  return EXIT_OK;
};

export function statusData(ctx) {
  const c = config(ctx.root);
  return {
    records: records(ctx.root).length,
    sources: c.sources.length,
    blockers: check(c, profile(ctx.root)),
  };
}

export const status = (ctx, opts) => {
  const s = statusData(ctx);
  emit(ctx, opts, s, () =>
    [
      `Approved records: ${s.records}`,
      `Configured sources: ${s.sources}`,
      s.blockers.length ? "Blockers:" : "Ready for collection.",
      ...s.blockers.map((b) => `  - ${b}`),
    ].join("\n"),
  );
  return EXIT_OK;
};

export const promptCommand = (ctx, opts) => {
  const text = prompt(opts.mode, ctx.root);
  emit(ctx, opts, { mode: opts.mode, prompt: text }, () => text);
  return EXIT_OK;
};

export const validate = (ctx, opts) => {
  const result = validateRecords(ctx.root);
  emit(ctx, opts, result, () =>
    [result.output, ...result.warnings.map((w) => `warning: ${w}`)].join("\n"),
  );
  return result.ok ? EXIT_OK : EXIT_FAILURE;
};

export const sources = (ctx, opts) => {
  const list = sourceStatuses(ctx.root, ctx.adapters);
  emit(ctx, opts, { sources: list }, () =>
    list.length
      ? list
          .map((s) => {
            const flags = s.flags.length ? ` [${s.flags.join("; ")}]` : "";
            const problems = s.problems.length
              ? ` (${s.problems.join("; ")})`
              : "";
            return `  ${s.status.padEnd(14)} ${s.source_id} (${s.type})${flags}${problems}`;
          })
          .join("\n")
      : "No sources configured. Copy config/sources.example.json to local/sources.json or use the web Studio.",
  );
  return EXIT_OK;
};

export const gitplan = async (ctx, opts) => {
  const plan = await gitPlan(ctx.root);
  emit(ctx, opts, plan, () => {
    if (!plan.git) return `No git plan: ${plan.reason}`;
    const s = plan.summary;
    return [
      `Branch: ${plan.branch ?? "unknown"}`,
      `data/ staged ${s.staged}, unstaged ${s.unstaged}, untracked ${s.untracked}; outside data/ ${s.outside_data}`,
      ...plan.flags.map((f) => `flag: ${f}`),
      plan.note,
    ].join("\n");
  });
  return EXIT_OK;
};
