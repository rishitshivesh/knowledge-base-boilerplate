import fs from "node:fs";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { jsonFiles, ROOT, readJson } from "./workspace.js";

export const LIMITS = Object.freeze({
  maxFiles: 50000,
  maxFileBytes: 1024 * 1024,
  maxMessages: 200,
  maxMessageLength: 300,
  timeoutMs: 20000,
});
const FOLDERS = {
  entities: "entity",
  evidence: "evidence",
  activity: "activity",
  insights: "insight",
};

function createCollector(limit) {
  const errors = [];
  const warnings = [];
  let dropped = 0;
  const push = (list, message) => {
    if (list.length >= limit) dropped += 1;
    else list.push(String(message).slice(0, LIMITS.maxMessageLength));
  };
  return {
    errors,
    warnings,
    error: (message) => push(errors, message),
    warn: (message) => push(warnings, message),
    finish() {
      if (dropped) errors.push(`${dropped} further message(s) omitted`);
    },
  };
}

function loadRecord(file, validate, ajv, sink, maxFileBytes) {
  const name = path.basename(file);
  let record;
  try {
    if (fs.statSync(file).size > maxFileBytes) {
      sink.error(`${name}: file exceeds ${maxFileBytes} bytes`);
      return null;
    }
    record = readJson(file);
  } catch {
    sink.error(`${name}: invalid or unreadable JSON`);
    return null;
  }
  if (!validate(record)) {
    sink.error(
      `${name}: ${ajv.errorsText(validate.errors, { dataVar: "record" })}`,
    );
    return null;
  }
  return record;
}

function checkIdentity(file, record, ids, sink) {
  const name = path.basename(file);
  if (ids.has(record.id)) sink.error(`Duplicate ID: ${record.id} (${name})`);
  if (name !== `${record.id}.json`) sink.error(`Filename mismatch: ${name}`);
  const folder = path.basename(path.dirname(file));
  if (
    FOLDERS[folder] !== record.kind ||
    !record.id.startsWith(`${record.kind}-`)
  )
    sink.error(`Kind mismatch: ${name}`);
}

function checkRelations(records, sink) {
  for (const [id, record] of records) {
    for (const rel of record.relations) {
      const target = records.get(rel.target_id);
      if (!target) sink.error(`${id}: unresolved reference ${rel.target_id}`);
      else if (
        record.classification === "public" &&
        target.classification !== "public"
      )
        sink.error(
          `${id}: public record references restricted record ${rel.target_id}`,
        );
      if (rel.target_id === id) sink.warn(`${id}: self reference`);
    }
    if (
      record.kind === "insight" &&
      !record.relations.some(
        (rel) => records.get(rel.target_id)?.kind === "evidence",
      )
    )
      sink.error(`${id}: insight requires evidence relation`);
  }
}

/**
 * Validate approved records. Pure in-process: no shell, no network.
 * @returns {{ok:boolean, errors:string[], warnings:string[], count:number, truncated:boolean, output:string}}
 */
export function validateRecords(root = ROOT, options = {}) {
  const limits = { ...LIMITS, ...options };
  const sink = createCollector(limits.maxMessages);
  const deadline = Date.now() + limits.timeoutMs;
  const ajv = new Ajv2020({ allErrors: true });
  addFormats(ajv);
  const validate = ajv.compile(
    readJson(path.join(ROOT, "schemas/record.schema.json")),
  );
  const records = new Map();
  let truncated = false;
  const files = jsonFiles(path.join(root, "data"), root);
  if (files.length > limits.maxFiles) {
    sink.error(
      `Too many record files (${files.length}); limit is ${limits.maxFiles}`,
    );
    truncated = true;
  }
  for (const file of files.slice(0, limits.maxFiles)) {
    if (Date.now() > deadline) {
      sink.error(
        `Validation timed out after ${limits.timeoutMs} ms; results are incomplete`,
      );
      truncated = true;
      break;
    }
    const record = loadRecord(file, validate, ajv, sink, limits.maxFileBytes);
    if (!record) continue;
    checkIdentity(file, record, records, sink);
    if (!records.has(record.id)) records.set(record.id, record);
  }
  if (!truncated) checkRelations(records, sink);
  sink.finish();
  const ok = sink.errors.length === 0;
  const note =
    "Manual classification, consent and destination review still required.";
  const output = ok
    ? `Validated ${records.size} records. ${note}`
    : sink.errors.join("\n");
  return {
    ok,
    errors: sink.errors,
    warnings: sink.warnings,
    count: records.size,
    truncated,
    output,
  };
}
