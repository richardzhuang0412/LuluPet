// The pair's database, whichever server it is on:
//   self-hosted (config without `server`, or "firebase") → createFirebase() exactly as before (same bytes on the wire);
//   噜噜中转   (config.server === "hosted")             → the same interface on /pairs/<routingId>/ of the relay, with
//     every write sealed and every read opened (design/hosted/DESIGN.md §2.3):
//       messages/<key>   {from, ts, kind: "sealed", v: 2, p, n, c}   (inner = the message payload as today)
//       presence/<seat>  {lastSeen, device?, q?, n, c}               (inner = the rest of the heartbeat body)
//       tools/<seat>/…   each leaf written = {n, c}                   (outer empty)
//       read / devices / push                                         plaintext, unchanged
//     A message that does not open is dropped (counted in `stats.dropped`, never thrown at the caller); a presence
//     that does not open reads as its plaintext part only ({lastSeen, device}); a tools leaf that does not open is
//     left out. Readers therefore see exactly what a self-hosted pair would give them.
//
//   const db = createPairDb(config, {fetch, EventSource});
//   db.get / put / patch / del / openEventSource   (firebase.js interface)
//   db.delPair()   hosted only: DELETE /pairs/<routingId>.json (「删除我们在中转上的数据」)

import { createFirebase, FirebaseError, gateFor } from "./firebase.js";
import { parseHostedCode, derive, seal, open, sealMessage } from "../core/e2e.js";
import { pushHint, splitPresence, joinPresence } from "../core/hosted.js";

export const isHostedConfig = (config) => config?.server === "hosted";

export function createPairDb(config, { fetch, EventSource, WebSocket } = {}) {
  if (!isHostedConfig(config)) {
    return createFirebase({ databaseURL: config?.databaseURL, pairCode: config?.pairCode, fetch, EventSource });
  }
  return createSealedDb(config, { fetch, EventSource, WebSocket });
}

// One derivation per code per page (HKDF is cheap, but every module makes its own db).
const derived = new Map();
function keysFor(secret) {
  if (!derived.has(secret)) derived.set(secret, derive(secret));
  return derived.get(secret);
}

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isEnvelope = (v) => isObj(v) && typeof v.n === "string" && typeof v.c === "string";
const isLeaf = (v) => isObj(v) && Object.keys(v).length === 2 && isEnvelope(v);
const segments = (path) => String(path ?? "").split("/").filter(Boolean);

/** Opens whatever the relay returned for `path` (see the table above). Never throws. */
export async function openAt(keys, path, value, stats = { dropped: 0 }) {
  if (value == null) return value;
  const segs = segments(path);
  const [section] = segs;
  const openMessage = async (key, env) => {
    try {
      if (!isEnvelope(env) || env.kind !== "sealed") throw new Error("not sealed");
      return await open(keys, `messages/${key}`, env);
    } catch {
      stats.dropped++;
      return undefined;
    }
  };
  const openPresence = async (seat, env) => {
    if (!isObj(env)) return env;
    const { n, c, ...outer } = env;
    const plain = joinPresence(outer, null);
    if (!isEnvelope(env)) return plain;
    try {
      return joinPresence(outer, await open(keys, `presence/${seat}`, env));
    } catch {
      stats.dropped++;
      return plain;
    }
  };
  const openTree = async (p, v) => {
    if (isLeaf(v)) {
      try { return await open(keys, p, v); } catch { stats.dropped++; return undefined; }
    }
    if (!isObj(v)) return undefined;   // plaintext in a hosted tools tree: never trusted
    const out = {};
    for (const [k, child] of Object.entries(v)) {
      const o = await openTree(`${p}/${k}`, child);
      if (o !== undefined) out[k] = o;
    }
    return out;
  };
  const children = async (v, fn) => {
    if (!isObj(v)) return {};
    const entries = await Promise.all(Object.entries(v).map(async ([k, x]) => [k, await fn(k, x)]));
    const out = {};
    for (const [k, x] of entries) if (x !== undefined) out[k] = x;
    return out;
  };

  if (section === "messages") {
    if (segs.length === 1) return children(value, openMessage);
    if (segs.length === 2) return (await openMessage(segs[1], value)) ?? null;
    return null;
  }
  if (section === "presence") {
    if (segs.length === 1) return children(value, openPresence);
    if (segs.length === 2) return openPresence(segs[1], value);
    return null;
  }
  if (section === "tools") return (await openTree(segs.join("/"), value)) ?? null;
  return value;   // read / devices / push: plaintext
}

/** Seals a write at `path`. PATCH bodies (`{child: value | null}`) are sealed child by child. */
export async function sealAt(keys, path, body, { patch = false } = {}) {
  if (body == null) return body;
  const segs = segments(path);
  const [section] = segs;
  if (patch) {
    const out = {};
    for (const [k, v] of Object.entries(body)) out[k] = await sealAt(keys, `${segs.join("/")}/${k}`, v);
    return out;
  }
  if (section === "messages") {
    if (segs.length !== 2) throw new FirebaseError("http", 400);
    return sealMessage(keys, segs[1], body, pushHint(body));
  }
  if (section === "presence") {
    if (segs.length !== 2) throw new FirebaseError("http", 400);
    const { outer, inner } = splitPresence(body);
    return seal(keys, segs.join("/"), outer, inner);
  }
  if (section === "tools") return seal(keys, segs.join("/"), {}, body);
  return body;   // read / devices / push: plaintext by design (DESIGN §1.4)
}

