/* Sanitized configuration export and import with preview. Never moves secrets. */

import {
  $,
  confirmAction,
  ctx,
  esc,
  formatTime,
  message,
  reportError,
  typeLabel,
} from "./util.js";

const MAX_IMPORT_BYTES = 200000;
const SENSITIVE =
  /^(password|passphrase|token|access_token|refresh_token|session_token|id_token|api_key|apikey|client_secret|authorization|credentials?|secret|private_key|pat|cookie|connection_string)$/i;
const FORBIDDEN = new Set(["__proto__", "constructor", "prototype"]);
const CREDENTIAL_VALUES = [
  /[a-z][a-z0-9+.-]*:\/\/[^\s/@:]*:[^\s/@]*@/i,
  /[?&](token|access_token|api_key|apikey|password|secret|sig|key)=/i,
  /^\s*(bearer|basic)\s+\S{8,}/i,
  /\b(ghp_|gho_|ghs_|github_pat_|xox[abprs]-|AKIA)[A-Za-z0-9_-]{10,}/,
  /\bsk-[A-Za-z0-9_-]{20,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];
const CONFIG_KEYS = [
  "device_alias",
  "boundary",
  "destination",
  "authorization_notes",
  "start_date",
];

/** Recursively drop secret-looking keys and values. Returns the clean value and what was removed. */
export function scrub(value, path = "config", removed = []) {
  if (typeof value === "string") {
    if (CREDENTIAL_VALUES.some((re) => re.test(value))) {
      removed.push(`${path} (credential-like value)`);
      return { value: undefined, removed };
    }
    return { value, removed };
  }
  if (Array.isArray(value)) {
    const out = value
      .map((item, i) => scrub(item, `${path}[${i}]`, removed).value)
      .filter((item) => item !== undefined);
    return { value: out, removed };
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, child] of Object.entries(value)) {
      if (FORBIDDEN.has(key) || SENSITIVE.test(key)) {
        removed.push(`${path}.${key} (secret field)`);
        continue;
      }
      const cleaned = scrub(child, `${path}.${key}`, removed).value;
      if (cleaned !== undefined) out[key] = cleaned;
    }
    return { value: out, removed };
  }
  return { value, removed };
}

export function exportDocument(config) {
  const { value, removed } = scrub({
    schema_version: config.schema_version,
    device_alias: config.device_alias,
    boundary: config.boundary,
    destination: config.destination,
    authorization_notes: config.authorization_notes,
    start_date: config.start_date,
    sources: config.sources,
  });
  return { document: value, removed };
}

/**
 * Parse an import. Authorization flags are never imported: approvals must be
 * given again on this device. Returns {error} or {config, removed, summary}.
 */
export function parseImport(text, current) {
  if (text.length > MAX_IMPORT_BYTES)
    return { error: "The file is larger than 200 KB and was not read." };
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { error: "This is not valid JSON." };
  }
  if (!data || typeof data !== "object" || Array.isArray(data))
    return { error: "Expected a JSON object." };
  if (!Array.isArray(data.sources))
    return { error: 'Expected a "sources" array.' };
  const { value: clean, removed } = scrub(data);
  const config = { ...current };
  for (const key of CONFIG_KEYS) {
    if (typeof clean[key] === "string") config[key] = clean[key];
  }
  config.destination_approved = false;
  config.sources = clean.sources
    .filter((s) => s && typeof s === "object" && typeof s.type === "string")
    .map((s, i) => ({
      ...s,
      id: typeof s.id === "string" && s.id ? s.id : `${s.type}-import-${i}`,
      enabled: false,
      authorized: false,
    }));
  const dropped = clean.sources.length - config.sources.length;
  if (dropped) removed.push(`${dropped} entry(ies) without a source type`);
  return {
    config,
    removed,
    summary: {
      device_alias: config.device_alias,
      boundary: config.boundary,
      destination: config.destination,
      sources: config.sources.map((s) => typeLabel(s.type)),
    },
  };
}

function download(name, text) {
  const url = URL.createObjectURL(
    new Blob([text], { type: "application/json" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function renderPortability(container) {
  container.innerHTML = `<h2 id="port-title">Import and export configuration</h2><p class="muted">Export includes device and source settings only, never the subject profile. Secret-looking fields and values are removed. Imports replace this device's sources and always arrive disabled, unauthorized and with the destination unapproved.</p><div class="row-split"><button type="button" class="btn btn-secondary" id="export">Preview export</button><label class="btn btn-secondary file-btn">Choose file to import<input type="file" id="import-file" accept="application/json,.json" class="visually-hidden"></label></div><div id="port-preview" role="region" aria-live="polite" aria-label="Import or export preview"></div>`;
  const preview = $("#port-preview", container);

  $("#export", container).addEventListener("click", () => {
    const { document: doc, removed } = exportDocument(ctx.state.config);
    const text = `${JSON.stringify(doc, null, 2)}\n`;
    preview.innerHTML = `<div class="stack"><p><strong>Export preview</strong>${removed.length ? ` &middot; ${removed.length} secret-like item(s) removed` : ""}</p><pre id="export-text"></pre><div><button type="button" class="btn btn-primary" id="download">Download JSON</button></div></div>`;
    $("#export-text", preview).textContent = text;
    $("#download", preview).addEventListener("click", () => {
      download(
        `studio-config-${new Date().toISOString().slice(0, 10)}.json`,
        text,
      );
      message("Export downloaded. Review it before sharing.");
    });
  });

  $("#import-file", container).addEventListener("change", async (event) => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) {
      preview.innerHTML = `<div class="callout" role="alert">${esc(file.name)} is larger than 200 KB and was not read.</div>`;
      return;
    }
    const result = parseImport(await file.text(), ctx.state.config);
    if (result.error) {
      preview.innerHTML = `<div class="callout" role="alert">Cannot import ${esc(file.name)}: ${esc(result.error)}</div>`;
      return;
    }
    const s = result.summary;
    const removed = result.removed.length
      ? `<div class="callout"><strong>Removed before import</strong><ul>${result.removed.map((r) => `<li>${esc(r)}</li>`).join("")}</ul></div>`
      : "";
    preview.innerHTML = `<div class="stack"><p><strong>Import preview</strong> from ${esc(file.name)} (read ${esc(formatTime(new Date().toISOString()))})</p><dl class="kv"><dt>Device alias</dt><dd>${esc(s.device_alias || "none")}</dd><dt>Boundary</dt><dd>${esc(s.boundary || "none")}</dd><dt>Destination</dt><dd>${esc(s.destination || "none")}</dd><dt>Sources</dt><dd>${s.sources.length ? esc(s.sources.join(", ")) : "none"}</dd></dl>${removed}<div><button type="button" class="btn btn-primary" id="apply-import">Replace configuration</button></div></div>`;
    $("#apply-import", preview).addEventListener("click", async () => {
      const ok = await confirmAction({
        title: "Replace this device's configuration?",
        body: `${s.sources.length} source(s) will replace the current ones. All will be disabled and unauthorized, and the destination must be approved again. Your subject profile is not changed.`,
        confirmLabel: "Replace configuration",
      });
      if (!ok) return;
      try {
        await ctx.saveDraft(ctx.state.profile, result.config);
        ctx.rerender();
        message("Configuration imported. Authorize and enable sources again.");
      } catch (error) {
        reportError(error);
      }
    });
  });
}
