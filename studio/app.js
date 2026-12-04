import { renderCollection, stopCollection } from "./collection.js";
import { renderInsights, stopInsights } from "./insights.js";
import { bindDrawer, renderKnowledge, stopKnowledge } from "./knowledge.js";
import { renderSources } from "./sources.js";
import {
  $,
  api,
  area,
  bindForm,
  check,
  confirmDiscard,
  ctx,
  errorBlock,
  esc,
  field,
  heading,
  lines,
  list,
  message,
  pill,
  saveButton,
  select,
} from "./util.js";
import { enterWizard, onboardingSteps, renderWizard } from "./wizard.js";

const SECTIONS = [
  "Overview",
  "Setup wizard",
  "Identity",
  "Device & permissions",
  "Sources",
  "Connections",
  "Collection",
  "Knowledge",
  "Insights",
  "Validation",
];

let section = "Overview";

/* Navigation */

function renderNav() {
  const issues = ctx.state.errors.length;
  $("#nav").innerHTML = SECTIONS.map((name) => {
    const current = name === section ? ' aria-current="page"' : "";
    const badge =
      name === "Overview" && issues
        ? `<span class="nav-count" aria-label="${issues} open items">${issues}</span>`
        : "";
    return `<button type="button" class="nav-link" data-section="${esc(name)}"${current}><span>${esc(name)}</span>${badge}</button>`;
  }).join("");
}

function leaveSection() {
  stopCollection();
  stopKnowledge();
  stopInsights();
}

async function go(name) {
  closeNavMenu();
  if (name === section) return;
  if (!(await confirmDiscard())) return;
  leaveSection();
  ctx.dirty = false;
  section = name;
  if (name === "Setup wizard") enterWizard();
  message("");
  render();
  $("#page-title")?.focus();
}

function closeNavMenu() {
  $("#nav").classList.remove("open");
  $("#nav-toggle").setAttribute("aria-expanded", "false");
}

/* State loading and saving */

async function load({ announce = false } = {}) {
  try {
    ctx.state = await api("/api/state");
    ctx.dirty = false;
    render();
    if (announce) message("Reloaded the latest saved state.");
  } catch (error) {
    $("#view").setAttribute("aria-busy", "false");
    if (!ctx.state) {
      $("#view").innerHTML = errorBlock(error.message);
      $("#retry").addEventListener("click", () => load());
    }
    message(error.message, { ok: false });
  }
}

async function reload() {
  if (!(await confirmDiscard())) return;
  message("");
  await load({ announce: true });
}

/** Save then refresh state (and revision) without re-rendering. */
async function saveDraft(profile, config) {
  await api("/api/save", { profile, config, revision: ctx.state.revision });
  ctx.state = await api("/api/state");
  ctx.dirty = false;
}

async function persist(profile, config) {
  await saveDraft(profile, config);
  render();
  message("Saved on this device. Nothing was pushed.");
}

/* Section renderers */

