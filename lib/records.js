import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  ConfigError,
  jsonFiles,
  ROOT,
  config as readConfig,
  readJson,
  writeAtomic,
} from "./workspace.js";

export const KINDS = ["evidence", "activity", "entity", "insight"];
export const CLASSIFICATIONS = ["public", "personal-private"];
export const DECISIONS = ["approve", "reject", "revoke", "correct"];
export const DEFAULT_LIMIT = 25;
export const MAX_LIMIT = 100;
const MAX_RECORD_BYTES = 1024 * 1024;
const MAX_NOTE = 1000;
const ID = /^(evidence|activity|entity|insight)-[a-f0-9]{64}$/;
const CONFLICT_TYPES = new Set(["conflicts-with", "contradicts"]);
const REVIEWS_FILE = "local/reviews.json";

const digest = (record) =>
  createHash("sha256").update(JSON.stringify(record)).digest("hex");

/** Load approved, browsable records. Malformed or oversized files are skipped (the validator reports them). */
export function loadIndex(root = ROOT) {
  const index = new Map();
  for (const file of jsonFiles(path.join(root, "data"), root)) {
    try {
      if (fs.statSync(file).size > MAX_RECORD_BYTES) continue;
      const d = readJson(file);
      if (
        typeof d?.id === "string" &&
        ID.test(d.id) &&
        d.publication?.approved === true &&
        CLASSIFICATIONS.includes(d.classification) &&
        Array.isArray(d.relations ?? [])
      )
        index.set(d.id, { ...d, relations: d.relations ?? [] });
    } catch {
      // skipped
    }
  }
  return index;
}

const brief = (r) => ({
  id: r.id,
  kind: r.kind,
  title: r.title,
  classification: r.classification,
});
const summarize = (r) => ({
  ...brief(r),
  summary: r.summary,
  relations: r.relations,
});

function intParam(value, fallback, name) {
  if (value === undefined || value === null || value === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1)
    throw new ConfigError(`${name} must be a positive integer`, 400);
  return n;
}

export function searchRecords(
  root = ROOT,
  { q, kind, classification, page, limit } = {},
) {
  if (kind && !KINDS.includes(kind)) throw new ConfigError("Unknown kind", 400);
  if (classification && !CLASSIFICATIONS.includes(classification))
    throw new ConfigError("Unknown classification", 400);
  if (q !== undefined && (typeof q !== "string" || q.length > 200))
    throw new ConfigError("Invalid query", 400);
  const pageNo = intParam(page, 1, "page");
  const size = Math.min(intParam(limit, DEFAULT_LIMIT, "limit"), MAX_LIMIT);
  const needle = (q ?? "").trim().toLowerCase();
  const matches = [...loadIndex(root).values()]
    .filter((r) => !kind || r.kind === kind)
    .filter((r) => !classification || r.classification === classification)
    .filter(
      (r) =>
        !needle ||
        [r.id, r.title, r.summary].some((v) =>
          String(v ?? "")
            .toLowerCase()
            .includes(needle),
        ),
    )
    .sort(
      (a, b) =>
        (a.title ?? "").localeCompare(b.title ?? "") || (a.id < b.id ? -1 : 1),
    );
  const start = (pageNo - 1) * size;
  return {
    items: matches.slice(start, start + size).map(summarize),
    total: matches.length,
    page: pageNo,
    limit: size,
    pages: Math.max(1, Math.ceil(matches.length / size)),
  };
}

// ---- reviews (stored outside records, append-only history) ----

function readReviews(root) {
  const data = readJson(path.join(root, REVIEWS_FILE), {
    schema_version: 1,
    reviews: {},
  });
  if (!data || typeof data.reviews !== "object" || data.reviews === null)
    throw new ConfigError("local/reviews.json is malformed", 422);
  return data;
}

