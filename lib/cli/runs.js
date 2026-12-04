import { isRunId } from "../runs.js";
import { EXIT_FAILURE, EXIT_OK, UsageError } from "./args.js";
import { emit } from "./context.js";

const FAILED_STATES = new Set(["failed", "partial"]);

function planText(run) {
  return [
    `Mode: ${run.mode} | state: ${run.state}${run.id ? ` | id: ${run.id}` : ""}${run.dry_run ? " | dry run (nothing written)" : ""}`,
    ...run.sources.map(
      (s) =>
        `  source ${s.source_id} (${s.type}) via ${s.adapter} since ${s.since ?? "start"}`,
    ),
    ...run.skipped.map(
      (s) => `  skipped ${s.source_id} (${s.type}): ${s.reason}`,
    ),
    ...(run.sources.length
      ? []
      : [
          "No source has an executable adapter; use `prompt` for the agent handoff.",
        ]),
  ].join("\n");
}

function showText(run) {
  const lines = [planText(run)];
  for (const s of run.sources)
    lines.push(
      `  ${s.source_id}: ${s.state}, pages ${s.pages}, items ${s.items}, duplicates ${s.duplicates}${s.error ? `, error ${s.error.code}: ${s.error.message}` : ""}${s.incomplete_history ? ", history incomplete" : ""}`,
    );
  if (run.reason) lines.push(`Reason: ${run.reason}`);
  for (const entry of (run.log ?? []).slice(-10))
    lines.push(
      `  log ${entry.ts ?? ""} ${entry.level ?? ""} ${entry.event ?? ""}`,
    );
  return lines.join("\n");
}

function requireId(id) {
  if (!isRunId(id)) throw new UsageError(`Invalid run ID: ${id}`);
  return id;
}

export async function runs(ctx, opts) {
  const manager = ctx.manager();
  const [id] = opts.args;
  if (opts.sub === "plan") {
    const run = manager.plan(opts.mode);
    emit(ctx, opts, run, () => planText(run));
    return EXIT_OK;
  }
  if (opts.sub === "create") {
    const run = manager.create({ mode: opts.mode, dryRun: opts.dryRun });
    emit(
      ctx,
      opts,
      run,
      () =>
        `${planText(run)}${run.dry_run ? "\nRe-run with --no-dry-run to persist it, then approve it." : `\nRun ${run.id} awaits approval: node studio.js runs approve ${run.id}`}`,
    );
    return EXIT_OK;
  }
  if (opts.sub === "list") {
    manager.recover();
    const list = manager.list();
    emit(ctx, opts, { runs: list }, () =>
      list.length
        ? list
            .map(
              (r) =>
                `  ${r.id}  ${r.state.padEnd(18)} ${r.mode}  ${r.created_at}`,
            )
            .join("\n")
        : "No runs yet. Try `runs plan`.",
    );
    return EXIT_OK;
  }
  requireId(id);
  manager.recover();
  let run;
  if (opts.sub === "show") run = manager.get(id);
  else if (opts.sub === "approve" || opts.sub === "resume") {
    manager[opts.sub](id);
    await manager.whenIdle(id);
    run = manager.get(id);
  } else if (opts.sub === "pause") {
    await manager.pause(id);
    run = manager.get(id);
  } else {
    await manager.cancel(id);
    run = manager.get(id);
  }
  emit(ctx, opts, run, () => showText(run));
  const bad =
    (opts.sub === "approve" || opts.sub === "resume") &&
    FAILED_STATES.has(run.state);
  return bad ? EXIT_FAILURE : EXIT_OK;
}
