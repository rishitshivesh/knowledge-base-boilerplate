import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { AdapterError } from "./contract.js";

const PAGE_SIZE = 100;
const GIT_TIMEOUT_MS = 60_000;
const FIELD = "\x1f";
const RECORD = "\x1e";
const LOG_FORMAT = ["%H", "%P", "%an", "%ae", "%aI", "%cn", "%ce", "%cI", "%s"]
  .join("%x1f")
  .concat("%x1e");
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const GIT_ENV = {
  GIT_TERMINAL_PROMPT: "0",
  GIT_OPTIONAL_LOCKS: "0",
  GIT_PAGER: "cat",
  LC_ALL: "C",
};

/** Run git with fixed args. No shell, read-only subcommands only. */
function runGit(cwd, args, { signal, gitBinary = "git" } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new AdapterError("fatal", "Aborted"));
    const child = spawn(gitBinary, args, {
      cwd,
      shell: false,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, ...GIT_ENV },
      stdio: ["ignore", "pipe", "pipe"],
      signal,
      timeout: GIT_TIMEOUT_MS,
    });
    const out = [];
    const err = [];
    child.stdout.on("data", (d) => out.push(d));
    child.stderr.on("data", (d) => err.push(d));
    child.on("error", (e) => {
      if (e.code === "ENOENT")
        return reject(new AdapterError("fatal", "git binary not found"));
      if (e.name === "AbortError")
        return reject(new AdapterError("fatal", "Aborted"));
      reject(new AdapterError("transient", `git failed to start: ${e.code}`));
    });
    child.on("close", (code) =>
      resolve({
        code,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      }),
    );
  });
}

const repoPath = (entry) => (typeof entry === "string" ? entry : entry?.path);

function normalizeAliases(list) {
  return new Set(
    (list ?? [])
      .filter((a) => typeof a === "string" && a.trim())
      .map((a) => a.trim().toLowerCase()),
  );
}

function parseCursor(cursor, count) {
  if (!cursor) return { repo: 0, skip: 0 };
  const m = /^(\d+):(\d+)$/.exec(cursor);
  if (!m || Number(m[1]) >= count)
    throw new AdapterError("fatal", "Invalid git cursor");
  return { repo: Number(m[1]), skip: Number(m[2]) };
}

function parseLog(stdout) {
  return stdout
    .split(RECORD)
    .map((r) => r.replace(/^\n/, ""))
    .filter(Boolean)
    .map((r) => {
      const [sha, parents, an, ae, ad, cn, ce, cd, ...subject] = r.split(FIELD);
      return {
        sha,
        parents: parents ? parents.split(" ") : [],
        author: [an, ae],
        authorDate: ad,
        committer: [cn, ce],
        committerDate: cd,
        subject: subject.join(FIELD),
      };
    });
}

const matches = (identity, aliases) =>
  identity.some((v) => v && aliases.has(v.trim().toLowerCase()));

function toItem(commit, namespace, aliases) {
  const isAuthor = matches(commit.author, aliases);
  const isCommitter = matches(commit.committer, aliases);
  const roles = [isAuthor && "author", isCommitter && "committer"].filter(
    Boolean,
  );
  const isMerge = commit.parents.length > 1;
  const observed = new Date(commit.authorDate).toISOString();
  return {
    id: `activity:${sha256(`${namespace}\n${commit.sha}`)}`,
    revision: 1,
    kind: "activity",
    title: commit.subject.slice(0, 200) || "(no subject)",
    summary: `${isMerge ? "Merge commit" : "Commit"} in a configured local Git repository. Role(s): ${roles.join(", ")}. Commit and line counts are not evidence of impact.`,
    observed_at: observed,
    classification: "restricted",
    publication: { approved: false },
    provenance: {
      source_type: "git",
      namespace,
      commit_sha: commit.sha,
      roles,
      author_matched: isAuthor,
      committer_matched: isCommitter,
      is_merge: isMerge,
      committed_at: new Date(commit.committerDate).toISOString(),
    },
  };
}

