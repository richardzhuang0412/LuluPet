// v0.27 「连接方式升级」: one WebSocket per room per device (docs/upgrade-compat.md §30, relay/README.md "Sockets").
//
//   GET /pairs/<id>/ws   or   GET /groups/<id>/ws      with Upgrade: websocket
//
// The socket carries the device's reads, writes and subscriptions as JSON text frames. Every op runs through the
// same Relay code as REST (Relay.fetch / prepareStream): same rules, limits, statuses, ETags. Transport-agnostic: the
// adapter (Node server, Durable Object) owns the socket and gives each one a handle
//
//   {state, save(), send(text), close(code, reason)}
//
// where `state` is a small plain object that must survive the Durable Object hibernating (it is the socket's
// attachment, ≤ 16 KB): subscriptions, the per-socket rate bucket, volatile presence (relay.js holdPresence). Nothing
// here uses a timer, so a Durable Object holding sockets can hibernate between frames.
//
// Frames, client → relay (`id`: a positive integer chosen by the client, echoed in the answer):
//   {"op":"get",    "id":1, "path":"presence/lulu", "query":"shallow=true", "etag":true}
//   {"op":"put",    "id":2, "path":"presence/lulu", "body":{…}, "ifMatch":"null_etag"}      (ifMatch optional)
//   {"op":"patch" | "post" | "delete", "id":3, "path":"…", "body":…}
//   {"op":"sub",    "id":4, "path":"messages", "query":"orderBy=%22ts%22&startAt=1765000000001"}
//   {"op":"unsub",  "id":5, "sub":4}
//   {"op":"ping"}                                    (exactly these bytes: answered {"op":"pong"} without waking a
//                                                     hibernated Durable Object, PING / PONG below)
// `path` is relative to the room (REST `/pairs/<id>/<path>.json`); "" = the room itself (DELETE only).
//
// Frames, relay → client:
//   {"id":2, "status":200, "body":<JSON>, "etag":"…", "retryAfter":30}   the answer to a frame (etag / retryAfter only
//                                                                        when REST would send ETag / Retry-After)
//   {"sub":4, "ev":"put" | "patch", "data":{"path":"/", "data":…}}       a subscription's events (the SSE events)
//   {"op":"pong"}
//
// Close codes: 1000 room deleted / normal; 1008 too many frames (abuse); 1009 frame too big; 1007 not a frame;
// 4000 + HTTP status when the relay refuses the socket itself (4404 unknown room, 4429 busy, 4503 unavailable, …;
// the reason is JSON {"retryAfter": s} when there is one): a browser cannot see the status of a refused upgrade, so the
// adapters accept the socket and close it with the status instead (refuseSocket).

import { RuleError, SIZE } from "./rules.js";
import { parseQuery, RETRY_AFTER_S } from "./relay.js";
import { kindOf, statusClass, tallyFrame, socketBatch, deviceOf } from "./stats.js";

export const SOCKET_PATH = /^\/(pairs|groups)\/([^/]+)\/ws$/;
export const PING = '{"op":"ping"}';
export const PONG = '{"op":"pong"}';

/** Per-socket limits (on top of the room's request / write / message buckets, which every frame also takes from). */
export const SOCKET_LIMITS = Object.freeze({
  pairs: { framesPerMin: 240, frameBurst: 120 },   // a device: presence 1 / 55 s, messages, read cursors, re-subscribes
  groups: { framesPerMin: 720, frameBurst: 240 },  // + room positions at ≤ 2 Hz while dragging
  maxSubs: 4,               // subscriptions per socket (today's clients use 2: messages + presence)
  strikes: 60,              // frames refused for the rate in a row before the socket is closed (1008)
  maxFrameBytes: SIZE.body + 4096,
  maxQueryBytes: 512,
});

const OPS = { get: "GET", put: "PUT", patch: "PATCH", post: "POST", delete: "DELETE" };
const isId = (v) => Number.isSafeInteger(v) && v > 0;

/** `/pairs/<id>/ws` → {root, id} | null. */
export function socketRoute(pathname) {
  const m = SOCKET_PATH.exec(pathname);
  return m ? { root: m[1], id: m[2] } : null;
}

/**
 * The state of a new socket (also what the Durable Object stores as the attachment). §38: `client` (core/stats.js
 * clientOfRequest of the upgrade: its `?c=` tag or User-Agent) and `country` are only kept when the relay counts statistics (`st`).
 */
export function newSocketState({ root, id, ip = "?", now, client = null, country = null }) {
  const s = { ws: 1, root, id, ip, subs: [], tok: null, at: now, strikes: 0, vol: {} };
  if (client) s.st = { c: client, cc: country && /^[A-Z]{2}$/.test(country) ? country : null, h: {}, d: [] };
  return s;
}

