import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { ROOT, jsonFiles, readJson } from "./workspace.js";

export function validateRecords(root = ROOT) {
  const ajv = new Ajv2020({ allErrors: true });
  addFormats(ajv);
  const validate = ajv.compile(readJson(path.join(ROOT, "schemas/record.schema.json")));
  const records = new Map(), errors = [];
  const folders = { entities: "entity", evidence: "evidence", activity: "activity", insights: "insight" };
  for (const file of jsonFiles(path.join(root, "data"))) {
    const name = path.basename(file);
    try {
      const record = readJson(file);
      if (!validate(record)) {
        errors.push(name + ": " + ajv.errorsText(validate.errors));
        continue;
      }
      const id = record.id;
      if (records.has(id)) errors.push("Duplicate ID: " + id);
      if (name !== id + ".json") errors.push("Filename mismatch: " + name);
      if (folders[path.basename(path.dirname(file))] !== record.kind || !id.startsWith(record.kind + "-")) errors.push("Kind mismatch: " + name);
      records.set(id, record);
    } catch { errors.push(name + ": invalid or unreadable JSON"); }
  }
  for (const [id, record] of records) {
    for (const rel of record.relations) {
      if (!records.has(rel.target_id)) errors.push(id + ": unresolved reference " + rel.target_id);
    }
    if (record.kind === "insight" && !record.relations.some((rel) => records.get(rel.target_id)?.kind === "evidence")) errors.push(id + ": insight requires evidence relation");
  }
  return {
    ok: errors.length === 0,
    output: errors.length ? errors.join("\n").slice(0, 12000) : "Validated " + records.size + " records. Manual classification, consent and destination review still required.",
  };
}