function renderOverview() {
  const { config, inventory, records } = ctx.state;
  const steps = onboardingSteps();
  const finished = steps.filter((s) => s.done).length;
  const percent = Math.round((finished / steps.length) * 100);
  const stats = [
    ["Knowledge records", records.length],
    ["Configured sources", config.sources.length],
    ["Enabled sources", config.sources.filter((s) => s.enabled).length],
    ["MCP configurations", inventory.servers.length],
  ]
    .map(
      ([label, value]) =>
        `<div class="stat"><p class="muted">${esc(label)}</p><p class="stat-value">${esc(value)}</p></div>`,
    )
    .join("");
  const items = steps
    .map((step, index) => {
      const mark = step.done ? "&#10003;" : "";
      const label = step.done ? "Done" : "To do";
      return `<li><span class="step-mark${step.done ? " done" : ""}" aria-hidden="true">${mark}</span><div class="grow"><strong>${index + 1}. ${esc(step.title)}</strong> <span class="visually-hidden">${label}</span><p class="muted">${esc(step.detail)}</p></div><button type="button" class="btn btn-secondary" data-go="${esc(step.section)}">${step.done ? "Review" : "Open"}<span class="visually-hidden"> ${esc(step.section)}</span></button></li>`;
    })
    .join("");
  const ready = ctx.state.errors.length === 0;
  const readiness = ready
    ? '<div class="callout callout-ok">Configuration preflight passed. The agent must still verify authorization and connectivity.</div>'
    : `<div class="callout"><strong>Resolve before collecting</strong><ul>${ctx.state.errors.map((e) => `<li>${esc(e)}</li>`).join("")}</ul></div>`;
  $("#view").innerHTML =
    heading(
      "Your professional history, connected.",
      "Build a durable record of what you have done, with evidence and provenance.",
    ) +
    `<section class="stats" aria-label="Workspace summary">${stats}</section>` +
    `<section class="card" aria-labelledby="setup-title"><div class="row"><h2 id="setup-title">Setup progress</h2><span class="row-tight">${pill(`${finished} of ${steps.length} complete`, finished === steps.length ? "ok" : "")}<button type="button" class="btn btn-primary" data-go="Setup wizard">${finished ? "Continue setup" : "Start setup"}</button></span></div><progress class="progress" max="100" value="${percent}" aria-label="Setup progress">${percent}%</progress><ol class="checklist">${items}</ol></section>` +
    `<section class="card" aria-labelledby="ready-title"><h2 id="ready-title">Readiness</h2>${readiness}</section>`;
  $("#view")
    .querySelectorAll("[data-go]")
    .forEach((button) => {
      button.addEventListener("click", () => go(button.dataset.go));
    });
}

function renderIdentity() {
  const { profile: p, config: c } = ctx.state;
  $("#view").innerHTML =
    heading(
      "Who are we building for?",
      "Identity matching is essential for accurate attribution across systems.",
    ) +
    `<form id="identity" class="card"><div class="fields">${field("display_name", "Full name", p.display_name)}${field("subject_id", "Stable subject ID", p.subject_id)}${field("timezone", "Timezone", p.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone)}</div>${area("identity_aliases", "Verified author emails, usernames and aliases (one per line)", list(p.identity_aliases))}${area("career_notes", "Career history / context (optional, local only)", p.career_notes)}${check("consent_confirmed", "The subject has consented to this collection", p.consent_confirmed)}<div class="actions">${saveButton()}</div></form>`;
  bindForm("#identity", (x) =>
    persist(
      {
        ...p,
        ...x,
        identity_aliases: lines(x.identity_aliases),
        consent_confirmed: x.consent_confirmed === "on",
      },
      c,
    ),
  );
}

function renderDevice() {
  const { profile: p, config: c } = ctx.state;
  const boundaries = {
    unconfigured: "Select boundary",
    office: "Office / managed",
    personal: "Personal",
    other: "Other approved environment",
  };
  $("#view").innerHTML =
    heading(
      "Device and trust boundary",
      "Each machine keeps its own configuration. Access does not grant export permission.",
    ) +
    `<form id="device" class="card">${field("device_alias", "Device alias", c.device_alias)}${select("boundary", "Device boundary", boundaries, c.boundary)}${field("destination", "Approved storage destination (not a credential)", c.destination)}${area("authorization_notes", "Authorization and scope notes", c.authorization_notes)}${field("start_date", "Earliest collection date (optional)", c.start_date, { type: "date" })}${check("destination_approved", "Destination and data transfer have been explicitly approved", c.destination_approved)}<div class="callout">Keep employer-confidential data inside approved systems. Do not place credentials or tokens in these forms. Automatic pushing is disabled.</div><div class="actions">${saveButton()}</div></form>`;
  bindForm("#device", (x) =>
    persist(p, {
      ...c,
      ...x,
      destination_approved: x.destination_approved === "on",
      start_date: x.start_date || null,
    }),
  );
}

