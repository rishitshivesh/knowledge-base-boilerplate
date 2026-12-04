import { createInterface } from "node:readline/promises";
import { EXIT_OK, USAGE } from "./args.js";

export const MENU_ITEMS = [
  ["1", "web", "Open interactive web studio"],
  ["2", "doctor", "Connection inventory"],
  ["3", "status", "Workspace status"],
  ["4", "sources", "Source status"],
  ["5", "runs list", "List runs"],
  ["6", "records list", "Browse approved records"],
  ["7", "prompt", "Generate collection prompt"],
  ["8", "validate", "Validate records"],
  ["9", "gitplan", "Read-only git diff plan"],
  ["0", "exit", "Exit (also q, quit or Ctrl+D)"],
];
const QUIT = new Set(["0", "q", "quit", "exit"]);

function render(ctx) {
  const rows = MENU_ITEMS.map(([key, , label]) => `  ${key}  ${label}`);
  return `\n${ctx.bold("KNOWLEDGE STUDIO")}\n${rows.join("\n")}`;
}

/**
 * Loop until the user quits or input ends. `execute(argv)` runs one
 * noninteractive command and returns its exit code; failures never end the loop.
 */
export async function menu(ctx, opts, execute) {
  if (!ctx.interactive || opts.json) {
    ctx.out(USAGE);
    ctx.out("\nNo interactive terminal; run an explicit command.");
    return EXIT_OK;
  }
  const rl = createInterface({ input: ctx.stdin, output: ctx.stdout });
  const lines = rl[Symbol.asyncIterator]();
  try {
    for (;;) {
      ctx.out(render(ctx));
      ctx.stdout.write("Select > ");
      const next = await lines.next();
      if (next.done) return EXIT_OK;
      const answer = next.value.trim().toLowerCase();
      if (!answer) continue;
      if (QUIT.has(answer)) return EXIT_OK;
      const item = MENU_ITEMS.find(
        ([key, name]) => key === answer || name === answer,
      );
      if (!item) {
        ctx.out(`Unknown selection: ${next.value.trim()}`);
        continue;
      }
      const argv = item[1].split(" ");
      if (item[1] === "web") {
        rl.close();
        return execute(argv);
      }
      await execute(argv);
    }
  } finally {
    rl.close();
  }
}