async function inspectRepo(dir, opts) {
  const top = await runGit(dir, ["rev-parse", "--is-inside-work-tree"], opts);
  if (top.code !== 0 || top.stdout.trim() !== "true") {
    const bare = await runGit(dir, ["rev-parse", "--is-bare-repository"], opts);
    if (bare.code !== 0 || bare.stdout.trim() !== "true")
      throw new AdapterError(
        "fatal",
        "Configured path is not a Git repository",
      );
  }
  const head = await runGit(dir, ["rev-parse", "--verify", "-q", "HEAD"], opts);
  const shallow = await runGit(
    dir,
    ["rev-parse", "--is-shallow-repository"],
    opts,
  );
  const roots =
    head.code === 0
      ? (
          await runGit(dir, ["rev-list", "--max-parents=0", "HEAD"], opts)
        ).stdout
          .split("\n")
          .filter(Boolean)
          .sort()
      : [];
  return {
    empty: head.code !== 0,
    shallow: shallow.stdout.trim() === "true",
    namespace: `git:${roots[0] ?? sha256(path.resolve(dir))}`,
  };
}

export function createGitAdapter({
  pageSize = PAGE_SIZE,
  identityAliases = [],
  gitBinary = "git",
} = {}) {
  return {
    id: "git",
    types: ["git"],
    capabilities: () => ({
      pagination: true,
      incremental: true,
      cancellation: true,
      rateLimit: null,
      maxRetries: 1,
      backoffBaseMs: 100,
    }),
    async collect({ source, since, cursor, signal } = {}) {
      const repos = (source?.repositories ?? []).map(repoPath);
      if (!repos.length || repos.some((r) => typeof r !== "string" || !r))
        throw new AdapterError("fatal", "No local repositories configured");
      const aliases = normalizeAliases([
        ...identityAliases,
        ...(source.identity_aliases ?? []),
      ]);
      if (!aliases.size)
        throw new AdapterError(
          "fatal",
          "identity_aliases required to attribute commits",
        );
      const pos = parseCursor(cursor, repos.length);
      const dir = path.resolve(repos[pos.repo]);
      if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory())
        throw new AdapterError("fatal", "Repository path does not exist");
      const opts = { signal, gitBinary };
      const info = await inspectRepo(dir, opts);
      const history = info.shallow
        ? {
            complete: false,
            reason: "incomplete_history: shallow repository clone",
          }
        : { complete: true };
      const lastRepo = pos.repo === repos.length - 1;
      if (info.empty)
        return {
          items: [],
          nextCursor: lastRepo ? null : `${pos.repo + 1}:0`,
          history,
        };
      const args = [
        "log",
        "--no-color",
        "--no-ext-diff",
        "--date-order",
        `--format=${LOG_FORMAT}`,
        `--skip=${pos.skip}`,
        `--max-count=${pageSize + 1}`,
      ];
      if (since) {
        const ms = Date.parse(since);
        if (Number.isNaN(ms))
          throw new AdapterError("fatal", "Invalid since timestamp");
        args.push(`--since=${Math.floor(ms / 1000)} +0000`);
      }
      args.push("HEAD", "--");
      const res = await runGit(dir, args, opts);
      if (res.code !== 0) throw new AdapterError("fatal", "git log failed");
      const commits = parseLog(res.stdout);
      const more = commits.length > pageSize;
      const items = commits
        .slice(0, pageSize)
        .map((c) => toItem(c, info.namespace, aliases))
        .filter(
          (i) => i.provenance.author_matched || i.provenance.committer_matched,
        );
      let nextCursor = null;
      if (more) nextCursor = `${pos.repo}:${pos.skip + pageSize}`;
      else if (!lastRepo) nextCursor = `${pos.repo + 1}:0`;
      return { items, nextCursor, history };
    },
  };
}

export const gitAdapter = createGitAdapter();
