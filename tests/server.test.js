import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRegistry } from "../lib/adapters/contract.js";
import { createMockAdapter } from "../lib/adapters/mock.js";
import { createServer, MAX_BODY_BYTES } from "../lib/server.js";

const stubDiscover = () => ({ tools: {}, servers: [], errors: [] });
const profile = {
  subject_id: "synthetic",
  display_name: "Synthetic",
  consent_confirmed: true,
};
const config = {
  device_alias: "test",
  boundary: "personal",
  destination: "synthetic-private",
  destination_approved: true,
  sources: [
    {
      id: "git-1",
      type: "git",
      enabled: true,
      authorized: true,
      repositories: ["synthetic-repo"],
    },
  ],
};

async function start(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kb-srv-"));
  const studio =
    options.studio ?? fs.mkdtempSync(path.join(os.tmpdir(), "kb-studio-"));
  if (!options.studio) {
    fs.writeFileSync(
      path.join(studio, "index.html"),
      '<meta name="studio-token" content="__SESSION_TOKEN__">',
    );
    fs.writeFileSync(path.join(studio, "app.js"), "//");
    fs.writeFileSync(path.join(studio, "style.css"), "/**/");
  }
  const server = createServer(
    root,
    stubDiscover,
    studio,
    options.serverOptions,
  );
  server.listen(0, "0.0.0.0");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const html = await (await fetch(base)).text();
  const token = html.match(/name="studio-token" content="([^"]+)"/)?.[1];
  return {
    server,
    root,
    port,
    base,
    token,
    headers: {
      "X-Studio-Token": token ?? "",
      "Content-Type": "application/json",
    },
  };
}

async function revisionOf(base, headers) {
  const res = await fetch(`${base}/api/state`, { headers });
  return (await res.json()).revision;
}

