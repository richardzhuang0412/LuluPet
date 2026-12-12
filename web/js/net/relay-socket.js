// v0.27 「连接方式升级」: one WebSocket per room on 噜噜中转 (`<relay>/<pairs|groups>/<id>/ws`, relay/core/socket.js,
// docs/upgrade-compat.md §30), carrying the room's requests and streams. Same design as the Mac (LuluSync/RoomSocket):
// it sits below firebase.js as a `fetch` and an `EventSource` — a request becomes a frame and its ack a Response with the
// same status / ETag / Retry-After, a stream becomes a subscription with the same `put` / `patch` events — so the gate
// (core/retry.js), every loop's back-off, link.js and 「没发出去 · 重发」 behave exactly as over REST + SSE.
//
// Falls back by itself: for the rest of the page when the relay has no sockets or a proxy blocks them (the socket
// fails to open twice while `GET /_relay/health` answers), and for a while (1 s … 60 s, jittered) after any other
// failed open; a request that cannot use the socket meanwhile goes over REST, and keepalive requests (the pagehide
// sign-off) always do. A refusal (close 4000 + status) is the server's answer, e.g. 429 + Retry-After.

export const SOCKET_TIMING = Object.freeze({
  openTimeoutMs: 10_000,
  restAfterMs: 3_000,      // a request does not wait longer than this for a socket that is still opening: REST instead
  pingAfterMs: 60_000,     // nothing heard for this long → '{"op":"ping"}' (answered by the relay runtime, not billed)
  pongTimeoutMs: 15_000,   // … and nothing within this → the socket is dead
  keepAliveEveryMs: 20_000, // a subscription gets a local `keep-alive` at most this often while the socket is heard
  idleCloseMs: 120_000,    // no subscription and nothing pending for this long → close
  tickMs: 5_000,
  backoffMinMs: 1_000,
  backoffMaxMs: 60_000,
  blockedAfter: 2,         // failed opens in a row while the relay's health check answers → REST + SSE for the page
});
export const PING = '{"op":"ping"}';

const trimBase = (databaseURL) => String(databaseURL ?? "").trim().replace(/\/+$/, "");
/** `http(s)://host` → its server key (the gate's key, lower case). */
const serverKey = (databaseURL) => trimBase(databaseURL).toLowerCase();

