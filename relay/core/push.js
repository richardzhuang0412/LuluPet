// 噜噜中转 sends Web Push itself (v0.30, docs/upgrade-compat.md §40, design/hosted/DESIGN.md §2.4): when a NEW
// message lands in a hosted pair, the recipient seat's browser subscriptions get a push — unless that seat is at a
// device that shows the message already. The relay cannot read messages, so the push carries the message's sealed
// envelope as it is (the page's service worker opens it with the pair key it keeps in IndexedDB, web/sw.js) plus a
// content-free fallback line chosen from the plaintext push hint `p`. Web Push encrypts the whole payload once more
// to the browser (core/webpush.js).
//
// Who gets it = functions/src/rules.js (the own-Firebase push path) ported onto the hosted plaintext fields:
//   push/<seat>/<subId>     {endpoint, keys, device, phone, at, key, prefs, vis?}   (written by web/js/net/push.js)
//   presence/<seat>         {lastSeen, device, q?}   q = 勿扰 / 专注 until (ms, 0 = until turned off)
//   devices/<seat>/<id>     {kind, activeAt, at, vis?}   (web/js/net/devices.js, the Mac ≥ 0.19; only while the seat
//                           has a subscription)
// Rules: "here" (this subscription's own page is on screen, or its browser holds the seat presence) → no push;
// "elsewhere" (another device of the seat had real input within 3 min) → only when prefs.onlyWhenAway is off;
// "away" → push. 勿扰 / 专注 → silent push, or none with prefs.dnd "skip". No eye-drop pushes on the relay (their
// schedule is sealed).
//
// Bursts: one push per subscription per COALESCE_MS for messages / answers (a reminder always goes). The memory is
// the object's own (an evicted Durable Object forgets it: at worst one extra push). No timers, no storage writes,
// except deleting a subscription the push service says is gone (404 / 410).

import { isPushEndpoint } from "./rules.js";
import { importVapid, pushRequest, MAX_PLAINTEXT } from "./webpush.js";
import { dayHour } from "./stats.js";

export const SEATS = ["lulu", "lumei"];
/** Same constants as web/js/core/devices.js and presence.js (relay/test/push.test.mjs checks they agree). */
export const ACTIVE_WINDOW_MS = 180_000;
export const VISIBLE_FRESH_MS = 90_000;
export const STALE_MS = 7 * 86_400_000;
export const FUTURE_SLACK_MS = 300_000;
export const ONLINE_THRESHOLD_MS = 75_000;
/** A message whose ts is older than this (an outbox that waited all night) is not pushed (functions MAX_AGE_MS). */
export const MAX_AGE_MS = 6 * 3_600_000;
export const COALESCE_MS = 30_000;
export const KEY_PREFIX = 16;
export const TTL = { m: 6 * 3600, r: 2 * 3600, a: 3600 };
export const SEND_TIMEOUT_MS = 10_000;
/** Content-free lines for a push whose envelope does not fit or does not open (the page shows the real one). */
export const FALLBACK = Object.freeze({
  m: { title: "噜噜桌宠", body: "TA 给你发了一条消息" },
  r: { title: "噜噜桌宠", body: "TA 给你发了一个提醒" },
  a: { title: "噜噜桌宠", body: "TA 回复了你的提醒" },
});

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const num = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : 0);
export const otherSeat = (s) => (s === "lulu" ? "lumei" : s === "lumei" ? "lulu" : null);

// ---- decoding (tolerant, like the functions) ----

export function decodePrefs(p) {
  const o = isObj(p) ? p : {};
  return { messages: o.messages !== false, reminders: o.reminders !== false, onlyWhenAway: o.onlyWhenAway !== false, dnd: o.dnd === "skip" ? "skip" : "silent" };
}