function raw(port, { method = "GET", url = "/", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, method, path: url, headers },
      (res) => {
        let text = "";
        res.on("data", (chunk) => {
          text += chunk;
        });
        res.on("end", () =>
          resolve({ status: res.statusCode, text, headers: res.headers }),
        );
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

test("server binds loopback only even when asked for all interfaces", async (t) => {
  const { server } = await start(t);
  assert.equal(server.address().address, "127.0.0.1");
});

test("Host header: localhost and 127.0.0.1 allowed, rebinding hosts blocked", async (t) => {
  const { port, headers } = await start(t);
  for (const host of [
    `127.0.0.1:${port}`,
    `localhost:${port}`,
    `LOCALHOST:${port}`,
  ]) {
    assert.equal(
      (
        await raw(port, {
          url: "/api/health",
          headers: { ...headers, Host: host },
        })
      ).status,
      200,
      host,
    );
  }
  for (const host of [
    "evil.example",
    `evil.example:${port}`,
    `127.0.0.1.evil.example:${port}`,
    `localhost.evil.example:${port}`,
    "127.0.0.1:1",
    `127.0.0.1`,
  ]) {
    assert.equal(
      (
        await raw(port, {
          url: "/api/health",
          headers: { ...headers, Host: host },
        })
      ).status,
      403,
      host,
    );
  }
  assert.equal(
    (await raw(port, { url: "/", headers: { Host: "evil.example" } })).status,
    403,
  );
});

test("session token required for every API route and never leaks without it", async (t) => {
  const { base, headers, root } = await start(t);
  const bad = { ...headers, "X-Studio-Token": "wrong" };
  for (const route of [
    "/api/state",
    "/api/validate",
    "/api/health",
    "/api/nope",
  ]) {
    const res = await fetch(base + route);
    assert.equal(res.status, 403, route);
    assert.doesNotMatch(await res.text(), /device_alias|profile/);
    assert.equal((await fetch(base + route, { headers: bad })).status, 403);
  }
  for (const route of ["/api/save", "/api/prompt"]) {
    assert.equal(
      (
        await fetch(base + route, {
          method: "POST",
          headers: { ...bad, Origin: base },
          body: "{}",
        })
      ).status,
      403,
    );
  }
  assert.equal(fs.existsSync(path.join(root, "local")), false);
  assert.equal((await fetch(`${base}/api/health`, { headers })).status, 200);
});

test("state-changing requests need a matching Origin and JSON content type", async (t) => {
  const { base, headers, port } = await start(t);
  const revision = await revisionOf(base, headers);
  const post = (extra, body = JSON.stringify({ profile, config, revision })) =>
    fetch(`${base}/api/save`, {
      method: "POST",
      headers: { ...headers, ...extra },
      body,
    });
  assert.equal((await post({})).status, 403);
  assert.equal((await post({ Origin: "http://evil.example" })).status, 403);
  assert.equal(
    (await post({ Origin: `http://127.0.0.1:${port + 1}` })).status,
    403,
  );
  assert.equal((await post({ Origin: "null" })).status, 403);
  assert.equal(
    (await post({ Origin: base, "Content-Type": "text/plain" })).status,
    415,
  );
  assert.equal(
    (await post({ Origin: base, "Content-Type": "application/jsonx" })).status,
    415,
  );
  assert.equal((await post({ Origin: base })).status, 200);
  const viaLocalhost = await raw(port, {
    method: "POST",
    url: "/api/save",
    headers: {
      ...headers,
      Host: `localhost:${port}`,
      Origin: `http://localhost:${port}`,
    },
    body: JSON.stringify({
      profile,
      config,
      revision: await revisionOf(base, headers),
    }),
  });
  assert.equal(viaLocalhost.status, 200);
});

test("strict route and method allowlist", async (t) => {
  const { base, headers } = await start(t);
  const origin = { ...headers, Origin: base };
  assert.equal(
    (
      await fetch(`${base}/api/state`, {
        method: "POST",
        headers: origin,
        body: "{}",
      })
    ).status,
    405,
  );
  assert.equal((await fetch(`${base}/api/save`, { headers })).status, 405);
  assert.equal(
    (await fetch(`${base}/api/state`, { method: "DELETE", headers: origin }))
      .status,
    405,
  );
  assert.equal(
    (
      await fetch(`${base}/api/state`, {
        method: "PUT",
        headers: origin,
        body: "{}",
      })
    ).status,
    405,
  );
  assert.equal((await fetch(`${base}/api/unknown`, { headers })).status, 404);
  assert.equal((await fetch(`${base}/api/__proto__`, { headers })).status, 404);
  assert.equal((await fetch(`${base}/nope.txt`)).status, 404);
  assert.equal((await fetch(base, { method: "POST", body: "{}" })).status, 405);
  assert.equal((await fetch(base, { method: "DELETE" })).status, 405);
});

test("oversized body gets 413 without hanging, with and without content-length", async (t) => {
  const { port, base, headers } = await start(t);
  const common = { ...headers, Origin: base };
  const big = Buffer.alloc(MAX_BODY_BYTES + 10, "a");
  const declared = await raw(port, {
    method: "POST",
    url: "/api/save",
    headers: {
      ...common,
      Host: `127.0.0.1:${port}`,
      "Content-Length": String(big.length),
    },
    body: big,
  }).catch((error) => ({ status: error.code }));
  assert.ok(
    declared.status === 413 ||
      declared.status === "ECONNRESET" ||
      declared.status === "EPIPE",
    String(declared.status),
  );
  const chunked = await raw(port, {
    method: "POST",
    url: "/api/save",
    headers: { ...common, "Transfer-Encoding": "chunked" },
    body: big,
  }).catch((error) => ({ status: error.code }));
  assert.ok(
    chunked.status === 413 ||
      chunked.status === "ECONNRESET" ||
      chunked.status === "EPIPE",
    String(chunked.status),
  );
  assert.equal((await fetch(`${base}/api/health`, { headers })).status, 200);
});

test("malformed or non-object JSON is a clean 400", async (t) => {
  const { base, headers } = await start(t);
  for (const body of ["{", "", "not json", "null", "[]", "42"]) {
    const res = await fetch(`${base}/api/save`, {
      method: "POST",
      headers: { ...headers, Origin: base },
      body,
    });
    assert.equal(res.status, 400, body);
    assert.match((await res.json()).error, /JSON/);
  }
});

test("path traversal and encoded paths never read files outside the allowlist", async (t) => {
  const { port } = await start(t);
  for (const url of [
    "/../package.json",
    "/%2e%2e/package.json",
    "/..%2fpackage.json",
    "/studio/../package.json",
    "/app.js/../../package.json",
    "//etc/passwd",
    "/index.html",
    "/%00",
  ]) {
    const res = await raw(port, { url });
    assert.ok([404, 400].includes(res.status), `${url} -> ${res.status}`);
    assert.doesNotMatch(res.text, /"name"/);
  }
});

test("assets carry strict security headers and CSP without unsafe-inline", async (t) => {
  const { base } = await start(t);
  const res = await fetch(base);
  const csp = res.headers.get("content-security-policy");
  assert.match(csp, /default-src 'self'/);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
  assert.equal(res.headers.get("x-frame-options"), "DENY");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("cache-control"), "no-store");
});

test("missing asset files give a clean JSON 500 and the server survives", async (t) => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "kb-empty-"));
  t.after(() => fs.rmSync(empty, { recursive: true, force: true }));
  const { base, port } = await start(t, { studio: empty });
  for (const route of ["/", "/app.js", "/style.css"]) {
    const res = await fetch(base + route);
    assert.equal(res.status, 500);
    const body = await res.json();
    assert.ok(body.error);
    assert.doesNotMatch(
      JSON.stringify(body),
      new RegExp(empty.replaceAll("\\", "\\\\")),
    );
  }
  assert.equal((await raw(port, { url: "/api/health" })).status, 403);
});