/**
 * An EventSource over the relay that opens every `put` / `patch` before its listeners see it, in arrival order
 * (decryption is async; a queue keeps the order, errors included). Same surface the feeds use: addEventListener,
 * onerror, close().
 */
export class SealedEventSource {
  constructor(openInner, basePath, opener) {
    this.listeners = new Map();
    this.onerror = null;
    this.readyState = 0;
    this.closed = false;
    this.queue = Promise.resolve();
    this.basePath = basePath;
    this.opener = opener;
    openInner().then((es) => {
      if (this.closed) { try { es.close(); } catch { /* ignore */ } return; }
      this.inner = es;
      for (const name of ["put", "patch"]) es.addEventListener(name, (ev) => this.enqueue(() => this.relayData(name, ev)));
      for (const name of ["keep-alive", "cancel", "auth_revoked"]) es.addEventListener(name, (ev) => this.enqueue(() => this.fire(name, ev)));
      es.onerror = (ev) => this.enqueue(() => this.fail(ev));
    }, () => this.enqueue(() => this.fail()));
  }

  addEventListener(name, fn) {
    if (!this.listeners.has(name)) this.listeners.set(name, new Set());
    this.listeners.get(name).add(fn);
  }
  removeEventListener(name, fn) { this.listeners.get(name)?.delete(fn); }

  close() {
    this.closed = true;
    this.readyState = 2;
    try { this.inner?.close(); } catch { /* ignore */ }
  }

  enqueue(fn) { this.queue = this.queue.then(() => (this.closed ? undefined : fn())).catch(() => {}); }

  fire(name, ev) {
    if (this.closed) return;
    for (const fn of [...(this.listeners.get(name) ?? [])]) fn(ev);
  }

  fail(ev) {
    if (this.closed) return;
    this.onerror?.(ev ?? { type: "error" });
  }

  async relayData(name, ev) {
    let env;
    try { env = JSON.parse(ev.data); } catch { return; }
    if (!env || typeof env.path !== "string") return;
    const full = [...segments(this.basePath), ...segments(env.path)].join("/");
    const data = name === "patch" && isObj(env.data)
      ? await this.opener(full, env.data, { children: true })
      : await this.opener(full, env.data);
    this.fire(name, { type: name, data: JSON.stringify({ path: env.path, data: data ?? null }) });
  }
}

function createSealedDb(config, { fetch, EventSource, WebSocket }) {
  const secret = parseHostedCode(config.pairCode);
  if (!secret) throw new FirebaseError("badURL");
  const stats = { dropped: 0 };
  const ready = keysFor(secret).then((keys) => ({
    keys,
    // v0.27: one WebSocket per room on the relay (relay-socket.js), REST + SSE when it cannot be had.
    fb: createFirebase({ databaseURL: config.databaseURL, pairCode: keys.routingId, fetch, EventSource, WebSocket, socket: true }),
  }));
  // A PATCH event's data is {child: value}: open each child at <path>/<child>.
  const opener = async (path, data, { children = false } = {}) => {
    const { keys } = await ready;
    if (!children) return openAt(keys, path, data, stats);
    const out = {};
    for (const [k, v] of Object.entries(data)) {
      const o = v === null ? null : await openAt(keys, `${path}/${k}`, v, stats);
      if (o !== undefined) out[k] = o;
    }
    return out;
  };

  return {
    hosted: true,
    stats,
    ready: ready.then(() => undefined),
    retryIn: () => gateFor(config.databaseURL, fetch).blockedFor(),
    serverTrouble: () => gateFor(config.databaseURL, fetch).serverTrouble(),   // v0.25.1: the server's back-off (core/retry.js)
    netFailures: () => gateFor(config.databaseURL, fetch).netFailures,
    /** v0.27.1: `fn(downSince)` when the room's socket is back (relay-socket.js onBack); returns the unsubscribe. */
    onSocketBack(fn) {
      let off = null, gone = false;
      ready.then(({ fb }) => { if (!gone) off = fb.onSocketBack(fn); }, () => {});
      return () => { gone = true; off?.(); };
    },
    async get(path, opts = {}) {
      const { keys, fb } = await ready;
      // A shallow read is keys only ({child: true | scalar}): nothing sealed comes back, so nothing to open.
      if (/(^|&)shallow=true(&|$)/.test(opts.query ?? "")) return fb.get(path, opts);
      return openAt(keys, path, await fb.get(path, opts), stats);
    },
    async put(path, body, opts = {}) {
      const { keys, fb } = await ready;
      await fb.put(path, await sealAt(keys, path, body), opts);
      return body;
    },
    async patch(path, body, opts = {}) {
      const { keys, fb } = await ready;
      await fb.patch(path, await sealAt(keys, path, body, { patch: true }), opts);
      return body;
    },
    async del(path, opts = {}) {
      const { fb } = await ready;
      return fb.del(path, opts);
    },
    async delPair(opts = {}) {
      const { fb } = await ready;
      return fb.delPair(opts);
    },
    openEventSource(path, query) {
      return new SealedEventSource(async () => (await ready).fb.openEventSource(path, query), path, opener);
    },
  };
}
