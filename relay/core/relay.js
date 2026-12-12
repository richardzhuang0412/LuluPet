// 噜噜中转 core: the subset of the Firebase Realtime Database REST + SSE protocol LuluPet's clients use, over a
// SqlStore, with the rules of rules.js and the limits of limits.js. Transport-agnostic: it speaks the standard
// Request / Response / ReadableStream API, which both Node (≥ 18) and Cloudflare Workers have.
//
//   const relay = createRelay({ store, mode: "hosted" | "compat" });
//   const res = await relay.fetch(request, { ip });
//
// Supported (paths are /pairs/{id}/<path>.json and /groups/{id}/<path>.json — docs/group-protocol.md):
//   GET     subtree or null; on `messages`: orderBy="ts" & startAt / endAt (numbers, inclusive) & limitToFirst /
//           limitToLast; anywhere: shallow=true
//   GET + Accept: text/event-stream   SSE: `put` {path:"/", data:<snapshot>}, then `put` / `patch` per change below
//           the path (query-filtered on `messages`), `keep-alive` every 25 s
//   PUT     store, echo the body (null = delete)          PATCH  merge children, echo the body
//   POST    on `messages` only: server push key → {"name": key}
//   DELETE  a node; on the pair itself (/pairs/{id}.json) = 「删除我们的数据」: everything of the pair
//   ETag    GET with `X-Firebase-ETag: true` → `ETag` header; PUT / DELETE with `if-match: <etag>` (or
//           `null_etag` = "only if nothing is there") → 412 with the current value and its ETag when it does not match
// Not supported (never used by the clients): print=, writes to `messages/<key>/<field>`, writes to a whole section,
// query parameters outside `messages`.
//
// Pairs and groups share the store: a group's rows live under the store key "g:<id>" (a pair's under "<id>"), so
// the two spaces can never see each other's data even with the same id.
//
// v0.27 sockets (core/socket.js, docs/upgrade-compat.md §30): a client may also hold ONE WebSocket per room
// (`GET /pairs/<id>/ws`) that carries its writes, reads and subscriptions as frames. Frames go through fetch() /
// prepareStream() below, so they get exactly the rules, limits and statuses of REST. The one difference: a write of
// `presence/<seat>` made over a socket is "volatile" — kept in the socket's own state (the Durable Object's
// hibernation-safe attachment) and broadcast, but written to SQLite only when it is new, a sign-off (lastSeen 0), or
// the stored copy is PRESENCE_PERSIST_MS old, and when the socket closes. Every read merges the volatile copies, so
// REST / SSE clients see live presence whenever they ask.

import { SqlStore } from "./sqlstore.js";
import { DEFAULT_LIMITS, GROUP_LIMITS, Buckets } from "./limits.js";
import {
  HOSTED_ID, PAIR_CODE, SEAT_SECTIONS, SIZE, RuleError, checkPath, validateMessage, validateNode, pruneToolsDays, byteLength,
} from "./rules.js";
import { GROUP_NODE_SECTIONS, checkGroupPath, validateGroupMessage, validateGroupNode, checkGroupWrite } from "./group-rules.js";

export { SqlStore, DEFAULT_LIMITS, GROUP_LIMITS, HOSTED_ID, PAIR_CODE };

/** v0.27: a socket's presence write reaches SQLite at most this often (else it stays in the socket's state; §30). */
export const PRESENCE_PERSIST_MS = 600_000;
/** v0.27: a socket's state, with the presence it holds, stays below this many characters (attachment limit 16 KB). */
export const MAX_HELD_STATE = 12_000;

/** v0.30 (§40): GET → {publicKey} of the relay's Web Push (VAPID) key, or 404 when it sends no pushes. */
export const PUSH_KEY_PATH = "/_relay/push/key";

/** Store key prefix of groups. */
export const GROUP_KEY_PREFIX = "g:";
const isGroupKey = (rid) => rid.startsWith(GROUP_KEY_PREFIX);

/** ETag of a stored value (not secret, not cryptographic: it only has to change when the value changes). */
export function etagOf(value) {
  const s = JSON.stringify(value ?? null);
  let a = 0x811c9dc5, b = 0x01000193 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x5bd1e995) >>> 0;
    b ^= b >>> 15;
  }
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}
const etagMatches = (ifMatch, value) => (ifMatch === "null_etag" ? value === null : ifMatch === etagOf(value));

class PreconditionFailed extends RuleError {
  constructor(value) {
    super(412, "Precondition Failed");
    this.value = value;
  }
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, PUT, PATCH, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, If-Match, X-Firebase-ETag",
  "Access-Control-Expose-Headers": "ETag, Retry-After",   // v0.25.1: pages read Retry-After (core/retry.js); without this a browser hides it
  "Access-Control-Max-Age": "86400",   // v0.25.1 (was 600): Chromium keeps a preflight ≤ 2 h, Firefox ≤ 24 h
};

