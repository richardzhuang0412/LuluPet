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
//
// v0.27 「连接方式升级」 (core/socket.js, docs/upgrade-compat.md §30): `GET /pairs/<id>/ws` (and /groups/) with
// `Upgrade: websocket` is passed straight through to the Durable Object, which accepts the client's socket with the
// Hibernation API. Then the Worker is out of the way: one Worker request per connection, each frame the client sends
// is 1/20 of a Durable Object request, frames to the client are free, and `{"op":"ping"}` is answered by the runtime
// (setWebSocketAutoResponse) without waking the object. Writes, reads and subscriptions all go over the socket;
// presence written over a socket is kept in the socket's attachment and reaches SQLite at most every 10 minutes.

import { createRelay, SqlStore, HOSTED_ID, PAIR_CODE } from "../../core/relay.js";
import { socketRoute, admitSocket, refusal, newSocketState, onFrame, onSocketGone, PING, PONG } from "../../core/socket.js";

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
    const route = socketRoute(url.pathname);
    if (route) {
      // v0.27: a client socket. Checked here so a bad one never costs a Durable Object request.
      if ((request.headers.get("upgrade") ?? "").toLowerCase() !== "websocket") return json(426, { error: "Upgrade Required" });
      if (!ids.test(route.id)) return refuseSocket({ status: 404 });
    } else if (!m || !ids.test(m[2])) return json(404, { error: "Not found" });
    const stub = env.PAIRS.get(env.PAIRS.idFromName(m[1] === "groups" ? `g:${m[2]}` : m[2]));
    if (route) {
      let res;
      try {
        const headers = new Headers(request.headers);
        headers.set("x-relay-ip", request.headers.get("cf-connecting-ip") ?? "?");
        res = await stub.fetch(new Request(request, { headers }));
      } catch (e) {
        res = unavailable(e);
      }
      if (res.status === 101) return res;
      return refuseSocket({ status: res.status, retryAfter: Number(res.headers.get("retry-after")) || null });
    }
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

/**
 * v0.27: a socket the relay does not take (unknown room, busy, over a limit, the object failed). A browser cannot read
 * the status of a refused upgrade, so the socket is accepted and closed at once with 4000 + status (core/socket.js).
 */
export function refuseSocket(answer) {
  const { code, reason } = refusal(answer);
  const [client, server] = Object.values(new WebSocketPair());
  server.accept();
  server.close(code, reason);
  return new Response(null, { status: 101, webSocket: client });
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
    // v0.27: `{"op":"ping"}` is answered by the runtime itself: a hibernated object is not woken and not billed.
    try { ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG)); } catch { /* older runtime */ }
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
      sockets: () => this.clientSockets(),
      // one object per room: the per-address new-room limit cannot be counted here (use a WAF rate limiting rule)
      limits: { newPairsPerHourPerIp: Number.POSITIVE_INFINITY },
    });
  }

  /** The Worker's SSE bridges (attachments without `ws: 1`). */
  socketSinks() {
    return this.ctx.getWebSockets().filter((ws) => this.handleOf(ws) === null).map((ws) => {
      const a = ws.deserializeAttachment() ?? {};
      return {
        segs: a.segs ?? [], q: a.q ?? null,
        send: (event, data) => { try { ws.send(JSON.stringify([event, data])); } catch { /* gone */ } },
        close: () => { try { ws.close(1000, "pair deleted"); } catch { /* gone */ } },
      };
    });
  }

  /**
   * v0.27: a client socket's handle for core/socket.js; its state is the attachment (kept across hibernation). One
   * handle per socket per wake-up of the object, so every change of the state goes through the same object.
   */
  handleOf(ws) {
    this.handles ??= new WeakMap();
    if (this.handles.has(ws)) return this.handles.get(ws);
    const a = ws.deserializeAttachment();
    const h = a?.ws === 1 ? {
      ws, state: a,
      save: () => { try { ws.serializeAttachment(h.state); } catch { /* closed */ } },
      send: (text) => { try { ws.send(text); } catch { /* gone */ } },
      close: (code, reason) => { try { ws.close(code, reason); } catch { /* gone */ } },
    } : null;
    this.handles.set(ws, h);
    return h;
  }
  clientSockets() {
    return this.ctx.getWebSockets().map((ws) => this.handleOf(ws)).filter((h) => h !== null && !h.gone);
  }
  ridOf(state) { return state.root === "groups" ? `g:${state.id}` : state.id; }

  async fetch(request) {
    const route = socketRoute(new URL(request.url).pathname);
    if (route && (request.headers.get("upgrade") ?? "").toLowerCase() === "websocket") {
      const ok = admitSocket(this.relay, route);
      if (!ok.rid) {
        return new Response(JSON.stringify({ error: ok.error }), {
          status: ok.status, headers: ok.retryAfter ? { "Retry-After": String(ok.retryAfter) } : {},
        });
      }
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment(newSocketState({ ...route, ip: request.headers.get("x-relay-ip") ?? "?", now: Date.now() }));
      return new Response(null, { status: 101, webSocket: client });
    }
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

  // SSE bridges: the Worker never sends on them, only closes them. Client sockets (v0.27): frames.
  async webSocketMessage(ws, message) {
    const h = this.handleOf(ws);
    if (!h || h.gone) return;
    const r = await onFrame(this.relay, this.ridOf(h.state), h, message);
    if (r?.close) { this.gone(ws); h.close(r.close.code, r.close.reason); }
    else if (r?.wrote) await this.armAlarm();
  }
  webSocketClose(ws, code) {
    this.gone(ws);
    try { ws.close(code === 1005 ? 1000 : code, "closed"); } catch { /* already closed */ }
  }
  webSocketError(ws) { this.gone(ws); }
  /** A client socket is gone: its held presence is stored (core/socket.js onSocketGone). */
  gone(ws) {
    const h = this.handleOf(ws);
    if (!h || h.gone) return;
    h.gone = true;
    onSocketGone(this.relay, this.ridOf(h.state), h);
    h.save();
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
