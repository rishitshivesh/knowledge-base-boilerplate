import { spawn } from "node:child_process";
import { ROOT } from "./workspace.js";

export const GIT_TIMEOUT_MS = 10000;
export const GIT_MAX_OUTPUT = 4 * 1024 * 1024;
const DATA = "data/";
// Fixed, read-only argument lists. Nothing from a request ever reaches git.
const COMMANDS = {
  inside: ["rev-parse", "--is-inside-work-tree"],
  branch: ["rev-parse", "--abbrev-ref", "HEAD"],
  status: ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
  unstaged: ["diff", "--numstat", "-z", "--no-ext-diff"],
  staged: ["diff", "--cached", "--numstat", "-z", "--no-ext-diff"],
};

/** Spawn git with fixed args, no shell, bounded time and output. Injectable for tests. */
export function runGit(
  args,
  cwd,
  { timeoutMs = GIT_TIMEOUT_MS, maxOutput = GIT_MAX_OUTPUT } = {},
) {
  return new Promise((resolve) => {
    const child = spawn(
      "git",
      ["--no-pager", "-c", "core.quotepath=off", ...args],
      {
        cwd,
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          GIT_OPTIONAL_LOCKS: "0",
          GIT_TERMINAL_PROMPT: "0",
          GIT_PAGER: "cat",
        },
      },
    );
    const chunks = [];
    let size = 0;
    let truncated = false;
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxOutput) {
        truncated = true;
        child.kill("SIGKILL");
      } else chunks.push(chunk);
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolve({ code: -1, stdout: "", truncated, missing: true });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        code,
        stdout: Buffer.concat(chunks).toString("utf8"),
        truncated,
      });
    });
  });
}

const statusName = (code) =>
  ({
    M: "modified",
    A: "added",
    D: "deleted",
    R: "renamed",
    C: "copied",
    T: "type-changed",
    U: "unmerged",
    "?": "untracked",
  })[code] ?? "changed";

export function parseStatus(text) {
  const parts = text.split("\0").filter((p) => p.length);
  const entries = [];
  for (let i = 0; i < parts.length; i += 1) {
    const x = parts[i][0];
    const y = parts[i][1];
    const file = parts[i].slice(3);
    let from = null;
    if (x === "R" || x === "C") {
      from = parts[i + 1] ?? null;
      i += 1;
    }
    entries.push({ x, y, path: file, from });
  }
  return entries;
}

export function parseNumstat(text) {
  const parts = text.split("\0");
  const stats = new Map();
  for (let i = 0; i < parts.length; i += 1) {
    const match = /^(\d+|-)\t(\d+|-)\t(.*)$/.exec(parts[i]);
    if (!match) continue;
    let file = match[3];
    if (file === "") {
      file = parts[i + 2] ?? "";
      i += 2;
    }
    stats.set(file, {
      additions: match[1] === "-" ? null : Number(match[1]),
      deletions: match[2] === "-" ? null : Number(match[2]),
    });
  }
  return stats;
}

const norm = (p) => p.replaceAll("\\", "/");
const inData = (p) => norm(p).startsWith(DATA);
const RUNTIME = /^(local|state)\//;

/** Read-only reviewed-diff plan. Never stages, commits, pushes, or contacts a remote. */
export async function gitPlan(root = ROOT, run = runGit) {
  const inside = await run(COMMANDS.inside, root);
  if (inside.missing)
    return { git: false, reason: "git executable not found", read_only: true };
  if (inside.code !== 0 || inside.stdout.trim() !== "true")
    return { git: false, reason: "not a git work tree", read_only: true };
  const [branch, status, unstaged, staged] = await Promise.all(
    ["branch", "status", "unstaged", "staged"].map((k) =>
      run(COMMANDS[k], root),
    ),
  );
  if (status.code !== 0)
    return { git: false, reason: "git status failed", read_only: true };
  const unstat = parseNumstat(unstaged.stdout);
  const stat = parseNumstat(staged.stdout);
  const out = {
    git: true,
    read_only: true,
    branch: branch.code === 0 ? branch.stdout.trim() : null,
    data: { staged: [], unstaged: [], untracked: [] },
    outside_data: [],
    flags: [],
    truncated: [status, unstaged, staged].some((r) => r.truncated),
  };
  for (const e of parseStatus(status.stdout)) {
    const p = norm(e.path);
    if (e.x === "?" && e.y === "?") {
      if (inData(p)) out.data.untracked.push({ path: p, status: "untracked" });
      else
        out.outside_data.push({
          path: p,
          area: "untracked",
          status: "untracked",
        });
      continue;
    }
    if (e.x !== " ") {
      const row = {
        path: p,
        status: statusName(e.x),
        ...(stat.get(e.path) ?? {}),
      };
      if (inData(p)) out.data.staged.push(row);
      else
        out.outside_data.push({ path: p, area: "staged", status: row.status });
    }
    if (e.y !== " ") {
      const row = {
        path: p,
        status: statusName(e.y),
        ...(unstat.get(e.path) ?? {}),
      };
      if (inData(p)) out.data.unstaged.push(row);
      else
        out.outside_data.push({
          path: p,
          area: "unstaged",
          status: row.status,
        });
    }
  }
  for (const o of out.outside_data) {
    if (RUNTIME.test(o.path) && o.area === "staged")
      out.flags.push(`restricted runtime path staged: ${o.path}`);
  }
  if (out.outside_data.length)
    out.flags.push(
      `${out.outside_data.length} changed path(s) outside data/ are not part of the knowledge diff`,
    );
  if (out.data.staged.length && out.data.unstaged.length)
    out.flags.push(
      "data/ has both staged and unstaged changes; review before committing",
    );
  if (out.truncated) out.flags.push("git output truncated; plan is incomplete");
  const count = (a) => a.length;
  out.summary = {
    staged: count(out.data.staged),
    unstaged: count(out.data.unstaged),
    untracked: count(out.data.untracked),
    outside_data: count(out.outside_data),
  };
  out.review_required = true;
  out.note =
    "Read-only plan. Studio never commits or pushes; review the diff and push manually with explicit approval.";
  return out;
}
