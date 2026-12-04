/* Knowledge explorer: search, pagination, record drawer, review and git plan. */

import {
  $,
  api,
  ctx,
  errorBlock,
  esc,
  field,
  formatTime,
  heading,
  loadingBlock,
  message,
  pill,
  reportError,
  select,
} from "./util.js";

const PAGE_SIZE = 25;
const SEARCH_DELAY_MS = 250;
const KINDS = {
  "": "All types",
  evidence: "Evidence",
  activity: "Activity",
  entity: "Entity",
  insight: "Insight",
};
const CLASSES = {
  "": "All classifications",
  public: "Public",
  "personal-private": "Personal (private)",
};
const REVIEW_TONES = {
  approved: "ok",
  stale: "warn",
  "needs-review": "warn",
  rejected: "bad",
  revoked: "",
};

const query = { q: "", kind: "", classification: "", page: 1 };
let requestSeq = 0;
let searchTimer = null;

export function stopKnowledge() {
  clearTimeout(searchTimer);
  requestSeq += 1;
}

function params() {
  const p = new URLSearchParams({
    page: String(query.page),
    limit: String(PAGE_SIZE),
  });
  for (const key of ["q", "kind", "classification"]) {
    if (query[key]) p.set(key, query[key]);
  }
  return p.toString();
}

function recordRow(r) {
  return `<li class="record"><button type="button" class="record-btn" data-open="${esc(r.id)}"><span class="row-tight">${pill(r.kind)}${pill(r.classification)}</span><span class="record-title">${esc(r.title)}</span><span class="muted">${esc(r.summary)}</span><small>${esc((r.relations ?? []).length)} relationships</small></button></li>`;
}

function coverageCard(c) {
  if (!c) return "";
  const counts = (obj) =>
    Object.entries(obj ?? {})
      .map(([k, v]) => `${esc(k)} ${esc(v)}`)
      .join(", ") || "none";
  return `<dl class="kv"><dt>Approved records</dt><dd>${esc(c.total)}</dd><dt>By type</dt><dd>${counts(c.by_kind)}</dd><dt>By classification</dt><dd>${counts(c.by_classification)}</dd><dt>By source type</dt><dd>${counts(c.by_source_type)}</dd><dt>Observed</dt><dd>${c.first_observed ? `${esc(formatTime(c.first_observed))} to ${esc(formatTime(c.last_observed))}` : "no provenance dates"}</dd><dt>Dangling relations</dt><dd>${esc(c.dangling_relations)}</dd><dt>Without linked evidence</dt><dd>${esc(c.missing_evidence)}</dd></dl>`;
}

function pager(data) {
  if (data.pages <= 1) return "";
  return `<nav class="pager" aria-label="Record pages"><button type="button" class="btn btn-secondary" data-page="${data.page - 1}" ${data.page <= 1 ? "disabled" : ""}>Previous</button><span aria-current="page">Page ${esc(data.page)} of ${esc(data.pages)}</span><button type="button" class="btn btn-secondary" data-page="${data.page + 1}" ${data.page >= data.pages ? "disabled" : ""}>Next</button></nav>`;
}

async function loadRecords() {
  const seq = ++requestSeq;
  const box = $("#records");
  const count = $("#count");
  box.setAttribute("aria-busy", "true");
  try {
    const data = await api(`/api/records?${params()}`);
    if (seq !== requestSeq) return;
    if (data.page > data.pages) {
      query.page = data.pages;
      return loadRecords();
    }
    const filtered = query.q || query.kind || query.classification;
    count.textContent = `${data.total} ${data.total === 1 ? "record" : "records"}${filtered ? " match" : ""}`;
    $("#coverage").innerHTML = coverageCard(data.coverage);
    box.innerHTML = data.items.length
      ? `<ul class="plain-list">${data.items.map(recordRow).join("")}</ul>${pager(data)}`
      : `<div class="empty"><h2>No matching approved records</h2><p>${filtered ? "Try a different search or filter." : "Approved records appear here after an agent run writes them to data/."}</p></div>`;
  } catch (error) {
    if (seq !== requestSeq) return;
    count.textContent = "";
    box.innerHTML = errorBlock(error.message, "retry-records");
    $("#retry-records")?.addEventListener("click", loadRecords);
  } finally {
    if (seq === requestSeq) box.setAttribute("aria-busy", "false");
  }
}

