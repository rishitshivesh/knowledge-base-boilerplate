import { validateRecords } from "../lib/validate.js";

try {
  const root = process.env.STUDIO_ROOT || undefined;
  const result = validateRecords(root);
  console.log(result.output);
  for (const warning of result.warnings) console.warn(`warning: ${warning}`);
  process.exitCode = result.ok ? 0 : 1;
} catch {
  console.error("Validation failed: unable to load schema or workspace.");
  process.exitCode = 1;
}
