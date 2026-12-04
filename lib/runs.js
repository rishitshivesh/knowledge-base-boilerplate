import { randomBytes } from "node:crypto";
import { createRegistry } from "./adapters/contract.js";
import {
  defaultSleep,
  MAX_BACKOFF_MS,
  mergeSource,
  pool,
  withRetry,
} from "./runs-collect.js";
import {
  assertMode,
  COLLECT_MODES,
  OVERLAP_MS,
  plannedSource,
  sinceFor,
  skippedSource,
} from "./runs-plan.js";
import { redact } from "./runs-redact.js";
import { createSourceCollector } from "./runs-source.js";
import {
  approvedRun,
  CANCELLABLE,
  computeRunState,
  pausedOrCancelledRun,
  RESUMABLE,
  RUN_STATES,
  recoverRuns,
  resumedRun,
} from "./runs-state.js";
import {
  appendLog,
  isRunId,
  listRuns,
  readCheckpoint,
  readLog,
  readRun,
  saveRun,
} from "./runs-store.js";
import {
  ConfigError,
  check,
  loadState,
  ROOT,
  writeAtomic,
} from "./workspace.js";

/**
 * Collection run model.
 *
 * Limitation: Studio never launches an agent CLI or any shell. Real source
 * collection is only possible through executable adapters (none ship by
 * default); otherwise the copyable prompt handoff remains the only path.
 */
export {
  COLLECT_MODES,
  computeRunState,
  isRunId,
  listRuns,
  MAX_BACKOFF_MS,
  OVERLAP_MS,
  RUN_STATES,
  readCheckpoint,
  readLog,
  readRun,
  recoverRuns,
  redact,
  withRetry,
};