/* Drawer */

const list = (items, render, empty) =>
  items.length
    ? `<ul class="plain-list">${items.map(render).join("")}</ul>`
    : `<p class="muted">${esc(empty)}</p>`;
const openBtn = (id, label) =>
  `<button type="button" class="link-btn" data-open="${esc(id)}">${esc(label)}</button>`;

function reviewSection(d) {
  const { record, reviews } = d;
  const cfg = ctx.state.config;
  const dest = cfg.destination ?? "";
  const rows = Object.entries(reviews)
    .map(
      ([where, r]) =>
        `<li class="row"><span>${esc(where)}${r.note ? `<br><small>${esc(r.note)}</small>` : ""}</span>${pill(r.status, REVIEW_TONES[r.status] ?? "")}</li>`,
    )
    .join("");
  return `<section aria-labelledby="rv-title"><h3 id="rv-title">Review</h3><p class="muted">Record is bound to destination <strong>${esc(record.publication?.destination ?? "none")}</strong>. Approval applies only to a destination and only to the exact record content reviewed; later edits make it stale.</p>${rows ? `<ul class="plain-list">${rows}</ul>` : '<p class="muted">No review decisions yet.</p>'}<form id="review-form" class="stack" novalidate>${field("destination", "Destination", dest, { id: "rv-dest" })}<label class="field">Note (required for a correction)<textarea name="note" id="rv-note" aria-describedby="rv-note-err"></textarea><span class="field-error" id="rv-note-err" role="alert"></span></label><div class="actions actions-start"><button type="button" class="btn btn-primary" data-decision="approve">Approve for destination</button><button type="button" class="btn btn-secondary" data-decision="reject">Reject</button><button type="button" class="btn btn-secondary" data-decision="revoke">Revoke approval</button><button type="button" class="btn btn-secondary" data-decision="correct">Request correction</button></div><p class="hint" id="rv-hint"></p></form></section>`;
}

function detailHtml(d) {
  const { record } = d;
  const rel = list(
    d.relations,
    (r) =>
      r.dangling
        ? `<li>${esc(r.type)} &rarr; <code>${esc(r.target_id)}</code> ${pill("dangling", "warn")}</li>`
        : `<li>${esc(r.type)} &rarr; ${openBtn(r.target_id, r.target?.title ?? r.target_id)} ${pill(r.target?.kind ?? "")}</li>`,
    "No outgoing relationships.",
  );
  const back = list(
    d.backrefs,
    (r) =>
      `<li>${openBtn(r.source_id, r.source?.title ?? r.source_id)} ${esc(r.type)} this record</li>`,
    "Nothing links here.",
  );
  const conflicts = list(
    d.conflicts,
    (c) =>
      `<li>${openBtn(c.id, c.title ?? c.id)} ${pill(c.kind === "declared" ? "declared conflict" : "same title, different summary", "warn")}</li>`,
    "No conflicts found.",
  );
  const missing = d.missing_evidence.missing
    ? `<div class="callout"><ul>${d.missing_evidence.reasons.map((r) => `<li>${esc(r)}</li>`).join("")}</ul></div>`
    : '<p class="muted">Linked evidence found.</p>';
  const revisions = list(
    d.revisions,
    (r) =>
      `<li><span class="muted">${esc(formatTime(r.at))}</span> ${esc(r.event)}${r.destination ? ` (${esc(r.destination)})` : ""}${r.source_type ? ` ${esc(r.source_type)}:${esc(r.source_id)} ${esc(r.basis)}` : ""}${r.note ? ` &middot; ${esc(r.note)}` : ""}</li>`,
    "No revision history.",
  );
  const cov = d.coverage;
  const coverage = `<dl class="kv"><dt>Sources</dt><dd>${cov.sources.length ? esc(cov.sources.join(", ")) : "none"}</dd><dt>Basis</dt><dd>${cov.bases.length ? esc(cov.bases.join(", ")) : "none"}</dd><dt>Observed</dt><dd>${cov.first_observed ? `${esc(formatTime(cov.first_observed))} to ${esc(formatTime(cov.last_observed))}` : "unknown"}</dd></dl>`;
  return `<div class="stack"><div class="row-tight">${pill(record.kind)}${pill(record.classification)}</div><p>${esc(record.summary)}</p><p class="muted"><code>${esc(record.id)}</code></p>${reviewSection(d)}<section><h3>Relationships</h3>${rel}</section><section><h3>Referenced by</h3>${back}</section><section><h3>Dangling references</h3>${d.dangling.length ? `<ul class="plain-list">${d.dangling.map((id) => `<li><code>${esc(id)}</code></li>`).join("")}</ul>` : '<p class="muted">None.</p>'}</section><section><h3>Conflicts</h3>${conflicts}</section><section><h3>Evidence</h3>${missing}</section><section><h3>Coverage</h3>${coverage}</section><section><h3>Revisions</h3>${revisions}</section></div>`;
}

