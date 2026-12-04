/* Onboarding wizard: identity, device, destination, sources, review. */

import { renderPortability } from "./portability.js";
import { fetchSourceStatus, statusBadge } from "./sources.js";
import {
  $,
  area,
  check,
  confirmAction,
  ctx,
  esc,
  field,
  heading,
  lines,
  list,
  message,
  pill,
  reportError,
  select,
  sourceName,
  TYPES,
  typeLabel,
  values,
} from "./util.js";

const STEP_KEY = "studio.wizard.step";
const BOUNDARIES = {
  "": "Select boundary",
  office: "Office / managed",
  personal: "Personal",
  other: "Other approved environment",
};

/** Setup progress derived from the server's preflight errors. */
export function onboardingSteps() {
  const errors = ctx.state.errors || [];
  const has = (pattern) => errors.some((e) => pattern.test(e));
  return [
    {
      section: "Identity",
      title: "Confirm the subject",
      detail: "Name, stable ID and consent.",
      done: !has(/^Subject/),
    },
    {
      section: "Device & permissions",
      title: "Set the trust boundary",
      detail: "Device alias and boundary.",
      done: !has(/^Configure device/),
    },
    {
      section: "Device & permissions",
      title: "Approve the destination",
      detail: "Where approved records may be stored.",
      done: !has(/^Approve storage/),
    },
    {
      section: "Sources",
      title: "Enable an authorized source",
      detail: "At least one enabled source with a complete, authorized scope.",
      done: !has(/^Enable at least|^[^:]+: /),
    },
  ];
}

const nonEmpty = (v) => typeof v === "string" && v.trim().length > 0;

const STEPS = [
  {
    key: "identity",
    title: "Identity",
    intro:
      "Who is this record about? Identity matching is essential for accurate attribution across systems.",
    render: (p, _c, e) =>
      `<div class="fields">${field("display_name", "Full name", p.display_name, { id: "w-name", required: true, error: e.display_name })}${field("subject_id", "Stable subject ID", p.subject_id, { id: "w-subject", required: true, hint: "Used in shared IDs. No spaces; keep it stable.", error: e.subject_id })}${field("timezone", "Timezone", p.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone, { id: "w-tz" })}</div>${area("identity_aliases", "Verified author emails, usernames and aliases (one per line)", list(p.identity_aliases), { id: "w-aliases" })}${area("career_notes", "Career history and context (optional, local only)", p.career_notes, { id: "w-notes" })}${check("consent_confirmed", "The subject has consented to this collection", p.consent_confirmed, { id: "w-consent", error: e.consent_confirmed })}`,
    apply: (x, p, c) => ({
      p: {
        ...p,
        display_name: x.display_name ?? "",
        subject_id: x.subject_id ?? "",
        timezone: x.timezone ?? "",
        career_notes: x.career_notes ?? "",
        identity_aliases: lines(x.identity_aliases),
        consent_confirmed: x.consent_confirmed === "on",
      },
      c,
    }),
    validate: (x) => ({
      ...(nonEmpty(x.display_name)
        ? {}
        : { display_name: "Enter the full name." }),
      ...(!nonEmpty(x.subject_id)
        ? { subject_id: "Enter a stable subject ID." }
        : /\s/.test(x.subject_id)
          ? { subject_id: "The ID must not contain spaces." }
          : {}),
      ...(x.consent_confirmed === "on"
        ? {}
        : { consent_confirmed: "Consent must be confirmed to continue." }),
    }),
  },
  {
    key: "device",
    title: "Device and trust boundary",
    intro:
      "Each machine keeps its own configuration. Access does not grant export permission.",
    render: (_p, c, e) =>
      `<div class="fields">${field("device_alias", "Device alias", c.device_alias, { id: "w-alias", required: true, hint: "A short label for this machine. It is not shared.", error: e.device_alias })}${select("boundary", "Device boundary", BOUNDARIES, c.boundary === "unconfigured" ? "" : c.boundary, { id: "w-boundary", error: e.boundary })}</div>${area("authorization_notes", "Authorization and scope notes (optional)", c.authorization_notes, { id: "w-auth" })}${field("start_date", "Earliest collection date (optional)", c.start_date ?? "", { type: "date", id: "w-start" })}<div class="callout">Keep employer-confidential data inside approved systems. Do not place credentials or tokens in these forms.</div>`,
    apply: (x, p, c) => ({
      p,
      c: {
        ...c,
        device_alias: x.device_alias ?? "",
        boundary: x.boundary || "unconfigured",
        authorization_notes: x.authorization_notes ?? "",
        start_date: x.start_date || null,
      },
    }),
    validate: (x) => ({
      ...(nonEmpty(x.device_alias)
        ? {}
        : { device_alias: "Enter a device alias." }),
      ...(x.boundary
        ? {}
        : { boundary: "Choose the boundary for this device." }),
    }),
  },
  {
    key: "destination",
    title: "Approved destination",
    intro:
      "Where may approved records be stored? This is a location label, not a credential. Studio never pushes automatically.",
    render: (_p, c, e) =>
      `${field("destination", "Approved storage destination", c.destination, { id: "w-dest", required: true, hint: "For example a repository name or folder you are permitted to use.", error: e.destination })}${check("destination_approved", "Destination and data transfer have been explicitly approved", c.destination_approved, { id: "w-dest-ok", error: e.destination_approved })}`,
    apply: (x, p, c) => ({
      p,
      c: {
        ...c,
        destination: x.destination ?? "",
        destination_approved: x.destination_approved === "on",
      },
    }),
    validate: (x) => ({
      ...(nonEmpty(x.destination)
        ? {}
        : { destination: "Enter the approved destination." }),
      ...(x.destination_approved === "on"
        ? {}
        : { destination_approved: "Confirm the approval to continue." }),
    }),
  },
  { key: "sources", title: "Sources", optional: true, custom: "sources" },
  { key: "review", title: "Review", custom: "review" },
];