export function decodeSub(id, v) {
  if (!isObj(v) || !isPushEndpoint(v.endpoint) || !isObj(v.keys) || typeof v.keys.p256dh !== "string" || typeof v.keys.auth !== "string") return null;
  return {
    id: String(id), endpoint: v.endpoint, keys: { p256dh: v.keys.p256dh, auth: v.keys.auth },
    device: typeof v.device === "string" ? v.device.slice(0, 64) : "", phone: v.phone === true,
    key: typeof v.key === "string" ? v.key.slice(0, KEY_PREFIX) : "", prefs: decodePrefs(v.prefs),
    vis: isObj(v.vis) ? { hidden: v.vis.hidden === true, at: num(v.vis.at) } : null,
  };
}
export const decodeSubs = (node) => (isObj(node) ? Object.keys(node).sort().map((k) => decodeSub(k, node[k])).filter(Boolean) : []);

export function decodeDevices(node, now) {
  if (!isObj(node)) return [];
  return Object.keys(node).sort().map((id) => {
    const v = node[id];
    if (!isObj(v) || typeof v.at !== "number" || !Number.isFinite(v.at)) return null;
    return { id, activeAt: num(v.activeAt), at: num(v.at), vis: v.vis === "visible" || v.vis === "hidden" ? v.vis : null };
  }).filter((r) => r && now - r.at <= STALE_MS);
}

/** Hosted presence outer part → {lastSeen, device, q} (q: undefined = not quiet). */
export function decodePresence(v) {
  if (!isObj(v)) return null;
  return { lastSeen: num(v.lastSeen), device: typeof v.device === "string" ? v.device : "", q: typeof v.q === "number" && Number.isFinite(v.q) ? v.q : undefined };
}

export const isOnline = (lastSeen, now) => lastSeen > 0 && now - lastSeen <= ONLINE_THRESHOLD_MS;
export const isActivelyUsed = (d, now) => !!d && d.activeAt > 0 && d.activeAt <= now + FUTURE_SLACK_MS && now - d.activeAt <= ACTIVE_WINDOW_MS;
export const isVisibleNow = (d, now) => !!d && d.vis === "visible" && d.at <= now + FUTURE_SLACK_MS && now - d.at <= VISIBLE_FRESH_MS;
/** 勿扰 / 专注 (q stays on the presence after sign-off, like the self-hosted `dnd`). */
export const isQuiet = (presence, now) => presence?.q !== undefined && (presence.q === 0 || presence.q > now);

function hiddenNow(sub, own) {
  if (own?.vis && (!sub.vis || own.at >= sub.vis.at)) return own.vis === "hidden";
  return sub.vis?.hidden === true;
}

/** "here" | "elsewhere" | "away" for one subscription (functions/src/rules.js whereIs). */
export function whereIs(sub, presence, now, devices = []) {
  const own = sub.device ? devices.find((d) => d.id === sub.device) ?? null : null;
  if (isVisibleNow(own, now)) return "here";
  if (presence && isOnline(presence.lastSeen, now) && sub.device && presence.device === sub.device
      && !(sub.phone && hiddenNow(sub, own))) return "here";
  if (devices.some((d) => d.id !== sub.device && isActivelyUsed(d, now))) return "elsewhere";
  return "away";
}

export function shouldSend(sub, presence, now, devices = []) {
  const w = whereIs(sub, presence, now, devices);
  return w === "away" || (w === "elsewhere" && !sub.prefs.onlyWhenAway);
}

/**
 * A new sealed message → {p, to, category, ttl, urgency} or null (not pushed: `p` "0" / missing, stale, malformed).
 * The relay only sees the plaintext envelope fields (from, ts, p).
 */
export function messagePlan(value, now) {
  if (!isObj(value) || value.kind !== "sealed" || !["m", "r", "a"].includes(value.p)) return null;
  const to = otherSeat(value.from);
  if (!to || typeof value.ts !== "number" || now - value.ts > MAX_AGE_MS) return null;
  return { p: value.p, to, category: value.p === "m" ? "messages" : "reminders", ttl: TTL[value.p], urgency: value.p === "r" ? "high" : "normal" };
}

