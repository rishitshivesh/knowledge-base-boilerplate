import { ConfigError } from "../workspace.js";
import { EXIT_FAILURE } from "./args.js";

const CORRUPT_HINT =
  "Fix or remove the named file under local/, or run `node studio.js reset --yes` to start over (data/ is never touched).";
const MISSING_DEP_HINT =
  "A dependency is missing. Run `npm install` in the repository root (Node.js 22+).";

/** Print an actionable message and return the exit code. Never prints stack traces. */
export function reportFailure(ctx, opts, error) {
  let message;
  let hint = null;
  if (error instanceof ConfigError) {
    message = `Blocked: ${error.message}`;
    if (error.status === 422) hint = CORRUPT_HINT;
  } else if (error?.code === "ERR_MODULE_NOT_FOUND") {
    message = `Missing dependency: ${error.message.split("\n")[0]}`;
    hint = MISSING_DEP_HINT;
  } else {
    message = `Blocked: ${error?.message ?? String(error)}`;
  }
  if (opts?.json)
    ctx.err(
      JSON.stringify({ ok: false, error: message, ...(hint && { hint }) }),
    );
  else {
    ctx.err(message);
    if (hint) ctx.err(`hint: ${hint}`);
  }
  return EXIT_FAILURE;
}