/** `<relay>/<root>/<id>/ws` with ws / wss; null when the address is not http(s). */
export function socketURL(databaseURL, root, id) {
  const base = trimBase(databaseURL);
  if (!/^https?:\/\/[^/?#]+$/i.test(base)) return null;
  return base.replace(/^http/i, "ws") + `/${root}/${encodeURIComponent(id)}/ws`;
}

// §38 statistics (v0.29.1): the page names its platform + version when it opens a socket (`?c=windows-0.29.1`), so
// the relay's daily counts tell versions apart. Nothing else: no device, pair or person. A query parameter, not a
// header: a browser cannot put headers on a WebSocket, and a custom header on fetch() would cost a CORS preflight.
// REST requests carry nothing extra (the relay goes by their User-Agent).
let webVersion = null;
/** The web page's own version (version.json, read by ui/version.js); the apps' bridge knows theirs. */
export function setClientVersion(v) { webVersion = v ?? null; }
/** "<platform>-<x.y.z>" of this page (windows / linux / android / ios from the app's bridge, else web); null when the
 * version is not known yet. */
export function clientTag(g = globalThis) {
  const d = g?.luluDesktop?.isDesktop ? g.luluDesktop : null;
  const platform = d ? (["linux", "android", "ios"].includes(d.platform) ? d.platform : "windows") : "web";
  const m = /^v?(\d{1,4}\.\d{1,4}\.\d{1,4})(?![\d.])/.exec(String((d ? d.version : webVersion) ?? "").trim());
  return m ? `${platform}-${m[1]}` : null;
}
/** The socket URL with `?c=<clientTag>` (unchanged when there is no tag). */
export function withClientTag(url, tag = clientTag()) {
  return tag ? `${url}${String(url).includes("?") ? "&" : "?"}c=${encodeURIComponent(tag)}` : url;
}

/** A REST URL of this room (firebase.js buildURL) → {path, query} of a frame; null for anything else. */
export function routeOf(url, databaseURL, root, id) {
  const prefix = `${trimBase(databaseURL)}/${root}/${encodeURIComponent(id)}`;
  const s = String(url);
  if (!s.startsWith(prefix)) return null;
  let rest = s.slice(prefix.length);
  let query = "";
  const q = rest.indexOf("?");
  if (q >= 0) { query = rest.slice(q + 1); rest = rest.slice(0, q); }
  if (!rest.endsWith(".json")) return null;
  rest = rest.slice(0, -5);
  if (rest !== "" && !rest.startsWith("/")) return null;
  let path;
  try { path = rest.split("/").filter(Boolean).map(decodeURIComponent).join("/"); } catch { return null; }
  return { path, query };
}

/** A client frame (fields in a fixed order; the relay does not care). */
export function clientFrame(op, id, { path, query, body, ifMatch, etag, sub } = {}) {
  const f = { op, id };
  if (sub !== undefined) f.sub = sub;
  if (path !== undefined) f.path = path;
  if (query) f.query = query;
  if (body !== undefined) f.body = body;
  if (ifMatch) f.ifMatch = ifMatch;
  if (etag) f.etag = true;
  return JSON.stringify(f);
}

/** A relay frame → {kind: "ack", id, status, body, etag, retryAfter} | {kind: "event", sub, ev, data} | {kind: "pong"} | null. */
export function parseServerFrame(text) {
  let f;
  try { f = JSON.parse(text); } catch { return null; }
  if (!f || typeof f !== "object") return null;
  if (f.op === "pong") return { kind: "pong" };
  if (Number.isSafeInteger(f.id) && Number.isInteger(f.status)) {
    return { kind: "ack", id: f.id, status: f.status, body: f.body ?? null, etag: f.etag ?? null, retryAfter: f.retryAfter ?? null };
  }
  if (Number.isSafeInteger(f.sub) && typeof f.ev === "string") return { kind: "event", sub: f.sub, ev: f.ev, data: f.data ?? null };
  return null;
}

/** Close code 4000 + status (the relay refused the socket) → {status, retryAfter}; null for any other close. */
export function refusalOf(code, reason) {
  if (!(code >= 4000 && code <= 4999)) return null;
  let retryAfter = null;
  try { retryAfter = JSON.parse(reason || "{}")?.retryAfter ?? null; } catch { /* no reason */ }
  return { status: code - 4000, retryAfter: Number.isFinite(retryAfter) ? retryAfter : null };
}

// ---- pages: one socket per room, one fallback decision per server ----

const fallback = new Set();        // server keys on REST + SSE for this page
const rooms = new Set();           // every RoomSocket of this page (a fallback decision is told to all of a server's)
const failedWhileUp = new Map();   // server key → failed opens in a row while the health check answered
const pools = new WeakMap();       // WebSocket implementation → Map(socket URL → RoomSocket)

/** Whether this page talks to `databaseURL` over REST + SSE only (tests, diagnostics). */
export const isFallback = (databaseURL) => fallback.has(serverKey(databaseURL));
/** Tests: forget every decision. */
export function resetSockets() {
  fallback.clear();
  failedWhileUp.clear();
}

/** `server` is on REST + SSE from now on: its rooms whose socket had been up tell their channels (onBack). */
function fallBack(server) {
  fallback.add(server);
  for (const r of rooms) if (r.server === server) r.fellBack();
}

/**
 * {fetch, EventSource} for firebase.js: over the room's socket, else the given REST ones. `WebSocket` = the
 * implementation (the page's own, or a test's).
 */
export function socketTransport({ databaseURL, root, id, WebSocket: WSImpl, fetch: restFetch, EventSource: RestES, timing = {}, sched }) {
  const url = socketURL(databaseURL, root, id);
  if (!url || typeof WSImpl !== "function") return { fetch: restFetch, EventSource: RestES };
  let pool = pools.get(WSImpl);
  if (!pool) { pool = new Map(); pools.set(WSImpl, pool); }
  let rs = pool.get(url);
  if (!rs) {
    rs = new RoomSocket({ url, databaseURL, root, id, WebSocket: WSImpl, restFetch, timing, sched });
    pool.set(url, rs);
  }
  const room = rs;
  function SocketEventSource(u) {
    if (fallback.has(room.server) || !routeOf(u, databaseURL, root, id)) return new RestES(u);
    return new SubscriptionSource(room, u, RestES);
  }
  return {
    socket: room,
    fetch: (u, init = {}) => room.fetch(u, init),
    EventSource: SocketEventSource,
  };
}

class UseREST extends Error {}

export class RoomSocket {
  constructor({ url, databaseURL, root, id, WebSocket: WSImpl, restFetch, timing, sched }) {
    this.url = url;
    this.databaseURL = databaseURL;
    this.root = root;
    this.id = id;
    this.server = serverKey(databaseURL);
    this.WS = WSImpl;
    this.restFetch = restFetch;
    this.t = { ...SOCKET_TIMING, ...timing };
    this.sched = sched ?? { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (h) => clearTimeout(h), now: () => Date.now() };
    this.ws = null;
    this.opening = null;
    this.nextId = 1;
    this.pending = new Map();   // frame id → {resolve, reject}
    this.subs = new Map();      // sub id → SubscriptionSource
    this.backoffMs = this.t.backoffMinMs;
    this.notBefore = 0;
    this.stats = { opened: 0, failedOpens: 0, frames: 0, pings: 0, viaREST: 0 };
    // v0.27.1: when the socket went down unexpectedly (null = up / never opened / closed on purpose) and who wants to
    // know that it is back (the channels write presence at once: a relay / Durable Object restart may have lost it).
    this.downSince = null;
    this.backListeners = new Set();
    rooms.add(this);
  }

  /**
   * v0.27.1: `fn(downSince)` when this room's socket opens again after it went down, or when the room switched to
   * REST + SSE after its socket had been up. Not for the first open. Returns the unsubscribe function.
   */
  onBack(fn) {
    this.backListeners.add(fn);
    return () => this.backListeners.delete(fn);
  }

  back() {
    const was = this.downSince;
    if (was == null) return;
    this.downSince = null;
    for (const fn of [...this.backListeners]) { try { fn(was); } catch (e) { console.error(e); } }
  }

  /** The server went to REST + SSE for the page. */
  fellBack() { this.back(); }

  takeId() { return this.nextId++; }

  /** firebase.js's fetch for this room. */
  async fetch(u, init = {}) {
    const route = routeOf(u, this.databaseURL, this.root, this.id);
    if (init.keepalive || !route || fallback.has(this.server)) return this.rest(u, init);
    try {
      // A socket that is slow to open (a proxy that holds the upgrade) must not hold requests up: REST after a moment.
      let timer;
      const slow = new Promise((_, reject) => { timer = this.sched.setTimeout(() => reject(new UseREST()), this.t.restAfterMs); });
      const opening = this.ensureOpen();
      opening.catch(() => {});   // settled later, for the next request; this one may have gone over REST already
      try { await Promise.race([opening, slow]); } finally { this.sched.clearTimeout(timer); }
    } catch (e) {
      if (e instanceof UseREST) return this.rest(u, init);
      throw e;
    }
    const method = String(init.method ?? "GET").toUpperCase();
    const headers = lowerHeaders(init.headers);
    const op = method.toLowerCase();
    const id = this.takeId();
    const frame = clientFrame(op, id, {
      path: route.path, query: route.query,
      body: init.body !== undefined && init.body !== null ? JSON.parse(init.body) : undefined,
      ifMatch: headers["if-match"], etag: headers["x-firebase-etag"] === "true",
    });
    const ack = await this.call(id, frame, init.signal);
    const h = {};
    if (ack.etag) h.ETag = ack.etag;
    if (ack.retryAfter != null) h["Retry-After"] = String(ack.retryAfter);
    h["Content-Type"] = "application/json";
    return new Response(JSON.stringify(ack.body ?? null), { status: ack.status, headers: h });
  }

  rest(u, init) {
    this.stats.viaREST++;
    return this.restFetch(u, init);
  }

  /** Sends a frame that expects an answer; resolves the ack (a parsed frame). Rejects like fetch would. */
  call(id, frame, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(signal.reason ?? new DOMException("aborted", "AbortError")); return; }
      const ws = this.ws;
      if (!ws || ws.readyState !== 1) {
        // The socket went before this frame could go out. A relay that refuses a room accepts the upgrade and closes at
        // once, so that can happen between the open and the request: its refusal is the answer, as REST would give.
        const r = this.refusal;
        if (r) resolve({ kind: "ack", id, status: r.status, body: { error: "refused" }, etag: null, retryAfter: r.retryAfter });
        else reject(new TypeError("network error"));
        return;
      }
      const done = () => { this.pending.delete(id); signal?.removeEventListener?.("abort", onAbort); };
      const onAbort = () => {
        done();
        // An abort (timeout) with nothing heard for a while: the socket is probably dead.
        if (this.sched.now() - this.lastHeard > this.t.pongTimeoutMs) this.died(ws, null);
        reject(signal.reason ?? new DOMException("aborted", "AbortError"));
      };
      signal?.addEventListener?.("abort", onAbort, { once: true });
      this.pending.set(id, { resolve: (a) => { done(); resolve(a); }, reject: (e) => { done(); reject(e); } });
      try { ws.send(frame); this.stats.frames++; } catch { done(); reject(new TypeError("network error")); }
    });
  }

  send(text) {
    if (this.ws?.readyState !== 1) return false;
    try { this.ws.send(text); this.stats.frames++; return true; } catch { return false; }
  }

  /** Resolves when the socket is open; throws UseREST when it cannot be now (REST for this one). */
  /**
   * `wait` (subscriptions): during the back-off after a failed open, wait for the next try instead of giving up at once,
   * so a page behind a proxy that blocks sockets is on SSE within a second or two (two failed opens), not polling.
   */
  async ensureOpen({ wait = false } = {}) {
    if (this.ws && this.ws.readyState === 1) return;
    if (this.opening) return this.opening;
    const left = this.notBefore - this.sched.now();
    if (left > 0) {
      if (!wait || left > this.t.openTimeoutMs) throw new UseREST();
      await new Promise((r) => this.sched.setTimeout(r, left));
      if (fallback.has(this.server)) throw new UseREST();
      return this.ensureOpen({ wait: false });
    }
    this.opening = this.open().finally(() => { this.opening = null; });
    return this.opening;
  }

  async open() {
    const ws = new this.WS(withClientTag(this.url));   // §38: ?c=<platform>-<version>
    this.gen = (this.gen ?? 0) + 1;
    const ok = await new Promise((resolve) => {
      let settled = false;
      const settle = (v) => { if (!settled) { settled = true; this.sched.clearTimeout(timer); resolve(v); } };
      const timer = this.sched.setTimeout(() => { settle(false); try { ws.close(); } catch { /* ignore */ } }, this.t.openTimeoutMs);
      ws.onopen = () => settle(true);
      ws.onclose = (ev) => { this.closeInfo = ev; settle(false); };
      ws.onerror = () => {};
    });
    if (!ok) {
      this.stats.failedOpens++;
      const refused = refusalOf(this.closeInfo?.code, this.closeInfo?.reason);
      if (refused) { this.noteRefusal(refused); throw new UseREST(); }
      // No answer at all: a network problem, a relay without sockets, or a proxy that blocks them. Ask the relay's
      // health check (the Worker answers it without the Durable Object): answering twice while sockets fail = blocked.
      let up = false;
      try { up = (await this.restFetch(trimBase(this.databaseURL) + "/_relay/health", { cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(10_000) })).ok; } catch { up = false; }
      const n = up ? (failedWhileUp.get(this.server) ?? 0) + 1 : 0;
      failedWhileUp.set(this.server, n);
      if (n >= this.t.blockedAfter) fallBack(this.server);
      this.backOff();
      throw new UseREST();
    }
    this.ws = ws;
    this.refusal = null;
    this.stats.opened++;
    this.openedAt = this.sched.now();
    this.lastHeard = this.sched.now();
    this.pingSent = null;
    failedWhileUp.set(this.server, 0);
    ws.onmessage = (ev) => this.heard(ws, ev.data);
    ws.onclose = (ev) => this.died(ws, ev);
    ws.onerror = () => {};
    this.armTick();
    this.back();   // it had gone down: the channels write presence now
  }

  backOff() {
    const d = this.backoffMs;
    this.notBefore = this.sched.now() + d / 2 + Math.random() * (d / 2);
    this.backoffMs = Math.min(this.backoffMs * 2, this.t.backoffMaxMs);
  }

  /** A refusal right after the open: the relay's answer (busy, unknown room, …) to every waiting request. */
  noteRefusal({ status, retryAfter }) {
    this.refusal = { status, retryAfter, at: this.sched.now() };
    this.backOff();
  }

  heard(ws, text) {
    if (ws !== this.ws) return;
    const now = this.sched.now();
    this.lastHeard = now;
    this.pingSent = null;
    const f = parseServerFrame(typeof text === "string" ? text : String(text));
    if (!f || f.kind === "pong") { this.keepAlives(now); return; }
    if (f.kind === "ack") {
      const p = this.pending.get(f.id);
      if (p) p.resolve(f);
      else this.subs.get(f.id)?.onAck(f);
    } else if (f.kind === "event") {
      this.subs.get(f.sub)?.onEvent(f.ev, f.data);
    }
    this.keepAlives(now, f.kind === "event" ? f.sub : null);
  }

  keepAlives(now, except = null) {
    for (const [id, s] of this.subs) if (id !== except) s.keepAlive(now);
  }

  armTick() {
    this.sched.clearTimeout(this.tickTimer);
    const ws = this.ws;
    this.tickTimer = this.sched.setTimeout(() => {
      if (ws !== this.ws) return;
      const now = this.sched.now();
      if (this.pingSent !== null && now - this.pingSent >= this.t.pongTimeoutMs) { this.died(ws, null); return; }
      if (this.pingSent === null && now - this.lastHeard >= this.t.pingAfterMs) {
        if (this.send(PING)) { this.pingSent = now; this.stats.pings++; }
      }
      if (!this.subs.size && !this.pending.size && now - Math.max(this.lastUsed ?? 0, this.openedAt) >= this.t.idleCloseMs) {
        this.close(1000, "idle");
        return;
      }
      this.armTick();
    }, this.t.tickMs);
  }

  /** The socket is gone: waiting requests fail like a dropped connection, subscriptions error (their loops reconnect). */
  died(ws, ev) {
    if (ws !== this.ws) return;
    this.ws = null;
    this.downSince ??= this.sched.now();
    this.sched.clearTimeout(this.tickTimer);
    try { ws.close(); } catch { /* ignore */ }
    const refused = refusalOf(ev?.code, ev?.reason);
    if (refused) this.noteRefusal(refused);
    else if (this.sched.now() - this.openedAt < 30_000) this.backOff();
    else this.backoffMs = this.t.backoffMinMs;
    for (const [id, p] of [...this.pending]) {
      this.pending.delete(id);
      if (refused) p.resolve({ kind: "ack", id, status: refused.status, body: { error: "refused" }, etag: null, retryAfter: refused.retryAfter });
      else p.reject(new TypeError("network error"));
    }
    for (const s of [...this.subs.values()]) s.fail();
    this.subs.clear();
  }

  close(code = 1000, reason = "") {
    const ws = this.ws;
    if (!ws) return;
    this.died(ws, null);
    this.downSince = null;   // closed on purpose (idle): nothing to announce when it opens again
    try { ws.close(code, reason); } catch { /* ignore */ }
  }
}

