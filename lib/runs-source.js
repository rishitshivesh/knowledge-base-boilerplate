import path from "node:path";
import { describeCapabilities, validatePage } from "./adapters/contract.js";
import { normalizeError, stagingStats, withRetry } from "./runs-collect.js";
import { redact } from "./runs-redact.js";
import {
  appendLog,
  hash,
  readCheckpoint,
  runDir,
  saveRun,
  writeCheckpoint,
} from "./runs-store.js";

export const INTERRUPTED = Symbol("interrupted");

/** Pure: next checkpoint document. completed_at is never advanced here; only a durable merge does that. */
export function buildCheckpoint({
  previous,
  src,
  runId,
  cursor,
  history,
  now,
}) {
  return {
    source_id: src.source_id,
    run_id: runId,
    cursor,
    complete: cursor === null,
    history_complete: history.complete,
    history_reason: history.reason ?? null,
    completed_at: previous?.completed_at ?? null,
    updated_at: now,
  };
}

/** Pure: starting cursor and history flag when (re)entering a source. */
export function startingPoint(prior, runId) {
  const resumable = prior && prior.run_id === runId && !prior.complete;
  if (!resumable) return { cursor: null, history: { complete: true } };
  return {
    cursor: prior.cursor ?? null,
    history: {
      complete: prior.history_complete !== false,
      reason: prior.history_reason ?? undefined,
    },
  };
}

function syncCounts(src, stage) {
  const stats = stagingStats(stage);
  src.pages = stats.pages;
  src.items = stats.ids.size;
  src.duplicates = stats.raw - stats.ids.size;
}

function markFailed(src, code, message) {
  src.state = "failed";
  src.error = { code, message };
}

export function createSourceCollector({ root, adapters, clock, sleep, io }) {
  const nowIso = () => new Date(clock()).toISOString();

  async function throttle(caps, lastCall, signal) {
    const interval = caps.rateLimit?.minIntervalMs;
    if (!interval) return;
    const wait = lastCall + interval - clock();
    if (wait > 0) await sleep(wait, signal);
  }

  function fetchPage({
    run,
    src,
    configSource,
    adapter,
    caps,
    cursor,
    signal,
  }) {
    return withRetry(
      () =>
        adapter.collect({
          source: configSource,
          since: src.since,
          cursor,
          signal,
        }),
      {
        signal,
        maxRetries: caps.maxRetries,
        baseMs: caps.backoffBaseMs,
        sleep,
        onRetry: (info) =>
          appendLog(
            root,
            run.id,
            "retry",
            { source: src.source_id, ...info },
            "warn",
          ),
      },
    ).then(validatePage);
  }

  function persistPage({ run, src, stage, cursor, page, history }) {
    const next = page.nextCursor ?? null;
    const nextHistory =
      page.history?.complete === false
        ? {
            complete: false,
            reason: redact(page.history.reason ?? "history incomplete"),
          }
        : history;
    io.writeAtomic(
      path.join(stage, `page-${hash(cursor ?? "start").slice(0, 16)}.json`),
      `${JSON.stringify({ cursor_in: cursor, cursor_out: next, fetched_at: nowIso(), items: page.items })}\n`,
    );
    writeCheckpoint(
      root,
      src.source_id,
      buildCheckpoint({
        previous: readCheckpoint(root, src.source_id),
        src,
        runId: run.id,
        cursor: next,
        history: nextHistory,
        now: nowIso(),
      }),
      io,
    );
    syncCounts(src, stage);
    if (!nextHistory.complete) {
      src.incomplete_history = true;
      src.history_reason = nextHistory.reason;
    }
    saveRun(root, run, io);
    appendLog(root, run.id, "page", {
      source: src.source_id,
      items: page.items.length,
    });
    return { next, history: nextHistory };
  }

  function failFetch(run, src, error) {
    const e = normalizeError(error);
    markFailed(src, e.code, redact(e.message));
    appendLog(
      root,
      run.id,
      "source-failed",
      { source: src.source_id, code: e.code, message: e.message },
      "error",
    );
  }

  function failStorage(run, src) {
    markFailed(src, "storage", "Local write failed; checkpoint not advanced");
    appendLog(
      root,
      run.id,
      "source-failed",
      { source: src.source_id, code: "storage" },
      "error",
    );
  }

  /** Returns INTERRUPTED when aborted, otherwise null (src.state records the outcome). */
  async function collectSource(run, src, configSource, signal) {
    const adapter = adapters.for(src.type);
    const caps = describeCapabilities(adapter);
    const stage = path.join(runDir(root, run.id), "staging", src.dir);
    syncCounts(src, stage);
    let { cursor, history } = startingPoint(
      readCheckpoint(root, src.source_id),
      run.id,
    );
    if (!history.complete) {
      src.incomplete_history = true;
      src.history_reason = history.reason;
    }
    let lastCall = 0;
    src.state = "running";
    saveRun(root, run, io);
    do {
      if (signal.aborted) return INTERRUPTED;
      await throttle(caps, lastCall, signal);
      if (signal.aborted) return INTERRUPTED;
      lastCall = clock();
      let page;
      try {
        page = await fetchPage({
          run,
          src,
          configSource,
          adapter,
          caps,
          cursor,
          signal,
        });
      } catch (error) {
        if (signal.aborted) return INTERRUPTED;
        failFetch(run, src, error);
        return null;
      }
      try {
        ({ next: cursor, history } = persistPage({
          run,
          src,
          stage,
          cursor,
          page,
          history,
        }));
      } catch {
        failStorage(run, src);
        return null;
      }
    } while (cursor !== null);
    src.collected_at = nowIso();
    src.state = src.incomplete_history ? "partial" : "complete";
    appendLog(root, run.id, `source-${src.state}`, {
      source: src.source_id,
      items: src.items,
    });
    return null;
  }

  /** Advance completed_at only after the merge for this source is durable. */
  function commitCheckpoint(src) {
    const current = readCheckpoint(root, src.source_id);
    if (!current?.complete || current.history_complete === false) return;
    writeCheckpoint(
      root,
      src.source_id,
      {
        ...current,
        completed_at: src.collected_at ?? nowIso(),
        updated_at: nowIso(),
      },
      io,
    );
  }

  return { collectSource, commitCheckpoint };
}