/** Subscriptions to push to, each with `silent` (functions messageTargets). */
export function messageTargets({ plan, subsNode, presenceRaw, devicesRaw, now, publicKey }) {
  const subs = decodeSubs(subsNode).filter((s) => (!s.key || !publicKey || s.key === publicKey.slice(0, KEY_PREFIX)) && s.prefs[plan.category]);
  if (!subs.length) return [];
  const presence = decodePresence(presenceRaw);
  const quiet = isQuiet(presence, now);
  const devices = decodeDevices(devicesRaw, now);
  return subs.filter((s) => !(quiet && s.prefs.dnd === "skip")).filter((s) => shouldSend(s, presence, now, devices)).map((sub) => ({ sub, silent: quiet }));
}

/**
 * The push payload (read by web/sw.js): {v: 1, kind: "sealed", key, tag, p, title, body, sealed?, silent?}.
 * `sealed` = the envelope exactly as stored (left out when the whole payload would not fit one push message).
 * Never the routing id, a pair code or anything the relay can read beyond `p`.
 */
export function buildPayload(key, envelope, plan, silent = false) {
  const fb = FALLBACK[plan.p];
  const payload = { v: 1, kind: "sealed", key, tag: "msg-" + key, p: plan.p, title: fb.title, body: fb.body, sealed: envelope };
  if (silent) payload.silent = true;
  if (new TextEncoder().encode(JSON.stringify(payload)).length > MAX_PLAINTEXT) delete payload.sealed;
  return payload;
}

/** "fcm" | "apple" | "mozilla" | "wns" | "other" (statistics only). */
export function serviceOf(endpoint) {
  const h = (() => { try { return new URL(endpoint).hostname; } catch { return ""; } })();
  return /googleapis\.com$/.test(h) ? "fcm" : /push\.apple\.com$/.test(h) ? "apple" : /mozilla\.com$/.test(h) ? "mozilla" : /notify\.windows\.com$/.test(h) ? "wns" : "other";
}

/**
 * The relay's push hook. `relay.onWrite = (ev) => sender.onWrite(ev)`; reads happen synchronously in the write's turn
 * (SQLite + the sockets' held presence), sending runs in `waitUntil` (the Durable Object's ctx.waitUntil).
 *   vapid: {publicKey, privateKey, subject}   fetch: the network (tests: a fake push service)
 *   statsSink(raw): §38 batch of push counters (kind "push.<service>" by status class, "push.coalesced")
 */
export class PushSender {
  constructor({ relay, vapid, fetch = (...a) => globalThis.fetch(...a), now = () => Date.now(), waitUntil = (p) => p,
    coalesceMs = COALESCE_MS, statsSink = null, log = () => {} }) {
    this.relay = relay;
    this.fetch = fetch;
    this.now = now;
    this.waitUntil = waitUntil;
    this.coalesceMs = coalesceMs;
    this.statsSink = statsSink;
    this.log = log;
    this.publicKey = vapid.publicKey;
    this.vapid = importVapid(vapid);
    this.vapid.catch(() => log("push: VAPID key unusable, no pushes"));
    this.last = new Map();   // "<rid> <subId>" → ms of the last push
    this.pending = new Set();
    relay.pushPublicKey = vapid.publicKey;
  }

  /** Attaches to a relay: its onWrite now feeds this sender. */
  static attach(relay, opts) {
    const s = new PushSender({ relay, ...opts });
    const prev = relay.onWrite;
    relay.onWrite = (ev) => { prev(ev); s.onWrite(ev); };
    return s;
  }

  onWrite(ev) {
    if (this.relay.mode !== "hosted" || ev.rid.startsWith("g:") || ev.segs[0] !== "messages" || !ev.fresh?.size) return;
    const items = ev.kind === "patch" && ev.segs.length === 1 ? Object.entries(ev.value ?? {}) : ev.segs.length === 2 ? [[ev.segs[1], ev.value]] : [];
    for (const [key, value] of items) {
      if (value === null || !ev.fresh.has(key)) continue;
      try { this.message(ev.rid, key, value); } catch (e) { this.log(`push: ${e?.message ?? e}`); }
    }
  }