function json(status, body, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...CORS, ...extra },
  });
}
/** v0.25.1: a 429 says when to come back (clients ≥ 0.25.1 honour it, core/retry.js; without it they assume the
 * platform's daily limit and wait 15 min). The buckets refill per minute: half a minute is enough. */
export const RETRY_AFTER_S = 30;
/** v0.25.1: a room's `last_write` is kept to this precision (it only feeds the 180-day idle clean-up). */
export const TOUCH_EVERY_MS = 3_600_000;
const err = (status, message) => json(status, { error: message }, status === 429 ? { "Retry-After": String(RETRY_AFTER_S) } : {});
/**
 * A room's request bucket ("room": every request of the room is refused) or write bucket ("writes": its writes are)
 * is empty. The 429 says which in `X-Relay-Throttle`, so the Cloudflare Worker can answer the next ones of the same
 * kind itself for a moment without waking the Durable Object (worker/src/index.js). Other 429s (one message
 * bucket, one group slot, the stream cap) never carry it: they must not hold back the rest of the room.
 */
export const THROTTLE_HEADER = "X-Relay-Throttle";
const throttled = (scope) => json(429, { error: "Too many requests" }, { "Retry-After": String(RETRY_AFTER_S), [THROTTLE_HEADER]: scope });

const PUSH_CHARS = "-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz";
/** Firebase-style push key: 8 chars of time, 12 random (same shape as web/js/core/pushkey.js). */
export function pushKey(ms) {
  let t = Math.max(0, Math.floor(ms));
  let head = "";
  for (let i = 0; i < 8; i++) { head = PUSH_CHARS[t % 64] + head; t = Math.floor(t / 64); }
  const r = new Uint8Array(12);
  crypto.getRandomValues(r);
  return head + Array.from(r, (b) => PUSH_CHARS[b & 63]).join("");
}

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const startsWith = (a, b) => b.length <= a.length && b.every((s, i) => a[i] === s);

function getIn(v, path) {
  for (const k of path) {
    if (!isObj(v) || !(k in v)) return null;
    v = v[k];
  }
  return v ?? null;
}
/** Immutable set: returns the new root (null when it ends up empty, like Firebase). */
function setIn(root, path, value) {
  if (path.length === 0) return isObj(value) && Object.keys(value).length === 0 ? null : value;
  const base = isObj(root) ? { ...root } : {};
  const child = setIn(base[path[0]] ?? null, path.slice(1), value);
  if (child === null) delete base[path[0]];
  else base[path[0]] = child;
  return Object.keys(base).length ? base : null;
}
/** Firebase drops nulls inside written objects. */
function prune(v) {
  if (!isObj(v)) return v;
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    const p = prune(x);
    if (p !== null && p !== undefined) out[k] = p;
  }
  return Object.keys(out).length ? out : null;
}
const shallowOf = (v) => (isObj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, isObj(x) ? true : x])) : v);

/** Firebase query parameters. Throws RuleError(400). Returns null when there is no query. */
export function parseQuery(params) {
  const q = {};
  const num = (name) => {
    if (!params.has(name)) return null;
    const v = JSON.parse(params.get(name));
    if (typeof v !== "number" || !Number.isFinite(v)) throw new RuleError(400, `${name} must be a number`);
    return v;
  };
  const int = (name) => {
    if (!params.has(name)) return null;
    const v = Number(params.get(name));
    if (!Number.isSafeInteger(v) || v < 1) throw new RuleError(400, `${name} must be a positive integer`);
    return v;
  };
  try {
    q.orderBy = params.has("orderBy") ? JSON.parse(params.get("orderBy")) : null;
    q.startAt = num("startAt");
    q.endAt = num("endAt");
  } catch (e) {
    throw e instanceof RuleError ? e : new RuleError(400, "Invalid query parameter");
  }
  q.first = int("limitToFirst");
  q.last = int("limitToLast");
  q.shallow = params.get("shallow") === "true";
  if (q.first !== null && q.last !== null) throw new RuleError(400, "limitToFirst and limitToLast together");
  const filtered = q.startAt !== null || q.endAt !== null || q.first !== null || q.last !== null;
  if (filtered && q.orderBy === null) throw new RuleError(400, "orderBy must be defined when other query parameters are defined");
  if (q.orderBy !== null && q.orderBy !== "ts") throw new RuleError(400, "Index not defined, add \".indexOn\": \"ts\"");
  if (q.shallow && q.orderBy !== null) throw new RuleError(400, "Mixing shallow with other query parameters is not allowed");
  q.ordered = q.orderBy !== null;
  return q;
}