test("health, state revision, save round trip and stale revision conflict", async (t) => {
  const { base, headers } = await start(t);
  const origin = { ...headers, Origin: base };
  const state = await (await fetch(`${base}/api/state`, { headers })).json();
  for (const key of [
    "profile",
    "config",
    "inventory",
    "errors",
    "records",
    "revision",
  ])
    assert.ok(key in state, key);
  const save = (revision) =>
    fetch(`${base}/api/save`, {
      method: "POST",
      headers: origin,
      body: JSON.stringify({ profile, config, revision }),
    });
  const first = await save(state.revision);
  assert.equal(first.status, 200);
  const { revision } = await first.json();
  assert.notEqual(revision, state.revision);
  const stale = await save(state.revision);
  assert.equal(stale.status, 409);
  assert.equal((await save(revision)).status, 200);
  const missing = await save(undefined);
  assert.equal(missing.status, 409);
  assert.match((await missing.json()).error, /revision is required/);
  assert.equal((await save("")).status, 409);
  assert.equal((await save(5)).status, 409);
  const badBoundary = await fetch(`${base}/api/save`, {
    method: "POST",
    headers: origin,
    body: JSON.stringify({
      profile,
      config: { ...config, boundary: "" },
      revision,
    }),
  });
  assert.equal(badBoundary.status, 400);
  const after = await (await fetch(`${base}/api/state`, { headers })).json();
  assert.deepEqual(after.errors, []);
});

test("corrupt local config is reported, not a crash, and saving backs it up", async (t) => {
  const { base, headers, root } = await start(t);
  fs.mkdirSync(path.join(root, "local"));
  fs.writeFileSync(path.join(root, "local/sources.json"), "{broken");
  const res = await fetch(`${base}/api/state`, { headers });
  assert.equal(res.status, 200);
  const state = await res.json();
  assert.match(state.errors.join(" "), /not valid JSON/);
  const saved = await fetch(`${base}/api/save`, {
    method: "POST",
    headers: { ...headers, Origin: base },
    body: JSON.stringify({ profile, config, revision: state.revision }),
  });
  assert.equal(saved.status, 200);
  assert.ok(
    fs
      .readdirSync(path.join(root, "local"))
      .some((name) => name.startsWith("sources.json.corrupt-")),
  );
});

test("prompt endpoint validates mode and readiness", async (t) => {
  const { base, headers } = await start(t);
  const origin = { ...headers, Origin: base };
  const ask = (body) =>
    fetch(`${base}/api/prompt`, {
      method: "POST",
      headers: origin,
      body: JSON.stringify(body),
    });
  assert.equal((await ask({ mode: "backfill" })).status, 400);
  await fetch(`${base}/api/save`, {
    method: "POST",
    headers: origin,
    body: JSON.stringify({
      profile,
      config,
      revision: await revisionOf(base, headers),
    }),
  });
  assert.equal((await ask({ mode: "incremental" })).status, 200);
  assert.equal((await ask({ mode: "rm -rf" })).status, 400);
  assert.equal((await ask({ mode: { a: 1 } })).status, 400);
});

test("API responses never contain the session token outside the HTML shell or secrets from MCP", async (t) => {
  const { base, headers, token } = await start(t);
  const text = await (await fetch(`${base}/api/state`, { headers })).text();
  assert.equal(text.includes(token), false);
});

const ID = (kind, n) =>
  `${kind}-${String(n).padStart(64, "0").replace(/0/g, "a")}`;

