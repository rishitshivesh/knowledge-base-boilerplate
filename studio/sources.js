/* Source library: per-source status, editing, duplicate, disable, delete. */

import {
  $,
  api,
  area,
  bindForm,
  check,
  confirmAction,
  confirmDiscard,
  ctx,
  esc,
  field,
  heading,
  lines,
  list,
  loadingBlock,
  message,
  pill,
  reportError,
  saveButton,
  sourceName,
  TYPES,
  typeLabel,
} from "./util.js";

const LIST_KEYS = [
  "repositories",
  "identity_aliases",
  "allowed_refs",
  "projects",
  "saved_query_ids",
  "paths",
  "urls",
];
const QUERY_SEPARATOR = /^\s*---\s*$/m;

const STATUS_LABELS = {
  "not-configured": ["Needs setup", "warn"],
  configured: ["Configured", ""],
  unavailable: ["Unavailable", "warn"],
  authorized: ["Authorized", "ok"],
  collecting: ["Collecting", "ok"],
  partial: ["Partial", "warn"],
  complete: ["Complete", "ok"],
  failed: ["Failed", "bad"],
};

/** Status badge from /api/sources/status. Falls back honestly when unknown. */
export function statusBadge(entry) {
  if (!entry) return pill("Status unknown");
  const [label, tone] = STATUS_LABELS[entry.status] ?? [entry.status, ""];
  return pill(label, tone);
}

export async function fetchSourceStatus() {
  const data = await api("/api/sources/status");
  return new Map((data.sources ?? []).map((s) => [s.source_id, s]));
}

function sourceFields(s) {
  switch (s.type) {
    case "git":
      return (
        area(
          "repositories",
          "Repository URLs or explicit local paths (one per line)",
          list(s.repositories),
        ) +
        area(
          "identity_aliases",
          "Additional verified author aliases",
          list(s.identity_aliases),
        ) +
        area(
          "allowed_refs",
          "Allowed refs (one per line)",
          list(s.allowed_refs),
        ) +
        check("allow_fetch", "Allow authorized history fetch", s.allow_fetch) +
        check(
          "include_pull_requests",
          "Include pull requests and reviews",
          s.include_pull_requests !== false,
        )
      );
    case "azure-devops":
      return (
        field("organization", "Organization URL / name", s.organization) +
        area("projects", "Projects (one per line)", list(s.projects)) +
        area(
          "saved_query_ids",
          "Saved query IDs (one per line)",
          list(s.saved_query_ids),
        ) +
        area("wiql", "WIQL queries", (s.wiql ?? []).join("\n---\n"), {
          hint: "Queries may span several lines. Put a line containing only --- between separate queries. Optional if saved query IDs are supplied.",
        }) +
        area(
          "identity_aliases",
          "Verified Azure identity aliases",
          list(s.identity_aliases),
        ) +
        check(
          "allow_attachment_contents",
          "Attachment contents explicitly authorized",
          s.allow_attachment_contents,
        )
      );
    case "documents":
      return (
        area(
          "paths",
          "Explicit file / directory paths (one per line)",
          list(s.paths),
        ) +
        '<p class="hint">Includes resume, presentations, speaker notes, technical documents and other approved formats.</p>'
      );
    case "public-profile":
      return area("urls", "Approved URLs (one per line)", list(s.urls));
    default:
      return area(
        "scope",
        "Explicit source identifiers, locations and allowed scope",
        s.scope,
        { hint: "Free text. Multiple lines are kept as written." },
      );
  }
}

function adapterBanner(entry) {
  if (!entry || entry.executable) return "";
  return '<div class="callout"><strong>No executable adapter.</strong> Studio cannot collect this source type itself, so a Studio run will skip it. The agent handoff on the Collection page is the only path, and the agent works from the scope you describe.</div>';
}

function problemsBox(entry) {
  const problems = entry?.problems ?? [];
  if (!problems.length) return "";
  return `<div class="callout"><ul>${problems.map((p) => `<li>${esc(p)}</li>`).join("")}</ul></div>`;
}

function evidenceNote(entry) {
  const ev = entry?.evidence;
  if (!ev) return "";
  const parts = [];
  if (ev.run_id) parts.push(`run ${ev.run_id}`);
  if (ev.items !== undefined) parts.push(`${ev.items} items`);
  if (ev.pages !== undefined) parts.push(`${ev.pages} pages`);
  if (ev.incomplete_history) parts.push("history incomplete");
  if (ev.error) parts.push(`error: ${ev.error}`);
  return `<p class="hint">Last evidence: ${esc(parts.join(", "))}</p>`;
}

function sourceCard(s, index, status) {
  const entry = status.get(s.id);
  const name = sourceName(s);
  const toggle = s.enabled ? "Disable" : "Enable";
  return `<form class="card" id="source-${index}" aria-labelledby="source-title-${index}"><div class="row"><h2 id="source-title-${index}">${esc(typeLabel(s.type))}</h2><span class="row-tight">${statusBadge(entry)}${s.enabled ? "" : pill("Disabled")}</span></div>${problemsBox(entry)}${adapterBanner(entry)}${evidenceNote(entry)}${field("label", "Display label", s.label || typeLabel(s.type))}${sourceFields(s)}${field("since", "Collect from (optional)", s.since ?? "", { type: "date", hint: "Earliest date for this source. Empty means all accessible history." })}${area("authorization_notes", "Source-specific authorization notes", s.authorization_notes)}${check("authorized", "Collection from this scope has been explicitly authorized", s.authorized)}${check("enabled", "Enable for agent runs", s.enabled)}<div class="row-split">${saveButton()}<span class="row-tight"><button type="button" class="btn btn-secondary" data-act="duplicate" data-index="${index}">Duplicate<span class="visually-hidden"> ${esc(name)}</span></button><button type="button" class="btn btn-secondary" data-act="toggle" data-index="${index}">${toggle}<span class="visually-hidden"> ${esc(name)}</span></button><button type="button" class="btn btn-danger" data-act="delete" data-index="${index}">Remove<span class="visually-hidden"> ${esc(name)}</span></button></span></div></form>`;
}