export function createRunManager({
  root = ROOT,
  adapters = createRegistry(),
  clock = Date.now,
  sleep = defaultSleep,
  concurrency = 2,
  io = { writeAtomic },
} = {}) {
  const active = new Map();
  const nowIso = () => new Date(clock()).toISOString();
  const collector = createSourceCollector({ root, adapters, clock, sleep, io });

  function configuredSources() {
    const state = loadState(root);
    const errors = [...state.problems, ...check(state.config, state.profile)];
    if (errors.length)
      throw new ConfigError(`Run refused: ${errors.join("; ")}`, 400);
    return state.config.sources.filter(
      (s) => s.enabled === true && s.authorized === true,
    );
  }

  function plan(mode = "backfill") {
    const invalid = assertMode(mode);
    if (invalid) throw new ConfigError(invalid.message, 400);
    const sources = [];
    const skipped = [];
    for (const source of configuredSources()) {
      const adapter = adapters.for(source.type);
      if (!adapter) {
        skipped.push(skippedSource(source));
        continue;
      }
      const completed = readCheckpoint(root, source.id)?.completed_at;
      sources.push(
        plannedSource(source, adapter, sinceFor(mode, source, completed)),
      );
    }
    return {
      id: null,
      mode,
      state: "planned",
      dry_run: true,
      approved: false,
      created_at: nowIso(),
      sources,
      skipped,
    };
  }

  function create({ mode = "backfill", dryRun = true } = {}) {
    const planned = plan(mode);
    if (dryRun) return planned;
    if (!planned.sources.length)
      throw new ConfigError(
        "No source has an executable adapter; use the prompt handoff",
        409,
      );
    const run = {
      ...planned,
      id: `run-${clock().toString(36)}-${randomBytes(4).toString("hex")}`,
      state: "awaiting-approval",
      dry_run: false,
      merged: [],
      interrupted: false,
      reason: null,
      resumes: 0,
    };
    saveRun(root, run, io);
    appendLog(root, run.id, "planned", {
      mode,
      sources: run.sources.map((s) => s.source_id),
      skipped: run.skipped.length,
    });
    return run;
  }

  function begin(run) {
    const controller = new AbortController();
    const promise = execute(run.id, controller.signal)
      .catch((error) => {
        appendLog(
          root,
          run.id,
          "worker-crash",
          { message: String(error?.message) },
          "error",
        );
      })
      .finally(() => active.delete(run.id));
    active.set(run.id, { controller, promise });
  }

  function approve(id) {
    const current = readRun(root, id);
    if (current.state !== "awaiting-approval")
      throw new ConfigError(
        `Run is ${current.state}; only awaiting-approval runs can be approved`,
        409,
      );
    configuredSources();
    const run = approvedRun(current, nowIso());
    saveRun(root, run, io);
    appendLog(root, id, "approved");
    begin(run);
    return run;
  }

  async function stop(id, reason) {
    const entry = active.get(id);
    if (!entry) return false;
    entry.controller.abort(reason);
    await entry.promise;
    return true;
  }

  async function pause(id) {
    const run = readRun(root, id);
    if (run.state !== "running")
      throw new ConfigError(
        `Run is ${run.state}; only running runs can be paused`,
        409,
      );
    if (!(await stop(id, "pause")))
      throw new ConfigError("Run has no live worker", 409);
    return readRun(root, id);
  }

  async function cancel(id) {
    const run = readRun(root, id);
    if (!CANCELLABLE.has(run.state))
      throw new ConfigError(`Run is ${run.state}; it cannot be cancelled`, 409);
    if (run.state === "running" && (await stop(id, "cancel")))
      return readRun(root, id);
    const fresh = readRun(root, id);
    fresh.state = "cancelled";
    fresh.reason = "cancelled by operator";
    saveRun(root, fresh, io);
    appendLog(root, id, "cancelled");
    return fresh;
  }

  function resume(id) {
    const current = readRun(root, id);
    if (!RESUMABLE.has(current.state))
      throw new ConfigError(
        `Run is ${current.state}; it cannot be resumed`,
        409,
      );
    if (!current.approved) throw new ConfigError("Run was never approved", 409);
    configuredSources();
    const run = resumedRun(current);
    saveRun(root, run, io);
    appendLog(root, id, "resumed", { resumes: run.resumes });
    begin(run);
    return run;
  }

  /** Merge each complete source once; the checkpoint advances only after its merge is durable. */
  function mergeCompleted(run) {
    const merged = new Set(run.merged);
    for (const src of run.sources) {
      if (src.state !== "complete" || merged.has(src.source_id)) continue;
      try {
        const result = mergeSource(root, run.id, src, io);
        collector.commitCheckpoint(src);
        src.items = result.items;
        src.duplicates = result.duplicates;
        merged.add(src.source_id);
      } catch {
        src.state = "failed";
        src.error = {
          code: "merge",
          message: "Merge failed; checkpoint not advanced",
        };
        appendLog(
          root,
          run.id,
          "source-failed",
          { source: src.source_id, code: "merge" },
          "error",
        );
      }
    }
    run.merged = [...merged];
    appendLog(root, run.id, "merged", { sources: run.merged.length });
  }

  async function collectAll(run, signal) {
    const byId = new Map(loadState(root).config.sources.map((s) => [s.id, s]));
    const tasks = run.sources
      .filter((s) => s.state !== "complete")
      .map((src) => async () => {
        const configSource = byId.get(src.source_id);
        if (!configSource) {
          src.state = "failed";
          src.error = { code: "fatal", message: "Source no longer configured" };
          return;
        }
        await collector.collectSource(run, src, configSource, signal);
      });
    await pool(tasks, concurrency);
  }

  function failRun(run, error) {
    run.state = "failed";
    run.reason = redact(String(error?.message ?? "worker failure"));
    for (const s of run.sources)
      if (s.state === "running" || s.state === "pending") s.state = "failed";
    try {
      saveRun(root, run, io);
    } catch {
      // Best effort: the crash is still logged by the caller.
    }
  }

  async function execute(id, signal) {
    const run = readRun(root, id);
    try {
      await collectAll(run, signal);
      if (signal.aborted) {
        const next = pausedOrCancelledRun(run, signal.reason === "cancel");
        saveRun(root, next, io);
        appendLog(root, id, next.state);
        return;
      }
      mergeCompleted(run);
      run.state = computeRunState(run);
      saveRun(root, run, io);
      appendLog(
        root,
        id,
        "finished",
        { state: run.state },
        run.state === "complete" ? "info" : "warn",
      );
    } catch (error) {
      failRun(run, error);
      throw error;
    }
  }

  return {
    plan,
    create,
    approve,
    pause,
    cancel,
    resume,
    get: (id) => ({ ...readRun(root, id), log: readLog(root, id, 50) }),
    list: () => listRuns(root),
    recover: () => recoverRuns(root, { active: new Set(active.keys()), io }),
    whenIdle: async (id) => {
      await active.get(id)?.promise;
    },
  };
}