/**
 * §38: counts one frame in the socket's state (when relay.statsSink is set) and sends the socket's counters once they
 * have grown (core/stats.js tallyFrame). Never throws.
 */
function noteFrame(relay, handle, kind, status, device = null) {
  if (!relay.statsSink) return;
  try {
    if (tallyFrame(handle.state, { kind, status: statusClass(status), device }, relay.now())) flushSocketStats(relay, handle);
    else handle.save?.();
  } catch { /* statistics never break a frame */ }
}

/** §38: hands the socket's frame counters to relay.statsSink (on close, or when they have grown). */
export function flushSocketStats(relay, handle) {
  if (!relay.statsSink) return;
  try {
    const batch = socketBatch(handle.state);
    handle.save?.();
    if (batch) relay.statsSink(batch);
  } catch { /* lost counters only */ }
}

/**
 * Whether the relay takes a socket for this room now: {rid} or {status, retryAfter?, error}. Checks the routing id,
 * `reject`, the room's request bucket and the socket cap (maxStreams: a socket's subscriptions count as streams too).
 */
export function admitSocket(relay, { root, id }) {
  const parsed = relay.parsePath(`/${root}/${encodeURIComponent(id)}/x.json`);
  if (!parsed) return { status: 404, error: "Not found" };
  if (relay.reject) return { status: 401, error: "Permission denied" };
  const lim = relay.space(parsed.rid).limits;
  if (!relay.buckets.take(`r:${parsed.rid}`, lim.requestsPerMin, lim.requestBurst)) return { status: 429, retryAfter: RETRY_AFTER_S, error: "Too many requests" };
  if (relay.socketCount(parsed.rid) >= lim.maxStreams || relay.streamCount(parsed.rid) >= lim.maxStreams) {
    return { status: 429, retryAfter: RETRY_AFTER_S, error: "Too many streams" };
  }
  relay.stats.socketsOpened++;
  return { rid: parsed.rid };
}

/** Close code + reason for a refused socket (see the header). */
export function refusal({ status, retryAfter = null }) {
  return { code: 4000 + Math.min(999, Math.max(0, status)), reason: retryAfter ? JSON.stringify({ retryAfter }) : "" };
}

/** REST URL of a frame's path (`path` relative to the room; "" = the room). */
function restURL(state, path, query) {
  const segs = String(path ?? "").split("/").filter(Boolean).map(encodeURIComponent);
  const base = `http://relay.socket/${state.root}/${encodeURIComponent(state.id)}`;
  return (segs.length ? `${base}/${segs.join("/")}.json` : `${base}.json`) + (query ? `?${query}` : "");
}

function takeFrame(state, limits, now) {
  if (state.tok === null) state.tok = limits.frameBurst;
  state.tok = Math.min(limits.frameBurst, state.tok + ((now - state.at) * limits.framesPerMin) / 60_000);
  state.at = now;
  if (state.tok < 1) { state.strikes++; return false; }
  state.tok -= 1;
  state.strikes = 0;
  return true;
}

/**
 * One frame from a client socket. Answers through `handle.send`, mutates `handle.state` (and calls `handle.save()`).
 * Returns {close: {code, reason}} when the socket must be closed, else null.
 */