export function buildSource(old, x) {
  const next = {
    ...old,
    ...x,
    enabled: x.enabled === "on",
    authorized: x.authorized === "on",
  };
  if (old.type === "git") {
    next.allow_fetch = x.allow_fetch === "on";
    next.include_pull_requests = x.include_pull_requests === "on";
  }
  if (old.type === "azure-devops") {
    next.allow_attachment_contents = x.allow_attachment_contents === "on";
    next.include = [
      "fields",
      "revisions",
      "comments",
      "relations",
      "attachment_metadata",
    ];
  }
  for (const key of LIST_KEYS) {
    if (key in x) next[key] = lines(x[key]);
  }
  if ("wiql" in x)
    next.wiql = x.wiql
      .split(QUERY_SEPARATOR)
      .map((q) => q.trim())
      .filter(Boolean);
  if (!x.since) delete next.since;
  return next;
}

async function mutate(change, doneMessage) {
  const { profile, config } = ctx.state;
  try {
    await ctx.saveDraft(profile, change(config));
    ctx.rerender();
    message(doneMessage);
  } catch (error) {
    reportError(error);
  }
}

async function onAction(act, index) {
  const { config } = ctx.state;
  const source = config.sources[index];
  if (!source) return;
  if (act === "delete") {
    const ok = await confirmAction({
      title: "Remove this source?",
      body: `"${sourceName(source)}" will be removed from this device's configuration. Existing knowledge records are not deleted.`,
      confirmLabel: "Remove source",
    });
    if (!ok) return;
    await mutate(
      (c) => ({ ...c, sources: c.sources.filter((_, j) => j !== index) }),
      "Source removed. Nothing was pushed.",
    );
    return;
  }
  if (!(await confirmDiscard())) return;
  if (act === "toggle") {
    await mutate(
      (c) => ({
        ...c,
        sources: c.sources.map((s, j) =>
          j === index ? { ...s, enabled: !s.enabled } : s,
        ),
      }),
      source.enabled ? "Source disabled." : "Source enabled.",
    );
    return;
  }
  if (act === "duplicate") {
    const copy = {
      ...structuredClone(source),
      id: `${source.type}-${crypto.randomUUID()}`,
      label: `${sourceName(source)} (copy)`,
      enabled: false,
      authorized: false,
    };
    await mutate(
      (c) => ({
        ...c,
        sources: [
          ...c.sources.slice(0, index + 1),
          copy,
          ...c.sources.slice(index + 1),
        ],
      }),
      "Source duplicated. The copy is disabled and not yet authorized.",
    );
  }
}

async function addSource() {
  if (!(await confirmDiscard())) return;
  const type = $("#type").value;
  const source = {
    id: `${type}-${crypto.randomUUID()}`,
    type,
    enabled: false,
    authorized: false,
    label: typeLabel(type),
  };
  await mutate(
    (c) => ({ ...c, sources: [...c.sources, source] }),
    "Source added. It is disabled until you authorize and enable it.",
  );
}

export async function renderSources() {
  const view = $("#view");
  const head = heading(
    "Source library",
    "Configure multiple instances of any source. Nothing is fetched automatically.",
  );
  view.innerHTML = head + loadingBlock("Loading source status");
  const { config } = ctx.state;
  let status = new Map();
  let statusError = "";
  try {
    status = await fetchSourceStatus();
  } catch (error) {
    statusError = error.message;
  }
  if ($("#page-title")?.textContent !== "Source library") return;
  const options = Object.entries(TYPES)
    .map(([k, t]) => `<option value="${esc(k)}">${esc(t)}</option>`)
    .join("");
  const cards = config.sources.length
    ? config.sources.map((s, i) => sourceCard(s, i, status)).join("")
    : '<div class="empty"><h2>No sources yet</h2><p>Add your first source above. Nothing is fetched until a run you approve.</p></div>';
  const warn = statusError
    ? `<div class="callout" role="alert">Source status is unavailable: ${esc(statusError)}. <button type="button" class="btn btn-secondary" id="retry">Retry</button></div>`
    : "";
  view.innerHTML =
    head +
    warn +
    `<section class="card" aria-labelledby="add-title"><h2 id="add-title">Add a source</h2><div class="row"><label class="field grow-field">Source type<select id="type">${options}</select></label><button type="button" class="btn btn-primary" id="add">Add source</button></div></section><div id="sources" class="stack">${cards}</div>`;
  $("#retry")?.addEventListener("click", () => ctx.rerender());
  $("#add").addEventListener("click", addSource);
  config.sources.forEach((source, index) => {
    bindForm(`#source-${index}`, async (x) => {
      const { profile, config: c } = ctx.state;
      await ctx.saveDraft(profile, {
        ...c,
        sources: c.sources.map((old, j) =>
          j === index ? buildSource(old, x) : old,
        ),
      });
      ctx.dirty = false;
      ctx.rerender();
      message("Saved on this device. Nothing was pushed.");
    });
  });
  $("#sources").addEventListener("click", (event) => {
    const button = event.target.closest("[data-act]");
    if (button) onAction(button.dataset.act, Number(button.dataset.index));
  });
}
