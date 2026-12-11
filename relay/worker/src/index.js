// 噜噜中转 on Cloudflare: a stateless Worker in front, one SQLite-backed Durable Object per routing id behind it.
//
// Plain requests (GET / PUT / PATCH / POST / DELETE) are forwarded to the pair's Durable Object, which runs
// relay/core with its own SQLite database. Groups (/groups/<id>/…, docs/group-protocol.md) get one Durable Object
// per group too, named "g:<id>" so a group and a pair can never share an object.
//
// Streams: clients speak SSE (unchanged protocol). Holding an SSE response inside the Durable Object would keep it
// awake — billed by wall-clock GB-s — for as long as anyone has the app open. So the Worker holds the SSE response
// (Workers bill CPU time, not wall-clock) and connects to the Durable Object with a WebSocket that the object
// accepts through the Hibernation API: between messages the object can be evicted and costs nothing. The object
// sends ["put", {path, data}] / ["patch", …] frames; the Worker turns them into SSE events and adds keep-alives.
// (DESIGN §4.4; the hibernation billing of a Worker-held socket is the one thing to confirm on a real account.)

import { createRelay, SqlStore, HOSTED_ID, PAIR_CODE } from "../../core/relay.js";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, PUT, PATCH, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, If-Match, X-Firebase-ETag",
  "Access-Control-Expose-Headers": "ETag, Retry-After",   // v0.25.1: pages read Retry-After (core/retry.js); without this a browser hides it
  "Access-Control-Max-Age": "86400",   // v0.25.1 (was 600): Chromium keeps a preflight ≤ 2 h, Firefox ≤ 24 h
};
const SSE_HEADERS = { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", ...CORS };
// v0.25.1: 40 s (was 25 s). The Worker holds every SSE stream for hours and the Free plan counts CPU per request; a
// keep-alive costs a few µs, but fewer is better. Clients reconnect after 90 s of silence: two keep-alives still fit.
const KEEPALIVE_MS = 40_000;
const DAY_MS = 86_400_000;

const json = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...CORS },
});

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (url.pathname === "/" || url.pathname === "/_relay/health") return json(200, { ok: true, service: "lulupet-relay" });
    const m = /^\/(pairs|groups)\/([^/]+?)(?:\.json$|\/)/.exec(url.pathname);
    const ids = m?.[1] === "groups" || env.RELAY_MODE !== "compat" ? HOSTED_ID : PAIR_CODE;
    if (!m || !ids.test(m[2])) return json(404, { error: "Not found" });
    const stub = env.PAIRS.get(env.PAIRS.idFromName(m[1] === "groups" ? `g:${m[2]}` : m[2]));
    const headers = new Headers(request.headers);
    headers.set("x-relay-ip", request.headers.get("cf-connecting-ip") ?? "?");
    try {
      if (request.method === "GET" && (request.headers.get("accept") ?? "").includes("text/event-stream")) {
        headers.set("Upgrade", "websocket");
        return sseOverSocket(await stub.fetch(new Request(request.url, { headers })));
      }
      return await stub.fetch(new Request(request, { headers }));
    } catch (e) {
      return unavailable(e);
    }
  },
};

/**
 * v0.25.1: the Durable Object threw (over a free-tier limit — rows written, duration —, overloaded, being reset).
 * A 503 with Retry-After instead of a bare 500: clients ≥ 0.25.1 then wait (all their loops, core/retry.js) instead of
 * retrying at once. A daily limit only resets at 00:00 UTC, so those wait longer.
 */
export function unavailable(e) {
  const msg = String(e?.message ?? e ?? "");
  const daily = /exceeded|limit|quota/i.test(msg);
  const retryAfter = daily ? 1800 : 60;
  return new Response(JSON.stringify({ error: daily ? "Relay over its daily limit" : "Relay busy" }), {
    status: 503,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Retry-After": String(retryAfter), ...CORS },
  });
}