let step = null;
let errors = {};
let draft = null;

export function enterWizard() {
  let start = null;
  try {
    const saved = Number(localStorage.getItem(STEP_KEY));
    if (Number.isInteger(saved) && saved >= 0 && saved < STEPS.length)
      start = saved;
  } catch {
    // Storage unavailable; resume from derived progress instead.
  }
  if (start === null) {
    const firstOpen = onboardingSteps().findIndex((s) => !s.done);
    start = firstOpen < 0 ? STEPS.length - 1 : firstOpen;
  }
  step = start;
  errors = {};
  draft = null;
}

function remember() {
  try {
    localStorage.setItem(STEP_KEY, String(step));
  } catch {
    // Not persisted; the wizard still resumes from saved data.
  }
}

function stepper() {
  const done = onboardingSteps();
  const complete = done.map((d) => d.done);
  const items = STEPS.map((s, i) => {
    const current = i === step ? ' aria-current="step"' : "";
    const mark =
      i < 4 && complete[i] ? "Complete" : i === 4 ? "" : "Not complete";
    return `<li${current} class="${i === step ? "current" : ""}"><span class="step-num" aria-hidden="true">${i + 1}</span><span>${esc(s.title)}${mark ? `<span class="visually-hidden"> ${mark}</span>` : ""}</span></li>`;
  }).join("");
  return `<ol class="stepper" aria-label="Setup steps">${items}</ol>`;
}

function footer(def) {
  return `<div class="row-split wiz-nav"><button type="button" class="btn btn-secondary" id="wiz-back" ${step === 0 ? "disabled" : ""}>Back</button><span class="row-tight">${def.optional ? '<button type="button" class="btn btn-secondary" id="wiz-skip">Skip for now</button>' : ""}${step < STEPS.length - 1 ? '<button type="submit" class="btn btn-primary">Save and continue</button>' : ""}</span></div>`;
}

function errorSummary(e) {
  const messages = Object.values(e);
  if (!messages.length) return "";
  return `<div class="callout" role="alert" id="wiz-errors" tabindex="-1"><strong>Fix ${messages.length} item${messages.length === 1 ? "" : "s"} to continue</strong><ul>${messages.map((m) => `<li>${esc(m)}</li>`).join("")}</ul></div>`;
}