function renderConnections() {
  const { inventory: inv } = ctx.state;
  const tools = Object.entries(inv.tools)
    .map(
      ([name, installed]) =>
        `<div><strong>${esc(name)}</strong><br>${pill(installed ? "Installed" : "Not detected", installed ? "ok" : "")}</div>`,
    )
    .join("");
  const servers = inv.servers.length
    ? `<div class="table-wrap"><table><thead><tr><th scope="col">Server</th><th scope="col">Client</th><th scope="col">Transport</th><th scope="col">Status</th></tr></thead><tbody>${inv.servers.map((s) => `<tr><td>${esc(s.name)}</td><td>${esc(`${s.client} / ${s.scope}`)}</td><td>${esc(s.transport)}</td><td>${esc(s.status)}</td></tr>`).join("")}</tbody></table></div>`
    : '<p class="muted">No configurations detected in supported locations. Custom configs, hosted MCPs and live agent tools may not be visible here.</p>';
  const problems = (inv.errors || [])
    .map((e) => `<div class="callout">${esc(e)}</div>`)
    .join("");
  $("#view").innerHTML =
    heading(
      "Connections & capabilities",
      "Discovered locally without launching servers, reading credentials into the UI or testing remote access.",
    ) +
    `<section class="card" aria-labelledby="tools-title"><h2 id="tools-title">Installed tools</h2><div class="tool-grid">${tools}</div></section>` +
    `<section class="card" aria-labelledby="mcp-title"><h2 id="mcp-title">MCP server inventory</h2>${servers}${problems}</section>` +
    '<section class="card"><h2>Agent handoff</h2><p>Use your authorized agent session to enumerate actual MCP tools, check permissions, authenticate and report connection failures. This workspace does not start arbitrary MCP commands.</p></section>';
}

function renderValidation() {
  $("#view").innerHTML =
    heading(
      "Review and validation",
      "Check the structure of shared records before a human reviews the changes.",
    ) +
    '<section class="card" aria-labelledby="val-title"><h2 id="val-title">Schema validation</h2><p class="muted">Requires installed Node.js dependencies. Structural validation is not an approval or security scan.</p><div><button type="button" class="btn btn-primary" id="validate">Run validator</button></div><pre id="result" role="status">Not run.</pre></section>' +
    '<section class="card"><h2>Publication checklist</h2><p>Review the source and subject permissions, destination, employer restrictions, secrets, personal data, and staged Git diff. Obtain the relevant human approvals before committing or pushing. This interface cannot grant those approvals.</p></section>';
  $("#validate").addEventListener("click", async () => {
    const result = $("#result");
    try {
      result.textContent = "Running…";
      const data = await api("/api/validate");
      result.textContent = data.output || (data.ok ? "Passed" : "Failed");
    } catch (error) {
      result.textContent = error.message;
    }
  });
}

const RENDERERS = {
  Overview: renderOverview,
  "Setup wizard": renderWizard,
  Identity: renderIdentity,
  "Device & permissions": renderDevice,
  Sources: renderSources,
  Connections: renderConnections,
  Collection: renderCollection,
  Knowledge: renderKnowledge,
  Insights: renderInsights,
  Validation: renderValidation,
};

function render() {
  if (!ctx.state) return;
  leaveSection();
  $("#section").textContent = section;
  $("#view").setAttribute("aria-busy", "false");
  renderNav();
  RENDERERS[section]();
}

ctx.go = go;
ctx.refreshState = load;
ctx.saveDraft = saveDraft;
ctx.rerender = render;

/* Wiring */

$("#nav").addEventListener("click", (event) => {
  const button = event.target.closest("[data-section]");
  if (button) go(button.dataset.section);
});
$("#nav").addEventListener("keydown", (event) => {
  const keys = { ArrowDown: 1, ArrowUp: -1, Home: "first", End: "last" };
  if (!(event.key in keys)) return;
  const links = [...document.querySelectorAll(".nav-link")];
  const at = links.indexOf(document.activeElement);
  if (at < 0) return;
  const step = keys[event.key];
  const next =
    step === "first"
      ? 0
      : step === "last"
        ? links.length - 1
        : (at + step + links.length) % links.length;
  event.preventDefault();
  links[next].focus();
});
$("#nav-toggle").addEventListener("click", () => {
  const open = $("#nav").classList.toggle("open");
  $("#nav-toggle").setAttribute("aria-expanded", String(open));
});
$("#refresh").addEventListener("click", reload);
window.addEventListener("beforeunload", (event) => {
  if (ctx.dirty) {
    event.preventDefault();
    event.returnValue = "";
  }
});
bindDrawer();

load();