  /** One new message: who gets it (now, from storage) and the sending (later, in waitUntil). */
  message(rid, key, value) {
    const now = this.now();
    const plan = messagePlan(value, now);
    if (!plan) return;
    const subsNode = this.relay.nodeOf(rid, `push/${plan.to}`);
    if (!isObj(subsNode)) return;   // the common case: one row read, nothing else
    const targets = messageTargets({
      plan, subsNode, now, publicKey: this.publicKey,
      presenceRaw: this.relay.nodeOf(rid, `presence/${plan.to}`), devicesRaw: this.relay.nodeOf(rid, `devices/${plan.to}`),
    });
    const stats = {};
    const go = [];
    for (const t of targets) {
      const k = `${rid} ${t.sub.id}`;
      if (plan.p !== "r" && now - (this.last.get(k) ?? -Infinity) < this.coalesceMs) { stats["push.coalesced|skip"] = (stats["push.coalesced|skip"] ?? 0) + 1; continue; }
      this.last.set(k, now);
      go.push(t);
    }
    if (this.last.size > 2000) for (const [k, t] of this.last) if (now - t >= this.coalesceMs) this.last.delete(k);
    if (!go.length) { this.count(stats, now); return; }
    const p = this.deliver(rid, plan, key, value, go, stats, now);
    this.pending.add(p);
    p.finally(() => this.pending.delete(p));
    this.waitUntil(p);
  }

  async deliver(rid, plan, key, envelope, targets, stats, now) {
    let vapid;
    try { vapid = await this.vapid; } catch { return; }
    const gone = [];
    await Promise.all(targets.map(async ({ sub, silent }) => {
      let status = 0;
      try {
        const { url, init } = await pushRequest({ sub, payload: buildPayload(key, envelope, plan, silent), vapid, ttl: plan.ttl, urgency: plan.urgency, now });
        const signal = typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(SEND_TIMEOUT_MS) : undefined;
        const res = await this.fetch(url, { ...init, signal });
        status = res.status;
        try { await res.body?.cancel(); } catch { /* no body */ }
      } catch {
        status = 0;
      }
      if (status === 404 || status === 410) gone.push(sub.id);
      const cls = status >= 200 && status < 300 ? "2xx" : status === 404 || status === 410 ? "gone" : status === 429 ? "429" : status >= 400 && status < 500 ? "4xx" : "5xx";
      const k = `push.${serviceOf(sub.endpoint)}|${cls}`;
      stats[k] = (stats[k] ?? 0) + 1;
    }));
    if (gone.length) this.dropGone(rid, plan.to, gone);
    this.count(stats, now);
  }

  /** The push service says these subscriptions are gone: delete them (through the relay, so streams see it). */
  dropGone(rid, seat, ids) {
    const body = Object.fromEntries(ids.map((id) => [id, null]));
    const req = new Request(`https://relay.internal/pairs/${rid}/push/${seat}.json`, { method: "PATCH", body: JSON.stringify(body) });
    const p = this.relay.fetch(req, { ip: "push" }).catch((e) => this.log(`push: drop ${e?.message ?? e}`));
    this.waitUntil(p);
    return p;
  }

  count(stats, now) {
    if (!this.statsSink || !Object.keys(stats).length) return;
    const { day, hour } = dayHour(now);
    const x = Object.fromEntries(Object.entries(stats).map(([k, n]) => [`pairs|relay|${k}`, n]));
    try { this.statsSink({ v: 1, hours: [{ day, hour, x, cc: {} }], rooms: {}, devices: {} }); } catch { /* never breaks sending */ }
  }

  /** Tests: every send started so far has finished. */
  async idle() { while (this.pending.size) await Promise.allSettled([...this.pending]); }
}

/** VAPID settings from an environment (Worker env / process.env): null unless the key pair is complete. */
export function vapidFromEnv(env) {
  const pub = env?.VAPID_PUBLIC_KEY, priv = env?.VAPID_PRIVATE_KEY;
  if (typeof pub !== "string" || !/^B[A-Za-z0-9_-]{86}$/.test(pub.trim()) || typeof priv !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(priv.trim())) return null;
  return { publicKey: pub.trim(), privateKey: priv.trim(), subject: typeof env.VAPID_SUBJECT === "string" ? env.VAPID_SUBJECT.trim() : "" };
}
