import { validateRecords } from "../lib/validate.js";

try {
  const result = validateRecords();
  console.log(result.output);
  process.exitCode = result.ok ? 0 : 1;
} catch {
  console.error("Validation failed: unable to load schema or workspace.");
  process.exitCode = 1;
}
