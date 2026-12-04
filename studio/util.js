/* Shared helpers: API client, escaping, form builders, messages and dialogs. */

export const token = document.querySelector("meta[name=studio-token]").content;
export const $ = (selector, root = document) => root.querySelector(selector);

/** Mutable cross-module context. app.js owns state and wires the callbacks. */
export const ctx = {
  state: null,
  dirty: false,
  go: async () => {},
  refreshState: async () => {},
  saveDraft: async () => {},
  rerender: () => {},
};

export const TYPES = {
  "azure-devops": "Azure DevOps",
  git: "Git repositories",
  documents: "Documents & presentations",
  "public-profile": "Public profiles",
  jira: "Jira",
  notion: "Notion",
  drive: "Google Drive",
  sharepoint: "SharePoint",
  email: "Email",
  chat: "Teams / Slack",
  calendar: "Calendar",
  "ci-cd": "CI/CD",
  metrics: "Metrics",
  other: "Other",
};

export const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[c],
  );
export const list = (value) =>
  Array.isArray(value) ? value.join("\n") : String(value ?? "");
export const lines = (value) =>
  String(value ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
export const values = (form) => Object.fromEntries(new FormData(form));
export const typeLabel = (type) => TYPES[type] || String(type);
export const sourceName = (s) => s.label || typeLabel(s.type);

export function formatTime(iso) {
  if (!iso) return "unknown";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? String(iso) : date.toLocaleString();
}

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export async function api(path, body) {
  const hasBody = body !== undefined;
  let response;
  try {
    response = await fetch(path, {
      method: hasBody ? "POST" : "GET",
      headers: { "X-Studio-Token": token, "Content-Type": "application/json" },
      ...(hasBody ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new ApiError("Could not reach the local Studio server", 0);
  }
  let data = {};
  try {
    data = await response.json();
  } catch {
    // Non-JSON body; fall through to the generic error below.
  }
  if (!response.ok)
    throw new ApiError(data.error || "Request failed", response.status);
  return data;
}

/* Messages and dialogs */

export function message(text, { ok = true, action } = {}) {
  const box = $("#message");
  box.replaceChildren();
  box.hidden = !text;
  box.className = ok ? "message" : "message warning";
  if (!text) return;
  const span = document.createElement("span");
  span.textContent = text;
  box.append(span);
  if (action) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn btn-secondary";
    button.textContent = action.label;
    button.addEventListener("click", action.run);
    box.append(button);
  }
}

export function confirmAction({ title, body, confirmLabel }) {
  const dialog = $("#confirm");
  $("#confirm-title").textContent = title;
  $("#confirm-body").textContent = body;
  $("#confirm-ok").textContent = confirmLabel;
  return new Promise((resolve) => {
    dialog.addEventListener(
      "close",
      () => resolve(dialog.returnValue === "ok"),
      { once: true },
    );
    dialog.returnValue = "cancel";
    dialog.showModal();
    $("#confirm-cancel").focus();
  });
}

export const confirmDiscard = () =>
  ctx.dirty
    ? confirmAction({
        title: "Discard unsaved changes?",
        body: "Edits on this page have not been saved and will be lost.",
        confirmLabel: "Discard changes",
      })
    : Promise.resolve(true);

/** Report any save/API failure; a 409 offers a reload of the latest saved state. */
export function reportError(error) {
  if (error.status === 409 && /revision|changed|reload/i.test(error.message)) {
    message(
      "Saved settings changed in another tab or session. Reload to see the latest version; your unsaved edits on this page will be replaced.",
      {
        ok: false,
        action: {
          label: "Reload latest",
          run: async () => {
            ctx.dirty = false;
            await ctx.refreshState({ announce: true });
          },
        },
      },
    );
    return;
  }
  message(error.message, { ok: false });
}

/* Form builders. Passing opts.id wires hint and error text with ARIA. */

function describe(id, hint, error) {
  if (!id) return { attrs: "", hintHtml: "", errorHtml: "" };
  const ids = [hint ? `${id}-hint` : "", error ? `${id}-err` : ""]
    .filter(Boolean)
    .join(" ");
  return {
    attrs: ` id="${esc(id)}"${ids ? ` aria-describedby="${ids}"` : ""}${error ? ' aria-invalid="true"' : ""}`,
    hintHtml: hint
      ? `<span class="hint" id="${esc(id)}-hint">${esc(hint)}</span>`
      : "",
    errorHtml: error
      ? `<span class="field-error" id="${esc(id)}-err">${esc(error)}</span>`
      : "",
  };
}

export function field(
  name,
  label,
  value = "",
  { type = "text", hint = "", error = "", id = "", required = false } = {},
) {
  const d = describe(id, hint, error);
  const plainHint = !id && hint ? `<span class="hint">${esc(hint)}</span>` : "";
  return `<label class="field">${esc(label)}${required ? '<span class="req"> (required)</span>' : ""}<input name="${esc(name)}" type="${esc(type)}" value="${esc(value)}" autocomplete="off"${d.attrs}>${d.hintHtml}${plainHint}${d.errorHtml}</label>`;
}

export function area(
  name,
  label,
  value = "",
  { hint = "", error = "", id = "", required = false } = {},
) {
  const d = describe(id, hint, error);
  const plainHint = !id && hint ? `<span class="hint">${esc(hint)}</span>` : "";
  return `<label class="field">${esc(label)}${required ? '<span class="req"> (required)</span>' : ""}<textarea name="${esc(name)}"${d.attrs}>${esc(value)}</textarea>${d.hintHtml}${plainHint}${d.errorHtml}</label>`;
}

export function check(name, label, value, { error = "", id = "" } = {}) {
  const d = describe(id, "", error);
  return `<div><label class="check"><input type="checkbox" name="${esc(name)}"${d.attrs} ${value ? "checked" : ""}><span>${esc(label)}</span></label>${d.errorHtml}</div>`;
}

export function select(
  name,
  label,
  options,
  value,
  { id = "", error = "" } = {},
) {
  const d = describe(id, "", error);
  const items = Object.entries(options)
    .map(
      ([k, v]) =>
        `<option value="${esc(k)}" ${k === value ? "selected" : ""}>${esc(v)}</option>`,
    )
    .join("");
  return `<label class="field">${esc(label)}<select name="${esc(name)}"${d.attrs}>${items}</select>${d.errorHtml}</label>`;
}

export const saveButton = (label = "Save changes") =>
  `<button type="submit" class="btn btn-primary">${esc(label)}</button>`;

export function heading(title, description) {
  return `<header><p class="eyebrow">Knowledge workspace</p><h1 id="page-title" tabindex="-1">${esc(title)}</h1><p class="lede">${esc(description)}</p></header>`;
}

export const loadingBlock = (text = "Loading") =>
  `<p class="loading" role="status">${esc(text)}&hellip;</p>`;

export function errorBlock(text, retryId = "retry") {
  return `<div class="empty"><h2>Something went wrong</h2><p>${esc(text)}</p><p><button type="button" class="btn btn-primary" id="${esc(retryId)}">Try again</button></p></div>`;
}

export const pill = (text, tone = "") =>
  `<span class="pill${tone ? ` pill-${tone}` : ""}">${esc(text)}</span>`;

/** Wire a form so edits mark the page dirty and submit calls handler. */
export function bindForm(selector, handler, root = document) {
  const form = $(selector, root);
  form.addEventListener("input", () => {
    ctx.dirty = true;
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await handler(values(form), form);
    } catch (error) {
      reportError(error);
    }
  });
  return form;
}