const matches = (v, q) => !q?.ordered
  || (isObj(v) && typeof v.ts === "number" && (q.startAt === null || v.ts >= q.startAt) && (q.endAt === null || v.ts <= q.endAt));

export function createRelay(opts) {
  return new Relay(opts);
}

export class Relay {
  /**
   * @param {object} o
   * @param {SqlStore} o.store
   * @param {"hosted"|"compat"} [o.mode]   hosted: sealed envelopes only, routing ids /^[a-z2-7]{32}$/
   * @param {RegExp} [o.idPattern]         override the accepted pair ids (tests: today's pair codes)
   * @param {object} [o.limits]            overrides of DEFAULT_LIMITS
   * @param {() => number} [o.now]
   * @param {(rid: string) => Iterable<object>} [o.externalSinks]  stream sinks the adapter keeps itself (the
   *        Durable Object's hibernating WebSockets): {segs, q, send(event, data), close()}
   * @param {(ev: object) => void} [o.onWrite]   after a committed write: {rid, segs, kind, value, fresh?} (v0.30: the
   *        push hook, core/push.js; `fresh` = the message keys this write created, on message writes)
   * @param {boolean} [o.reject]           answer every pair request with 401 (tests, like fake_firebase --reject)
   * @param {(rid: string) => Iterable<object>} [o.sockets]  v0.27: the room's client sockets (core/socket.js handles
   *        {state, save(), send(text), close(code, reason)}) when the adapter keeps them itself (Durable Object
   *        attachments); default: the ones registered with addSocket() (Node)
   * @param {(raw: object) => void} [o.statsSink]  §38: receives a socket's frame counters (core/stats.js socketBatch,
   *        ids still in clear: the sink seals them) when it closes or every few hours; null = frames are not counted
   */
  constructor({ store, mode = "hosted", idPattern, limits = {}, now = () => Date.now(), externalSinks, onWrite, reject = false, sockets, statsSink = null }) {
    this.store = store;
    this.mode = mode;
    this.idPattern = idPattern ?? (mode === "hosted" ? HOSTED_ID : PAIR_CODE);
    const { groups: groupLimits = {}, ...pairLimits } = limits;
    this.limits = { ...DEFAULT_LIMITS, ...pairLimits };
    this.groupLimits = { ...this.limits, ...GROUP_LIMITS, ...groupLimits };
    this.now = now;
    this.buckets = new Buckets(now);
    this.streams = new Map();   // rid → Set<sink>
    this.externalSinks = externalSinks ?? (() => []);
    this.socketsByRoom = new Map();   // rid → Set<handle> (Node; the Durable Object passes `sockets`)
    this.sockets = sockets ?? ((rid) => this.socketsByRoom.get(rid) ?? []);
    this.onWrite = onWrite ?? (() => {});
    this.reject = reject;
    this.statsSink = statsSink;
    this.pushPublicKey = null;   // v0.30: set by core/push.js PushSender
    this.stats = { requests: 0, status: {}, streamsOpened: 0, messagesWritten: 0, bytesIn: 0, socketsOpened: 0, frames: 0, presenceHeld: 0 };
  }

  /** Rules and limits of a store key's space (pair or group). */
  space(rid) {
    if (isGroupKey(rid)) {
      return {
        group: true, limits: this.groupLimits, sections: GROUP_NODE_SECTIONS, checkPath: checkGroupPath,
        validateMessage: (v, now) => validateGroupMessage(v, { now }),
        validateNode: (section, seat, v) => validateGroupNode(section, seat, v),
      };
    }
    return {
      group: false, limits: this.limits, sections: SEAT_SECTIONS, checkPath,
      validateMessage: (v, now) => validateMessage(v, { mode: this.mode, now }),
      validateNode: (section, _seat, v) => validateNode(section, v, { mode: this.mode }),
    };
  }

  /** Counters only: no ids, no paths, no content (DESIGN §4.5). */
  metrics() {
    let open = 0, sockets = 0;
    for (const s of this.streams.values()) open += s.size;
    for (const s of this.socketsByRoom.values()) sockets += s.size;
    return { ...this.stats, status: { ...this.stats.status }, streamsOpen: open, socketsOpen: sockets, ...this.store.totals() };
  }

  // ---- v0.27 sockets: registry (Node) and volatile presence ----

  addSocket(rid, handle) {
    if (!this.socketsByRoom.has(rid)) this.socketsByRoom.set(rid, new Set());
    this.socketsByRoom.get(rid).add(handle);
  }
  removeSocket(rid, handle) {
    this.socketsByRoom.get(rid)?.delete(handle);
    if (this.socketsByRoom.get(rid)?.size === 0) this.socketsByRoom.delete(rid);
  }
  socketCount(rid) {
    let n = 0;
    for (const _ of this.sockets(rid)) n++;
    return n;
  }