function updateReviewState(d) {
  const form = $("#review-form");
  if (!form) return;
  const cfg = ctx.state.config;
  const dest = form.elements.destination.value.trim();
  const status = d.reviews[dest]?.status;
  const approvable =
    cfg.destination_approved === true &&
    dest === cfg.destination &&
    d.record.publication?.destination === dest;
  $('[data-decision="approve"]').disabled = !approvable;
  $('[data-decision="revoke"]').disabled = !(
    status === "approved" || status === "stale"
  );
  $("#rv-hint").textContent = approvable
    ? ""
    : "Approval needs the approved storage destination, and the record must be bound to the same destination.";
}

async function decide(id, d, decision) {
  const form = $("#review-form");
  const destination = form.elements.destination.value.trim();
  const note = form.elements.note.value.trim();
  const err = $("#rv-note-err");
  err.textContent = "";
  form.elements.note.removeAttribute("aria-invalid");
  if (decision === "correct" && !note) {
    err.textContent = "Describe the correction needed.";
    form.elements.note.setAttribute("aria-invalid", "true");
    form.elements.note.focus();
    return;
  }
  try {
    await api(`/api/records/${encodeURIComponent(id)}/review`, {
      decision,
      destination,
      note,
    });
    message(`Recorded: ${decision} for ${destination}. Nothing was pushed.`);
    await openRecord(id, { keepFocus: true });
  } catch (error) {
    err.textContent = error.message;
    reportError(error);
  }
}

export async function openRecord(id, { keepFocus = false } = {}) {
  const dialog = $("#drawer");
  const body = $("#drawer-body");
  $("#drawer-title").textContent = "Loading record";
  body.innerHTML = loadingBlock("Loading record");
  if (!dialog.open) dialog.showModal();
  try {
    const d = await api(`/api/records/${encodeURIComponent(id)}`);
    $("#drawer-title").textContent = d.record.title;
    body.innerHTML = detailHtml(d);
    updateReviewState(d);
    $("#review-form").elements.destination.addEventListener("input", () =>
      updateReviewState(d),
    );
    body.querySelectorAll("[data-decision]").forEach((b) => {
      b.addEventListener("click", () => decide(id, d, b.dataset.decision));
    });
    if (!keepFocus) $("#drawer-close").focus();
  } catch (error) {
    $("#drawer-title").textContent = "Record unavailable";
    body.innerHTML = errorBlock(error.message, "retry-record");
    $("#retry-record")?.addEventListener("click", () => openRecord(id));
  }
}

/* Git plan */

function planRows(label, rows) {
  if (!rows.length) return "";
  return `<h4>${esc(label)} (${rows.length})</h4><ul class="plain-list">${rows
    .map(
      (r) =>
        `<li class="row"><code>${esc(r.path)}</code><span class="muted">${esc(r.status)}${r.additions != null ? ` +${esc(r.additions)}` : ""}${r.deletions != null ? ` -${esc(r.deletions)}` : ""}</span></li>`,
    )
    .join("")}</ul>`;
}