function lowerHeaders(h) {
  const out = {};
  if (!h) return out;
  if (typeof h.forEach === "function" && !Array.isArray(h)) { h.forEach((v, k) => { out[String(k).toLowerCase()] = v; }); return out; }
  for (const [k, v] of Object.entries(h)) out[k.toLowerCase()] = v;
  return out;
}

/**
 * An EventSource over the room's socket: `sub` on open, the relay's events, local keep-alives while the socket is
 * heard, `onerror` when the subscription is refused or the socket goes (the feed reconnects with its back-off).
 */
class SubscriptionSource {
  constructor(room, u, RestES) {
    this.room = room;
    this.listeners = new Map();
    this.onerror = null;
    this.readyState = 0;
    this.closed = false;
    this.lastKeepAlive = 0;
    this.start(u, RestES);
  }

  async start(u, RestES) {
    const room = this.room;
    try {
      await room.ensureOpen({ wait: true });
    } catch {
      if (this.closed) return;
      if (fallback.has(room.server)) { this.adopt(new RestES(u)); return; }
      queueMicrotask(() => this.fail());
      return;
    }
    if (this.closed) return;
    const route = routeOf(u, room.databaseURL, room.root, room.id);
    this.subId = room.takeId();
    room.subs.set(this.subId, this);
    room.lastUsed = room.sched.now();
    if (!room.send(clientFrame("sub", this.subId, { path: route.path, query: route.query }))) {
      room.subs.delete(this.subId);
      this.fail();
    }
  }