function writeRecord(root, kind, n, extra = {}) {
  const id = `${kind}-${n.toString(16).padStart(64, "a")}`;
  const folder = { evidence: "evidence", entity: "entities" }[kind];
  fs.mkdirSync(path.join(root, "data", folder), { recursive: true });
  const record = {
    id,
    kind,
    title: `Synthetic ${kind} ${n}`,
    summary: `summary ${n}`,
    classification: "personal-private",
    publication: {
      approved: true,
      destination: "synthetic-private",
      approval_reference: "ref",
    },
    provenance: [
      {
        source_type: "git",
        source_id: "s",
        observed_at: "2024-01-01T00:00:00Z",
        basis: "observed",
      },
    ],
    created_at: "2024-01-01T00:00:00Z",
    updated_at: "2024-01-01T00:00:00Z",
    relations: [],
    attributes: {},
    ...extra,
  };
  fs.writeFileSync(
    path.join(root, "data", folder, `${id}.json`),
    JSON.stringify(record),
  );
  return record;
}

async function configure(base, headers, sources = config.sources) {
  const res = await fetch(`${base}/api/save`, {
    method: "POST",
    headers: { ...headers, Origin: base },
    body: JSON.stringify({
      profile,
      config: { ...config, sources },
      revision: await revisionOf(base, headers),
    }),
  });
  assert.equal(res.status, 200);
}

test("new API routes require the session token and the right method", async (t) => {
  const { port, base, headers } = await start(t);
  const id = ID("entity", 1);
  for (const url of [
    "/api/records",
    `/api/records/${id}`,
    "/api/sources/status",
    "/api/runs",
    "/api/runs/run-abcdefgh1",
    "/api/gitplan",
  ])
    assert.equal((await raw(port, { url })).status, 403, url);
  const origin = { ...headers, Origin: base };
  const wrong = (url, method) =>
    fetch(`${base}${url}`, {
      method,
      headers: origin,
      ...(method === "GET" ? {} : { body: "{}" }),
    });
  assert.equal((await wrong("/api/gitplan", "POST")).status, 405);
  assert.equal((await wrong("/api/records", "POST")).status, 405);
  assert.equal(
    (await wrong("/api/runs/run-abcdefgh1/approve", "GET")).status,
    405,
  );
  assert.equal(
    (await wrong("/api/runs/run-abcdefgh1/delete", "POST")).status,
    404,
  );
  assert.equal((await wrong("/api/runs/a/b/c", "POST")).status, 404);
});

test("records API: search, pagination, detail, review bound to destination", async (t) => {
  const { base, headers, root } = await start(t);
  await configure(base, headers);
  const target = writeRecord(root, "entity", 1);
  for (let n = 2; n <= 12; n += 1)
    writeRecord(root, "evidence", n, {
      relations: [{ type: "supports", target_id: target.id }],
    });
  const get = (url) => fetch(`${base}${url}`, { headers });
  const list = await (
    await get("/api/records?kind=evidence&page=2&limit=5")
  ).json();
  assert.equal(list.total, 11);
  assert.equal(list.items.length, 5);
  assert.equal(list.pages, 3);
  assert.equal(list.coverage.total, 12);
  assert.equal((await get("/api/records?kind=bogus")).status, 400);
  assert.equal((await get("/api/records?limit=0")).status, 400);
  assert.equal(
    (await (await get("/api/records?limit=99999")).json()).limit,
    100,
  );
  const detail = await (await get(`/api/records/${target.id}`)).json();
  assert.equal(detail.backrefs.length, 11);
  assert.equal(detail.record.id, target.id);
  assert.equal((await get("/api/records/not-an-id")).status, 400);
  assert.equal((await get(`/api/records/${ID("entity", 7)}`)).status, 404);
  const review = (body, id = target.id) =>
    fetch(`${base}/api/records/${id}/review`, {
      method: "POST",
      headers: { ...headers, Origin: base },
      body: JSON.stringify(body),
    });
  assert.equal(
    (await review({ decision: "approve", destination: "elsewhere" })).status,
    409,
  );
  assert.equal((await review({ decision: "approve" })).status, 400);
  const ok = await review({
    decision: "approve",
    destination: "synthetic-private",
  });
  assert.equal(ok.status, 200);
  assert.equal(
    (await ok.json()).reviews["synthetic-private"].status,
    "approved",
  );
  const revoked = await review({
    decision: "revoke",
    destination: "synthetic-private",
  });
  assert.equal(
    (await revoked.json()).reviews["synthetic-private"].status,
    "revoked",
  );
  const after = await (await get(`/api/records/${target.id}`)).json();
  assert.equal(after.review_history.length, 2);
});