  /** The volatile copy of node `name` and the socket holding it, or null. */
  volatile(rid, name) {
    for (const h of this.sockets(rid)) {
      const e = h.state?.vol?.[name];
      if (e) return { entry: e, holder: h };
    }
    return null;
  }
  /** Node `name` as clients should see it: the volatile copy if a socket holds one, else the stored row. */
  nodeOf(rid, name) {
    const v = this.volatile(rid, name);
    return v ? v.entry.value : this.store.node(rid, name);
  }
  /** Every node of `section`, volatile copies merged in. */
  nodesOf(rid, section) {
    const rows = new Map(this.store.nodes(rid, section));
    for (const h of this.sockets(rid)) {
      for (const [name, e] of Object.entries(h.state?.vol ?? {})) {
        if (name.startsWith(section + "/")) rows.set(name.slice(section.length + 1), e.value);
      }
    }
    return [...rows].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  }
  /** Forgets every volatile copy of `name` (a stored write superseded it). */
  dropVolatile(rid, name) {
    for (const h of this.sockets(rid)) {
      if (!h.state?.vol?.[name]) continue;
      delete h.state.vol[name];
      h.save?.();
    }
  }

  /**
   * v0.27: keeps a socket's presence write in that socket's state instead of SQLite (true), or says it must be stored
   * now (false): the first write of the node, a sign-off (`lastSeen` 0), or the stored copy is PRESENCE_PERSIST_MS
   * old. Either way the socket now holds the newest value (and when it was last stored).
   */
  holdPresence(rid, name, next, socket, now) {
    const held = this.volatile(rid, name);
    const savedAt = held?.entry.savedAt ?? (this.store.node(rid, name) === null ? null : 0);
    const due = savedAt === null || next.lastSeen === 0 || now - savedAt >= PRESENCE_PERSIST_MS;
    if (held && held.holder !== socket) { delete held.holder.state.vol[name]; held.holder.save?.(); }
    if (!socket.state.vol) socket.state.vol = {};
    delete socket.state.vol[name];
    // The state is a Durable Object attachment (≤ 16 KB): a socket that would hold too much stores the write instead.
    if (JSON.stringify(socket.state).length + JSON.stringify(next).length > MAX_HELD_STATE) { socket.save?.(); return false; }
    socket.state.vol[name] = { value: next, savedAt: due ? now : savedAt, dirty: !due };
    socket.save?.();
    return !due;
  }

  /**
   * A socket is gone (closed, errored): its volatile presence that is newer than the stored copy is written now, so
   * `lastSeen` after a restart of the room is the last one this socket sent. Returns how many nodes were written.
   */
  flushSocket(rid, handle, now = this.now()) {
    const vol = handle.state?.vol ?? {};
    const dirty = Object.entries(vol).filter(([, e]) => e.dirty);
    for (const name of Object.keys(vol)) delete vol[name];
    if (!dirty.length || this.store.pair(rid) === null) return 0;
    this.store.tx(() => {
      // A stored write that came later dropped this copy already: anything still here is the newest value.
      for (const [name, e] of dirty) this.account(rid, this.store.setNode(rid, name, e.value), now);
    });
    return dirty.length;
  }

  /** The room's bookkeeping row after a committed change of `delta` bytes (v0.25.1: one row per keep-alive). */
  account(rid, delta, now) {
    const pair = this.store.pair(rid);
    if (pair === null) { if (delta > 0) this.store.touch(rid, now, delta); }
    else if (now - pair.lastWrite >= TOUCH_EVERY_MS) this.store.touch(rid, now, delta);
    else if (delta !== 0) this.store.addBytes(rid, delta);
  }

  async fetch(request, ctx = {}) {
    const res = await this.handle(request, ctx);
    this.stats.requests++;
    this.stats.status[res.status] = (this.stats.status[res.status] ?? 0) + 1;
    return res;
  }

