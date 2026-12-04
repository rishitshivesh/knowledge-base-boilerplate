import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildChronology,
  buildCoverage,
  buildExport,
  buildGraph,
  buildSkills,
  buildTokenIndex,
  searchTokens,
} from "../lib/derived.js";

const id = (kind, n) =>
  `${kind}-${createHash("sha256").update(String(n)).digest("hex")}`;
const ev = id("evidence", "e1");
const act = id("activity", "a1");
const act2 = id("activity", "a2");
const skill = id("entity", "s1");
const orphanSkill = id("entity", "s2");
const priv = id("activity", "priv");
const unapproved = id("activity", "un");
const ghost = id("entity", "ghost");

const rec = (rid, kind, extra = {}) => ({
  id: rid,
  kind,
  title: `T ${rid.slice(0, 12)}`,
  summary: "s",
  classification: "public",
  publication: { approved: true },
  created_at: "2024-03-01T00:00:00Z",
  relations: [],
  ...extra,
});

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kb-der-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "data"));
  const all = [
    rec(ev, "evidence", {
      title: "Kubernetes talk slides",
      provenance: [
        {
          source_type: "git",
          source_id: "r",
          observed_at: "2024-01-05T00:00:00Z",
          basis: "observed",
        },
      ],
    }),
    rec(act, "activity", {
      title: "Shipped cluster migration",
      attributes: { occurred_at: "2024-02-01T00:00:00Z" },
      relations: [
        { type: "supported-by", target_id: ev },
        { type: "uses", target_id: skill },
        { type: "uses", target_id: ghost },
      ],
    }),
    rec(act2, "activity", {
      title: "Earlier work",
      attributes: { occurred_at: "2023-05-01T00:00:00Z" },
      relations: [{ type: "uses", target_id: skill }],
    }),
    rec(skill, "entity", {
      title: "Kubernetes",
      attributes: { entity_type: "skill" },
      relations: [{ type: "supported-by", target_id: ev }],
    }),
    rec(orphanSkill, "entity", {
      title: "Unproven",
      attributes: { entity_type: "skill" },
    }),
    rec(priv, "activity", {
      title: "Private thing",
      classification: "personal-private",
    }),
    rec(unapproved, "activity", {
      title: "Draft",
      publication: { approved: false },
    }),
  ];
  for (const r of all)
    fs.writeFileSync(
      path.join(root, "data", `${r.id}.json`),
      JSON.stringify(r),
    );
  return root;
}

test("graph skips dangling edges and unapproved records", (t) => {
  const g = buildGraph(workspace(t));
  assert.ok(g.nodes.every((n) => n.id !== unapproved && n.id !== ghost));
  assert.ok(g.edges.every((e) => e.to !== ghost));
  assert.ok(g.edges.some((e) => e.from === act && e.to === ev));
});

test("chronology sorted by event time", (t) => {
  const { events } = buildChronology(workspace(t));
  const dates = events.map((e) => e.date);
  assert.deepEqual(dates, [...dates].sort());
  assert.equal(events[0].id, act2);
});

test("skills are evidence-backed only", (t) => {
  const { skills } = buildSkills(workspace(t));
  assert.equal(skills.length, 1);
  assert.equal(skills[0].name, "Kubernetes");
  assert.ok(skills[0].evidence_ids.includes(ev));
  assert.equal(skills[0].count, 2);
  assert.equal(skills[0].first, "2023-05-01T00:00:00Z");
  assert.equal(skills[0].last, "2024-02-01T00:00:00Z");
});

test("coverage reports kinds, sources and gaps", (t) => {
  const c = buildCoverage(workspace(t));
  assert.equal(c.kinds.activity, 3);
  assert.deepEqual(c.sources, ["git:r"]);
  assert.ok(c.gaps.some((g) => g.id === orphanSkill));
});

test("export cites ids and omits restricted records", (t) => {
  const root = workspace(t);
  for (const format of ["resume", "portfolio", "interview"]) {
    const { markdown } = buildExport(root, format);
    assert.ok(markdown.includes(act));
    assert.ok(!markdown.includes(priv));
    assert.ok(!markdown.includes("Private thing"));
    for (const line of markdown.split("\n").filter((l) => l.startsWith("- ")))
      assert.match(line, /(evidence|activity|entity|insight)-[a-f0-9]{64}/);
  }
  assert.throws(() => buildExport(root, "bogus"), /format/);
});

test("token index finds records by token", () => {
  const idx = buildTokenIndex([
    { id: "a", title: "Kubernetes migration", summary: "" },
    { id: "b", title: "Other", summary: "kube" },
  ]);
  assert.deepEqual([...searchTokens(idx, "kubernetes")], ["a"]);
  assert.deepEqual([...searchTokens(idx, "kube")].sort(), ["a", "b"]);
  assert.equal(searchTokens(idx, "").size, 0);
});