async function go(to, { save = false } = {}) {
  step = to;
  errors = {};
  draft = null;
  remember();
  ctx.dirty = false;
  render();
  $("#page-title")?.focus();
  if (save) message("Progress saved on this device. Nothing was pushed.");
}

async function submit(def, form, direction) {
  const x = values(form);
  const { p, c } = def.apply(x, ctx.state.profile, ctx.state.config);
  if (direction === "next") {
    const problems = def.validate(x);
    if (Object.keys(problems).length) {
      errors = problems;
      draft = { p, c };
      render();
      const first = Object.keys(problems)[0];
      $("#wiz-errors")?.focus();
      $(`[name="${first}"]`)?.focus();
      return;
    }
  }
  try {
    await ctx.saveDraft(p, c);
  } catch (error) {
    reportError(error);
    return;
  }
  await go(direction === "next" ? step + 1 : step - 1, { save: true });
}

function renderFormStep(def) {
  const p = draft?.p ?? ctx.state.profile;
  const c = draft?.c ?? ctx.state.config;
  const body = `<form id="wiz-form" class="card" novalidate aria-labelledby="wiz-title"><h2 id="wiz-title">${esc(def.title)}</h2><p class="muted">${esc(def.intro)}</p>${errorSummary(errors)}${def.render(p, c, errors)}${footer(def)}</form>`;
  $("#wiz-body").innerHTML = body;
  const form = $("#wiz-form");
  form.addEventListener("input", () => {
    ctx.dirty = true;
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    submit(def, form, "next");
  });
  $("#wiz-back").addEventListener("click", () => submit(def, form, "back"));
}

async function renderSourcesStep(def) {
  const body = $("#wiz-body");
  body.innerHTML = `<section class="card" aria-labelledby="wiz-title"><h2 id="wiz-title">${esc(def.title)}</h2><p class="muted">Add the systems to collect from. Nothing is fetched now. You can skip this and add sources later, but a run needs at least one enabled, authorized source.</p><p class="loading" role="status">Loading source status&hellip;</p></section>`;
  let status = new Map();
  let failure = "";
  try {
    status = await fetchSourceStatus();
  } catch (error) {
    failure = error.message;
  }
  if (step !== 3 || !$("#wiz-body")) return;
  const rows = ctx.state.config.sources
    .map(
      (s) =>
        `<li class="row"><span><strong>${esc(sourceName(s))}</strong> <span class="muted">${esc(typeLabel(s.type))}</span></span>${statusBadge(status.get(s.id))}</li>`,
    )
    .join("");
  const options = Object.entries(TYPES)
    .map(([k, t]) => `<option value="${esc(k)}">${esc(t)}</option>`)
    .join("");
  body.innerHTML = `<form id="wiz-form" class="card" aria-labelledby="wiz-title"><h2 id="wiz-title">${esc(def.title)} <span class="pill">Optional</span></h2><p class="muted">Add the systems to collect from. Nothing is fetched now. Details, authorization and enabling happen in the Sources section.</p>${failure ? `<div class="callout" role="alert">Source status unavailable: ${esc(failure)}</div>` : ""}${rows ? `<ul class="plain-list">${rows}</ul>` : '<div class="empty"><p>No sources yet.</p></div>'}<div class="row"><label class="field grow-field">Add a source type<select id="wiz-type">${options}</select></label><button type="button" class="btn btn-secondary" id="wiz-add">Add source</button></div><p><button type="button" class="btn btn-secondary" id="wiz-open-sources">Configure sources in detail</button></p>${footer(def)}</form>`;
  $("#wiz-back").addEventListener("click", () => go(step - 1));
  $("#wiz-skip").addEventListener("click", () => go(step + 1));
  $("#wiz-form").addEventListener("submit", (event) => {
    event.preventDefault();
    go(step + 1);
  });
  $("#wiz-open-sources").addEventListener("click", () => ctx.go("Sources"));
  $("#wiz-add").addEventListener("click", async () => {
    const type = $("#wiz-type").value;
    const source = {
      id: `${type}-${crypto.randomUUID()}`,
      type,
      enabled: false,
      authorized: false,
      label: typeLabel(type),
    };
    try {
      await ctx.saveDraft(ctx.state.profile, {
        ...ctx.state.config,
        sources: [...ctx.state.config.sources, source],
      });
      render();
      message("Source added, disabled until authorized.");
    } catch (error) {
      reportError(error);
    }
  });
}