  async handle(request, { ip = "?", socket = null } = {}) {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    if (method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (url.pathname === "/" || url.pathname === "/_relay/health") {
      return json(200, { ok: true, service: "lulupet-relay", mode: this.mode });
    }
    // v0.30 (§40): the VAPID public key pages subscribe with (core/push.js attaches it); 404 = this relay sends no pushes
    if (url.pathname === PUSH_KEY_PATH) return this.pushPublicKey ? json(200, { publicKey: this.pushPublicKey }) : err(404, "Not found");
    const parsed = this.parsePath(url.pathname);
    if (!parsed) return err(404, "Not found");
    const { rid, segs } = parsed;
    if (this.reject) return err(401, "Permission denied");

    const sp = this.space(rid);
    const lim = sp.limits;
    if (!this.buckets.take(`r:${rid}`, lim.requestsPerMin, lim.requestBurst)) return throttled("room");
    try {
      const info = sp.checkPath(segs);
      const q = parseQuery(url.searchParams);
      const queryOnMessages = info.section === "messages" && info.key === null;
      if (q.ordered && !queryOnMessages) throw new RuleError(400, "Index not defined");
      if (method === "GET" || method === "HEAD") {
        if ((request.headers.get("accept") ?? "").includes("text/event-stream")) return this.openSSE(rid, segs, info, q);
        if (info.section === null && !q.shallow) throw new RuleError(403, "Permission denied (read the pair root)");
        const value = this.read(rid, segs, info, q);
        const wantTag = request.headers.get("x-firebase-etag") === "true" && !q.ordered && !q.shallow;
        return json(200, value, wantTag ? { ETag: etagOf(value) } : {});
      }
      if (!["PUT", "PATCH", "POST", "DELETE"].includes(method)) return err(405, "Method not allowed");
      const ifMatch = request.headers.get("if-match");
      if (ifMatch !== null && !(method === "PUT" || method === "DELETE")) throw new RuleError(400, "if-match is supported on PUT and DELETE only");
      if (ifMatch !== null && info.section === null) throw new RuleError(400, "if-match on the root");
      if (!this.buckets.take(`w:${rid}`, lim.writesPerMin, lim.writeBurst)) return throttled("writes");
      let body = null;
      if (method !== "DELETE") {
        const cap = this.mode === "compat" ? SIZE.compatBody : SIZE.body;
        const declared = Number(request.headers.get("content-length") ?? 0);
        if (declared > cap) return err(413, "Payload too large");
        const text = await request.text();
        if (byteLength(text) > cap) return err(413, "Payload too large");
        this.stats.bytesIn += text.length;
        try { body = text === "" ? null : JSON.parse(text); } catch { return err(400, "Invalid data; couldn't parse JSON object."); }
      }
      return this.write(rid, segs, info, method, body, ip, ifMatch, socket);
    } catch (e) {
      if (e instanceof PreconditionFailed) return json(412, e.value, { ETag: etagOf(e.value) });
      if (e instanceof RuleError) return err(e.status, e.message);
      throw e;
    }
  }

  /**
   * "/pairs/<id>/a/b.json" → {rid: "<id>", segs: ["a","b"]}; "/groups/<id>/…" → {rid: "g:<id>", …} (group ids are
   * always hosted routing ids, in both modes); null when it is not a path we serve.
   */
  parsePath(pathname) {
    if (!pathname.endsWith(".json")) return null;
    let parts;
    try {
      parts = pathname.slice(0, -5).split("/").filter(Boolean).map(decodeURIComponent);
    } catch {
      return null;
    }
    if (parts.length < 2) return null;
    if (parts[0] === "groups" && HOSTED_ID.test(parts[1])) return { rid: GROUP_KEY_PREFIX + parts[1], segs: parts.slice(2) };
    if (parts[0] !== "pairs" || !this.idPattern.test(parts[1])) return null;
    return { rid: parts[1], segs: parts.slice(2) };
  }

  // ---- reads ----

  /** Value at `segs` below the pair (query applied on `messages`), or null. */
  readPath(rid, segs, q = null) {
    const info = this.space(rid).checkPath(segs);
    return this.read(rid, segs, info, q ?? { ordered: false, shallow: false });
  }

  read(rid, segs, info, q) {
    let v;
    if (info.section === null) {
      v = {};
      if (this.store.messageCount(rid) > 0) v.messages = true;
      for (const s of this.space(rid).sections) if (this.nodesOf(rid, s).length) v[s] = true;
      return Object.keys(v).length ? v : null;
    }
    if (info.section === "messages") {
      if (info.key === null) {
        const rows = this.store.queryMessages(rid, q.ordered ? q : {});
        v = rows.length ? Object.fromEntries(rows) : null;
      } else {
        v = getIn(this.store.message(rid, info.key), info.rest);
      }
    } else if (info.seat === null) {
      const rows = this.nodesOf(rid, info.section);
      v = rows.length ? Object.fromEntries(rows) : null;
    } else {
      v = getIn(this.nodeOf(rid, `${info.section}/${info.seat}`), info.rest);
    }
    return q.shallow ? shallowOf(v) : v;
  }

  // ---- writes ----

  write(rid, segs, info, method, body, ip, ifMatch = null, socket = null) {
    const sp = this.space(rid);
    const lim = sp.limits;
    const node = (name) => this.store.node(rid, name);
    const now = this.now();
    const changes = [];   // {segs, kind: "put"|"patch", value}
    let result = body;
    let held = false;     // v0.27: a socket's presence write kept in its state (§30)

    if (info.section === null) {
      if (method !== "DELETE") throw new RuleError(403, "Permission denied (write the pair root)");
      this.deletePair(rid, socket);
      return json(200, null);
    }
    if (method === "POST" && !(info.section === "messages" && info.key === null)) {
      throw new RuleError(403, "Permission denied (POST)");
    }
    const pair0 = this.store.pair(rid);
    const creating = pair0 === null;
    if (creating && method !== "DELETE" && !this.buckets.take(`ip:${ip}`, lim.newPairsPerHourPerIp / 60, lim.newPairsPerHourPerIp)) {
      return err(429, "Too many new pairs from this address");
    }

    if (sp.group && info.section === "presence" && info.seat !== null
      && !this.buckets.take(`p:${rid}:${info.seat}`, lim.presencePerMinPerSlot, lim.presenceBurstPerSlot)) {
      return err(429, "Too many presence writes");
    }

    this.store.tx(() => {
      if (ifMatch !== null) {
        const current = this.read(rid, segs, info, { ordered: false, shallow: false });
        if (!etagMatches(ifMatch, current)) throw new PreconditionFailed(current);
      }
      let delta = 0;
      if (info.section === "messages") {
        if (sp.group) checkGroupWrite({ node, section: "messages", seat: null, old: null, next: null });
        const writes = [];   // [key, value|null]
        if (info.key === null) {
          if (method === "POST") {
            const key = pushKey(now);
            writes.push([key, prune(body)]);
            result = { name: key };
            changes.push({ segs: ["messages", key], kind: "put", value: prune(body) });
          } else if (method === "PATCH") {
            if (!isObj(body)) throw new RuleError(400, "Invalid data; couldn't parse JSON object.");
            for (const [k, v] of Object.entries(body)) {
              sp.checkPath(["messages", k]);
              writes.push([k, prune(v)]);
            }
            changes.push({ segs: ["messages"], kind: "patch", value: Object.fromEntries(writes) });
          } else if (method === "PUT" && this.mode === "compat" && !sp.group) {
            // Firebase allows replacing the whole list (each child still validated); no client does it, test
            // seeding does. The hosted relay refuses it: one bad request would wipe a pair.
            const next = prune(body) ?? {};
            if (!isObj(next)) throw new RuleError(400, "Invalid data; couldn't parse JSON object.");
            for (const k of this.store.messageKeys(rid)) if (!(k in next)) writes.push([k, null]);
            for (const [k, v] of Object.entries(next)) { checkPath(["messages", k]); writes.push([k, v]); }
            changes.push({ segs: ["messages"], kind: "put", value: next });
          } else {
            throw new RuleError(403, "Permission denied (write all messages)");
          }
        } else {
          if (info.rest.length) throw new RuleError(403, "Permission denied (write inside a message)");
          let v = method === "DELETE" ? null : prune(body);
          if (method === "PATCH") {
            if (!isObj(body)) throw new RuleError(400, "Invalid data; couldn't parse JSON object.");
            v = prune({ ...(this.store.message(rid, info.key) ?? {}), ...body });
          }
          writes.push([info.key, v]);
          changes.push({ segs: ["messages", info.key], kind: "put", value: v });
        }
        const added = writes.filter(([, v]) => v !== null).length;
        if (added && !this.buckets.take(`m:${rid}`, lim.messagesPerMin, lim.messageBurst)) throw new RuleError(429, "Too many messages");
        for (const [, v] of writes) if (v !== null) sp.validateMessage(v, now);
        const freshKeys = new Set(writes.filter(([k, v]) => v !== null && this.store.message(rid, k) === null).map(([k]) => k));
        const fresh = freshKeys.size;
        if (fresh && this.store.messageCount(rid) + fresh > lim.maxMessages) throw new RuleError(413, "Pair storage full (messages)");
        for (const c of changes) c.fresh = freshKeys;   // v0.30 (§40): only a message new to the room is pushed (a retried PUT is not)
        for (const [k, v] of writes) delta += this.store.setMessage(rid, k, v);
        this.stats.messagesWritten += added;
      } else {
        if (info.seat === null) throw new RuleError(403, "Permission denied (write a whole section)");
        const name = `${info.section}/${info.seat}`;
        const old = this.nodeOf(rid, name);
        let next;
        if (method === "PATCH") {
          if (!isObj(body)) throw new RuleError(400, "Invalid data; couldn't parse JSON object.");
          next = old;
          for (const [k, v] of Object.entries(body)) {
            const sub = k.split("/").filter(Boolean);
            sp.checkPath([info.section, info.seat, ...info.rest, ...sub]);
            next = setIn(next, [...info.rest, ...sub], prune(v));
          }
          changes.push({ segs, kind: "patch", value: body });
        } else {
          const v = method === "DELETE" ? null : prune(body);
          next = setIn(old, info.rest, v);
          changes.push({ segs, kind: "put", value: v });
        }
        // §42: old eye-drop days go before the size check, so an old client that never prunes keeps working.
        if (!sp.group && info.section === "tools") next = pruneToolsDays(next, now);
        sp.validateNode(info.section, info.seat, next);
        if (sp.group) checkGroupWrite({ node, section: info.section, seat: info.seat, old, next });
        if (info.section === "presence") {
          // v0.27: over a socket, a live presence write stays in that socket's state until it is due (§30).
          if (socket?.state && next !== null && this.holdPresence(rid, name, next, socket, now)) { held = true; return; }
          if (!socket?.state || next === null) this.dropVolatile(rid, name);
        }
        delta += this.store.setNode(rid, name, next);
      }
      const pair = this.store.pair(rid);
      if (delta > 0 && (pair?.bytes ?? 0) + delta > lim.maxPairBytes) throw new RuleError(413, sp.group ? "Group storage full" : "Pair storage full");
      // v0.25.1: rows written are what the Durable Object free tier runs out of first. `last_write` (indexed, only used
      // for the 180-day idle clean-up) moves at most once per TOUCH_EVERY_MS; `bytes` only when the size changed (same
      // row, no index entry). A keep-alive of the same size is one row written (the node), not three.
      this.account(rid, delta, now);
    });
    if (held) this.stats.presenceHeld++;

    for (const c of changes) this.publish(rid, c);
    for (const c of changes) this.onWrite({ rid, ...c });
    return json(200, method === "DELETE" ? null : result);
  }

  /** 「删除我们的数据」: every row of the pair; open streams and sockets are closed. */
  deletePair(rid, requester = null) {
    this.store.tx(() => this.store.deletePair(rid));
    for (const s of [...this.sinks(rid)]) {
      try { s.close(); } catch { /* already gone */ }
    }
    for (const h of [...this.sockets(rid)]) {
      if (h.state) { h.state.vol = {}; h.state.subs = []; }
      h.save?.();
      // The socket that asked is closed after its answer (core/socket.js).
      if (h !== requester) try { h.close?.(1000, "deleted"); } catch { /* already gone */ }
    }
    this.streams.delete(rid);
  }

  /**
   * Housekeeping (Node: an hourly timer; Durable Object: its alarm). Deletes pairs idle for `idleTtlMs`; prunes
   * messages older than `messageRetentionMs` that BOTH seats' shared read cursors have passed (the same safety
   * rule as the 存储 page's cloud clean-up, upgrade-compat §22). Returns counts.
   */
  housekeep(now = this.now(), rids = null) {
    let pairs = 0, groups = 0, messages = 0;
    const idleBefore = Math.max(now - this.limits.idleTtlMs, now - this.groupLimits.idleTtlMs);
    for (const rid of this.store.idlePairs(idleBefore)) {
      if (rids && !rids.includes(rid)) continue;
      const last = this.store.pair(rid)?.lastWrite ?? 0;
      if (last >= now - this.space(rid).limits.idleTtlMs) continue;
      this.deletePair(rid);
      if (isGroupKey(rid)) groups++;
      else pairs++;
    }
    for (const rid of rids ?? this.store.allPairs()) {
      if (isGroupKey(rid)) {
        // Groups: everything older than the retention goes. With up to 8 readers (and members who left or never
        // come back) an "everyone has read it" condition would keep messages forever.
        this.store.tx(() => {
          const { keys, freed } = this.store.pruneMessages(rid, now - this.groupLimits.messageRetentionMs);
          if (keys.length) this.store.touch(rid, this.store.pair(rid)?.lastWrite ?? now, -freed);
          messages += keys.length;
        });
        continue;
      }
      const lim = this.limits;
      const a = this.store.node(rid, "read/lulu")?.ts;
      const b = this.store.node(rid, "read/lumei")?.ts;
      if (typeof a !== "number" || typeof b !== "number") continue;
      const before = Math.min(now - lim.messageRetentionMs, a + 1, b + 1);
      this.store.tx(() => {
        const { keys, freed } = this.store.pruneMessages(rid, before);
        if (keys.length) this.store.touch(rid, this.store.pair(rid)?.lastWrite ?? now, -freed);
        messages += keys.length;
      });
    }
    return { pairs, groups, messages };
  }

  // ---- streams ----

  *sinks(rid) {
    yield* this.streams.get(rid) ?? [];
    yield* this.externalSinks(rid);
    // v0.27: every subscription of a socket is one stream (counted against maxStreams like an SSE stream).
    for (const h of this.sockets(rid)) {
      for (const sub of h.state?.subs ?? []) {
        yield {
          segs: sub.segs, q: sub.q,
          send: (event, data) => h.send(JSON.stringify({ sub: sub.id, ev: event, data })),
          close: () => {},
        };
      }
    }
  }
  streamCount(rid) {
    let n = 0;
    for (const _ of this.sinks(rid)) n++;
    return n;
  }

  /**
   * Checks a stream request and returns {segs, q, snapshot}; throws RuleError. Used by openSSE and by the
   * Durable Object (which keeps its streams as hibernating WebSockets).
   */
  prepareStream(rid, segs, info, q) {
    if (info.section === null) throw new RuleError(403, "Permission denied (stream the pair root)");
    if (q.shallow || q.first !== null || q.last !== null) throw new RuleError(400, "Streams take orderBy / startAt / endAt only");
    if (this.streamCount(rid) >= this.space(rid).limits.maxStreams) throw new RuleError(429, "Too many streams");
    this.stats.streamsOpened++;
    return { segs, q: q.ordered ? q : null, snapshot: this.read(rid, segs, info, q) };
  }

  /**
   * For adapters that keep streams themselves (the Durable Object's hibernating WebSockets): checks a stream
   * request exactly like fetch() would. Returns {rid, segs, q, snapshot} or {error: Response}.
   */
  checkStreamRequest(request) {
    const url = new URL(request.url);
    const parsed = this.parsePath(url.pathname);
    if (!parsed) return { error: err(404, "Not found") };
    if (this.reject) return { error: err(401, "Permission denied") };
    const sp = this.space(parsed.rid);
    if (!this.buckets.take(`r:${parsed.rid}`, sp.limits.requestsPerMin, sp.limits.requestBurst)) return { error: throttled("room") };
    try {
      const info = sp.checkPath(parsed.segs);
      const q = parseQuery(url.searchParams);
      if (q.ordered && !(info.section === "messages" && info.key === null)) throw new RuleError(400, "Index not defined");
      return { rid: parsed.rid, ...this.prepareStream(parsed.rid, parsed.segs, info, q) };
    } catch (e) {
      if (e instanceof RuleError) return { error: err(e.status, e.message) };
      throw e;
    }
  }

  openSSE(rid, segs, info, q) {
    const { q: sq, snapshot } = this.prepareStream(rid, segs, info, q);
    const enc = new TextEncoder();
    let sink, timer;
    const body = new ReadableStream({
      start: (controller) => {
        const drop = () => {
          clearInterval(timer);
          this.streams.get(rid)?.delete(sink);
          if (this.streams.get(rid)?.size === 0) this.streams.delete(rid);
        };
        sink = {
          segs, q: sq,
          send(event, data) {
            try { controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)); } catch { drop(); }
          },
          close() { drop(); try { controller.close(); } catch { /* closed */ } },
        };
        if (!this.streams.has(rid)) this.streams.set(rid, new Set());
        this.streams.get(rid).add(sink);
        sink.send("put", { path: "/", data: snapshot });
        timer = setInterval(() => sink.send("keep-alive", null), this.limits.keepAliveMs);
        timer?.unref?.();   // Node: an open stream alone does not keep a test process alive
        sink.drop = drop;
      },
      cancel: () => sink?.drop(),
    });
    return new Response(body, {
      status: 200,
      headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", "X-Accel-Buffering": "no", ...CORS },
    });
  }

  /** Delivers one committed change to every stream of the pair whose path it touches. */
  publish(rid, change) {
    for (const sink of [...this.sinks(rid)]) {
      const ev = this.eventFor(rid, sink, change);
      if (ev) sink.send(ev[0], ev[1]);
    }
  }

  eventFor(rid, sink, change) {
    const S = sink.segs, W = change.segs, q = sink.q;
    if (startsWith(W, S)) {
      const rel = W.slice(S.length);
      const path = "/" + rel.join("/");
      if (change.kind === "patch") {
        let data = change.value;
        if (q && rel.length === 0) {
          data = Object.fromEntries(Object.entries(data).filter(([, v]) => v === null || matches(v, q)));
          if (!Object.keys(data).length) return null;
        }
        return ["patch", { path, data }];
      }
      if (rel.length === 0) return ["put", { path: "/", data: this.readPath(rid, S, q ? { ...q, shallow: false } : null) }];
      if (q && rel.length === 1 && change.value !== null && !matches(change.value, q)) return null;
      return ["put", { path, data: change.value }];
    }
    if (startsWith(S, W)) return ["put", { path: "/", data: this.readPath(rid, S, q ? { ...q, shallow: false } : null) }];
    return null;
  }
}
