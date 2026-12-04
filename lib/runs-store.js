import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { redact } from "./runs-redact.js";
import { ConfigError, insideRoot, ROOT, readJson } from "./workspace.js";

const RUN_ID = /^run-[a-z0-9-]{8,64}$/;

export const hash = (text) => createHash("sha256").update(text).digest("hex");
export const sourceDir = (id) => `s-${hash(id).slice(0, 16)}`;
/** local/ may not resolve outside the workspace root (symlink escape). */
export function localDir(root) {
  const dir = path.join(root, "local");
  if (fs.existsSync(dir) && !insideRoot(root, dir))
    throw new ConfigError(
      "local/ resolves outside the workspace; refusing",
      400,
    );
  return dir;
}
export const runsDir = (root) => path.join(localDir(root), "runs");
export const runDir = (root, id) => path.join(runsDir(root), id);
export const checkpointFile = (root, id) =>
  path.join(localDir(root), "checkpoints", `${sourceDir(id)}.json`);
export const isRunId = (id) => typeof id === "string" && RUN_ID.test(id);

export function readRun(root, id) {
  if (!isRunId(id)) throw new ConfigError("Invalid run ID", 400);
  try {
    return readJson(path.join(runDir(root, id), "run.json"));
  } catch (error) {
    if (error.code === "ENOENT") throw new ConfigError("Run not found", 404);
    throw error;
  }
}

export function saveRun(root, run, io) {
  run.updated_at = new Date().toISOString();
  io.writeAtomic(
    path.join(runDir(root, run.id), "run.json"),
    `${JSON.stringify(run, null, 2)}\n`,
  );
}

export function appendLog(root, id, event, detail = {}, level = "info") {
  const dir = runDir(root, id);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const entry = redact({
    ts: new Date().toISOString(),
    level,
    event,
    ...detail,
  });
  fs.appendFileSync(path.join(dir, "log.jsonl"), `${JSON.stringify(entry)}\n`, {
    mode: 0o600,
  });
}

export function readLog(root, id, limit = 100) {
  if (!isRunId(id)) throw new ConfigError("Invalid run ID", 400);
  let text = "";
  try {
    text = fs.readFileSync(path.join(runDir(root, id), "log.jsonl"), "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const lines = text.split("\n").filter(Boolean).slice(-limit);
  return lines.flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
}

export function readCheckpoint(root, sourceId) {
  return readJson(checkpointFile(root, sourceId), null);
}

export function writeCheckpoint(root, sourceId, checkpoint, io) {
  io.writeAtomic(
    checkpointFile(root, sourceId),
    `${JSON.stringify(checkpoint, null, 2)}\n`,
  );
}

export function listRuns(root = ROOT) {
  const dir = runsDir(root);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter(isRunId)
    .flatMap((id) => {
      try {
        return [readJson(path.join(dir, id, "run.json"))];
      } catch {
        return [];
      }
    })
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
}