async function resetAll() {
  const ok = await confirmAction({
    title: "Reset setup?",
    body: "This clears the subject profile and this device's configuration and sources from local settings. Approved knowledge records in data/ are not deleted. This cannot be undone.",
    confirmLabel: "Reset setup",
  });
  if (!ok) return;
  const { config } = ctx.state;
  try {
    await ctx.saveDraft(
      {
        display_name: "",
        subject_id: "",
        timezone: "",
        identity_aliases: [],
        career_notes: "",
        consent_confirmed: false,
      },
      {
        schema_version: config.schema_version,
        device_alias: "",
        boundary: "unconfigured",
        destination: "",
        destination_approved: false,
        sources: [],
        auto_push: false,
      },
    );
    await go(0);
    message("Setup was reset on this device.");
  } catch (error) {
    reportError(error);
  }
}

function renderReviewStep(def) {
  const steps = onboardingSteps();
  const ready = ctx.state.errors.length === 0;
  const rows = steps
    .map(
      (s) =>
        `<li class="row"><span><strong>${esc(s.title)}</strong><br><span class="muted">${esc(s.detail)}</span></span>${s.done ? pill("Done", "ok") : pill("To do", "warn")}</li>`,
    )
    .join("");
  const open = ready
    ? '<div class="callout callout-ok">Preflight passed. The agent must still verify authorization and connectivity.</div>'
    : `<div class="callout"><strong>Not ready to collect</strong><ul>${ctx.state.errors.map((e) => `<li>${esc(e)}</li>`).join("")}</ul></div>`;
  $("#wiz-body").innerHTML =
    `<section class="card" aria-labelledby="wiz-title"><h2 id="wiz-title">${esc(def.title)}</h2><p class="muted">Check what is complete. Saving never starts collection.</p><ul class="plain-list">${rows}</ul>${open}<div class="row-split wiz-nav"><button type="button" class="btn btn-secondary" id="wiz-back">Back</button><button type="button" class="btn btn-primary" id="wiz-finish">Go to Collection</button></div></section><section class="card" id="wiz-port" aria-labelledby="port-title"></section><section class="card" aria-labelledby="reset-title"><h2 id="reset-title">Start over</h2><p class="muted">Clears the profile and device configuration on this device. Knowledge records are kept.</p><div><button type="button" class="btn btn-danger" id="wiz-reset">Reset setup</button></div></section>`;
  renderPortability($("#wiz-port"));
  $("#wiz-back").addEventListener("click", () => go(step - 1));
  $("#wiz-finish").addEventListener("click", () => ctx.go("Collection"));
  $("#wiz-reset").addEventListener("click", resetAll);
}

function render() {
  const def = STEPS[step];
  const percent = Math.round(((step + 1) / STEPS.length) * 100);
  $("#view").innerHTML =
    heading(
      "Setup wizard",
      "Five short steps. Progress is saved on this device as you continue, so you can leave and resume.",
    ) +
    `<section class="card" aria-label="Wizard progress"><div class="row"><p><strong>Step ${step + 1} of ${STEPS.length}</strong> <span class="muted">${esc(def.title)}</span></p></div><progress class="progress" max="100" value="${percent}" aria-label="Wizard progress">${percent}%</progress>${stepper()}</section><div id="wiz-body" class="stack"></div>`;
  if (def.custom === "sources") renderSourcesStep(def);
  else if (def.custom === "review") renderReviewStep(def);
  else renderFormStep(def);
}

export function renderWizard() {
  if (step === null) enterWizard();
  render();
}
