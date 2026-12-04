/* Collection: dry-run plan, run lifecycle, progress, logs and prompt handoff. */

import { fetchSourceStatus } from "./sources.js";
import {
  $,
  api,
  confirmAction,
  ctx,
  errorBlock,
  esc,
  formatTime,
  heading,
  loadingBlock,
  message,
  pill,
  reportError,
  select,
  sourceName,
} from "./util.js";

const POLL_MS = 2000;
const POLL_HIDDEN_MS = 10000;
const MAX_POLL_FAILURES = 3;
const RUN_MODES = {
  backfill: "Full historical backfill",
  incremental: "Incremental collection",
};
const HANDOFF_MODES = {
  backfill: "Full historical backfill",
  incremental: "Incremental collection",
  "resume interrupted run": "Resume interrupted run",
  enrichment: "Enrichment",
};
const TONES = {
  complete: "ok",
  running: "ok",
  "awaiting-approval": "warn",
  paused: "warn",
  partial: "warn",
  failed: "bad",
  cancelled: "",
  planned: "",
  pending: "",
};
const CANCELLABLE = new Set([
  "planned",
  "awaiting-approval",
  "running",
  "paused",
  "partial",
  "failed",
]);
const RESUMABLE = new Set(["paused", "partial", "failed"]);

const poll = { timer: null, runId: null, failures: 0, generation: 0 };
let selected = null;

/** Stop any live polling. Called on every section change and re-render. */
export function stopCollection() {
  poll.generation += 1;
  clearTimeout(poll.timer);
  poll.timer = null;
  poll.runId = null;
  poll.failures = 0;
}

const stateBadge = (state) => pill(state, TONES[state] ?? "");

function sourceLabel(id) {
  const s = ctx.state.config.sources.find((x) => x.id === id);
  return s ? sourceName(s) : id;
}

function planTable(plan) {
  const rows = plan.sources
    .map(
      (s) =>
        `<tr><td>${esc(sourceLabel(s.source_id))}</td><td>${esc(s.type)}</td><td>${esc(s.adapter)}</td><td>${esc(s.since ?? "all history")}</td></tr>`,
    )
    .join("");
  const table = plan.sources.length
    ? `<div class="table-wrap"><table><thead><tr><th scope="col">Source</th><th scope="col">Type</th><th scope="col">Adapter</th><th scope="col">From</th></tr></thead><tbody>${rows}</tbody></table></div>`
    : '<div class="callout">No source can be run by Studio. A run needs an enabled, authorized source whose type has an executable adapter.</div>';
  const skipped = plan.skipped?.length
    ? `<div class="callout"><strong>Skipped (${plan.skipped.length})</strong><ul>${plan.skipped.map((s) => `<li>${esc(sourceLabel(s.source_id))}: ${esc(s.reason)}</li>`).join("")}</ul><p class="hint">A run with skipped sources can never be reported as complete.</p></div>`
    : "";
  return table + skipped;
}

function renderPlan(plan, mode) {
  const box = $("#plan");
  const canCreate = plan.sources.length > 0;
  box.innerHTML = `<div class="stack"><p><strong>Plan preview</strong> &middot; ${esc(mode)} &middot; dry run, nothing was written or fetched</p>${planTable(plan)}${canCreate ? '<div><button type="button" class="btn btn-primary" id="create-run">Create run for approval</button><p class="hint">Creating a run records the plan only. It starts after you approve it.</p></div>' : ""}</div>`;
  $("#create-run")?.addEventListener("click", () => createRun(mode));
}

async function previewPlan() {
  const mode = $("#mode").value;
  const box = $("#plan");
  box.innerHTML = loadingBlock("Planning");
  try {
    const { run } = await api("/api/runs", { mode, dryRun: true });
    renderPlan(run, mode);
  } catch (error) {
    box.innerHTML = `<div class="callout" role="alert">${esc(error.message)}</div>`;
  }
}

async function createRun(mode) {
  try {
    const { run } = await api("/api/runs", { mode, dryRun: false });
    message("Run created and waiting for your approval. Nothing has started.");
    $("#plan").replaceChildren();
    await refreshRuns();
    await showRun(run.id);
  } catch (error) {
    reportError(error);
  }
}

/* Run list */