  /** The relay has no sockets for us after all: the plain EventSource, its events passed on. */
  adopt(es) {
    this.inner = es;
    for (const name of ["put", "patch", "keep-alive", "cancel", "auth_revoked"]) es.addEventListener(name, (ev) => this.fire(name, ev));
    es.onerror = (ev) => this.onerror?.(ev);
  }

  onAck(f) {
    if (f.status === 200) { this.readyState = 1; return; }
    this.room.subs.delete(this.subId);
    this.fail();
  }

  onEvent(ev, data) {
    this.lastKeepAlive = this.room.sched.now();
    this.fire(ev, { type: ev, data: JSON.stringify(data) });
  }

  keepAlive(now) {
    if (now - this.lastKeepAlive < this.room.t.keepAliveEveryMs) return;
    this.lastKeepAlive = now;
    this.fire("keep-alive", { type: "keep-alive", data: "null" });
  }

  addEventListener(name, fn) {
    if (!this.listeners.has(name)) this.listeners.set(name, new Set());
    this.listeners.get(name).add(fn);
  }
  removeEventListener(name, fn) { this.listeners.get(name)?.delete(fn); }

  fire(name, ev) {
    if (this.closed) return;
    for (const fn of [...(this.listeners.get(name) ?? [])]) fn(ev);
  }

  fail() {
    if (this.closed) return;
    this.readyState = 2;
    this.onerror?.({ type: "error" });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 2;
    if (this.inner) { try { this.inner.close(); } catch { /* ignore */ } return; }
    if (this.subId != null && this.room.subs.get(this.subId) === this) {
      this.room.subs.delete(this.subId);
      this.room.lastUsed = this.room.sched.now();
      this.room.send(clientFrame("unsub", this.room.takeId(), { sub: this.subId }));
    }
  }
}
