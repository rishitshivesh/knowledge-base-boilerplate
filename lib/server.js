import { randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { createRegistry } from "./adapters/contract.js";
import { defaultAdapters } from "./adapters/index.js";
import {
  buildChronology,
  buildCoverage,
  buildExport,
  buildGraph,
  buildSkills,
} from "./derived.js";
import { inventory } from "./discovery.js";
import { gitPlan } from "./gitplan.js";
import {
  coverage,
  recordDetail,
  reviewRecord,
  searchRecords,
} from "./records.js";
import { createRunManager } from "./runs.js";
import { sourceStatuses } from "./sourcestatus.js";
import { validateRecords } from "./validate.js";
import {
  ConfigError,
  check,
  loadState,
  prompt,
  ROOT,
  records,
  SCHEMA_VERSION,
  setConfig,
} from "./workspace.js";

export const MAX_BODY_BYTES = 1000000;
const LOOPBACK = "127.0.0.1";
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const ASSETS = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/style.css", ["style.css", "text/css; charset=utf-8"]],
  ...[
    "util",
    "sources",
    "wizard",
    "portability",
    "collection",
    "knowledge",
    "insights",
  ].map((name) => [
    `/${name}.js`,
    [`${name}.js`, "text/javascript; charset=utf-8"],
  ]),
]);
const ID_SEGMENT = "([A-Za-z0-9_-]{1,80})";
// [method, pattern, handler name]. Unknown shapes are 404; wrong method is 405.
const API_ROUTES = [
  ["GET", /^\/api\/health$/, "health"],
  ["GET", /^\/api\/state$/, "state"],
  ["GET", /^\/api\/validate$/, "validate"],
  ["POST", /^\/api\/save$/, "save"],
  ["POST", /^\/api\/prompt$/, "prompt"],
  ["GET", /^\/api\/records$/, "records"],
  ["GET", new RegExp(`^/api/records/${ID_SEGMENT}$`), "record"],
  ["POST", new RegExp(`^/api/records/${ID_SEGMENT}/review$`), "review"],
  ["GET", /^\/api\/sources\/status$/, "sourceStatus"],
  ["GET", /^\/api\/runs$/, "runs"],
  ["POST", /^\/api\/runs$/, "runCreate"],
  ["GET", new RegExp(`^/api/runs/${ID_SEGMENT}$`), "run"],
  [
    "POST",
    new RegExp(`^/api/runs/${ID_SEGMENT}/(approve|pause|cancel|resume)$`),
    "runAction",
  ],
  ["GET", /^\/api\/gitplan$/, "gitplan"],
  ["GET", /^\/api\/derived\/graph$/, "derivedGraph"],
  ["GET", /^\/api\/derived\/chronology$/, "derivedChronology"],
  ["GET", /^\/api\/derived\/skills$/, "derivedSkills"],
  ["GET", /^\/api\/derived\/coverage$/, "derivedCoverage"],
  ["GET", /^\/api\/derived\/export$/, "derivedExport"],
];

function matchApi(route, method) {
  const methods = new Set();
  for (const [m, pattern, name] of API_ROUTES) {
    const match = pattern.exec(route);
    if (!match) continue;
    methods.add(m);
    if (m === method) return { name, params: match.slice(1), methods };
  }
  return { name: null, params: [], methods };
}

class BodyTooLarge extends Error {}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        req.pause();
        reject(new BodyTooLarge());
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
    req.on("aborted", () => reject(new Error("aborted")));
  });
}

