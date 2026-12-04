/* Insights: timeline, skills, relationship graph, coverage and exports from derived views. */

import {
  $,
  api,
  errorBlock,
  esc,
  heading,
  loadingBlock,
  message,
  pill,
} from "./util.js";

const TABS = ["Timeline", "Skills", "Graph", "Coverage", "Exports"];
const FORMATS = {
  resume: "Resume",
  portfolio: "Portfolio",
  interview: "Interview stories",
};
const MAX_GRAPH_NODES = 200;

const view = { tab: "Timeline", format: "resume", generation: 0 };

export function stopInsights() {
  view.generation += 1;
}

const emptyBlock = (text) =>
  `<div class="empty"><h2>Nothing to show yet</h2><p>${esc(text)}</p></div>`;

function friendly(error) {
  if (error.status === 404)
    return "This derived view is not available from the server yet.";
  return error.message || "Request failed";
}

function tabsHtml() {
  const buttons = TABS.map(
    (name) =>
      `<button type="button" role="tab" class="tab" id="tab-${name}" aria-selected="${name === view.tab}" aria-controls="insight-panel" tabindex="${name === view.tab ? 0 : -1}" data-tab="${name}">${esc(name)}</button>`,
  ).join("");
  return `<div class="tabs" role="tablist" aria-label="Insight views">${buttons}</div>`;
}

export function renderInsights() {
  $("#view").innerHTML =
    heading(
      "Insights",
      "Views derived from approved records. Nothing here is edited or published.",
    ) +
    tabsHtml() +
    '<section class="card" id="insight-panel" role="tabpanel" tabindex="-1"></section>';
  const tablist = $(".tabs");
  tablist.addEventListener("click", (event) => {
    const button = event.target.closest("[data-tab]");
    if (button) selectTab(button.dataset.tab);
  });
  tablist.addEventListener("keydown", (event) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    const next =
      TABS[(TABS.indexOf(view.tab) + step + TABS.length) % TABS.length];
    selectTab(next);
    $(`#tab-${next}`).focus();
  });
  loadTab();
}

function selectTab(name) {
  if (name === view.tab) return;
  view.tab = name;
  for (const button of document.querySelectorAll(".tab")) {
    const on = button.dataset.tab === name;
    button.setAttribute("aria-selected", String(on));
    button.tabIndex = on ? 0 : -1;
  }
  loadTab();
}

const LOADERS = {
  Timeline: ["/api/derived/chronology", timelineHtml],
  Skills: ["/api/derived/skills", skillsHtml],
  Graph: ["/api/derived/graph", graphHtml],
  Coverage: ["/api/derived/coverage", coverageHtml],
};

async function loadTab() {
  const panel = $("#insight-panel");
  const generation = ++view.generation;
  panel.setAttribute("aria-labelledby", `tab-${view.tab}`);
  if (view.tab === "Exports") return renderExports(panel);
  const [path, build] = LOADERS[view.tab];
  panel.innerHTML = loadingBlock(`Loading ${view.tab.toLowerCase()}`);
  try {
    const data = await api(path);
    if (generation !== view.generation) return;
    panel.innerHTML = build(data);
  } catch (error) {
    if (generation !== view.generation) return;
    panel.innerHTML = errorBlock(friendly(error));
    $("#retry").addEventListener("click", loadTab);
  }
}

function timelineHtml(data) {
  const events = data.events || [];
  if (!events.length) return emptyBlock("No dated activity has been approved.");
  const items = events
    .map(
      (e) =>
        `<li><time datetime="${esc(e.date)}">${esc(e.date)}</time><div class="grow"><strong>${esc(e.title || e.id)}</strong> ${pill(e.kind || "record")}</div></li>`,
    )
    .join("");
  return `<h2>Timeline</h2><p class="muted">${events.length} events, oldest first as returned by the server.</p><ol class="timeline">${items}</ol>`;
}