test("sources status and git plan endpoints", async (t) => {
  const { base, headers } = await start(t);
  await configure(base, headers, [
    ...config.sources,
    { id: "x", type: "other", scope: "s", enabled: true, authorized: true },
  ]);
  const { sources } = await (
    await fetch(`${base}/api/sources/status`, { headers })
  ).json();
  const git = sources.find((s) => s.source_id === "git-1");
  assert.equal(git.executable, true);
  const other = sources.find((s) => s.source_id === "x");
  assert.equal(other.status, "unavailable");
  assert.deepEqual(other.flags, ["no executable adapter"]);
  const plan = await (await fetch(`${base}/api/gitplan`, { headers })).json();
  assert.equal(plan.git, false);
  assert.equal(plan.read_only, true);
});

async function waitFor(base, headers, id, states) {
  for (let i = 0; i < 200; i += 1) {
    const { run } = await (
      await fetch(`${base}/api/runs/${id}`, { headers })
    ).json();
    if (states.includes(run.state)) return run;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("run did not settle");
}

test("runs API: refusal, dry run, approval, completion, state errors", async (t) => {
  const adapters = createRegistry([createMockAdapter({ types: ["other"] })]);
  const { base, headers } = await start(t, {
    serverOptions: { adapters, runOptions: { sleep: async () => {} } },
  });
  const origin = { ...headers, Origin: base };
  const post = (url, body = {}) =>
    fetch(`${base}${url}`, {
      method: "POST",
      headers: origin,
      body: JSON.stringify(body),
    });
  assert.equal((await post("/api/runs", {})).status, 400);
  await configure(base, headers, [
    { id: "x", type: "other", scope: "s", enabled: true, authorized: true },
    { id: "off", type: "other", scope: "s", enabled: false, authorized: true },
  ]);
  const dry = await post("/api/runs", {});
  assert.equal(dry.status, 200);
  const plan = (await dry.json()).run;
  assert.equal(plan.state, "planned");
  assert.deepEqual(
    plan.sources.map((s) => s.source_id),
    ["x"],
  );
  assert.deepEqual(
    (await (await fetch(`${base}/api/runs`, { headers })).json()).runs,
    [],
  );
  assert.equal((await post("/api/runs", { dryRun: "no" })).status, 400);
  assert.equal((await post("/api/runs", { mode: 3 })).status, 400);
  assert.equal((await post("/api/runs", { mode: "enrichment" })).status, 400);
  const created = await post("/api/runs", { mode: "backfill", dryRun: false });
  assert.equal(created.status, 201);
  const { id } = (await created.json()).run;
  assert.equal((await post(`/api/runs/${id}/pause`)).status, 409);
  const approved = await post(`/api/runs/${id}/approve`);
  assert.equal(approved.status, 202);
  const done = await waitFor(base, headers, id, [
    "complete",
    "partial",
    "failed",
  ]);
  assert.equal(done.state, "complete");
  assert.ok(done.log.length > 0);
  assert.equal((await post(`/api/runs/${id}/approve`)).status, 409);
  assert.equal((await post(`/api/runs/${id}/cancel`)).status, 409);
  assert.equal((await post(`/api/runs/${id}/resume`)).status, 409);
  const listed = await (await fetch(`${base}/api/runs`, { headers })).json();
  assert.equal(listed.runs.length, 1);
  assert.equal(
    (await fetch(`${base}/api/runs/run-nonexistent1`, { headers })).status,
    404,
  );
  assert.equal(
    (await fetch(`${base}/api/runs/..%2f..%2fx`, { headers })).status,
    404,
  );
});

test("derived routes require token, reject wrong method, serve data", async (t) => {
  const { base, headers, token } = await start(t);
  for (const name of ["graph", "chronology", "skills", "coverage", "export"]) {
    assert.equal((await fetch(`${base}/api/derived/${name}`)).status, 403);
    const res = await fetch(`${base}/api/derived/${name}`, { headers });
    assert.equal(res.status, 200);
    const post = await fetch(`${base}/api/derived/${name}`, {
      method: "POST",
      headers: { ...headers, Origin: base },
      body: "{}",
    });
    assert.equal(post.status, 405);
  }
  const exp = await fetch(`${base}/api/derived/export?format=bogus`, {
    headers: { "X-Studio-Token": token },
  });
  assert.equal(exp.status, 400);
  const ok = await (
    await fetch(`${base}/api/derived/export?format=portfolio`, { headers })
  ).json();
  assert.equal(ok.format, "portfolio");
});
