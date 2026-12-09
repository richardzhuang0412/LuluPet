// 噜噜中转 core: the subset of the Firebase Realtime Database REST + SSE protocol LuluPet's clients use, over a
// SqlStore, with the rules of rules.js and the limits of limits.js. Transport-agnostic: it speaks the standard
// Request / Response / ReadableStream API, which both Node (≥ 18) and Cloudflare Workers have.
//
//   const relay = createRelay({ store, mode: "hosted" | "compat" });
//   const res = await relay.fetch(request, { ip });
//
// Supported (paths are /pairs/{id}/<path>.json):
//   GET     subtree or null; on `messages`: orderBy="ts" & startAt / endAt (numbers, inclusive) & limitToFirst /
//           limitToLast; anywhere: shallow=true
//   GET + Accept: text/event-stream   SSE: `put` {path:"/", data:<snapshot>}, then `put` / `patch` per change below
//           the path (query-filtered on `messages`), `keep-alive` every 25 s
//   PUT     store, echo the body (null = delete)          PATCH  merge children, echo the body
//   POST    on `messages` only: server push key → {"name": key}
//   DELETE  a node; on the pair itself (/pairs/{id}.json) = 「删除我们的数据」: everything of the pair
// Not supported (never used by the clients): ETag / if-match, print=, writes to `messages/<key>/<field>`, writes
// to a whole section, query parameters outside `messages`.

import { SqlStore } from "./sqlstore.js";
import { DEFAULT_LIMITS, Buckets } from "./limits.js";
import {
  HOSTED_ID, PAIR_CODE, SEAT_SECTIONS, SIZE, RuleError, checkPath, validateMessage, validateNode, byteLength,
} from "./rules.js";

export { SqlStore, DEFAULT_LIMITS, HOSTED_ID, PAIR_CODE };

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, PUT, PATCH, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept",
  "Access-Control-Max-Age": "600",
};