async function refreshRuns() {
  const box = $("#runs");
  if (!box) return;
  try {
    const { runs } = await api("/api/runs");
    if (!runs.length) {
      box.innerHTML =
        '<div class="empty"><p>No runs yet. Preview a plan to create one.</p></div>';
      return;
    }
    const rows = runs
      .map(
        (r) =>
          `<tr><td><button type="button" class="link-btn" data-run="${esc(r.id)}"${r.id === selected ? ' aria-current="true"' : ""}>${esc(r.id)}</button></td><td>${stateBadge(r.state)}</td><td>${esc(r.mode)}</td><td>${esc(formatTime(r.created_at))}</td></tr>`,
      )
      .join("");
    box.innerHTML = `<div class="table-wrap"><table><thead><tr><th scope="col">Run</th><th scope="col">State</th><th scope="col">Mode</th><th scope="col">Created</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  } catch (error) {
    box.innerHTML = errorBlock(error.message, "retry-runs");
    $("#retry-runs")?.addEventListener("click", refreshRuns);
  }
}

/* Run detail */

function sourceRows(run) {
  if (!run.sources.length)
    return '<p class="muted">This run planned no sources.</p>';
  const rows = run.sources
    .map(
      (s) =>
        `<tr><td>${esc(sourceLabel(s.source_id))}</td><td>${stateBadge(s.state)}</td><td>${esc(s.pages)}</td><td>${esc(s.items)}</td><td>${esc(s.duplicates)}</td><td>${esc(s.since ?? "all")}</td><td>${s.incomplete_history ? "Incomplete history" : ""}${s.error ? ` ${esc(s.error.message ?? s.error)}` : ""}</td></tr>`,
    )
    .join("");
  return `<div class="table-wrap"><table><thead><tr><th scope="col">Source</th><th scope="col">State</th><th scope="col">Pages</th><th scope="col">Items</th><th scope="col">Duplicates</th><th scope="col">From</th><th scope="col">Notes</th></tr></thead><tbody>${rows}</tbody></table></div><p class="hint">Counts are read from the run record. No total is known in advance, so no percentage is shown.</p>`;
}

function actionButtons(run) {
  const out = [];
  if (run.state === "awaiting-approval")
    out.push(
      '<button type="button" class="btn btn-primary" data-act="approve">Approve and start</button>',
    );
  if (run.state === "running")
    out.push(
      '<button type="button" class="btn btn-secondary" data-act="pause">Pause</button>',
    );
  if (RESUMABLE.has(run.state) && run.approved)
    out.push(
      '<button type="button" class="btn btn-secondary" data-act="resume">Resume</button>',
    );
  if (CANCELLABLE.has(run.state))
    out.push(
      '<button type="button" class="btn btn-danger" data-act="cancel">Cancel run</button>',
    );
  return out.join("");
}

function logLines(log = []) {
  if (!log.length) return "No log entries yet.";
  return log
    .map((e) => {
      const { ts, level, event, ...rest } = e;
      const detail = Object.keys(rest).length ? ` ${JSON.stringify(rest)}` : "";
      return `${ts ?? ""} ${String(level ?? "info").toUpperCase()} ${event ?? ""}${detail}`;
    })
    .join("\n");
}

function renderRun(run, note = "") {
  const box = $("#run-detail");
  if (!box) return;
  const reason = run.reason ? `<p class="callout">${esc(run.reason)}</p>` : "";
  box.innerHTML = `<div class="stack"><div class="row"><h3 id="run-title" tabindex="-1">${esc(run.id)}</h3>${stateBadge(run.state)}</div><p class="muted">${esc(run.mode)} &middot; created ${esc(formatTime(run.created_at))}${run.approved_at ? ` &middot; approved ${esc(formatTime(run.approved_at))}` : ""}</p>${reason}${note ? `<div class="callout" role="alert">${esc(note)}</div>` : ""}<div class="actions actions-start">${actionButtons(run)}</div>${sourceRows(run)}<h3>Log</h3><pre id="run-log" tabindex="0" aria-label="Run log (secrets redacted by the server)"></pre></div>`;
  $("#run-log").textContent = logLines(run.log);
  box.querySelectorAll("[data-act]").forEach((button) => {
    button.addEventListener("click", () => act(run, button.dataset.act));
  });
}

async function showRun(id, note = "") {
  stopCollection();
  selected = id;
  const box = $("#run-detail");
  if (!box) return;
  const generation = poll.generation;
  try {
    const { run } = await api(`/api/runs/${encodeURIComponent(id)}`);
    if (generation !== poll.generation) return;
    renderRun(run, note);
    $("#run-title")?.focus();
    schedulePoll(run);
  } catch (error) {
    box.innerHTML = errorBlock(error.message, "retry-run");
    $("#retry-run")?.addEventListener("click", () => showRun(id));
  }
}

function schedulePoll(run) {
  if (run.state !== "running") return;
  poll.runId = run.id;
  const generation = poll.generation;
  const tick = async () => {
    if (generation !== poll.generation) return;
    if (document.hidden) {
      poll.timer = setTimeout(tick, POLL_HIDDEN_MS);
      return;
    }
    try {
      const { run: fresh } = await api(
        `/api/runs/${encodeURIComponent(run.id)}`,
      );
      if (generation !== poll.generation) return;
      poll.failures = 0;
      renderRun(fresh);
      if (fresh.state === "running") poll.timer = setTimeout(tick, POLL_MS);
      else {
        message(`Run ${fresh.id} is now ${fresh.state}.`, {
          ok: fresh.state !== "failed",
        });
        refreshRuns();
      }
    } catch (error) {
      if (generation !== poll.generation) return;
      poll.failures += 1;
      if (poll.failures >= MAX_POLL_FAILURES) {
        renderRun(
          { ...run, log: [] },
          `Live updates stopped: ${error.message}. Use Refresh to check the run again.`,
        );
        return;
      }
      poll.timer = setTimeout(tick, POLL_MS * 2);
    }
  };
  poll.timer = setTimeout(tick, POLL_MS);
}

async function act(run, action) {
  if (action === "approve") {
    const count = run.sources.length;
    const ok = await confirmAction({
      title: "Approve and start this run?",
      body: `Studio will run the configured adapters for ${count} source${count === 1 ? "" : "s"} and write results to local staging only. Nothing is pushed.`,
      confirmLabel: "Approve and start",
    });
    if (!ok) return;
  }
  if (action === "cancel") {
    const ok = await confirmAction({
      title: "Cancel this run?",
      body: "The run stops and cannot be restarted. Data already staged stays on this device.",
      confirmLabel: "Cancel run",
    });
    if (!ok) return;
  }
  stopCollection();
  try {
    await api(`/api/runs/${encodeURIComponent(run.id)}/${action}`, {});
  } catch (error) {
    reportError(error);
    await showRun(
      run.id,
      error.status === 409 ? `Not possible now: ${error.message}` : "",
    );
    return;
  }
  await refreshRuns();
  await showRun(run.id);
}

/* Handoff */

async function generateHandoff() {
  try {
    const data = await api("/api/prompt", { mode: $("#handoff-mode").value });
    const handoff = $("#handoff");
    handoff.innerHTML =
      '<pre id="prompt"></pre><p><button type="button" class="btn btn-secondary" id="copy">Copy prompt</button></p>';
    $("#prompt").textContent = data.prompt;
    $("#copy").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(data.prompt);
        message("Prompt copied.");
      } catch {
        message("Clipboard unavailable; select the prompt manually.", {
          ok: false,
        });
      }
    });
  } catch (error) {
    message(error.message, { ok: false });
  }
}

function preflightHtml() {
  const errors = ctx.state.errors;
  if (errors.length)
    return `<div class="callout"><strong>Resolve before collecting</strong><ul>${errors.map((e) => `<li>${esc(e)}</li>`).join("")}</ul></div>`;
  return '<div class="callout callout-ok">Configuration preflight passed. The agent must still verify authorization and connectivity.</div>';
}

async function adapterNote() {
  try {
    const status = await fetchSourceStatus();
    const ready = [...status.values()].filter(
      (s) => s.enabled && s.authorized && s.executable,
    );
    const box = $("#adapter-note");
    if (box && !ready.length)
      box.innerHTML =
        '<div class="callout">No enabled, authorized source has an executable adapter, so a Studio run would plan zero sources. Use the agent handoff below.</div>';
  } catch {
    // The plan preview reports the same facts; this note is advisory.
  }
}

export function renderCollection() {
  stopCollection();
  const blocked = ctx.state.errors.length > 0;
  $("#view").innerHTML =
    heading(
      "Collection control",
      "Plan, approve and monitor runs. Progress shown here is read from the run record, never estimated.",
    ) +
    `<section class="card" aria-labelledby="pre-title"><h2 id="pre-title">Preflight</h2>${preflightHtml()}<div id="adapter-note"></div></section>` +
    `<section class="card" aria-labelledby="plan-title"><h2 id="plan-title">Plan a run</h2>${select("mode", "Mode", RUN_MODES, "backfill", { id: "mode" })}<div><button type="button" class="btn btn-primary" id="preview" ${blocked ? "disabled" : ""}>Preview plan (dry run)</button>${blocked ? '<p class="hint">Resolve the preflight items above to enable this.</p>' : ""}</div><div id="plan" aria-live="polite"></div></section>` +
    '<section class="card" aria-labelledby="runs-title"><div class="row"><h2 id="runs-title">Runs</h2><button type="button" class="btn btn-secondary" id="refresh-runs">Refresh runs</button></div><div id="runs">' +
    `${loadingBlock("Loading runs")}</div><div id="run-detail" aria-live="polite"><p class="muted">Select a run to see its progress and log.</p></div></section>` +
    `<section class="card" aria-labelledby="handoff-title"><h2 id="handoff-title">Agent handoff</h2><p class="muted">Generates a prompt for your authorized Claude Code, Codex or other agent. Studio does not launch an agent and cannot see what it does, so nothing about a handed-off run appears above. Enrichment and resuming an interrupted agent run are only available this way.</p>${select("handoff-mode", "Mode", HANDOFF_MODES, "backfill", { id: "handoff-mode" })}<div><button type="button" class="btn btn-secondary" id="generate" ${blocked ? "disabled" : ""}>Generate agent handoff</button></div><div id="handoff"></div></section>`;
  $("#preview").addEventListener("click", previewPlan);
  $("#generate").addEventListener("click", generateHandoff);
  $("#refresh-runs").addEventListener("click", refreshRuns);
  $("#runs").addEventListener("click", (event) => {
    const button = event.target.closest("[data-run]");
    if (button) showRun(button.dataset.run);
  });
  adapterNote();
  refreshRuns();
  if (selected) showRun(selected);
}
