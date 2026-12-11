// Firebase Realtime Database REST client for one pair (port of LuluSync/FirebaseClient.swift) plus the message
// feed: an EventSource stream with our own reconnect backoff, a watchdog and a polling fallback (spec §2.3).
// Paths are relative to /pairs/<code>/ ("messages", "messages/<key>", "presence/lulu", "read/lulu").

import { backoffAfter } from "../core/wire.js";
import { RetryGate, jittered, afterHold } from "../core/retry.js";
import { socketTransport } from "./relay-socket.js";

const gates = new Map();
const injected = new WeakMap();   // fetch implementation (tests) → its own gates
/**
 * v0.25.1: one back-off gate per server (the normalized base URL), shared by every request and stream of this page
 * (core/retry.js). A fetch other than the page's own (tests inject fakes) gets gates of its own, so one test's 503s
 * never hold up the next.
 */
export function gateFor(databaseURL, fetchImpl = null) {
  const key = String(databaseURL ?? "").trim().replace(/\/+$/, "").toLowerCase();
  let map = gates;
  if (fetchImpl && fetchImpl !== globalThis.fetch) {
    map = injected.get(fetchImpl);
    if (!map) { map = new Map(); injected.set(fetchImpl, map); }
  }
  let g = map.get(key);
  if (!g) { g = new RetryGate(); map.set(key, g); }
  return g;
}

export const SEND_TIMEOUT_MS = 20_000;       // FirebaseClient.sendTimeout
export const PRESENCE_TIMEOUT_MS = 10_000;   // FirebaseClient.presenceTimeout

export class FirebaseError extends Error {
  /**
   * kind: "http" (status set) | "network" | "timeout" | "cancelled" (stream cancel / auth_revoked) | "badURL" |
   * "throttled" (not sent: the server asked us to wait, core/retry.js). `retryInMs`: how long to wait, when known.
   */
  constructor(kind, status = null) {
    super(status ? `HTTP ${status}` : kind);
    this.name = "FirebaseError";
    this.kind = kind;
    this.status = status;
  }
}

