// A group's database, /groups/<routingId>/ on 噜噜中转 or on a self-hosted Firebase — one sealed format on both
// (docs/group-protocol.md §3). Same REST client as pairs (firebase.js with root "groups"), every record sealed with
// the group key on write and opened + validated on read; anything that does not open or validate is dropped and
// counted in `stats.dropped`, never shown.
//
//   members/<slot>        {k, at, n, c}                   → read as memberFrom(): {slot, k, nick, character, color, …}
//   presence/<slot>       {lastSeen, device?, n, c, room?} → {lastSeen, device, ...inner, room: pos | undefined}
//   presence/<slot>/room  {n, c}                           → room position (isRoomPos) or null
//   messages/<key>        {from, ts, kind:"sealed", v:2, p, n, c} → groupMessageFrom()
//   meta/name             {at, n, c}                       → {name, by, nick, at}
//   meta/closed, read/<slot>                               plaintext
//
//   const db = createGroupDb({databaseURL, secret}, {fetch, EventSource});
//   db.get / put / patch / del / openEventSource / claim(slot, member) / delGroup()

import { createFirebase, FirebaseError, gateFor } from "./firebase.js";
import { SealedEventSource } from "./pair-db.js";
import {
  deriveGroup, sealMember, sealPresence, sealRoom, sealGroupMessage, sealMetaName, openGroup, isRoomPos, memberFrom,
  groupMessageFrom, metaNameFrom, isSlot,
} from "../core/group.js";

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isEnvelope = (v) => isObj(v) && typeof v.n === "string" && typeof v.c === "string";
const segments = (path) => String(path ?? "").split("/").filter(Boolean);

const derived = new Map();
const keysFor = (secret) => {
  if (!derived.has(secret)) derived.set(secret, deriveGroup(secret));
  return derived.get(secret);
};

/** Opens what the server returned for `path`. Never throws. */
export async function openGroupAt(g, path, value, stats = { dropped: 0 }) {
  if (value == null) return value;
  const segs = segments(path);
  const [section, a, b] = segs;
  const drop = () => { stats.dropped++; return undefined; };
  const member = async (slot, env) => {
    if (!isSlot(slot) || !isEnvelope(env)) return drop();
    try {
      const { n, c, ...outer } = env;
      return memberFrom(slot, outer, await openGroup(g, `members/${slot}`, env)) ?? drop();
    } catch { return drop(); }
  };
  const room = async (slot, env) => {
    if (!isEnvelope(env)) return drop();
    try {
      const pos = await openGroup(g, `presence/${slot}/room`, env);
      return isRoomPos(pos) ? pos : drop();
    } catch { return drop(); }
  };
  // A heartbeat (whole node or a PATCH of it): the plaintext part always, the sealed part if it opens.
  const heartbeat = async (slot, node) => {
    if (!isObj(node)) return undefined;
    const { n, c, room: r, ...outer } = node;
    const out = { lastSeen: Number.isSafeInteger(outer.lastSeen) ? outer.lastSeen : 0 };
    if (typeof outer.device === "string") out.device = outer.device;
    if (isEnvelope(node)) {
      try {
        const inner = await openGroup(g, `presence/${slot}`, { ...outer, n, c });
        if (isObj(inner)) for (const [k, v] of Object.entries(inner)) if (!(k in out) && k !== "room") out[k] = v;
      } catch { stats.dropped++; }
    }
    if (r !== undefined) out.room = r === null ? null : (await room(slot, r)) ?? null;
    return out;
  };
  const message = async (key, env) => {
    if (!isEnvelope(env) || env.kind !== "sealed") return drop();
    try { return groupMessageFrom(key, await openGroup(g, `messages/${key}`, env)) ?? drop(); } catch { return drop(); }
  };
  const children = async (v, fn) => {
    if (!isObj(v)) return {};
    const out = {};
    for (const [k, x] of await Promise.all(Object.entries(v).map(async ([k, x]) => [k, await fn(k, x)]))) if (x !== undefined) out[k] = x;
    return out;
  };
  const metaName = async (env) => {
    if (!isEnvelope(env)) return drop();
    try { return metaNameFrom(await openGroup(g, "meta/name", env)) ?? drop(); } catch { return drop(); }
  };

  if (section === "members") return segs.length === 1 ? children(value, member) : (await member(a, value)) ?? null;
  if (section === "presence") {
    if (segs.length === 1) return children(value, (slot, node) => (isSlot(slot) ? heartbeat(slot, node) : undefined));
    if (segs.length === 2) return (await heartbeat(a, value)) ?? null;
    if (segs.length === 3 && b === "room") return (await room(a, value)) ?? null;
    return null;
  }
  if (section === "messages") return segs.length === 1 ? children(value, message) : (await message(a, value)) ?? null;
  if (section === "meta") {
    if (segs.length === 1) {
      const out = {};
      if (value.name !== undefined) { const nm = await metaName(value.name); if (nm) out.name = nm; }
      if (isObj(value.closed)) out.closed = value.closed;
      return out;
    }
    if (a === "name") return (await metaName(value)) ?? null;
    return value;   // meta/closed: plaintext
  }
  if (section === undefined) {   // the whole group (tests / tools)
    const out = {};
    for (const k of ["members", "presence", "messages", "meta"]) if (value[k] !== undefined) out[k] = await openGroupAt(g, k, value[k], stats);
    if (value.read !== undefined) out.read = value.read;
    return out;
  }
  return value;   // read/<slot>: plaintext
}

