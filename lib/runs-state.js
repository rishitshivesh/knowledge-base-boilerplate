import { appendLog, listRuns, saveRun } from "./runs-store.js";
import { ROOT, writeAtomic } from "./workspace.js";

export const RUN_STATES = [
  "planned",
  "awaiting-approval",
  "running",
  "paused",
  "cancelled",
  "partial",
  "failed",
  "complete",
];
export const RESUMABLE = new Set(["paused", "partial", "failed"]);
export const CANCELLABLE = new Set([
  "planned",
  "awaiting-approval",
  "running",
  "paused",
  "partial",
  "failed",
]);

/** Aggregate state. Never "complete" unless every planned source completed and none were skipped. */
export function computeRunState(run) {
  const states = run.sources.map((s) => s.state);
  if (
    states.length &&
    states.every((s) => s === "complete") &&
    !run.skipped.length
  )
    return "complete";
  if (states.length && states.every((s) => s === "failed")) return "failed";
  return "partial";
}

/** Pure: a source ready for a fresh fetch; stale incomplete-history flags are cleared. */
export function resetSourceForResume(src) {
  if (src.state === "complete") return src;
  const { history_reason: _reason, collected_at: _at, ...rest } = src;
  return { ...rest, state: "pending", error: null, incomplete_history: false };
}

export const resumedRun = (run) => ({
  ...run,
  sources: run.sources.map(resetSourceForResume),
  state: "running",
  interrupted: false,
  reason: null,
  resumes: (run.resumes ?? 0) + 1,
});

export const approvedRun = (run, approvedAt) => ({
  ...run,
  approved: true,
  approved_at: approvedAt,
  state: "running",
});

export const pausedOrCancelledRun = (run, cancelled) => ({
  ...run,
  state: cancelled ? "cancelled" : "paused",
  reason: cancelled ? "cancelled by operator" : "paused by operator",
  sources: run.sources.map((s) =>
    s.state === "running" ? { ...s, state: "pending" } : s,
  ),
});

/** Crash recovery: runs persisted as "running" with no live worker become partial/interrupted. */
export function recoverRuns(
  root = ROOT,
  { active = new Set(), io = { writeAtomic } } = {},
) {
  const recovered = [];
  for (const run of listRuns(root)) {
    if (run.state !== "running" || active.has(run.id)) continue;
    run.state = "partial";
    run.interrupted = true;
    run.reason =
      "interrupted: process stopped while running; resumable from checkpoint";
    for (const s of run.sources) if (s.state === "running") s.state = "partial";
    saveRun(root, run, io);
    appendLog(root, run.id, "recovered", { reason: run.reason }, "warn");
    recovered.push(run.id);
  }
  return recovered;
}
