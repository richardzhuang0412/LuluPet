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
//   --no-ws         v0.27: refuse WebSocket upgrades (like a proxy that blocks them; clients fall back to SSE + REST)
//   --metrics-every MS   how often the counters line is logged (default 60 s; e2e scripts read it)
//   --vapid-file F  v0.30 (§40): send Web Push to the pages' subscriptions with this key pair (JSON {publicKey,
//                   privateKey, subject} as written by scripts/relay_push_setup.sh; or the env vars VAPID_PUBLIC_KEY,
//                   VAPID_PRIVATE_KEY, VAPID_SUBJECT). Hosted mode only. Without a key nothing is pushed.
//   --stats-token-file F §38: daily aggregate statistics on, readable at GET /_relay/stats with this bearer token
//                   (or the env var LULU_RELAY_STATS_TOKEN). Without a token nothing is counted.
//
// Put TLS in front (Caddy / nginx) and keep proxy buffering off for text/event-stream. Logs never contain pair
// ids, paths or bodies: one line of counters per minute.

import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import { createRelay, SqlStore, THROTTLE_HEADER } from "../core/relay.js";
import { handleUpgrade } from "./ws.mjs";
import { readFileSync } from "node:fs";
import {
  StatsCollector, StatsStore, sealBatch, socketBatch, describeRequest, recordRequest, clientOfRequest, tokenMatches, bearer, prehash, STATS_PATH, FLUSH_MS,
} from "../core/stats.js";
import { FeedbackStore, feedbackRoute, FEEDBACK_CORS, FEEDBACK_LIMITS } from "../core/feedback.js";
import { PushSender, vapidFromEnv } from "../core/push.js";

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
  housekeepMs = 3_600_000, log = (s) => console.log(s), ws = true, now, metricsMs = 60_000,
  statsToken = process.env.LULU_RELAY_STATS_TOKEN || null, statsFlushMs = FLUSH_MS,
  vapid = vapidFromEnv(process.env), pushFetch, pushCoalesceMs,
} = {}) {
  const adapter = sqliteAdapter(db);
  const clock = now ?? (() => Date.now());
  // §38: aggregate statistics only when a token to read them is configured (core/stats.js; never ids, IPs or content).
  const stats = statsToken ? {
    store: new StatsStore(adapter, { now: clock }),
    collector: new StatsCollector({ now: clock, flushMs: statsFlushMs }),
    pending: Promise.resolve(),
  } : null;
  // §38 「意见反馈」 (core/feedback.js): same database, same daily salt; on with the statistics
  if (stats) stats.feedback = new FeedbackStore(adapter, { now: clock, keyOf: (d) => stats.store.keyOf(d) });
  const ingest = (raw) => {
    if (!stats || !raw) return stats?.pending;
    stats.pending = stats.pending.then(async () => { await stats.store.ingest(await sealBatch(raw)); })
      .catch((e) => log(`stats: ${e?.message ?? e}`));
    return stats.pending;
  };
  const flushStats = () => (stats ? ingest(stats.collector.take()) : null);
  const relay = createRelay({
    store: new SqlStore(adapter), mode, reject, limits, ...(now ? { now } : {}),
    idPattern: anyId ? /^[A-Za-z0-9_-]{8,64}$/ : undefined,
    statsSink: stats ? ingest : null,
  });
  // v0.30 (§40): Web Push from the relay (hosted pairs only; the push service is `pushFetch` in tests)
  const push = vapid && mode === "hosted" ? PushSender.attach(relay, {
    vapid, ...(pushFetch ? { fetch: pushFetch } : {}), ...(now ? { now } : {}), ...(pushCoalesceMs !== undefined ? { coalesceMs: pushCoalesceMs } : {}),
    statsSink: stats ? ingest : null, log,
  }) : null;
  // v0.27: what the hosted relay is billed for, counted the Node way (docs/upgrade-compat.md §30): every HTTP request
  // (= a Worker request + a Durable Object request), every socket upgrade (= one of each), every frame received
  // (= 1/20 of a Durable Object request).
  const counters = { http: 0, upgrades: 0, frames: 0 };
  const upgraded = new Set();
  const server = http.createServer(async (req, res) => {
    counters.http++;
    try {
      const request = await toRequest(req, `http://${req.headers.host ?? "relay"}`);
      const url = new URL(request.url);
      if (url.pathname === STATS_PATH) return await sendResponse(res, await statsAnswer(request, url), req);
      const ip = (req.headers["x-forwarded-for"] ?? "").split(",")[0].trim() || req.socket.remoteAddress || "?";
      if (request.method !== "OPTIONS" && feedbackRoute(url.pathname) !== null) return await sendResponse(res, await feedbackAnswer(request, url, ip), req);
      const seen = stats ? await describeRequest(request, url) : null;
      const response = await relay.fetch(request, { ip });
      if (seen) {
        recordRequest(stats.collector, seen, response.status, { throttle: response.headers.get(THROTTLE_HEADER) });
        if (stats.collector.due()) flushStats();
      }
      await sendResponse(res, response, req);
    } catch (e) {
      log(`error: ${e?.message ?? e}`);
      // v0.25.1: 503 + Retry-After (like the Worker), so clients back off instead of retrying at once
      if (!res.headersSent) res.writeHead(503, { "Content-Type": "application/json", "Retry-After": "30", "Access-Control-Allow-Origin": "*", "Access-Control-Expose-Headers": "ETag, Retry-After" });
      res.end('{"error":"internal"}');
    }
  });
  /** §38: GET /_relay/stats — 404 (like any unknown path) unless statistics are on and the bearer token matches. */
  async function statsAnswer(request, url) {
    const notFound = new Response('{"error":"Not found"}', { status: 404, headers: { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*" } });
    if (!stats || request.method !== "GET" || !(await tokenMatches(bearer(request.headers.get("authorization")), statsToken))) return notFound;
    await flushStats();
    const { status, body } = stats.store.query(url.searchParams, clock());
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
  }

  /** §38 「意见反馈」: POST (anyone, rate-limited), GET / DELETE (bearer token); otherwise the ordinary 404. */
  async function feedbackAnswer(request, url, ip) {
    const id = feedbackRoute(url.pathname);
    const reply = (status, body, headers = {}) => new Response(JSON.stringify(body), {
      status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
    });
    const notFound = () => reply(404, { error: "Not found" }, { "Access-Control-Allow-Origin": "*" });
    if (!stats) return notFound();
    if (request.method === "POST" && id === "") {
      if (Number(request.headers.get("content-length") ?? 0) > FEEDBACK_LIMITS.maxBody) return reply(413, { error: "too large" }, FEEDBACK_CORS);
      const a = await stats.feedback.submit(await request.text(), { sender: ip && ip !== "?" ? await prehash("ip", ip) : null });
      return reply(a.status, a.body, { ...FEEDBACK_CORS, ...a.headers });
    }
    if (!(await tokenMatches(bearer(request.headers.get("authorization")), statsToken))) return notFound();
    if (request.method === "GET" && id === "") { const a = stats.feedback.list(url.searchParams); return reply(a.status, a.body); }
    if (request.method === "DELETE" && id) { const a = stats.feedback.remove(id); return reply(a.status, a.body); }
    return notFound();
  }

  server.on("upgrade", (req, sock, head) => {
    const ip = (req.headers["x-forwarded-for"] ?? "").split(",")[0].trim() || req.socket.remoteAddress || "?";
    sock.on("error", () => {});
    upgraded.add(sock);
    sock.on("close", () => upgraded.delete(sock));
    // §38: the upgrade itself is counted here (ws.open), its frames in the socket's state (core/socket.js)
    const client = stats ? clientOfRequest({ get: (k) => req.headers[k] ?? null }, new URL(req.url, "http://relay")) : null;
    const onOpen = stats ? (status) => {
      const path = new URL(req.url, "http://relay").pathname;
      const m = /^\/(pairs|groups)\/([^/]+)\/ws$/.exec(path);
      recordRequest(stats.collector, { section: m?.[1] ?? "-", client, kind: m ? "ws.open" : "invalid", room: m ? `${m[1]}/${m[2]}` : null, device: null }, status);
    } : null;
    if (!ws) { onOpen?.(403); sock.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"); return; }
    handleUpgrade(relay, req, sock, head, { ip, counters, log, client, onOpen });
  });
  server.keepAliveTimeout = 65_000;
  server.requestTimeout = 0;   // SSE responses live for hours
  await new Promise((resolve, reject_) => { server.once("error", reject_); server.listen(port, host, resolve); });
  const addr = server.address();
  const timers = [
    setInterval(() => { try { relay.housekeep(); } catch (e) { log(`housekeep: ${e.message}`); } }, housekeepMs),
    setInterval(() => log(`metrics ${JSON.stringify({ ...relay.metrics(), ...counters })}`), metricsMs),
  ];
  if (stats) {
    timers.push(setInterval(() => { if (stats.collector.due()) flushStats(); }, Math.max(1000, Math.min(statsFlushMs, 60_000))));
    timers.push(setInterval(() => { try { stats.store.purge(); stats.feedback.purge(); } catch (e) { log(`stats purge: ${e.message}`); } }, 3_600_000));
  }
  for (const t of timers) t.unref();
  return {
    url: `http://${addr.address}:${addr.port}`,
    relay,
    push,
    counters,
    stats: stats ? { store: stats.store, feedback: stats.feedback, flush: async () => { await flushStats(); await stats.pending; } } : null,
    close: () => new Promise((resolve) => {
      for (const t of timers) clearInterval(t);
      for (const set of relay.streams.values()) for (const s of [...set]) s.close();
      // v0.27 (VM test): store the presence the sockets hold before going (their own close events come after the
      // database is closed); without this a restart served values up to 10 minutes old until the next keep-alive.
      for (const [rid, set] of relay.socketsByRoom) for (const h of set) { try { relay.flushSocket(rid, h); } catch (e) { log(`flush: ${e?.message ?? e}`); } }
      for (const set of relay.socketsByRoom.values()) for (const h of [...set]) h.close(1001, "going away");
      for (const s of upgraded) s.destroy();
      server.closeAllConnections?.();
      // §38: the sockets' counters (their close events come after this) and the last minute's go into the store first
      if (stats) for (const [, set] of relay.socketsByRoom) for (const h of set) ingest(socketBatch(h.state));
      Promise.resolve(flushStats()).then(() => stats?.pending).finally(() => server.close(() => { adapter.close(); resolve(); }));
    }),
  };
}

/** {publicKey, privateKey, subject} (relay-vapid.json) → the env var names vapidFromEnv reads. */
const vapidEnv = (j) => ({ VAPID_PUBLIC_KEY: j?.publicKey, VAPID_PRIVATE_KEY: j?.privateKey, VAPID_SUBJECT: j?.subject });

const isMain = import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("relay/node/server.mjs");
if (isMain) {
  const args = process.argv.slice(2);
  const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
  const tokenFile = opt("--stats-token-file", null);
  const { url, close } = await startRelay({
    port: Number(opt("--port", 8787)), host: opt("--host", "127.0.0.1"), db: opt("--db", ":memory:"),
    mode: opt("--mode", "hosted"), anyId: args.includes("--any-id"), reject: args.includes("--reject"),
    ws: !args.includes("--no-ws"), metricsMs: Number(opt("--metrics-every", 60_000)),
    ...(tokenFile ? { statsToken: readFileSync(tokenFile, "utf8").trim() } : {}),
    ...(opt("--vapid-file", null) ? { vapid: vapidFromEnv(vapidEnv(JSON.parse(readFileSync(opt("--vapid-file"), "utf8")))) } : {}),
  });
  console.log(`lulupet relay on ${url} (mode ${opt("--mode", "hosted")}${args.includes("--reject") ? ", rejecting" : ""})`);
  // A clean stop stores the presence held by open sockets (close() above); a second signal or 3 s = exit anyway.
  let stopping = false;
  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
      if (stopping) process.exit(0);
      stopping = true;
      setTimeout(() => process.exit(0), 3000).unref();
      close().finally(() => process.exit(0));
    });
  }
}
