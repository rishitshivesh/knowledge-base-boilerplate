import { describeCapabilities } from "./adapters/contract.js";
import { sourceDir } from "./runs-store.js";

export const COLLECT_MODES = ["backfill", "incremental"];
export const OVERLAP_MS = 60 * 60 * 1000;

const NO_RUNNER_MODES = new Set(["enrichment", "resume interrupted run"]);

export function assertMode(mode) {
  if (COLLECT_MODES.includes(mode)) return;
  const message = NO_RUNNER_MODES.has(mode)
    ? `Mode "${mode}" has no executable runner; use the prompt handoff or resume an existing run`
    : "Invalid collection mode";
  return { message };
}

/** Pure: start of the fetch window for a source. */
export function sinceFor(mode, source, completedAt) {
  if (mode !== "incremental" || !completedAt) return source.since || null;
  return new Date(Date.parse(completedAt) - OVERLAP_MS).toISOString();
}

export function plannedSource(source, adapter, since) {
  return {
    source_id: source.id,
    type: source.type,
    dir: sourceDir(source.id),
    adapter: adapter.id,
    capabilities: describeCapabilities(adapter),
    since,
    state: "pending",
    pages: 0,
    items: 0,
    duplicates: 0,
    incomplete_history: false,
    error: null,
  };
}

export const skippedSource = (source) => ({
  source_id: source.id,
  type: source.type,
  reason: "no executable adapter",
});
