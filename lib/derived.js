import { loadIndex } from "./records.js";
import { ConfigError, ROOT } from "./workspace.js";

export const EXPORT_FORMATS = ["resume", "portfolio", "interview"];
const EVENT_KINDS = new Set(["activity", "insight"]);

const approved = (root) => loadIndex(root);
const publicOnly = (index) =>
  [...index.values()].filter((r) => r.classification === "public");
const eventTime = (r) => r.attributes?.occurred_at ?? r.created_at ?? null;
const isSkill = (r) =>
  r.kind === "entity" && r.attributes?.entity_type === "skill";

export function buildGraph(root = ROOT) {
  const index = approved(root);
  const nodes = [...index.values()].map((r) => ({
    id: r.id,
    kind: r.kind,
    title: r.title,
  }));
  const edges = [];
  for (const r of index.values())
    for (const rel of r.relations)
      if (index.has(rel.target_id))
        edges.push({ from: r.id, to: rel.target_id, type: rel.type });
  return { nodes, edges };
}

export function buildChronology(root = ROOT) {
  const events = [...approved(root).values()]
    .filter((r) => EVENT_KINDS.has(r.kind) && eventTime(r))
    .map((r) => ({
      date: eventTime(r),
      id: r.id,
      title: r.title,
      kind: r.kind,
    }))
    .sort((a, b) =>
      a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : 1,
    );
  return { events };
}

function evidenceFor(index, r) {
  const ids = new Set();
  for (const rel of r.relations)
    if (index.get(rel.target_id)?.kind === "evidence") ids.add(rel.target_id);
  return ids;
}

export function buildSkills(root = ROOT) {
  const index = approved(root);
  const skills = [];
  for (const s of index.values()) {
    if (!isSkill(s)) continue;
    const linked = [...index.values()].filter(
      (r) => r.id !== s.id && r.relations.some((x) => x.target_id === s.id),
    );
    const evidence = new Set(evidenceFor(index, s));
    for (const r of linked) {
      if (r.kind === "evidence") evidence.add(r.id);
      for (const e of evidenceFor(index, r)) evidence.add(e);
    }
    if (!evidence.size) continue;
    const dates = linked.map(eventTime).filter(Boolean).sort();
    skills.push({
      name: s.title,
      count: linked.length,
      evidence_ids: [...evidence].sort(),
      first: dates[0] ?? null,
      last: dates.at(-1) ?? null,
    });
  }
  return { skills: skills.sort((a, b) => a.name.localeCompare(b.name)) };
}

export function buildCoverage(root = ROOT) {
  const index = approved(root);
  const kinds = {};
  const sources = new Set();
  const gaps = [];
  for (const r of index.values()) {
    kinds[r.kind] = (kinds[r.kind] ?? 0) + 1;
    for (const p of r.provenance ?? [])
      sources.add(`${p.source_type}:${p.source_id}`);
    if (r.kind === "evidence") continue;
    const incoming = [...index.values()].some(
      (o) =>
        o.kind === "evidence" && o.relations.some((x) => x.target_id === r.id),
    );
    if (!evidenceFor(index, r).size && !incoming)
      gaps.push({
        id: r.id,
        title: r.title,
        reason: "No linked evidence record",
      });
  }
  return { kinds, sources: [...sources].sort(), gaps };
}

const cite = (r) => `- ${r.title} (${r.id})`;

export function buildExport(root = ROOT, format) {
  if (!EXPORT_FORMATS.includes(format))
    throw new ConfigError("Unknown format", 400);
  const recs = publicOnly(approved(root));
  const by = (kind) =>
    recs
      .filter((r) => r.kind === kind)
      .sort((a, b) => ((eventTime(a) ?? "") < (eventTime(b) ?? "") ? -1 : 1));
  const section = (title, items) =>
    items.length ? [`## ${title}`, ...items.map(cite), ""] : [];
  const lines = [
    `# ${format[0].toUpperCase()}${format.slice(1)} (derived, approved public records only)`,
    "",
  ];
  if (format === "resume") {
    lines.push(
      ...section("Experience", by("activity")),
      ...section("Skills", by("entity").filter(isSkill)),
    );
  } else if (format === "portfolio") {
    lines.push(
      ...section("Work", by("activity")),
      ...section("Entities", by("entity")),
      ...section("Evidence", by("evidence")),
    );
  } else {
    lines.push(
      ...section("Story candidates", by("activity")),
      ...section("Supporting evidence", by("evidence")),
    );
  }
  return { format, markdown: lines.join("\n") };
}

// ---- offline token index ----
const tokenize = (text) =>
  String(text ?? "")
    .toLowerCase()
    .match(/[a-z0-9]+/g) ?? [];

export function buildTokenIndex(records) {
  const index = new Map();
  for (const r of records)
    for (const tok of new Set([...tokenize(r.title), ...tokenize(r.summary)])) {
      if (!index.has(tok)) index.set(tok, new Set());
      index.get(tok).add(r.id);
    }
  return index;
}

/** Prefix match on every query token (AND). */
export function searchTokens(index, q) {
  const toks = tokenize(q);
  if (!toks.length) return new Set();
  let result = null;
  for (const tok of toks) {
    const hit = new Set();
    for (const [key, ids] of index)
      if (key.startsWith(tok)) for (const i of ids) hit.add(i);
    result = result ? new Set([...result].filter((i) => hit.has(i))) : hit;
  }
  return result;
}
