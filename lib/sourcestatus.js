import { createRegistry } from "./adapters/contract.js";
import { listRuns, readCheckpoint } from "./runs.js";
import { loadState, ROOT, sourceFieldErrors } from "./workspace.js";

export const SOURCE_STATUSES = [
  "not-configured",
  "configured",
  "unavailable",
  "authorized",
  "collecting",
  "partial",
  "complete",
  "failed",
];
export const NO_ADAPTER = "no executable adapter";

const RUN_EVIDENCE = {
  running: "collecting",
  complete: "complete",
  partial: "partial",
  failed: "failed",
};

/**
 * Pure derivation. Status comes from configuration plus real evidence (run
 * results and checkpoints); it is never inferred from MCP inventory.
 */
export function deriveSourceStatuses({
  config,
  runs = [],
  checkpoints = {},
  adapters,
}) {
  const latest = new Map();
  for (const run of runs) {
    for (const s of run.sources ?? []) {
      if (!latest.has(s.source_id)) latest.set(s.source_id, { run, source: s });
    }
  }
  return (config.sources ?? []).map((source) => {
    const adapter = adapters.for(source.type);
    const flags = adapter ? [] : [NO_ADAPTER];
    const base = {
      source_id: source.id,
      type: source.type,
      enabled: source.enabled === true,
      authorized: source.authorized === true,
      executable: Boolean(adapter),
      adapter: adapter?.id ?? null,
      flags,
      problems: sourceFieldErrors(source),
      evidence: null,
    };
    if (base.problems.length) return { ...base, status: "not-configured" };
    const seen = latest.get(source.id);
    const mapped = seen && RUN_EVIDENCE[seen.source.state];
    if (mapped) {
      return {
        ...base,
        status: mapped,
        evidence: {
          run_id: seen.run.id,
          items: seen.source.items,
          pages: seen.source.pages,
          error: seen.source.error ?? null,
          incomplete_history: Boolean(seen.source.incomplete_history),
        },
      };
    }
    const cp = checkpoints[source.id];
    if (cp?.complete && cp.history_complete) {
      return {
        ...base,
        status: "complete",
        evidence: { run_id: cp.run_id, completed_at: cp.completed_at },
      };
    }
    if (cp && !cp.complete)
      return {
        ...base,
        status: "partial",
        evidence: { run_id: cp.run_id, resumable: true },
      };
    if (source.enabled === true && source.authorized === true)
      return { ...base, status: adapter ? "authorized" : "unavailable" };
    return { ...base, status: "configured" };
  });
}

export function sourceStatuses(root = ROOT, adapters = createRegistry()) {
  const state = loadState(root);
  const checkpoints = {};
  for (const s of state.config.sources) {
    const cp = readCheckpoint(root, s.id);
    if (cp) checkpoints[s.id] = cp;
  }
  return deriveSourceStatuses({
    config: state.config,
    runs: listRuns(root),
    checkpoints,
    adapters,
  });
}
