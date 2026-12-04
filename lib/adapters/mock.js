import { AdapterError } from "./contract.js";

/**
 * Deterministic synthetic adapter for tests and dry demos. No network, no I/O.
 * Options:
 *   totalItems, pageSize, types
 *   duplicateEvery   every Nth item is emitted twice (same id and revision)
 *   authFailure      throw an auth error on first call
 *   transient        { page, times }  fail `times` calls before page `page` succeeds
 *   rateLimit        { page, times, retryAfterMs }
 *   fatalAtPage      fatal error when asked for this page index
 *   incompleteHistory  last page reports history.complete=false
 *   beforePage       async (pageIndex, signal) hook (tests use it to pause/cancel)
 */
export function createMockAdapter(options = {}) {
  const {
    id = "mock",
    types = ["other"],
    totalItems = 10,
    pageSize = 4,
    duplicateEvery = 0,
    authFailure = false,
    transient = null,
    rateLimit = null,
    fatalAtPage = null,
    incompleteHistory = false,
    beforePage = null,
    minIntervalMs = 0,
  } = options;
  const attempts = new Map();
  const calls = [];
  const bump = (key) => {
    const n = (attempts.get(key) ?? 0) + 1;
    attempts.set(key, n);
    return n;
  };
  return {
    id,
    types,
    calls,
    capabilities: () => ({
      pagination: true,
      incremental: true,
      cancellation: true,
      rateLimit: minIntervalMs ? { minIntervalMs } : null,
      maxRetries: 3,
      backoffBaseMs: 10,
    }),
    async collect({ source, since, cursor, signal } = {}) {
      const index = cursor ? Number(cursor.replace("page-", "")) : 0;
      calls.push({
        source: source?.id,
        cursor: cursor ?? null,
        since: since ?? null,
      });
      if (signal?.aborted) throw new AdapterError("fatal", "Aborted");
      if (authFailure)
        throw new AdapterError("auth", "Authentication required");
      if (beforePage) await beforePage(index, signal);
      if (fatalAtPage === index)
        throw new AdapterError("fatal", "Synthetic permanent failure");
      if (
        transient &&
        transient.page === index &&
        bump(`t${index}`) <= transient.times
      )
        throw new AdapterError("transient", "Synthetic transient failure");
      if (
        rateLimit &&
        rateLimit.page === index &&
        bump(`r${index}`) <= rateLimit.times
      )
        throw new AdapterError("rate-limit", "Synthetic rate limit", {
          retryAfterMs: rateLimit.retryAfterMs ?? 50,
        });
      const start = index * pageSize;
      const end = Math.min(start + pageSize, totalItems);
      const items = [];
      for (let n = start; n < end; n += 1) {
        const item = {
          id: `${source?.id ?? "src"}:obj-${n}`,
          revision: 1,
          kind: "activity",
          title: `Synthetic object ${n}`,
          summary: `Deterministic synthetic summary ${n}`,
          observed_at: new Date(Date.UTC(2024, 0, 1 + n)).toISOString(),
        };
        items.push(item);
        if (duplicateEvery && n % duplicateEvery === 0) items.push({ ...item });
      }
      const last = end >= totalItems;
      return {
        items,
        nextCursor: last ? null : `page-${index + 1}`,
        history:
          last && incompleteHistory
            ? { complete: false, reason: "synthetic history truncated" }
            : { complete: true },
      };
    },
  };
}