/** Effective per-destination state from an append-only history. */
export function effectiveReviews(history = [], record) {
  const byDestination = {};
  for (const entry of history) {
    const status = {
      approve: "approved",
      reject: "rejected",
      revoke: "revoked",
      correct: "needs-review",
    }[entry.decision];
    byDestination[entry.destination] = {
      status,
      at: entry.at,
      seq: entry.seq,
      note: entry.note ?? null,
      stale:
        status === "approved" &&
        record !== undefined &&
        entry.record_digest !== digest(record),
    };
    if (byDestination[entry.destination].stale)
      byDestination[entry.destination].status = "stale";
  }
  return byDestination;
}

export function reviewRecord(
  root = ROOT,
  id,
  { decision, destination, note } = {},
  clock = () => new Date(),
) {
  const record = loadIndex(root).get(id);
  if (!record) throw new ConfigError("Record not found", 404);
  if (!DECISIONS.includes(decision))
    throw new ConfigError("Unknown decision", 400);
  if (
    typeof destination !== "string" ||
    !destination.trim() ||
    destination.length > 200
  )
    throw new ConfigError("destination is required", 400);
  if (
    note !== undefined &&
    (typeof note !== "string" || note.length > MAX_NOTE)
  )
    throw new ConfigError("note must be a string up to 1000 characters", 400);
  if (decision === "correct" && !note?.trim())
    throw new ConfigError("A correction requires a note", 400);
  const cfg = readConfig(root);
  if (decision === "approve") {
    if (cfg.destination_approved !== true || destination !== cfg.destination)
      throw new ConfigError(
        "Approvals must target the approved storage destination",
        409,
      );
    if (record.publication?.destination !== destination)
      throw new ConfigError("Record is not bound to this destination", 409);
  }
  const data = readReviews(root);
  const history = data.reviews[id] ?? [];
  const current = effectiveReviews(history, record)[destination]?.status;
  if (decision === "revoke" && current !== "approved" && current !== "stale")
    throw new ConfigError("Nothing to revoke for this destination", 409);
  const entry = {
    seq: history.length + 1,
    decision,
    destination,
    at: clock().toISOString(),
    record_digest: digest(record),
    ...(note?.trim() ? { note: note.trim() } : {}),
  };
  data.reviews[id] = [...history, entry];
  writeAtomic(
    path.join(root, REVIEWS_FILE),
    `${JSON.stringify(data, null, 2)}\n`,
  );
  return { entry, reviews: effectiveReviews(data.reviews[id], record) };
}

// ---- detail ----

function backrefs(index, id) {
  const out = [];
  for (const r of index.values())
    for (const rel of r.relations)
      if (rel.target_id === id)
        out.push({ type: rel.type, source_id: r.id, source: brief(r) });
  return out;
}

function missingEvidence(record, outgoing, incoming) {
  const reasons = [];
  if (record.kind !== "evidence") {
    const linked =
      outgoing.some((r) => r.target?.kind === "evidence") ||
      incoming.some((r) => r.source.kind === "evidence");
    if (!linked) reasons.push("No linked evidence record");
  }
  if (
    record.provenance?.length &&
    record.provenance.every((p) => p.basis === "inferred")
  )
    reasons.push(
      "All provenance is inferred; no observed or self-reported basis",
    );
  return { missing: reasons.length > 0, reasons };
}

function conflicts(index, record, outgoing, incoming) {
  const declared = [
    ...outgoing
      .filter((r) => CONFLICT_TYPES.has(r.type) && r.target)
      .map((r) => ({ kind: "declared", ...r.target })),
    ...incoming
      .filter((r) => CONFLICT_TYPES.has(r.type))
      .map((r) => ({ kind: "declared", ...r.source })),
  ];
  const title = String(record.title ?? "")
    .trim()
    .toLowerCase();
  const sameTitle = [...index.values()]
    .filter(
      (r) =>
        r.id !== record.id &&
        r.kind === record.kind &&
        String(r.title ?? "")
          .trim()
          .toLowerCase() === title &&
        r.summary !== record.summary,
    )
    .map((r) => ({ kind: "same-title-different-summary", ...brief(r) }));
  return [...declared, ...sameTitle];
}

