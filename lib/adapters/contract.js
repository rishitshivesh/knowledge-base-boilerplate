/**
 * Adapter capability contract.
 *
 * An adapter is a plain object:
 *   id            string
 *   types         string[]    source types it can collect
 *   capabilities() -> { pagination, incremental, cancellation, rateLimit:{minIntervalMs}|null,
 *                       maxRetries, backoffBaseMs }
 *   collect({ source, since, cursor, signal }) -> Promise<Page>
 *
 * Page: { items: Item[], nextCursor: string|null, history?: { complete: boolean, reason?: string } }
 * Item: { id, revision, kind, title, summary, observed_at, deleted? }
 *
 * Adapters must be read-only, never spawn shells, and must throw AdapterError
 * with a code: "auth" (not retryable), "transient" (retryable), "rate-limit"
 * (retryable after retryAfterMs) or "fatal" (not retryable).
 */
export const ERROR_CODES = new Set([
  "auth",
  "transient",
  "rate-limit",
  "fatal",
]);
export const RETRYABLE = new Set(["transient", "rate-limit"]);

export class AdapterError extends Error {
  constructor(code, message, { retryAfterMs } = {}) {
    super(message);
    this.name = "AdapterError";
    this.code = ERROR_CODES.has(code) ? code : "fatal";
    this.retryAfterMs = retryAfterMs;
  }
}

export const DEFAULT_CAPABILITIES = Object.freeze({
  pagination: true,
  incremental: true,
  cancellation: true,
  rateLimit: null,
  maxRetries: 3,
  backoffBaseMs: 200,
});

export function describeCapabilities(adapter) {
  return { ...DEFAULT_CAPABILITIES, ...adapter.capabilities() };
}

export function assertAdapter(adapter) {
  const ok =
    adapter &&
    typeof adapter.id === "string" &&
    adapter.id &&
    Array.isArray(adapter.types) &&
    adapter.types.length > 0 &&
    typeof adapter.capabilities === "function" &&
    typeof adapter.collect === "function";
  if (!ok)
    throw new TypeError(
      "Invalid adapter: id, types, capabilities() and collect() are required",
    );
  return adapter;
}

/** Registry of executable adapters by source type. Empty by default: no real adapters ship yet. */
export function createRegistry(adapters = []) {
  const byType = new Map();
  for (const adapter of adapters) {
    assertAdapter(adapter);
    for (const type of adapter.types) byType.set(type, adapter);
  }
  return {
    for: (type) => byType.get(type) ?? null,
    list: () => [...new Set(byType.values())],
  };
}

export function validatePage(page) {
  if (!page || typeof page !== "object" || !Array.isArray(page.items))
    throw new AdapterError("fatal", "Adapter returned a malformed page");
  for (const item of page.items) {
    if (!item || typeof item.id !== "string" || !item.id)
      throw new AdapterError(
        "fatal",
        "Adapter returned an item without a stable id",
      );
  }
  if (
    page.nextCursor !== null &&
    page.nextCursor !== undefined &&
    typeof page.nextCursor !== "string"
  )
    throw new AdapterError("fatal", "Adapter returned an invalid cursor");
  return page;
}