/** Durable Object answer (101 + WebSocket, or an error) → SSE response held by the Worker. */
function sseOverSocket(res) {
  const ws = res.webSocket;
  if (!ws) return res;   // 4xx from the object (too many streams, bad query, …): pass it on as it is
  ws.accept();
  const enc = new TextEncoder();
  let timer;
  const body = new ReadableStream({
    start(controller) {
      const send = (event, data) => {
        try { controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)); } catch { /* closed */ }
      };
      const end = () => {
        clearInterval(timer);
        try { controller.close(); } catch { /* closed */ }
      };
      ws.addEventListener("message", (e) => {
        const [event, data] = JSON.parse(e.data);
        send(event, data);
      });
      ws.addEventListener("close", end);
      ws.addEventListener("error", end);
      timer = setInterval(() => send("keep-alive", null), KEEPALIVE_MS);
    },
    cancel() {
      clearInterval(timer);
      try { ws.close(1000, "client gone"); } catch { /* closed */ }
    },
  });
  return new Response(body, { status: 200, headers: SSE_HEADERS });
}

/** One pair or one group (the class name stays PairRelay: renaming a Durable Object class needs a migration). Its
 * SQLite database holds only that room's rows. */
export class PairRelay {
  constructor(ctx, env) {
    this.ctx = ctx;
    const sql = ctx.storage.sql;
    const adapter = {
      all: (q, ...args) => sql.exec(q, ...args).toArray(),
      run: (q, ...args) => { sql.exec(q, ...args); },
      tx: (fn) => ctx.storage.transactionSync(fn),
    };
    this.relay = createRelay({
      store: new SqlStore(adapter),
      mode: env.RELAY_MODE === "compat" ? "compat" : "hosted",
      externalSinks: () => this.socketSinks(),
      // one object per room: the per-address new-room limit cannot be counted here (use a WAF rate limiting rule)
      limits: { newPairsPerHourPerIp: Number.POSITIVE_INFINITY },
    });
  }

  socketSinks() {
    return this.ctx.getWebSockets().map((ws) => {
      const a = ws.deserializeAttachment() ?? {};
      return {
        segs: a.segs ?? [], q: a.q ?? null,
        send: (event, data) => { try { ws.send(JSON.stringify([event, data])); } catch { /* gone */ } },
        close: () => { try { ws.close(1000, "pair deleted"); } catch { /* gone */ } },
      };
    });
  }

  async fetch(request) {
    if (request.headers.get("Upgrade") === "websocket") {
      const s = this.relay.checkStreamRequest(request);
      if (s.error) return s.error;
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ segs: s.segs, q: s.q });
      server.send(JSON.stringify(["put", { path: "/", data: s.snapshot }]));
      return new Response(null, { status: 101, webSocket: client });
    }
    const res = await this.relay.fetch(request, { ip: request.headers.get("x-relay-ip") ?? "?" });
    if (request.method !== "GET" && res.ok) await this.armAlarm();
    return res;
  }

  // Clients never send on the socket; the Worker only closes it.
  webSocketMessage() {}
  webSocketClose(ws, code) {
    try { ws.close(code === 1005 ? 1000 : code, "closed"); } catch { /* already closed */ }
  }

  /** Daily housekeeping of this pair (idle TTL, message retention) — DESIGN §4.3. */
  // v0.25.1: checked once per wake-up of the object, not on every write (each getAlarm is a storage read).
  async armAlarm() {
    if (this.alarmArmed) return;
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + DAY_MS);
    this.alarmArmed = true;
  }
  async alarm() {
    this.relay.housekeep(Date.now());
    if (this.relay.store.allPairs(1).length) {
      await this.ctx.storage.setAlarm(Date.now() + DAY_MS);
      this.alarmArmed = true;
    } else {
      await this.ctx.storage.deleteAll();
      this.alarmArmed = false;
    }
  }
}