function revisions(record, history) {
  const events = [
    { at: record.created_at, event: "created" },
    ...(record.updated_at && record.updated_at !== record.created_at
      ? [{ at: record.updated_at, event: "updated" }]
      : []),
    ...(Array.isArray(record.attributes?.revisions)
      ? record.attributes.revisions
          .filter((r) => r && typeof r.at === "string")
          .map((r) => ({
            at: r.at,
            event: "revision",
            revision: r.revision ?? null,
            note: r.note ?? null,
          }))
      : []),
    ...(record.provenance ?? []).map((p) => ({
      at: p.observed_at,
      event: "observed",
      source_type: p.source_type,
      source_id: p.source_id,
      basis: p.basis,
    })),
    ...history.map((h) => ({
      at: h.at,
      event: `review-${h.decision}`,
      destination: h.destination,
      note: h.note ?? null,
    })),
  ];
  return events
    .filter((e) => e.at)
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

export function recordDetail(root = ROOT, id) {
  if (typeof id !== "string" || !ID.test(id))
    throw new ConfigError("Invalid record ID", 400);
  const index = loadIndex(root);
  const record = index.get(id);
  if (!record) throw new ConfigError("Record not found", 404);
  const outgoing = record.relations.map((rel) => {
    const target = index.get(rel.target_id);
    return {
      type: rel.type,
      target_id: rel.target_id,
      target: target ? brief(target) : null,
      dangling: !target,
    };
  });
  const incoming = backrefs(index, id);
  const history = readReviews(root).reviews[id] ?? [];
  const provenance = record.provenance ?? [];
  return {
    record,
    relations: outgoing,
    backrefs: incoming,
    dangling: outgoing.filter((r) => r.dangling).map((r) => r.target_id),
    conflicts: conflicts(index, record, outgoing, incoming),
    missing_evidence: missingEvidence(record, outgoing, incoming),
    revisions: revisions(record, history),
    coverage: {
      sources: [
        ...new Set(provenance.map((p) => `${p.source_type}:${p.source_id}`)),
      ].sort(),
      bases: [...new Set(provenance.map((p) => p.basis))].sort(),
      first_observed: provenance.map((p) => p.observed_at).sort()[0] ?? null,
      last_observed:
        provenance
          .map((p) => p.observed_at)
          .sort()
          .at(-1) ?? null,
    },
    reviews: effectiveReviews(history, record),
    review_history: history,
  };
}

/** Workspace-wide coverage summary. */
export function coverage(root = ROOT) {
  const index = loadIndex(root);
  const count = (keyOf) => {
    const out = {};
    for (const r of index.values()) {
      for (const key of keyOf(r)) out[key] = (out[key] ?? 0) + 1;
    }
    return out;
  };
  const observed = [...index.values()]
    .flatMap((r) => (r.provenance ?? []).map((p) => p.observed_at))
    .sort();
  let dangling = 0;
  let noEvidence = 0;
  for (const r of index.values()) {
    dangling += r.relations.filter((rel) => !index.has(rel.target_id)).length;
    const out = r.relations.map((rel) => ({
      target: index.get(rel.target_id),
    }));
    const inc = [...index.values()].some(
      (o) =>
        o.kind === "evidence" && o.relations.some((x) => x.target_id === r.id),
    );
    if (
      r.kind !== "evidence" &&
      !out.some((x) => x.target?.kind === "evidence") &&
      !inc
    )
      noEvidence += 1;
  }
  return {
    total: index.size,
    by_kind: count((r) => [r.kind]),
    by_classification: count((r) => [r.classification]),
    by_source_type: count((r) => [
      ...new Set((r.provenance ?? []).map((p) => p.source_type)),
    ]),
    first_observed: observed[0] ?? null,
    last_observed: observed.at(-1) ?? null,
    dangling_relations: dangling,
    missing_evidence: noEvidence,
  };
}
