import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  coverage,
  recordDetail,
  reviewRecord,
  searchRecords,
} from "../lib/records.js";
import { setConfig } from "../lib/workspace.js";

const hid = (kind, n) =>
  `${kind}-${createHash("sha256").update(`${kind}${n}`).digest("hex")}`;
const FOLDER = {
  evidence: "evidence",
  activity: "activity",
  entity: "entities",
  insight: "insights",
};

function rec(kind, n, extra = {}) {
  const id = hid(kind, n);
  return {
    id,
    kind,
    title: `Synthetic ${kind} ${n}`,
    summary: `summary ${n}`,
    classification: "personal-private",
    publication: {
      approved: true,
      destination: "synthetic-private",
      approval_reference: "ref",
    },
    provenance: [
      {
        source_type: "git",
        source_id: "s1",
        observed_at: "2024-01-02T00:00:00Z",
        basis: "observed",
      },
    ],
    created_at: "2024-01-01T00:00:00Z",
    updated_at: "2024-01-01T00:00:00Z",
    relations: [],
    attributes: {},
    ...extra,
  };
}

function workspace(t, records) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kb-rec-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const r of records) {
    const dir = path.join(root, "data", FOLDER[r.kind]);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${r.id}.json`), JSON.stringify(r));
  }
  setConfig(
    {
      profile: { subject_id: "s", display_name: "S", consent_confirmed: true },
      config: {
        device_alias: "t",
        boundary: "personal",
        destination: "synthetic-private",
        destination_approved: true,
        sources: [
          {
            id: "a",
            type: "other",
            scope: "x",
            enabled: true,
            authorized: true,
          },
        ],
      },
    },
    root,
  );
  return root;
}

test("search paginates, filters and caps limit", (t) => {
  const records = Array.from({ length: 30 }, (_, i) =>
    rec(i % 2 ? "activity" : "evidence", i),
  );
  const root = workspace(t, records);
  const first = searchRecords(root, { limit: "10" });
  assert.equal(first.items.length, 10);
  assert.equal(first.total, 30);
  assert.equal(first.pages, 3);
  assert.equal(searchRecords(root, { page: 3, limit: 10 }).items.length, 10);
  assert.equal(searchRecords(root, { kind: "activity" }).total, 15);
  assert.equal(searchRecords(root, { q: "ACTIVITY 3" }).total, 1);
  assert.equal(searchRecords(root, { limit: 100000 }).limit, 100);
  for (const bad of [
    { kind: "x" },
    { classification: "secret" },
    { page: 0 },
    { limit: "abc" },
    { page: 1.5 },
  ])
    assert.throws(
      () => searchRecords(root, bad),
      (e) => e.status === 400,
    );
});

test("unapproved, restricted and malformed records are not browsable", (t) => {
  const bad = rec("entity", 1, { classification: "restricted" });
  const unapproved = rec("entity", 2, { publication: { approved: false } });
  const root = workspace(t, [rec("entity", 3), bad, unapproved]);
  fs.writeFileSync(path.join(root, "data/entities/junk.json"), "{nope");
  assert.equal(searchRecords(root).total, 1);
});

test("detail resolves relations, backrefs, dangling refs, conflicts and missing evidence", (t) => {
  const ev = rec("evidence", 1);
  const insight = rec("insight", 1, {
    relations: [
      { type: "supported-by", target_id: ev.id },
      { type: "derived-from", target_id: hid("activity", 99) },
    ],
  });
  const lonely = rec("entity", 1, {
    title: "Same",
    summary: "one",
    provenance: [
      {
        source_type: "git",
        source_id: "s",
        observed_at: "2024-02-01T00:00:00Z",
        basis: "inferred",
      },
    ],
    attributes: {
      revisions: [{ at: "2024-03-01T00:00:00Z", revision: 2, note: "edit" }],
    },
  });
  const twin = rec("entity", 2, { title: "Same", summary: "two" });
  const root = workspace(t, [ev, insight, lonely, twin]);
  const d = recordDetail(root, insight.id);
  assert.equal(d.relations[0].target.id, ev.id);
  assert.deepEqual(d.dangling, [hid("activity", 99)]);
  assert.equal(d.relations[1].dangling, true);
  assert.equal(d.missing_evidence.missing, false);
  const back = recordDetail(root, ev.id);
  assert.equal(back.backrefs[0].source_id, insight.id);
  const l = recordDetail(root, lonely.id);
  assert.equal(l.missing_evidence.missing, true);
  assert.equal(l.missing_evidence.reasons.length, 2);
  assert.equal(l.conflicts[0].id, twin.id);
  assert.deepEqual(
    l.revisions.map((r) => r.event),
    ["created", "observed", "revision"],
  );
  assert.deepEqual(l.coverage.sources, ["git:s"]);
  assert.throws(
    () => recordDetail(root, "../x"),
    (e) => e.status === 400,
  );
  assert.throws(
    () => recordDetail(root, hid("entity", 404)),
    (e) => e.status === 404,
  );
});

test("review is bound to destination, stored outside records, and revocation keeps history", (t) => {
  const r = rec("entity", 1);
  const root = workspace(t, [r]);
  const before = fs.readFileSync(
    path.join(root, "data/entities", `${r.id}.json`),
    "utf8",
  );
  assert.throws(
    () =>
      reviewRecord(root, r.id, {
        decision: "approve",
        destination: "elsewhere",
      }),
    (e) => e.status === 409,
  );
  assert.throws(
    () => reviewRecord(root, r.id, { decision: "approve" }),
    (e) => e.status === 400,
  );
  assert.throws(
    () =>
      reviewRecord(root, r.id, {
        decision: "revoke",
        destination: "synthetic-private",
      }),
    (e) => e.status === 409,
  );
  const ok = reviewRecord(root, r.id, {
    decision: "approve",
    destination: "synthetic-private",
  });
  assert.equal(ok.reviews["synthetic-private"].status, "approved");
  assert.throws(
    () =>
      reviewRecord(root, r.id, {
        decision: "correct",
        destination: "synthetic-private",
      }),
    (e) => e.status === 400,
  );
  const fixed = reviewRecord(root, r.id, {
    decision: "correct",
    destination: "synthetic-private",
    note: "wrong date",
  });
  assert.equal(fixed.reviews["synthetic-private"].status, "needs-review");
  reviewRecord(root, r.id, {
    decision: "approve",
    destination: "synthetic-private",
  });
  const revoked = reviewRecord(root, r.id, {
    decision: "revoke",
    destination: "synthetic-private",
  });
  assert.equal(revoked.reviews["synthetic-private"].status, "revoked");
  const d = recordDetail(root, r.id);
  assert.equal(d.review_history.length, 4);
  assert.ok(d.revisions.some((e) => e.event === "review-revoke"));
  assert.equal(
    fs.readFileSync(path.join(root, "data/entities", `${r.id}.json`), "utf8"),
    before,
  );
  assert.ok(fs.existsSync(path.join(root, "local/reviews.json")));
});

test("approval becomes stale when the record changes afterwards", (t) => {
  const r = rec("entity", 1);
  const root = workspace(t, [r]);
  reviewRecord(root, r.id, {
    decision: "approve",
    destination: "synthetic-private",
  });
  fs.writeFileSync(
    path.join(root, "data/entities", `${r.id}.json`),
    JSON.stringify({ ...r, summary: "changed" }),
  );
  assert.equal(
    recordDetail(root, r.id).reviews["synthetic-private"].status,
    "stale",
  );
});

test("coverage summarises kinds, sources and gaps", (t) => {
  const ev = rec("evidence", 1);
  const ins = rec("insight", 1, {
    relations: [{ type: "x", target_id: hid("entity", 9) }],
  });
  const root = workspace(t, [ev, ins]);
  const c = coverage(root);
  assert.equal(c.total, 2);
  assert.equal(c.by_kind.insight, 1);
  assert.equal(c.by_source_type.git, 2);
  assert.equal(c.dangling_relations, 1);
  assert.equal(c.missing_evidence, 1);
});
