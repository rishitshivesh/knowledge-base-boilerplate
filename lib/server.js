import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { ROOT, config, profile, check, records, prompt, setConfig } from "./workspace.js";
import { inventory } from "./discovery.js";
import { validateRecords } from "./validate.js";

export function createServer(root = ROOT, discover = () => inventory(root)) {
  const token = randomBytes(32).toString("hex");
  const assets = {
    "/": ["index.html", "text/html; charset=utf-8"],
    "/app.js": ["app.js", "text/javascript; charset=utf-8"],
    "/style.css": ["style.css", "text/css; charset=utf-8"],
  };
  const server = http.createServer(async (req, res) => {
    const send = (code, body, type = "application/json; charset=utf-8") => {
      res.writeHead(code, {
        "Content-Type": type, "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      });
      res.end(body);
    };
    const json = (code, value) => send(code, JSON.stringify(value));
    const host = "127.0.0.1:" + server.address().port;
    if (req.headers.host !== host) return json(403, { error: "Invalid host" });
    const route = (req.url || "").split("?")[0];
    try {
      if (req.method === "GET" && Object.hasOwn(assets, route)) {
        const [name, type] = assets[route];
        let content = fs.readFileSync(path.join(ROOT, "studio", name), "utf8");
        if (route === "/") content = content.replace("__SESSION_TOKEN__", token);
        return send(200, content, type);
      }
      if (req.headers["x-studio-token"] !== token) return json(403, { error: "Unauthorized" });
      if (req.method === "GET") {
        if (route === "/api/state") {
          const c = config(root), p = profile(root);
          return json(200, { profile: p, config: c, inventory: discover(), errors: check(c, p), records: records(root) });
        }
        if (route === "/api/validate") return json(200, validateRecords(root));
        return json(404, { error: "Unknown route" });
      }
      if (req.method !== "POST") return json(405, { error: "Unsupported method" });
      if (req.headers.origin !== "http://" + host) return json(403, { error: "Unauthorized origin" });
      if (!req.headers["content-type"]?.startsWith("application/json")) return json(415, { error: "JSON required" });
      if (Number(req.headers["content-length"] || 0) > 1000000) return json(413, { error: "Request too large" });
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 1000000) {
          json(413, { error: "Request too large" });
          return;
        }
        chunks.push(chunk);
      }
      let data;
      try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return json(400, { error: "Invalid JSON" }); }
      try {
        if (route === "/api/save") {
          setConfig(data, root);
          return json(200, { saved: true });
        }
        if (route === "/api/prompt") return json(200, { prompt: prompt(data.mode || "backfill", root) });
        return json(404, { error: "Unknown route" });
      } catch (error) {
        if (error.code) return json(500, { error: "Local operation failed" });
        return json(400, { error: error.message });
      }
    } catch {
      if (!res.headersSent) return json(500, { error: "Unable to read workspace; inspect local configuration" });
      res.end();
    }
  });
  server.requestTimeout = 30000;
  server.headersTimeout = 10000;
  return server;
}
