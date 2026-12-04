import fs from "node:fs";
import path from "node:path";
import { AdapterError, RETRYABLE } from "./adapters/contract.js";
import { runDir } from "./runs-store.js";
import { readJson } from "./workspace.js";

export const MAX_BACKOFF_MS = 30000;

export const defaultSleep = (ms, signal) =>
  new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });

export function normalizeError(error) {
  if (error instanceof AdapterError) return error;
  return new AdapterError("fatal", "Unexpected adapter failure");
}

export async function withRetry(
  call,
  { signal, maxRetries, baseMs, sleep, onRetry },
) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await call();
    } catch (raw) {
      if (signal?.aborted) throw raw;
      const error = normalizeError(raw);
      if (!RETRYABLE.has(error.code) || attempt >= maxRetries) throw error;
      const wait =
        error.code === "rate-limit" && error.retryAfterMs !== undefined
          ? error.retryAfterMs
          : baseMs * 2 ** attempt;
      const delay = Math.min(wait, MAX_BACKOFF_MS);
      onRetry?.({ attempt: attempt + 1, code: error.code, delay_ms: delay });
      await sleep(delay, signal);
      if (signal?.aborted) throw raw;
    }
  }
}

const isPageFile = (n) => n.startsWith("page-") && n.endsWith(".json");

export function stagingStats(dir) {
  const stats = { pages: 0, raw: 0, ids: new Set() };
  if (!fs.existsSync(dir)) return stats;
  for (const name of fs.readdirSync(dir)) {
    if (!isPageFile(name)) continue;
    const page = readJson(path.join(dir, name));
    stats.pages += 1;
    stats.raw += page.items.length;
    for (const item of page.items) stats.ids.add(item.id);
  }
  return stats;
}

/** Pure: newest revision wins per id; returns sorted items and the duplicate count. */
export function dedupePages(pages) {
  const ordered = [...pages].sort((a, b) =>
    a.fetched_at < b.fetched_at ? -1 : a.fetched_at > b.fetched_at ? 1 : 0,
  );
  const byId = new Map();
  let raw = 0;
  for (const page of ordered) {
    for (const item of page.items) {
      raw += 1;
      const prev = byId.get(item.id);
      if (!prev || Number(item.revision ?? 0) >= Number(prev.revision ?? 0))
        byId.set(item.id, item);
    }
  }
  const items = [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
  return { items, duplicates: raw - items.length };
}

export function mergeSource(root, runId, source, io) {
  const dir = path.join(runDir(root, runId), "staging", source.dir);
  const pages = fs
    .readdirSync(dir)
    .filter(isPageFile)
    .map((n) => readJson(path.join(dir, n)));
  const { items, duplicates } = dedupePages(pages);
  io.writeAtomic(
    path.join(runDir(root, runId), "merged", `${source.dir}.json`),
    `${JSON.stringify({ source_id: source.source_id, items }, null, 2)}\n`,
  );
  return { items: items.length, duplicates };
}

export async function pool(tasks, size) {
  const queue = [...tasks];
  const worker = async () => {
    while (queue.length) await queue.shift()();
  };
  await Promise.all(Array.from({ length: Math.max(1, size) }, worker));
}
