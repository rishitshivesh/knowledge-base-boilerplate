import { recordDetail, reviewRecord, searchRecords } from "../records.js";
import { config } from "../workspace.js";
import { EXIT_OK, UsageError } from "./args.js";
import { emit } from "./context.js";

function listText(result) {
  const rows = result.items.map(
    (r) => `  ${r.id}  ${String(r.kind).padEnd(8)} ${r.title ?? ""}`,
  );
  return [
    ...(rows.length ? rows : ["  no matching records"]),
    `Page ${result.page}/${result.pages}, ${result.total} total`,
  ].join("\n");
}

export function records(ctx, opts) {
  const [id] = opts.args;
  if (opts.sub === "list") {
    const result = searchRecords(ctx.root, {
      q: opts.q,
      kind: opts.kind,
      classification: opts.classification,
      page: opts.page,
      limit: opts.limit,
    });
    emit(ctx, opts, result, () => listText(result));
    return EXIT_OK;
  }
  if (opts.sub === "show") {
    const detail = recordDetail(ctx.root, id);
    emit(ctx, opts, detail, () => JSON.stringify(detail, null, 2));
    return EXIT_OK;
  }
  if (!opts.decision)
    throw new UsageError("records review requires --decision");
  const destination = opts.destination ?? config(ctx.root).destination;
  const result = reviewRecord(ctx.root, id, {
    decision: opts.decision,
    destination,
    note: opts.note,
  });
  emit(
    ctx,
    opts,
    result,
    () => `Recorded ${opts.decision} for ${id} at ${destination}.`,
  );
  return EXIT_OK;
}
