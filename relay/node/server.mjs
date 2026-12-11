#!/usr/bin/env node
// 噜噜中转, single-process Node server: relay/core over node:sqlite (built into Node ≥ 22.13; no npm dependencies).
//
//   node relay/node/server.mjs [--port 8787] [--host 127.0.0.1] [--db relay.sqlite] [--mode hosted|compat]
//                              [--any-id] [--reject]
//
//   --mode hosted   (default) 噜噜中转: routing ids /^[a-z2-7]{32}$/, end-to-end encrypted envelopes only
//   --mode compat   today's plaintext clients and 24-character pair codes (the rules of docs/firebase-setup.md):
//                   a self-hosted drop-in for Firebase, and what the client test suites run against
//   --any-id        accept any [A-Za-z0-9_-]{8,64} pair id (test pair codes)
//   --reject        every pair request gets 401 (like tools/fake_firebase.py --reject)
//   --db :memory:   (default) nothing is written to disk
//
// Put TLS in front (Caddy / nginx) and keep proxy buffering off for text/event-stream. Logs never contain pair
// ids, paths or bodies: one line of counters per minute.

import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import { createRelay, SqlStore } from "../core/relay.js";

export function sqliteAdapter(file = ":memory:") {
  const db = new DatabaseSync(file);
  if (file !== ":memory:") db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
  const cache = new Map();
  const stmt = (sql) => {
    let s = cache.get(sql);
    if (!s) { s = db.prepare(sql); cache.set(sql, s); }
    return s;
  };
  let depth = 0;
  return {
    db,
    all: (sql, ...args) => stmt(sql).all(...args),
    run: (sql, ...args) => { stmt(sql).run(...args); },
    tx(fn) {
      if (depth > 0) return fn();
      depth++;
      db.exec("BEGIN IMMEDIATE");
      try {
        const r = fn();
        db.exec("COMMIT");
        return r;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      } finally {
        depth--;
      }
    },
    close: () => db.close(),
  };
}

/** IncomingMessage → Request (body buffered; requests are small). */
async function toRequest(req, origin) {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
  let body;
  if (!["GET", "HEAD", "OPTIONS", "DELETE"].includes(req.method)) {
    const chunks = [];
    let n = 0;
    for await (const c of req) {
      n += c.length;
      if (n > 1_048_576) break;   // the core answers 413 for anything over its cap; stop reading here
      chunks.push(c);
    }
    body = Buffer.concat(chunks);
  }
  return new Request(new URL(req.url, origin), { method: req.method, headers, body });
}

async function sendResponse(res, response, req) {
  const headers = {};
  response.headers.forEach((v, k) => { headers[k] = v; });
  res.writeHead(response.status, headers);
  if (!response.body) return res.end();
  const reader = response.body.getReader();
  const stop = () => reader.cancel().catch(() => {});
  req.on("close", stop);
  res.on("close", stop);
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!res.write(value)) await new Promise((r) => res.once("drain", r));
    }
  } catch { /* client went away */ }
  res.end();
}

/** Starts the server; resolves {url, relay, close()}. */
export async function startRelay({
  port = 8787, host = "127.0.0.1", db = ":memory:", mode = "hosted", anyId = false, reject = false, limits = {},
  housekeepMs = 3_600_000, log = (s) => console.log(s),
} = {}) {
  const adapter = sqliteAdapter(db);
  const relay = createRelay({
    store: new SqlStore(adapter), mode, reject, limits,
    idPattern: anyId ? /^[A-Za-z0-9_-]{8,64}$/ : undefined,
  });
  const server = http.createServer(async (req, res) => {
    try {
      const request = await toRequest(req, `http://${req.headers.host ?? "relay"}`);
      const ip = (req.headers["x-forwarded-for"] ?? "").split(",")[0].trim() || req.socket.remoteAddress || "?";
      await sendResponse(res, await relay.fetch(request, { ip }), req);
    } catch (e) {
      log(`error: ${e?.message ?? e}`);
      // v0.25.1: 503 + Retry-After (like the Worker), so clients back off instead of retrying at once
      if (!res.headersSent) res.writeHead(503, { "Content-Type": "application/json", "Retry-After": "30", "Access-Control-Allow-Origin": "*", "Access-Control-Expose-Headers": "ETag, Retry-After" });
      res.end('{"error":"internal"}');
    }
  });
  server.keepAliveTimeout = 65_000;
  server.requestTimeout = 0;   // SSE responses live for hours
  await new Promise((resolve, reject_) => { server.once("error", reject_); server.listen(port, host, resolve); });
  const addr = server.address();
  const timers = [
    setInterval(() => { try { relay.housekeep(); } catch (e) { log(`housekeep: ${e.message}`); } }, housekeepMs),
    setInterval(() => log(`metrics ${JSON.stringify(relay.metrics())}`), 60_000),
  ];
  for (const t of timers) t.unref();
  return {
    url: `http://${addr.address}:${addr.port}`,
    relay,
    close: () => new Promise((resolve) => {
      for (const t of timers) clearInterval(t);
      for (const set of relay.streams.values()) for (const s of [...set]) s.close();
      server.closeAllConnections?.();
      server.close(() => { adapter.close(); resolve(); });
    }),
  };
}

const isMain = import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("relay/node/server.mjs");
if (isMain) {
  const args = process.argv.slice(2);
  const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
  const { url } = await startRelay({
    port: Number(opt("--port", 8787)), host: opt("--host", "127.0.0.1"), db: opt("--db", ":memory:"),
    mode: opt("--mode", "hosted"), anyId: args.includes("--any-id"), reject: args.includes("--reject"),
  });
  console.log(`lulupet relay on ${url} (mode ${opt("--mode", "hosted")}${args.includes("--reject") ? ", rejecting" : ""})`);
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(0));
}
