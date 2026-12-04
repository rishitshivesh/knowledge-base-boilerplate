import fs from "node:fs";
import path from "node:path";
import { redact } from "../runs.js";
import {
  ConfigError,
  loadState,
  setConfig,
  writeAtomic,
} from "../workspace.js";
import { EXIT_OK, UsageError } from "./args.js";
import { emit } from "./context.js";

const MAX_IMPORT_BYTES = 1024 * 1024;
const REDACTED = "[redacted]";
export const RESET_TARGETS = [
  "local/profile.json",
  "local/sources.json",
  "local/reviews.json",
  "local/runs",
  "local/checkpoints",
];

const json = (v) => JSON.stringify(v, null, 2);

export function exportConfig(ctx, opts) {
  const state = loadState(ctx.root);
  if (state.problems.length)
    throw new ConfigError(
      `Cannot export unreadable configuration: ${state.problems.join("; ")}`,
      422,
    );
  const payload = redact({
    schema_version: state.config.schema_version,
    note: "Sanitized export. Credentials are never exported; authorizations are reset on import.",
    profile: state.profile,
    config: state.config,
  });
  if (!opts.out) {
    ctx.out(json(payload));
    return EXIT_OK;
  }
  const target = path.resolve(opts.out);
  if (fs.existsSync(target) && !opts.force)
    throw new UsageError(`${opts.out} exists; pass --force to overwrite it`);
  writeAtomic(target, `${json(payload)}\n`);
  emit(ctx, opts, { ok: true, file: target }, () => `Exported to ${target}`);
  return EXIT_OK;
}

function readImport(file) {
  let raw;
  try {
    const stat = fs.statSync(file);
    if (stat.size > MAX_IMPORT_BYTES)
      throw new ConfigError("Import file is larger than 1 MB", 400);
    raw = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    throw new ConfigError(
      `Cannot read ${file}: ${error.code ?? error.message}`,
      400,
    );
  }
  if (raw.includes(REDACTED))
    throw new ConfigError(
      `Import contains ${REDACTED} placeholders; restore the real values or remove those fields`,
      400,
    );
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ConfigError(`${file} is not valid JSON`, 400);
  }
  const plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  if (!plain(parsed) || !plain(parsed.profile) || !plain(parsed.config))
    throw new ConfigError(
      'Import must be a JSON object with "profile" and "config" objects (see `config export`)',
      400,
    );
  return parsed;
}

/** Imported authorization and consent are never trusted; they must be re-confirmed on this device. */
function withoutAuthorizations({ profile, config }) {
  return {
    profile: { ...profile, consent_confirmed: false },
    config: {
      ...config,
      destination_approved: false,
      auto_push: false,
      sources: (config.sources ?? []).map((s) => ({ ...s, authorized: false })),
    },
  };
}

function diffObjects(before, after) {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys]
    .filter((k) => k !== "sources" && k !== "schema_version")
    .filter((k) => json(before[k]) !== json(after[k]))
    .sort();
}

function preview(current, next) {
  const byId = (c) => new Map((c.sources ?? []).map((s) => [s.id, s]));
  const a = byId(current.config);
  const b = byId(next.config);
  return {
    profile_fields_changed: diffObjects(current.profile, next.profile),
    config_fields_changed: diffObjects(current.config, next.config),
    sources_added: [...b.keys()].filter((k) => !a.has(k)),
    sources_removed: [...a.keys()].filter((k) => !b.has(k)),
    sources_changed: [...b.keys()].filter(
      (k) => a.has(k) && json(a.get(k)) !== json(b.get(k)),
    ),
    authorizations_reset: true,
  };
}

export function importConfig(ctx, opts) {
  const [file] = opts.args;
  const next = withoutAuthorizations(readImport(path.resolve(file)));
  const current = loadState(ctx.root);
  const changes = preview(current, next);
  if (opts.apply) setConfig(next, ctx.root);
  const result = { applied: opts.apply, ...changes };
  emit(ctx, opts, result, () =>
    [
      opts.apply
        ? "Imported configuration."
        : "Preview only (nothing written); pass --apply to import.",
      `  profile fields changed: ${changes.profile_fields_changed.join(", ") || "none"}`,
      `  config fields changed: ${changes.config_fields_changed.join(", ") || "none"}`,
      `  sources added: ${changes.sources_added.join(", ") || "none"}`,
      `  sources removed: ${changes.sources_removed.join(", ") || "none"}`,
      `  sources changed: ${changes.sources_changed.join(", ") || "none"}`,
      "  consent, destination approval and source authorization are reset; re-confirm them in Studio.",
    ].join("\n"),
  );
  return EXIT_OK;
}

export function reset(ctx, opts) {
  if (!opts.yes)
    throw new UsageError(
      `reset deletes: ${RESET_TARGETS.join(", ")} (data/ is untouched). Re-run with --yes to confirm.`,
    );
  const removed = RESET_TARGETS.filter((rel) =>
    fs.existsSync(path.join(ctx.root, rel)),
  );
  for (const rel of removed)
    fs.rmSync(path.join(ctx.root, rel), { recursive: true, force: true });
  emit(ctx, opts, { ok: true, removed }, () =>
    removed.length ? `Removed: ${removed.join(", ")}` : "Nothing to reset.",
  );
  return EXIT_OK;
}