function sameToken(actual, expected) {
  if (typeof actual !== "string") return false;
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createServer(
  root = ROOT,
  discover = () => inventory(root),
  studioDir = path.join(ROOT, "studio"),
  options = {},
) {
  const adapters = options.adapters ?? createRegistry(defaultAdapters());
  const runs =
    options.runs ??
    createRunManager({ root, adapters, ...(options.runOptions ?? {}) });
  runs.recover();
  function runBody(data) {
    if (data.mode !== undefined && typeof data.mode !== "string")
      throw new ConfigError("Invalid collection mode", 400);
    if (data.dryRun !== undefined && typeof data.dryRun !== "boolean")
      throw new ConfigError("dryRun must be a boolean", 400);
    return { mode: data.mode ?? "backfill", dryRun: data.dryRun ?? true };
  }

  const handlers = {
    health: () => [200, { ok: true, schema_version: SCHEMA_VERSION }],
    validate: () => [200, validateRecords(root)],
    state: () => {
      const state = loadState(root);
      return [
        200,
        {
          profile: state.profile,
          config: state.config,
          revision: state.revision,
          inventory: discover(),
          errors: [...state.problems, ...check(state.config, state.profile)],
          records: records(root),
        },
      ];
    },
    save: (_p, _q, data) => {
      if (typeof data.revision !== "string" || !data.revision)
        throw new ConfigError(
          "revision is required; reload the configuration before saving",
          409,
        );
      const saved = setConfig(
        {
          profile: data.profile,
          config: data.config,
          revision: data.revision,
        },
        root,
      );
      return [200, { saved: true, revision: saved.revision }];
    },
    prompt: (_p, _q, data) => {
      if (data.mode !== undefined && typeof data.mode !== "string")
        throw new ConfigError("Invalid collection mode", 400);
      return [200, { prompt: prompt(data.mode ?? "backfill", root) }];
    },
    records: (_p, query) => {
      const result = searchRecords(root, Object.fromEntries(query));
      return [200, { ...result, coverage: coverage(root) }];
    },
    record: ([id]) => [200, recordDetail(root, id)],
    review: ([id], _q, data) => [
      200,
      reviewRecord(root, id, {
        decision: data.decision,
        destination: data.destination,
        note: data.note,
      }),
    ],
    sourceStatus: () => [200, { sources: sourceStatuses(root, adapters) }],
    runs: () => [200, { runs: runs.list() }],
    runCreate: (_p, _q, data) => {
      const body = runBody(data);
      const run = runs.create(body);
      return [body.dryRun ? 200 : 201, { run }];
    },
    run: ([id]) => [200, { run: runs.get(id) }],
    runAction: async ([id, action]) => [
      action === "approve" || action === "resume" ? 202 : 200,
      { run: await runs[action](id) },
    ],
    derivedGraph: () => [200, buildGraph(root)],
    derivedChronology: () => [200, buildChronology(root)],
    derivedSkills: () => [200, buildSkills(root)],
    derivedCoverage: () => [200, buildCoverage(root)],
    derivedExport: (_p, query) => [
      200,
      buildExport(root, query.get("format") ?? "resume"),
    ],
    gitplan: async () => [200, await gitPlan(root)],
  };

  const token = randomBytes(32).toString("hex");
  const server = http.createServer(async (req, res) => {
    const send = (
      code,
      body,
      type = "application/json; charset=utf-8",
      extra = {},
    ) => {
      res.writeHead(code, {
        "Content-Type": type,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "no-referrer",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Content-Security-Policy": CSP,
        ...extra,
      });
      res.end(body);
    };
    const json = (code, value, extra) =>
      send(code, JSON.stringify(value), undefined, extra);
    try {
      const port = server.address().port;
      const hosts = new Set([`${LOOPBACK}:${port}`, `localhost:${port}`]);
      const host = String(req.headers.host || "").toLowerCase();
      if (!hosts.has(host)) return json(403, { error: "Invalid host" });
      const origin = req.headers.origin;
      if (origin !== undefined && origin !== `http://${host}`)
        return json(403, { error: "Unauthorized origin" });
      const route = (req.url || "").split("?")[0];
      if (!route.startsWith("/api/")) {
        if (!ASSETS.has(route)) return json(404, { error: "Unknown route" });
        if (req.method !== "GET")
          return json(405, { error: "Unsupported method" }, { Allow: "GET" });
        const [name, type] = ASSETS.get(route);
        let content = await fs.readFile(path.join(studioDir, name), "utf8");
        if (route === "/")
          content = content.replace("__SESSION_TOKEN__", () => token);
        return send(200, content, type);
      }
      if (!sameToken(req.headers["x-studio-token"], token))
        return json(403, { error: "Unauthorized" });
      const query = new URL(req.url || "/", "http://local").searchParams;
      const match = matchApi(route, req.method);
      if (!match.methods.size) return json(404, { error: "Unknown route" });
      if (!match.name) {
        const allow = [...match.methods].join(", ");
        return json(405, { error: "Unsupported method" }, { Allow: allow });
      }
      if (req.method === "GET") return dispatch(match, query, {});
      if (origin === undefined)
        return json(403, { error: "Unauthorized origin" });
      if (
        !/^application\/json\s*(;|$)/i.test(req.headers["content-type"] || "")
      )
        return json(415, { error: "JSON required" });
      if (Number(req.headers["content-length"] || 0) > MAX_BODY_BYTES)
        return tooLarge();
      let body;
      try {
        body = await readBody(req);
      } catch (error) {
        if (error instanceof BodyTooLarge) return tooLarge();
        return json(400, { error: "Unable to read request body" });
      }
      let data;
      try {
        data = JSON.parse(body.toString("utf8"));
      } catch {
        return json(400, { error: "Invalid JSON" });
      }
      if (data === null || typeof data !== "object" || Array.isArray(data))
        return json(400, { error: "JSON object required" });
      return dispatch(match, query, data);
    } catch {
      if (!res.headersSent)
        return json(500, {
          error: "Unable to read workspace; inspect local configuration",
        });
      res.end();
    }

    function tooLarge() {
      res.once("finish", () => req.destroy());
      return json(413, { error: "Request too large" }, { Connection: "close" });
    }

    async function dispatch({ name, params }, query, data) {
      try {
        return json(...(await handlers[name](params, query, data)));
      } catch (error) {
        if (error instanceof ConfigError)
          return json(error.status, { error: error.message });
        if (error.code) return json(500, { error: "Local operation failed" });
        return json(400, { error: error.message });
      }
    }
  });
  const listen = server.listen.bind(server);
  server.listen = (port = 0, ...rest) =>
    listen(
      port,
      LOOPBACK,
      rest.find((arg) => typeof arg === "function"),
    );
  server.runs = runs;
  server.requestTimeout = 30000;
  server.headersTimeout = 10000;
  return server;
}