async function loadGitPlan() {
  const box = $("#gitplan");
  box.innerHTML = loadingBlock("Reading git status");
  try {
    const g = await api("/api/gitplan");
    if (!g.git) {
      box.innerHTML = `<div class="callout">Git plan unavailable: ${esc(g.reason)}.</div>`;
      return;
    }
    const s = g.summary;
    const flags = g.flags.length
      ? `<div class="callout"><ul>${g.flags.map((f) => `<li>${esc(f)}</li>`).join("")}</ul></div>`
      : "";
    const none = !s.staged && !s.unstaged && !s.untracked;
    box.innerHTML = `<div class="stack"><dl class="kv"><dt>Branch</dt><dd>${esc(g.branch ?? "unknown")}</dd><dt>Staged</dt><dd>${esc(s.staged)}</dd><dt>Unstaged</dt><dd>${esc(s.unstaged)}</dd><dt>Untracked</dt><dd>${esc(s.untracked)}</dd><dt>Outside data/</dt><dd>${esc(s.outside_data)}</dd></dl>${flags}${none ? '<p class="muted">No changes under data/.</p>' : ""}${planRows("Staged", g.data.staged)}${planRows("Unstaged", g.data.unstaged)}${planRows("Untracked", g.data.untracked)}<p class="hint">${esc(g.note)}</p></div>`;
  } catch (error) {
    box.innerHTML = errorBlock(error.message, "retry-git");
    $("#retry-git")?.addEventListener("click", loadGitPlan);
  }
}

export function renderKnowledge() {
  stopKnowledge();
  $("#view").innerHTML =
    heading(
      "Knowledge explorer",
      "Browse approved records, review them against a destination and see what would change in git.",
    ) +
    `<section class="card" aria-labelledby="rec-title"><h2 id="rec-title">Records</h2><div class="fields">${field("q", "Search id, title or summary", query.q, { id: "f-q" })}${select("kind", "Record type", KINDS, query.kind, { id: "f-kind" })}${select("classification", "Classification", CLASSES, query.classification, { id: "f-class" })}</div><p class="muted" id="count" role="status"></p><div id="coverage"></div><div id="records" aria-busy="true">${loadingBlock("Loading records")}</div></section>` +
    `<section class="card" aria-labelledby="git-title"><h2 id="git-title">Publication diff plan</h2><div class="callout callout-ok"><strong>Nothing is pushed.</strong> This is a read-only look at git status for data/. Studio never commits or pushes; review the diff yourself and push only with explicit approval.</div><div><button type="button" class="btn btn-secondary" id="load-git">Load git plan</button></div><div id="gitplan" aria-live="polite"></div></section>`;
  const reload = () => {
    query.page = 1;
    loadRecords();
  };
  $("#f-q").addEventListener("input", (event) => {
    query.q = event.target.value.trim();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(reload, SEARCH_DELAY_MS);
  });
  for (const [id, key] of [
    ["#f-kind", "kind"],
    ["#f-class", "classification"],
  ]) {
    $(id).addEventListener("change", (event) => {
      query[key] = event.target.value;
      reload();
    });
  }
  $("#records").addEventListener("click", (event) => {
    const open = event.target.closest("[data-open]");
    if (open) return openRecord(open.dataset.open);
    const page = event.target.closest("[data-page]");
    if (page && !page.disabled) {
      query.page = Number(page.dataset.page);
      loadRecords().then(() =>
        $("#rec-title")?.scrollIntoView({ block: "start" }),
      );
    }
  });
  $("#load-git").addEventListener("click", loadGitPlan);
  loadRecords();
}

export function bindDrawer() {
  const dialog = $("#drawer");
  $("#drawer-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
    const open = event.target.closest("[data-open]");
    if (open && dialog.contains(open)) openRecord(open.dataset.open);
  });
}