/** `<base>/<root>/<code>/<path>.json?<query>`; `query` must already be percent-encoded. root: "pairs" | "groups". */
export function buildURL(databaseURL, pairCode, path, query, root = "pairs") {
  let base = String(databaseURL ?? "").trim();
  while (base.endsWith("/")) base = base.slice(0, -1);
  if (!/^https?:\/\/[^/?#]+$/.test(base)) throw new FirebaseError("badURL");
  const segs = String(path).split("/").filter(Boolean).map(encodeURIComponent).join("/");
  let s = `${base}/${root}/${encodeURIComponent(pairCode)}/${segs}.json`;
  if (query) s += "?" + query;
  return s;
}

/** `orderBy="ts"&startAt=<cursor+1>` (numbers unquoted), like `FirebaseClient.messageStreamURL`. */
export const messagesQuery = (cursor) => `orderBy=%22ts%22&startAt=${Math.trunc(cursor) + 1}`;

/** Chinese reason when retrying quickly is pointless (same wording as `PairChannel.misconfigurationReason`), else null. */
export function misconfigurationReason(err) {
  if (!(err instanceof FirebaseError)) return null;
  if (err.kind === "http") {
    if (err.status === 401 || err.status === 403) return `数据库规则拒绝访问 (HTTP ${err.status})`;
    if (err.status === 404) return "数据库地址有误 (HTTP 404)";
    if (err.status === 400) return "数据库规则缺少 ts 索引 (HTTP 400)";
    return null;
  }
  if (err.kind === "cancelled") return "数据库规则拒绝访问";
  if (err.kind === "badURL") return "数据库地址格式有误";
  return null;
}

/**
 * REST client. `fetch` / `EventSource` are injectable (tests; Node has no EventSource).
 *   get(path, {query, timeoutMs})            → parsed JSON (null = nothing there)
 *   put(path, body, {timeoutMs, keepalive})  → echoed body
 *   patch(path, body, {timeoutMs, keepalive})
 *   del(path, {timeoutMs})                   → null (DELETE; deleting what is not there succeeds too)
 *   delPair({timeoutMs})                     → DELETE /pairs/<code>.json
 *   openEventSource(path, query)             → EventSource
 * Errors are FirebaseError.
 * v0.27: `socket: true` (rooms on 噜噜中转 only) carries the requests and streams over one WebSocket per room
 * (relay-socket.js), falling back to REST + SSE by itself. The page's own WebSocket is used unless `fetch` is injected
 * (tests then pass `WebSocket` too, or stay on REST).
 */
export function createFirebase({ databaseURL, pairCode, fetch: fetchImpl, EventSource: ESImpl, WebSocket: WSImpl, socket = false, root = "pairs", gate } = {}) {
  let doFetch = fetchImpl ?? globalThis.fetch?.bind(globalThis);
  let ES = ESImpl ?? globalThis.EventSource;
  let room = null;   // the room's socket (relay-socket.js RoomSocket), when there is one
  if (socket) {
    const t = socketTransport({ databaseURL, root, id: pairCode, WebSocket: WSImpl ?? (fetchImpl ? null : globalThis.WebSocket), fetch: doFetch, EventSource: ES });
    doFetch = t.fetch;
    ES = t.EventSource;
    room = t.socket ?? null;
  }
  const url = (path, query) => buildURL(databaseURL, pairCode, path, query, root);
  // v0.25.1: one back-off gate per server, shared by every loop of this page (core/retry.js).
  const g = gate ?? gateFor(databaseURL, fetchImpl);
  const throttled = () => {
    const e = new FirebaseError("throttled");
    e.retryInMs = g.blockedFor();
    return e;
  };

  // `headers` (groups only): extra request headers, e.g. {"if-match": "null_etag"} for a conditional slot claim.
  async function request(method, path, { body, query, timeoutMs = PRESENCE_TIMEOUT_MS, keepalive = false, headers } = {}) {
    const u = path === null ? buildURL(databaseURL, pairCode, "", "", root).replace(/\/\.json$/, ".json") : url(path, query);
    // A pagehide sign-off still goes out (one request, and TA sees me offline at once).
    if (!keepalive && g.blockedFor() > 0) throw throttled();
    const init = {
      method,
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(timeoutMs),
    };
    // Only reads bypass the HTTP cache: a write with `cache: "no-store"` also bypasses Chromium's CORS preflight cache,
    // so every PUT / PATCH cost two requests (OPTIONS + the write). v0.25.1: writes use the default mode.
    if (method === "GET") init.cache = "no-store";
    if (keepalive) init.keepalive = true;
    if (body !== undefined) {
      init.headers = { "Content-Type": "application/json" };
      init.body = JSON.stringify(body);
    }
    if (headers) init.headers = { ...(init.headers ?? {}), ...headers };
    let res, text;
    try {
      res = await doFetch(u, init);
      text = await res.text();
    } catch (e) {
      g.onNetworkError();   // v0.26: in a row while online → 「噜噜中转现在太挤了」 (a real 1027 page has no CORS)
      throw new FirebaseError(e?.name === "TimeoutError" || e?.name === "AbortError" ? "timeout" : "network");
    }
    g.onResponse(res.status, { retryAfter: res.headers?.get?.("retry-after") ?? null, body: res.ok ? "" : String(text ?? "").slice(0, 512) });
    if (!res.ok) {
      const e = new FirebaseError("http", res.status);
      if (g.blockedFor() > 0) e.retryInMs = g.blockedFor();
      throw e;
    }
    if (!text) return null;
    try { return JSON.parse(text); } catch { throw new FirebaseError("network"); }
  }

  return {
    url,
    get: (path, opts = {}) => request("GET", path, opts),
    put: (path, body, opts = {}) => request("PUT", path, { ...opts, body }),
    patch: (path, body, opts = {}) => request("PATCH", path, { ...opts, body }),
    del: (path, opts = {}) => request("DELETE", path, opts),
    /** DELETE /pairs/<code>.json — the whole pair (噜噜中转「删除我们的数据」; never called for self-hosted pairs). */
    delPair: (opts = {}) => request("DELETE", null, opts),
    /** ms until this server may be asked again (0 = now). */
    retryIn: () => g.blockedFor(),
    /** The server answered 429 / 5xx lately: loops may back off up to 5 min (else 1 min). */
    serverTrouble: () => g.serverTrouble(),
    /** v0.26: network errors to this server in a row (core/link.js). */
    netFailures: () => g.netFailures,
    /** v0.27.1: `fn(downSince)` when the room's socket is back after it went down (relay-socket.js onBack). */
    onSocketBack: (fn) => room?.onBack(fn) ?? (() => {}),
    openEventSource(path, query) {
      if (g.blockedFor() > 0) throw throttled();
      if (typeof ES !== "function") throw new FirebaseError("network");
      return new ES(url(path, query));
    },
  };
}

/** Feed timing (ms). Tests shorten these. */
export const FEED_TIMING = Object.freeze({
  backoffMinMs: 1000,          // StreamBackoff: 1 s, doubling (jittered in [d/2, d]) …
  backoffMaxMs: 60_000,        // … up to 1 min after network errors (v0.25.1, was 30 s) …
  serverBackoffMaxMs: 300_000, // … up to 5 min after the server answered 429 / 5xx (RelayThrottle.serverCap)
  misconfiguredRetryMs: 60_000,
  idleTimeoutMs: 90_000,       // watchdog: no event at all for 90 s → reconnect
  firstPutTimeoutMs: 20_000,   // stream open but no first `put` (proxy buffering SSE) → polling
  pollVisibleMs: 15_000,
  pollHiddenMs: 30_000,
  sseRetryMs: 600_000,         // while polling, try the stream again every 10 min
  failedOpensBeforePolling: 3, // stream fails at once N times in a row while a plain GET works → polling
});

/**
 * The partner's messages, as batches of raw children (`{key: value}`, undecoded):
 *   onBatch(children, backlog)  backlog = true for a path-"/" put/patch (first put of a connection = what arrived
 *                               while away) and for the first poll; false for single live children / later polls.
 *   onState(state, reason)      "connected" | "polling" | "offline" | "misconfigured" (reason = Chinese text)
 * `since()` gives the read cursor at each (re)connect / poll, so a reconnect never replays what was read.
 * EventSource's own auto-reconnect is never used (it would reuse the old startAt): on error we close and reopen.
 */
export class MessageFeed {
  constructor({ fb, since, onBatch, onState, sched, timing = {}, isHidden }) {
    this.fb = fb;
    this.since = since;
    this.onBatch = onBatch;
    this.onState = onState;
    this.sched = sched;
    this.t = { ...FEED_TIMING, ...timing };
    this.isHidden = isHidden ?? (() => typeof document !== "undefined" && document.visibilityState === "hidden");
    this.running = false;
    this.mode = "stream";   // "stream" | "polling"
    this.gen = 0;
    this.es = null;
    this.timers = new Set();
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.mode = "stream";
    this.backoffMs = this.t.backoffMinMs;
    this.failedOpens = 0;
    this.connect(false);
  }

  stop() {
    this.running = false;
    this.gen++;
    this.closeES();
    for (const h of this.timers) this.sched.clearTimeout(h);
    this.timers.clear();
  }

  /** Something changed (tab visible again, network back): poll now / reconnect now instead of waiting. */
  nudge() {
    if (!this.running) return;
    if (this.mode === "polling" && !this.es) { this.clearTimers(); this.pollNow(); this.armTrial(); }
    else if (!this.es) { this.clearTimers(); this.connect(false); }
  }

  get state() { return this.lastState ?? null; }

  // ---- internals ----

  later(fn, ms) {
    const h = this.sched.setTimeout(() => { this.timers.delete(h); fn(); }, ms);
    this.timers.add(h);
    return h;
  }
  cancel(h) { if (h != null) { this.sched.clearTimeout(h); this.timers.delete(h); } }
  clearTimers() { for (const h of this.timers) this.sched.clearTimeout(h); this.timers.clear(); }

  setState(state, reason = null) {
    // v0.26: every failed try reports "offline" again (its reason — no network / relay too full — may have changed).
    if (this.lastState === state && this.lastReason === reason && state !== "offline") return;
    this.lastState = state;
    this.lastReason = reason;
    this.onState?.(state, reason);
  }

  closeES() {
    if (!this.es) return;
    const es = this.es;
    this.es = null;
    es.onerror = null;
    try { es.close(); } catch { /* ignore */ }
  }

  /** One stream connection. `trial` = an attempt to leave polling mode (failure goes back to polling quietly). */
  connect(trial) {
    if (!this.running) return;
    this.closeES();
    const gen = ++this.gen;
    const c = { began: this.sched.now(), gotEvent: false, gotPut: false, trial, idle: null, firstPut: null };
    let es;
    try {
      es = this.fb.openEventSource("messages", messagesQuery(this.since()));
    } catch (e) {
      this.ended(gen, c, e instanceof FirebaseError && e.kind === "badURL" ? e : new FirebaseError("network"));
      return;
    }
    this.es = es;
    const alive = () => gen === this.gen && this.running;
    const activity = () => {
      c.gotEvent = true;
      this.cancel(c.idle);
      c.idle = this.later(() => alive() && this.ended(gen, c, new FirebaseError("timeout")), this.t.idleTimeoutMs);
    };
    const onData = (name) => (ev) => {
      if (!alive()) return;
      activity();
      let env;
      try { env = JSON.parse(ev.data); } catch { return; }
      if (!env || typeof env.path !== "string") return;
      if (!c.gotPut && name === "put") {
        c.gotPut = true;
        this.cancel(c.firstPut);
        this.mode = "stream";
        this.failedOpens = 0;
        this.setState("connected");
      }
      const parts = env.path.split("/").filter(Boolean);
      const data = env.data;
      if (parts.length === 0) {
        this.onBatch(data && typeof data === "object" && !Array.isArray(data) ? data : {}, true);
      } else if (parts.length === 1 && data && typeof data === "object" && !Array.isArray(data)) {
        this.onBatch({ [parts[0]]: data }, false);
      }
      // deeper paths: nested field updates, never written by any client → ignored
    };
    es.addEventListener("put", onData("put"));
    es.addEventListener("patch", onData("patch"));
    es.addEventListener("keep-alive", () => alive() && activity());
    const revoked = () => alive() && this.ended(gen, c, new FirebaseError("cancelled"));
    es.addEventListener("cancel", revoked);
    es.addEventListener("auth_revoked", revoked);
    es.onerror = () => alive() && this.ended(gen, c, new FirebaseError("network"));
    c.firstPut = this.later(() => alive() && !c.gotPut && this.noFirstPut(gen, c), this.t.firstPutTimeoutMs);
    c.idle = this.later(() => alive() && this.ended(gen, c, new FirebaseError("timeout")), this.t.idleTimeoutMs);
  }

  /** The stream is open but silent: something (a corporate proxy) buffers it. */
  noFirstPut(gen, c) {
    this.gen++;
    this.closeES();
    this.cancel(c.idle);
    this.enterPolling();
  }

  async ended(gen, c, err) {
    if (gen !== this.gen) return;
    const mine = ++this.gen;
    this.closeES();
    this.cancel(c.idle);
    this.cancel(c.firstPut);
    if (!this.running) return;
    if (c.trial) { this.enterPolling(); return; }
    let reason = misconfigurationReason(err);
    if (!reason && !c.gotEvent && err.kind === "network") {
      // EventSource hides the HTTP status: ask a plain GET why (cheap: at most one child).
      try {
        await this.fb.get("messages", { query: messagesQuery(this.since()) + "&limitToFirst=1", timeoutMs: 10_000 });
        this.failedOpens++;   // GET works but the stream does not: SSE blocked on the way?
      } catch (e) {
        reason = misconfigurationReason(e);
      }
      if (!this.running || mine !== this.gen) return;   // stopped / restarted / nudged meanwhile
      if (!reason && this.failedOpens >= this.t.failedOpensBeforePolling) { this.enterPolling(); return; }
    }
    if (reason) {
      this.setState("misconfigured", reason);
      this.later(() => this.connect(false), this.t.misconfiguredRetryMs);
      return;
    }
    const lived = this.sched.now() - c.began;
    this.backoffMs = backoffAfter(this.backoffMs / 1000, lived / 1000) * 1000;   // seconds, like StreamBackoff
    // v0.25.1 (= the Mac's RelayThrottle.retryDelay): jittered, 1 min cap (5 min after server errors), never before
    // a hold of this server is over (core/retry.js).
    const cap = this.fb.serverTrouble?.() ? Math.max(this.t.backoffMaxMs, this.t.serverBackoffMaxMs) : this.t.backoffMaxMs;
    const wait = Math.max(jittered(Math.min(this.backoffMs, cap)), afterHold(this.fb.retryIn?.() ?? 0));
    this.backoffMs = Math.min(this.backoffMs * 2, cap);
    this.setState("offline");
    this.later(() => this.connect(false), wait);
  }

  // ---- polling fallback ----

  enterPolling() {
    if (!this.running) return;
    this.clearTimers();
    this.mode = "polling";
    this.firstPoll = true;
    this.pollNow();
    this.armTrial();
  }

  armTrial() {
    this.cancel(this.trialTimer);
    this.trialTimer = this.later(() => {
      if (!this.running || this.mode !== "polling") return;
      this.cancel(this.pollTimer);
      this.connect(true);
    }, this.t.sseRetryMs);
  }

  async pollNow() {
    if (!this.running || this.mode !== "polling") return;
    this.cancel(this.pollTimer);
    const gen = this.gen;
    let wait;
    try {
      const data = await this.fb.get("messages", { query: messagesQuery(this.since()), timeoutMs: this.t.pollVisibleMs });
      if (!this.running || this.mode !== "polling" || gen !== this.gen) return;
      this.setState("polling");
      const backlog = this.firstPoll;
      this.firstPoll = false;
      this.onBatch(data && typeof data === "object" && !Array.isArray(data) ? data : {}, backlog);
    } catch (e) {
      if (!this.running || this.mode !== "polling" || gen !== this.gen) return;
      const reason = misconfigurationReason(e);
      if (reason) { this.setState("misconfigured", reason); wait = this.t.misconfiguredRetryMs; }
      else this.setState("offline");
    }
    if (this.es) return;   // a trial stream took over meanwhile
    const next = wait ?? (this.isHidden() ? this.t.pollHiddenMs : this.t.pollVisibleMs);
    this.pollTimer = this.later(() => this.pollNow(), Math.max(next, afterHold(this.fb.retryIn?.() ?? 0)));
  }
}
