#!/usr/bin/env node
// Entry point only; the application lives in lib/cli/. Imports are dynamic so a
// missing dependency or old Node produces guidance instead of a stack trace.
const MIN_NODE = 22;

async function main() {
  if (Number(process.versions.node.split(".")[0]) < MIN_NODE) {
    console.error(
      `Knowledge Studio needs Node.js ${MIN_NODE}+ (found ${process.versions.node}). Upgrade Node and retry.`,
    );
    return 1;
  }
  let runCli;
  try {
    ({ runCli } = await import("./lib/cli/index.js"));
  } catch (error) {
    if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
    console.error(
      `Missing dependency: ${error.message.split("\n")[0]}\nRun \`npm install\` in the repository root, then retry.`,
    );
    return 1;
  }
  return runCli(process.argv.slice(2));
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    console.error(`Unexpected failure: ${error?.message ?? error}`);
    process.exitCode = 1;
  },
);