/** Seals a write. `patch` = PATCH of presence/<slot> (the heartbeat); bodies elsewhere are PUTs. */
export async function sealGroupAt(g, path, body) {
  if (body == null) return body;
  const [section, a, b, ...rest] = segments(path);
  const bad = () => { throw new FirebaseError("http", 400); };
  if (rest.length) bad();
  if (section === "members") return isSlot(a) && !b ? sealMember(g, a, body) : bad();
  if (section === "presence") {
    if (!isSlot(a)) bad();
    if (b === "room") return sealRoom(g, a, body);
    return b ? bad() : sealPresence(g, a, body);
  }
  if (section === "messages") return a && !b ? sealGroupMessage(g, a, body) : bad();
  if (section === "meta" && a === "name" && !b) return sealMetaName(g, body);
  if (section === "meta" && a === "closed" && !b) return body;
  if (section === "read" && isSlot(a) && !b) return body;
  return bad();
}

/**
 * The db. `config` = {databaseURL (relay or Firebase), secret}. Methods resolve opened values / throw FirebaseError.
 * claim(slot, member): conditional PUT (if-match: null_etag) → "ok" | "taken" (412, or 403 from the claim-key rule).
 * If the conditional request cannot be made at all (a browser whose CORS preflight for if-match fails on a
 * self-hosted Firebase → network error), it is retried once as a plain PUT guarded by the claim-key rule.
 */