function json(status, body, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...CORS, ...extra },
  });
}
const err = (status, message) => json(status, { error: message });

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
   * @param {(ev: object) => void} [o.onWrite]   after a committed write: {rid, segs, kind, value} (push hook, P2)
   * @param {boolean} [o.reject]           answer every pair request with 401 (tests, like fake_firebase --reject)
   */
  constructor({ store, mode = "hosted", idPattern, limits = {}, now = () => Date.now(), externalSinks, onWrite, reject = false }) {
    this.store = store;
    this.mode = mode;
    this.idPattern = idPattern ?? (mode === "hosted" ? HOSTED_ID : PAIR_CODE);
    this.limits = { ...DEFAULT_LIMITS, ...limits };
    this.now = now;
    this.buckets = new Buckets(now);
    this.streams = new Map();   // rid → Set<sink>
    this.externalSinks = externalSinks ?? (() => []);
    this.onWrite = onWrite ?? (() => {});
    this.reject = reject;
    this.stats = { requests: 0, status: {}, streamsOpened: 0, messagesWritten: 0, bytesIn: 0 };
  }

  /** Counters only: no ids, no paths, no content (DESIGN §4.5). */
  metrics() {
    let open = 0;
    for (const s of this.streams.values()) open += s.size;
    return { ...this.stats, status: { ...this.stats.status }, streamsOpen: open, ...this.store.totals() };
  }

  async fetch(request, ctx = {}) {
    const res = await this.handle(request, ctx);
    this.stats.requests++;
    this.stats.status[res.status] = (this.stats.status[res.status] ?? 0) + 1;
    return res;
  }

  async handle(request, { ip = "?" } = {}) {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    if (method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (url.pathname === "/" || url.pathname === "/_relay/health") {
      return json(200, { ok: true, service: "lulupet-relay", mode: this.mode });
    }
    const parsed = this.parsePath(url.pathname);
    if (!parsed) return err(404, "Not found");
    const { rid, segs } = parsed;
    if (this.reject) return err(401, "Permission denied");

    const lim = this.limits;
    if (!this.buckets.take(`r:${rid}`, lim.requestsPerMin, lim.requestBurst)) return err(429, "Too many requests");
    try {
      const info = checkPath(segs);
      const q = parseQuery(url.searchParams);
      const queryOnMessages = info.section === "messages" && info.key === null;
      if (q.ordered && !queryOnMessages) throw new RuleError(400, "Index not defined");
      if (method === "GET" || method === "HEAD") {
        if ((request.headers.get("accept") ?? "").includes("text/event-stream")) return this.openSSE(rid, segs, info, q);
        if (info.section === null && !q.shallow) throw new RuleError(403, "Permission denied (read the pair root)");
        return json(200, this.read(rid, segs, info, q));
      }
      if (!["PUT", "PATCH", "POST", "DELETE"].includes(method)) return err(405, "Method not allowed");
      if (!this.buckets.take(`w:${rid}`, lim.writesPerMin, lim.writeBurst)) return err(429, "Too many requests");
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
      return this.write(rid, segs, info, method, body, ip);
    } catch (e) {
      if (e instanceof RuleError) return err(e.status, e.message);
      throw e;
    }
  }

  /** "/pairs/<id>/a/b.json" → {rid, segs: ["a","b"]}; null when it is not a pair path we serve. */
  parsePath(pathname) {
    if (!pathname.endsWith(".json")) return null;
    let parts;
    try {
      parts = pathname.slice(0, -5).split("/").filter(Boolean).map(decodeURIComponent);
    } catch {
      return null;
    }
    if (parts[0] !== "pairs" || parts.length < 2 || !this.idPattern.test(parts[1])) return null;
    return { rid: parts[1], segs: parts.slice(2) };
  }

  // ---- reads ----

  /** Value at `segs` below the pair (query applied on `messages`), or null. */
  readPath(rid, segs, q = null) {
    const info = checkPath(segs);
    return this.read(rid, segs, info, q ?? { ordered: false, shallow: false });
  }

  read(rid, segs, info, q) {
    let v;
    if (info.section === null) {
      v = {};
      if (this.store.messageCount(rid) > 0) v.messages = true;
      for (const s of SEAT_SECTIONS) if (this.store.nodes(rid, s).length) v[s] = true;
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
      const rows = this.store.nodes(rid, info.section);
      v = rows.length ? Object.fromEntries(rows) : null;
    } else {
      v = getIn(this.store.node(rid, `${info.section}/${info.seat}`), info.rest);
    }
    return q.shallow ? shallowOf(v) : v;
  }

  // ---- writes ----

  write(rid, segs, info, method, body, ip) {
    const lim = this.limits;
    const now = this.now();
    const changes = [];   // {segs, kind: "put"|"patch", value}
    let result = body;

    if (info.section === null) {
      if (method !== "DELETE") throw new RuleError(403, "Permission denied (write the pair root)");
      this.deletePair(rid);
      return json(200, null);
    }
    if (method === "POST" && !(info.section === "messages" && info.key === null)) {
      throw new RuleError(403, "Permission denied (POST)");
    }
    const creating = this.store.pair(rid) === null;
    if (creating && method !== "DELETE" && !this.buckets.take(`ip:${ip}`, lim.newPairsPerHourPerIp / 60, lim.newPairsPerHourPerIp)) {
      return err(429, "Too many new pairs from this address");
    }

    this.store.tx(() => {
      let delta = 0;
      if (info.section === "messages") {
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
              checkPath(["messages", k]);
              writes.push([k, prune(v)]);
            }
            changes.push({ segs: ["messages"], kind: "patch", value: Object.fromEntries(writes) });
          } else if (method === "PUT" && this.mode === "compat") {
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
        for (const [, v] of writes) if (v !== null) validateMessage(v, { mode: this.mode, now });
        const fresh = writes.filter(([k, v]) => v !== null && this.store.message(rid, k) === null).length;
        if (fresh && this.store.messageCount(rid) + fresh > lim.maxMessages) throw new RuleError(413, "Pair storage full (messages)");
        for (const [k, v] of writes) delta += this.store.setMessage(rid, k, v);
        this.stats.messagesWritten += added;
      } else {
        if (info.seat === null) throw new RuleError(403, "Permission denied (write a whole section)");
        const name = `${info.section}/${info.seat}`;
        const old = this.store.node(rid, name);
        let next;
        if (method === "PATCH") {
          if (!isObj(body)) throw new RuleError(400, "Invalid data; couldn't parse JSON object.");
          next = old;
          for (const [k, v] of Object.entries(body)) {
            const sub = k.split("/").filter(Boolean);
            checkPath([info.section, info.seat, ...info.rest, ...sub]);
            next = setIn(next, [...info.rest, ...sub], prune(v));
          }
          changes.push({ segs, kind: "patch", value: body });
        } else {
          const v = method === "DELETE" ? null : prune(body);
          next = setIn(old, info.rest, v);
          changes.push({ segs, kind: "put", value: v });
        }
        validateNode(info.section, next, { mode: this.mode });
        delta += this.store.setNode(rid, name, next);
      }
      const pair = this.store.pair(rid);
      if (delta > 0 && (pair?.bytes ?? 0) + delta > lim.maxPairBytes) throw new RuleError(413, "Pair storage full");
      if (pair !== null || delta > 0) this.store.touch(rid, now, delta);
    });

    for (const c of changes) this.publish(rid, c);
    for (const c of changes) this.onWrite({ rid, ...c });
    return json(200, method === "DELETE" ? null : result);
  }

  /** 「删除我们的数据」: every row of the pair; open streams are closed. */
  deletePair(rid) {
    this.store.tx(() => this.store.deletePair(rid));
    for (const s of [...this.sinks(rid)]) {
      try { s.close(); } catch { /* already gone */ }
    }
    this.streams.delete(rid);
  }

  /**
   * Housekeeping (Node: an hourly timer; Durable Object: its alarm). Deletes pairs idle for `idleTtlMs`; prunes
   * messages older than `messageRetentionMs` that BOTH seats' shared read cursors have passed (the same safety
   * rule as the 存储 page's cloud clean-up, upgrade-compat §22). Returns counts.
   */
  housekeep(now = this.now(), rids = null) {
    const lim = this.limits;
    let pairs = 0, messages = 0;
    for (const rid of this.store.idlePairs(now - lim.idleTtlMs)) {
      if (rids && !rids.includes(rid)) continue;
      this.deletePair(rid);
      pairs++;
    }
    for (const rid of rids ?? this.store.allPairs()) {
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
    return { pairs, messages };
  }

  // ---- streams ----

  *sinks(rid) {
    yield* this.streams.get(rid) ?? [];
    yield* this.externalSinks(rid);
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
    if (this.streamCount(rid) >= this.limits.maxStreams) throw new RuleError(429, "Too many streams");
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
    if (!this.buckets.take(`r:${parsed.rid}`, this.limits.requestsPerMin, this.limits.requestBurst)) return { error: err(429, "Too many requests") };
    try {
      const info = checkPath(parsed.segs);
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