export async function onFrame(relay, rid, handle, text) {
  const state = handle.state;
  relay.stats.frames++;
  const bad = (code, reason) => { noteFrame(relay, handle, "ws.bad", 400); return { close: { code, reason } }; };
  if (typeof text !== "string") return bad(1003, "text frames only");
  if (text === PING) { noteFrame(relay, handle, "ws.ping", 200); handle.send(PONG); return null; }
  if (text.length > SOCKET_LIMITS.maxFrameBytes) return bad(1009, "frame too big");
  let f;
  try { f = JSON.parse(text); } catch { return bad(1007, "not JSON"); }
  if (f === null || typeof f !== "object" || Array.isArray(f)) return bad(1007, "not a frame");
  if (f.op === "ping") { noteFrame(relay, handle, "ws.ping", 200); handle.send(PONG); return null; }
  // §38: what this frame does, for the statistics (counted once, with the status of its answer)
  const segs0 = typeof f.path === "string" ? f.path.split("/").filter(Boolean) : [];
  const kind = f.op === "sub" ? kindOf("ws", "SUB", segs0, state.root) : f.op === "unsub" ? "ws.unsub"
    : OPS[f.op] ? kindOf("ws", OPS[f.op], segs0, state.root) : "ws.bad";
  let device = null;
  const answer = (status, body = null, extra = {}) => {
    noteFrame(relay, handle, kind, status, device);
    if (isId(f.id)) handle.send(JSON.stringify({ id: f.id, status, body, ...extra }));
  };

  const limits = state.root === "groups" ? SOCKET_LIMITS.groups : SOCKET_LIMITS.pairs;
  const ok = takeFrame(state, limits, relay.now());
  handle.save?.();
  if (!ok) {
    if (state.strikes >= SOCKET_LIMITS.strikes) { noteFrame(relay, handle, kind, 429); return { close: { code: 1008, reason: "too many frames" } }; }
    answer(429, { error: "Too many frames" }, { retryAfter: RETRY_AFTER_S });
    return null;
  }
  if (!isId(f.id)) return bad(1007, "frame without id");
  if (f.query !== undefined && (typeof f.query !== "string" || f.query.length > SOCKET_LIMITS.maxQueryBytes)) { answer(400, { error: "Bad query" }); return null; }
  if (f.path !== undefined && typeof f.path !== "string") { answer(400, { error: "Bad path" }); return null; }

  if (f.op === "unsub") {
    state.subs = state.subs.filter((s) => s.id !== f.sub);
    handle.save?.();
    answer(200);
    return null;
  }
  if (f.op === "sub") {
    if (state.subs.length >= SOCKET_LIMITS.maxSubs) { answer(429, { error: "Too many subscriptions" }, { retryAfter: RETRY_AFTER_S }); return null; }
    if (state.subs.some((s) => s.id === f.id)) { answer(400, { error: "Duplicate id" }); return null; }
    const sp = relay.space(rid);
    if (!relay.buckets.take(`r:${rid}`, sp.limits.requestsPerMin, sp.limits.requestBurst)) { answer(429, { error: "Too many requests" }, { retryAfter: RETRY_AFTER_S }); return null; }
    try {
      const segs = String(f.path ?? "").split("/").filter(Boolean);
      const info = sp.checkPath(segs);
      const q = parseQuery(new URLSearchParams(f.query ?? ""));
      if (q.ordered && !(info.section === "messages" && info.key === null)) throw new RuleError(400, "Index not defined");
      const s = relay.prepareStream(rid, segs, info, q);
      state.subs.push({ id: f.id, segs: s.segs, q: s.q });
      handle.save?.();
      answer(200);
      handle.send(JSON.stringify({ sub: f.id, ev: "put", data: { path: "/", data: s.snapshot } }));
    } catch (e) {
      if (!(e instanceof RuleError)) throw e;
      answer(e.status, { error: e.message }, e.status === 429 ? { retryAfter: RETRY_AFTER_S } : {});
    }
    return null;
  }
  const method = OPS[f.op];
  if (!method) { answer(400, { error: "Unknown op" }); return null; }
  const headers = {};
  if (f.etag === true) headers["x-firebase-etag"] = "true";
  if (typeof f.ifMatch === "string") headers["if-match"] = f.ifMatch;
  const hasBody = method !== "GET" && method !== "DELETE";
  if (hasBody) headers["content-type"] = "application/json";
  const req = new Request(restURL(state, f.path, f.query), {
    method, headers, body: hasBody ? JSON.stringify(f.body ?? null) : undefined,
  });
  const res = await relay.fetch(req, { ip: state.ip, socket: handle });
  if (relay.statsSink && res.ok && (method === "PUT" || method === "PATCH") && segs0[0] === "presence" && segs0.length === 2) device = deviceOf(f.body);
  const bodyText = await res.text();
  let body = null;
  try { body = bodyText ? JSON.parse(bodyText) : null; } catch { body = null; }
  const extra = {};
  const etag = res.headers.get("etag");
  if (etag) extra.etag = etag;
  const ra = res.headers.get("retry-after");
  if (ra) extra.retryAfter = Number(ra);
  answer(res.status, body, extra);
  // 「删除我们的数据」 over this socket: every other socket of the room was closed already; this one after its answer.
  if (method === "DELETE" && res.ok && String(f.path ?? "").split("/").filter(Boolean).length === 0) {
    return { close: { code: 1000, reason: "deleted" } };
  }
  return method !== "GET" && res.ok ? { wrote: true } : null;
}

/** The socket is gone: its volatile presence is stored (relay.flushSocket). */
export function onSocketGone(relay, rid, handle) {
  try { relay.flushSocket(rid, handle); } catch { /* the room was deleted meanwhile */ }
  flushSocketStats(relay, handle);
  if (handle.state) handle.state.subs = [];
}