function skillsHtml(data) {
  const skills = data.skills || [];
  if (!skills.length) return emptyBlock("No skills have been derived yet.");
  const rows = skills
    .map(
      (s) =>
        `<tr><th scope="row">${esc(s.name)}</th><td>${esc(s.count ?? (s.evidence_ids || []).length)}</td><td>${esc(s.first || "unknown")}</td><td>${esc(s.last || "unknown")}</td></tr>`,
    )
    .join("");
  return `<h2>Skills</h2><p class="muted">Evidence counts show how many records mention a skill, not proficiency.</p><div class="table-wrap"><table><thead><tr><th scope="col">Skill</th><th scope="col">Evidence</th><th scope="col">First seen</th><th scope="col">Last seen</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function graphHtml(data) {
  const nodes = (data.nodes || []).slice(0, MAX_GRAPH_NODES);
  const edges = data.edges || [];
  if (!nodes.length) return emptyBlock("No relationships have been derived.");
  const byId = new Map((data.nodes || []).map((n) => [n.id, n]));
  const label = (id) => esc(byId.get(id)?.title || id);
  const items = nodes
    .map((node) => {
      const out = edges.filter((e) => e.from === node.id);
      const inbound = edges.filter((e) => e.to === node.id);
      const links =
        out
          .map(
            (e) =>
              `<li>${esc(e.type)} &rarr; ${label(e.to)}${byId.has(e.to) ? "" : " (not found)"}</li>`,
          )
          .join("") +
        inbound
          .map((e) => `<li>${label(e.from)} ${esc(e.type)} &rarr; this</li>`)
          .join("");
      return `<li class="graph-node"><strong>${esc(node.title || node.id)}</strong> ${pill(node.kind || "record")}${links ? `<ul class="graph-edges">${links}</ul>` : '<p class="muted">No relationships.</p>'}</li>`;
    })
    .join("");
  const more =
    (data.nodes || []).length > nodes.length
      ? `<p class="muted">Showing the first ${nodes.length} of ${data.nodes.length} nodes.</p>`
      : "";
  return `<h2>Relationships</h2><p class="muted">${nodes.length} nodes, ${edges.length} links. Listed as text so it works with any assistive technology.</p>${more}<ul class="graph-list">${items}</ul>`;
}

function listOrEmpty(items, empty) {
  return items.length
    ? `<ul>${items.map((i) => `<li>${i}</li>`).join("")}</ul>`
    : `<p class="muted">${esc(empty)}</p>`;
}

function coverageHtml(data) {
  const entries = (value) =>
    Array.isArray(value)
      ? value.map((v) => esc(typeof v === "string" ? v : JSON.stringify(v)))
      : Object.entries(value || {}).map(
          ([k, v]) =>
            `${esc(k)}: ${esc(typeof v === "object" ? JSON.stringify(v) : v)}`,
        );
  return (
    `<h2>Record kinds</h2>${listOrEmpty(entries(data.kinds), "No records.")}` +
    `<h2>Sources</h2>${listOrEmpty(entries(data.sources), "No sources recorded.")}` +
    `<h2>Gaps</h2>${listOrEmpty(entries(data.gaps), "No gaps reported. This does not prove full coverage.")}`
  );
}

async function renderExports(panel) {
  const options = Object.entries(FORMATS)
    .map(
      ([value, text]) =>
        `<option value="${value}"${value === view.format ? " selected" : ""}>${esc(text)}</option>`,
    )
    .join("");
  panel.innerHTML = `<h2>Exports</h2><p class="muted">Generated from approved records only. Review before sharing.</p><div class="row-tight"><label for="export-format">Format</label><select id="export-format">${options}</select><button type="button" class="btn btn-secondary" id="export-copy" disabled>Copy</button><button type="button" class="btn btn-secondary" id="export-download" disabled>Download .md</button></div><pre id="export-preview" tabindex="0" aria-live="polite">${esc("Loading...")}</pre>`;
  $("#export-format").addEventListener("change", (event) => {
    view.format = event.target.value;
    loadExport();
  });
  loadExport();
}

async function loadExport() {
  const generation = view.generation;
  const pre = $("#export-preview");
  const copy = $("#export-copy");
  const download = $("#export-download");
  copy.disabled = true;
  download.disabled = true;
  pre.textContent = "Loading...";
  try {
    const data = await api(`/api/derived/export?format=${view.format}`);
    if (generation !== view.generation) return;
    const markdown = data.markdown || "";
    pre.textContent = markdown || "This export is empty.";
    copy.disabled = !markdown;
    download.disabled = !markdown;
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(markdown);
        message("Copied to clipboard.");
      } catch {
        message("Copy failed. Select the preview text instead.", { ok: false });
      }
    };
    download.onclick = () => downloadMarkdown(markdown, view.format);
  } catch (error) {
    if (generation !== view.generation) return;
    pre.textContent = friendly(error);
  }
}

function downloadMarkdown(markdown, format) {
  const url = URL.createObjectURL(
    new Blob([markdown], { type: "text/markdown" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = `${format}.md`;
  link.click();
  URL.revokeObjectURL(url);
}