export function createGroupDb({ databaseURL, secret, hosted = false }, { fetch, EventSource, WebSocket } = {}) {
  const stats = { dropped: 0, conditionalFallbacks: 0 };
  const ready = keysFor(secret).then((g) => ({
    // v0.27: groups on 噜噜中转 (`hosted`) use one WebSocket per room (relay-socket.js); self-hosted Firebase: REST + SSE.
    g, fb: createFirebase({ databaseURL, pairCode: g.routingId, fetch, EventSource, WebSocket, socket: hosted, root: "groups" }),
  }));
  const opener = async (path, data, { children = false } = {}) => {
    const { g } = await ready;
    const segs = segments(path);
    // A PATCH event: data = {child: value}. presence/<slot> patches are a heartbeat (lastSeen, device, n, c).
    if (children && !(segs[0] === "presence" && segs.length === 2)) {
      const out = {};
      for (const [k, v] of Object.entries(data)) {
        const o = v === null ? null : await openGroupAt(g, `${path}/${k}`, v, stats);
        if (o !== undefined) out[k] = o;
      }
      return out;
    }
    return openGroupAt(g, path, data, stats);
  };
  return {
    stats,
    ready: ready.then((r) => r.g.routingId),
    retryIn: () => gateFor(databaseURL, fetch).blockedFor(),
    serverTrouble: () => gateFor(databaseURL, fetch).serverTrouble(),   // v0.25.1: the server's back-off (core/retry.js)
    netFailures: () => gateFor(databaseURL, fetch).netFailures,
    /** v0.27.1: `fn(downSince)` when the room's socket is back (relay-socket.js onBack); returns the unsubscribe. */
    onSocketBack(fn) {
      let off = null, gone = false;
      ready.then(({ fb }) => { if (!gone) off = fb.onSocketBack(fn); }, () => {});
      return () => { gone = true; off?.(); };
    },
    async routingId() { return (await ready).g.routingId; },
    async get(path, opts = {}) {
      const { g, fb } = await ready;
      return openGroupAt(g, path, await fb.get(path, opts), stats);
    },
    async put(path, body, opts = {}) {
      const { g, fb } = await ready;
      await fb.put(path, await sealGroupAt(g, path, body), opts);
      return body;
    },
    async patch(path, body, opts = {}) {
      const { g, fb } = await ready;
      await fb.patch(path, await sealGroupAt(g, path, body), opts);
      return body;
    },
    /** Which slots are taken (GET members?shallow=true; an optimization only — the claim decides). */
    async slotsTaken(opts = {}) {
      const v = await (await ready).fb.get("members", { ...opts, query: "shallow=true" });
      return new Set(isObj(v) ? Object.keys(v).filter(isSlot) : []);
    },
    async del(path, opts = {}) { return (await ready).fb.del(path, opts); },
    /**
     * Self-hosted housekeeping (group-protocol §7): deletes messages with `ts` ≤ `before`, `limit` per round, oldest
     * first (`orderBy="ts"&endAt=…&limitToFirst=…`, one PATCH of nulls per round). Only the outer `ts` is read, nothing
     * is opened. Returns how many went.
     */
    async deleteOld(before, { limit = 200, rounds = 5, ...opts } = {}) {
      const { fb } = await ready;
      let n = 0;
      for (let r = 0; r < rounds; r++) {
        const v = await fb.get("messages", { ...opts, query: `orderBy=%22ts%22&endAt=${Math.trunc(before)}&limitToFirst=${limit}` });
        const keys = Object.entries(isObj(v) ? v : {}).filter(([, m]) => Number.isFinite(m?.ts) && m.ts <= before).map(([k]) => k);
        if (!keys.length) break;
        await fb.patch("messages", Object.fromEntries(keys.map((k) => [k, null])), opts);
        n += keys.length;
        if (keys.length < limit) break;
      }
      return n;
    },
    async delGroup(opts = {}) { return (await ready).fb.delPair(opts); },
    async claim(slot, member, opts = {}) {
      const { g, fb } = await ready;
      const body = await sealGroupAt(g, `members/${slot}`, member);
      const attempt = async (headers) => {
        try { await fb.put(`members/${slot}`, body, { ...opts, headers }); return "ok"; } catch (e) {
          if (e instanceof FirebaseError && e.kind === "http" && (e.status === 412 || e.status === 403)) return "taken";
          throw e;
        }
      };
      try { return await attempt({ "if-match": "null_etag" }); } catch (e) {
        if (!(e instanceof FirebaseError) || e.kind !== "network" || opts.noFallback) throw e;
        stats.conditionalFallbacks++;
        // Plain PUT: look first and check afterwards, so even a database without the claim-key rule keeps a holder.
        const before = await fb.get(`members/${slot}`, opts);
        if (before != null && before.k !== member.k) return "taken";
        if ((await attempt(undefined)) !== "ok") return "taken";
        const after = await fb.get(`members/${slot}`, opts);
        return after?.k === member.k ? "ok" : "taken";
      }
    },
    openEventSource(path, query) {
      return new SealedEventSource(async () => (await ready).fb.openEventSource(path, query), path, opener);
    },
  };
}
