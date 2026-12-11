// The web client's connection to the pair (port of LuluSync/PairChannel.swift, spec §2, §4.2, §5.2, §10 W2).
//
//   const ch = createChannel({config: {databaseURL, pairCode, seat}, store, deviceId});
//   ch.addEventListener("message", (e) => e.detail.msg);
//   await ch.start();
//
// Methods: start() → Promise, stop(), send(msg, {trip}) → msg (as queued), markRead(msg), signOff() → Promise<boolean>,
// setLook({outfit, pose}), setDnd(dnd|null), setFocus(focus|null), peekPartner() → Promise<Presence|null>.
// Events (CustomEvent, payload in `event.detail`) — see EVENT SHAPES at the bottom of this file.

import { decodeChild, encodePayload } from "../core/message.js";
import { generatePushKey, isValidPushKey } from "../core/pushkey.js";
import { clampCursor, isFuture, queueFold, outboxVerdict } from "../core/wire.js";
import {
  decodePresence, isOnline, heartbeatPayload, signOffPayload, cleanOutfit, normalizePose, dndActive, focusActive,
} from "../core/presence.js";
import { seatYield, isWebDevice, adoptIdentity } from "../core/seat.js";
import { ReadCursor } from "../core/cursor.js";
import { MessageFeed, SEND_TIMEOUT_MS, PRESENCE_TIMEOUT_MS } from "./firebase.js";
import { createPairDb, isHostedConfig } from "./pair-db.js";
import { PresenceStream } from "./presence-stream.js";
import { createScheduler } from "./scheduler.js";
import { afterHold, RetryBackoff } from "../core/retry.js";
import { classifyLink } from "../core/link.js";

export const LOCK_NAME = "lulupet-channel";
const MAX_FAILED_KEPT = 200;   // OutboxStore.maxFailedKept
const SENT_KEYS_KEPT = 200;    // keys this browser sent, so their stream echo is never reported as `own`

/** Channel timing (ms). Tests shorten these; `feed` overrides FEED_TIMING in firebase.js. */
export const CHANNEL_TIMING = Object.freeze({
  seatCheckMs: 10_000,     // §4.2: read my own seat every 10 s (hosted: from the presence stream, no request) …
  heartbeatMs: 55_000,     // … and keep-alive 55 s after my last PUT (own timer; the tick is the fallback) (unless yielding to my Mac). v0.25.1: was
                           // 20 s; receivers keep their 75 s online window (upgrade-compat §27), a change beats at once
  beatRetryMs: 10_000,     // a keep-alive that failed is tried again this soon (not a whole keep-alive later)
  partnerPollMs: 15_000,   // Presence.pollInterval
  // v0.26 (= PairChannel.sendRetryBase / sendTries): a message is tried at once, then after 2, 4, 8 s (≈ 14 s); still not
  // out (or the relay holds us: at once) → 「没发出去 · 重发」. Never delivered later by itself: TA expects it now.
  sendRetryMs: 2_000,
  sendTries: 4,
  cursorWriteMs: 10_000,   // §5.2: shared read cursor written at most every 10 s
  sendTimeoutMs: SEND_TIMEOUT_MS,
  presenceTimeoutMs: PRESENCE_TIMEOUT_MS,
  signOffTimeoutMs: 2_000,
  lookBeatMinMs: 30_000,   // v0.25.1 (was 5 s, upgrade-compat §12): an outfit / pose change waits ≥ 30 s after the last write
  urgentBeatGapMs: 250,    // … 勿扰 / 专注 go out at once (≥ 0.25 s after the last write); both coalesce (PresenceWritePolicy)
});

export function createChannel(opts) {
  return new Channel(opts);
}

const otherSeat = (seat) => (seat === "lulu" ? "lumei" : "lulu");
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export class Channel extends EventTarget {
  /**
   * @param {object} o
   * @param {{databaseURL: string, pairCode: string, seat: "lulu"|"lumei"}} o.config
   * @param {{get(k), set(k, v), remove(k)}} o.store   values are JSON (see store.js)
   * @param {string} o.deviceId   "web-<uuid>"
   * config.server === "hosted" (噜噜中转): pairCode = "R1…", databaseURL = the relay; reads / writes go through pair-db.js.
   * Optional (tests): fetch, EventSource, scheduler, timing {…, feed: {…}, presence: {…}}, lock (false = no Web Lock),
   * lockName, lifecycle (false = no pagehide / visibility listeners), isHidden, now.
   * defaultOutfits {lulu?, lumei?}: the outfit published while no Mac has written my seat (§4.3).
   */
  constructor({ config, store, deviceId, fetch, EventSource, WebSocket, scheduler, timing = {}, lock = true, lockName = LOCK_NAME,
                lifecycle, isHidden, now, defaultOutfits = {}, isOnline } = {}) {
    super();
    if (config?.seat !== "lulu" && config?.seat !== "lumei") throw new Error("config.seat must be lulu or lumei");
    this.config = config;
    this.store = store;
    this.deviceId = deviceId;
    this.seat = config.seat;
    this.partnerSeat = otherSeat(config.seat);
    this.t = { ...CHANNEL_TIMING, ...timing };
    this.feedTiming = timing.feed ?? {};
    this.presenceTiming = timing.presence ?? {};
    this.useLock = lock;
    this.lockName = lockName;
    this.lifecycle = lifecycle ?? (typeof window !== "undefined" && typeof document !== "undefined");
    this.isHidden = isHidden;
    this.clock = now ?? (() => Date.now());
    this.isOnline = isOnline ?? (() => globalThis.navigator?.onLine !== false);
    this.givenScheduler = scheduler ?? null;
    // 噜噜中转 pairs: same paths on the relay, sealed / opened by pair-db.js; self-hosted: plain createFirebase().
    this.hosted = isHostedConfig(config);
    this.fb = createPairDb(config, { fetch, EventSource, WebSocket });

    this.session = null;       // token of the running start(); async continuations of an older one are dropped
    this.active = false;       // started and owning the lock
    this.timers = new Set();
    this._state = null;
    this._reason = null;
    this._trouble = null;

    this.defaultOutfits = defaultOutfits;
    this.identity = adoptIdentity(null, this.seat, defaultOutfits);
    this.mySeatPresence = undefined;   // undefined = not read yet; null = never written
    this.yielding = false;
    this.partnerPresence = undefined;
    this.partnerOnline = null;
    this.lastBeatAt = 0;
    this.lastSeatReadAt = 0;
    this.beaten = false;
    this.beatInFlight = false;   // v0.27.1: a heartbeat PUT is on its way
    this.lastBeatOkAt = -Infinity;   // … when the last one that went through was started
    this.reconnectBeats = 0;     // heartbeats written because the room's socket came back (tests, diagnostics)
    // A failed keep-alive is retried after beatRetryMs, doubling (jittered) up to a keep-alive (= the Mac's beatBackoff).
    this.beatBackoff = new RetryBackoff({ baseMs: this.t.beatRetryMs, capMs: this.t.heartbeatMs });
    this.signedOff = false;
    // What this web pet looks like / is doing (v2 §4.4). Written into the heartbeat only while this tab owns my seat;
    // while yielding to my Mac it is only remembered (and goes out with the first heartbeat after taking over).
    this.look = { outfit: null, pose: "idle" };
    this.dnd = null;      // {mood, until} (until 0 = until turned off), same as the Mac's presence `dnd`
    this.focus = null;    // {phase, until}, same as the Mac's presence `focus`
    this.lookAt = Infinity;   // when the pending change beat (lookTimer) fires
    this.lookTimer = null;

    this.delivered = new Set();
    this.ownSeen = new Set();
    this.sentIds = new Set();
    const stored = Number(store.get("lastReadTs"));
    this.lastReadTs = Number.isInteger(stored) && stored > 0 ? stored : 0;
    this.sharedReadTs = 0;      // last value read from / written to read/{seat}
    this.sharedWritten = 0;
    this.lastCursorWriteAt = 0;
    this.cursorTimer = null;

    // Outbox (§2.1, OutboxStore): same pair code and seat only, anything else is dropped. v0.26: what was still waiting
    // when the page went away is NOT sent by itself now (TA would get it hours late): it shows as 「没发出去 · 重发」.
    this.outbox = [];
    this.failed = [];
    this.failedMsgs = [];   // the failed messages themselves (for 「重发」), oldest first
    const saved = store.get("outbox");
    if (saved && saved.pairCode === config.pairCode && saved.seat === this.seat) {
      const valid = (m) => m && typeof m === "object" && isValidPushKey(m.id);
      const left = (Array.isArray(saved.messages) ? saved.messages : []).filter(valid);
      this.failedMsgs = (Array.isArray(saved.failedMsgs) ? saved.failedMsgs : []).filter(valid);
      for (const m of left) if (!this.failedMsgs.some((x) => x.id === m.id)) this.failedMsgs.push(m);
      this.failed = (Array.isArray(saved.failed) ? saved.failed : []).filter((x) => typeof x === "string");
      for (const m of left) if (!this.failed.includes(m.id)) this.failed.push(m.id);
    }
    const sentKeys = store.get("sentKeys");
    for (const k of Array.isArray(sentKeys) ? sentKeys : []) if (typeof k === "string") this.sentIds.add(k);
    for (const m of this.failedMsgs) this.sentIds.add(m.id);
    this.lastSentTs = this.failedMsgs.reduce((a, m) => Math.max(a, Number(m.ts) || 0), 0);
    this.tries = new Map();   // message id → tries so far (this page)
    this.persistOutbox();
    this.flushing = false;
    this.retryTimer = null;

    this.onPageHide = (e) => {
      this.writeCursor({ keepalive: true });
      this.signOff();
      if (e?.persisted) this.frozen = true;
    };
    this.onPageShow = (e) => {
      if (e?.persisted && this.frozen && this.session) { this.frozen = false; this.start(); }
    };
    this.onVisible = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") { this.feed?.nudge(); this.presenceStream?.nudge(); }
    };
    this.onOnline = () => { this.feed?.nudge(); this.presenceStream?.nudge(); };
  }

  // ---- public state ----

  /** "connecting" | "connected" | "polling" | "offline" | "misconfigured" | "elsewhere" | null (not started) */
  get state() { return this._state; }
  get reason() { return this._reason; }
  /** v0.26: while state is "offline": "offline" (no network here) | "busy" (噜噜中转 too full) | "unreachable". */
  get trouble() { return this._trouble; }
  /** v0.26: 噜噜中转 pair (the helper then offers 自建数据库). */
  get isHosted() { return this.hosted; }
  /** v0.26: messages of mine that did not go out (「没发出去 · 重发」), oldest first (copies). */
  get unsent() { return this.failedMsgs.map((m) => ({ ...m })); }
  get running() { return this.session !== null; }
  /** Unsent messages, oldest first (copies). */
  get pending() { return this.outbox.map((m) => ({ ...m })); }
  /** The outfit my messages and heartbeats carry: this web pet's own while it owns my seat, else my Mac's. */
  get outfit() {
    return (!this.yielding && cleanOutfit(this.look.outfit)) || this.identity.outfit || null;
  }

  // ---- lifecycle ----

  /**
   * Takes the Web Lock (another tab holding it → state "elsewhere" until it closes), reads the shared read cursor
   * and my seat's presence, then opens the message feed, the presence loops and the outbox. Resolves once running
   * (or once stop() cancelled a wait for the lock).
   */
  async start() {
    if (this.session) this.stop();
    const s = (this.session = {});
    this.signedOff = false;
    this.frozen = false;
    this.setState("connecting");
    if (this.lifecycle) this.listen(true);

    if (!(await this.acquireLock(s)) || s !== this.session) return;
    this.sched = this.givenScheduler ?? createScheduler();
    this.ownsScheduler = !this.givenScheduler;
    this.active = true;
    this.setState("connecting");
    // v0.27.1: the room's socket came back (relay / Durable Object restart, network) → presence at once.
    this.offSocketBack = this.fb.onSocketBack?.((since) => this.socketBack(s, since)) ?? null;

    // Hosted (DESIGN §3.2): both seats' presence come from one stream; the GETs in the ticks are only the fallback.
    if (this.hosted) {
      this.presenceStream = new PresenceStream({
        fb: this.fb, sched: this.sched, timing: this.presenceTiming,
        onSeat: (seat, raw) => {
          if (s === this.session && seat === this.partnerSeat) this.partnerRead(decodePresence(raw) ?? null);
        },
      });
      this.presenceStream.start();
    }

    // prelaunch-A: a cursor poisoned by a far-future value must not stall the stream.
    if (isFuture(this.lastReadTs, this.clock())) this.setLastRead(this.clock());
    await Promise.all([this.loadSharedCursor(s), this.seatTick(s, false)]);
    if (s !== this.session) return;

    this.feed = new MessageFeed({
      fb: this.fb,
      since: () => this.lastReadTs,
      onBatch: (children, backlog) => { if (s === this.session) this.handleBatch(children, backlog); },
      onState: (state, reason) => { if (s === this.session) this.feedState(state, reason); },
      sched: this.sched,
      timing: this.feedTiming,
      isHidden: this.isHidden,
    });
    this.feed.start();
    this.later(() => this.seatTick(s, true), this.t.seatCheckMs);
    this.partnerTick(s);
    this.flush();
    if (this.lastReadTs > this.sharedReadTs) this.scheduleCursorWrite();
  }

  /** Stops everything (feed, loops, retries) and releases the lock. Safe to call more than once. Writes nothing. */
  stop() {
    this.session = null;
    this.active = false;
    this.offSocketBack?.();
    this.offSocketBack = null;
    this.feed?.stop();
    this.feed = null;
    this.presenceStream?.stop();
    this.presenceStream = null;
    for (const h of this.timers) this.sched?.clearTimeout(h);
    this.timers.clear();
    this.cursorTimer = null;
    this.retryTimer = null;
    this.lookTimer = null;
    if (this.ownsScheduler) this.sched?.dispose();
    this.sched = null;
    this.lockWait?.abort();
    this.lockWait = null;
    this.releaseLock?.();
    this.releaseLock = null;
    if (this.lifecycle) this.listen(false);
    this.setState(null);
  }

  listen(on) {
    const w = globalThis;
    if (typeof w.addEventListener !== "function") return;
    const m = on ? "addEventListener" : "removeEventListener";
    w[m]("pagehide", this.onPageHide);
    w[m]("pageshow", this.onPageShow);
    w[m]("online", this.onOnline);
    if (typeof document !== "undefined") document[m]("visibilitychange", this.onVisible);
  }

  /** One leader tab per browser (§4.2). Resolves true once this tab holds the lock, false if stopped first. */
  acquireLock(s) {
    const locks = this.useLock ? globalThis.navigator?.locks : null;
    if (!locks?.request) return Promise.resolve(true);
    return new Promise((resolve) => {
      const hold = () => {
        if (s !== this.session) { resolve(false); return undefined; }
        resolve(true);
        return new Promise((release) => { this.releaseLock = release; });
      };
      locks.request(this.lockName, { ifAvailable: true }, (lock) => {
        if (lock) return hold();
        if (s !== this.session) { resolve(false); return undefined; }
        this.setState("elsewhere");
        const ac = new AbortController();
        this.lockWait = ac;
        locks.request(this.lockName, { signal: ac.signal }, () => { this.lockWait = null; return hold(); })
          .catch(() => resolve(false));
        return undefined;
      }).catch(() => resolve(false));
    });
  }

  later(fn, ms) {
    if (!this.sched) return null;
    const h = this.sched.setTimeout(() => { this.timers.delete(h); fn(); }, ms);
    this.timers.add(h);
    return h;
  }

  cancel(h) {
    if (h == null) return;
    this.sched?.clearTimeout(h);
    this.timers.delete(h);
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  setState(state, reason = null, trouble = null) {
    if (state === this._state && reason === this._reason && trouble === this._trouble) return;
    this._state = state;
    this._reason = reason;
    this._trouble = trouble;
    if (state !== null) this.emit("connection", trouble ? { state, reason, trouble } : { state, reason });
  }

  /**
   * v0.26: why the server can't be reached ("offline" | "busy" | "unreachable", core/link.js), from `e` (a FirebaseError)
   * and what this server's gate saw (a hold, a recent 429 / 5xx, network errors in a row).
   */
  linkTrouble(e = null) {
    const held = (this.fb.retryIn?.() ?? 0) > 0;
    const status = e?.status ?? (this.fb.serverTrouble?.() ? 503 : null);
    return classifyLink({ kind: held ? "throttled" : e?.kind ?? null, status, online: this.isOnline(),
      failures: this.fb.netFailures?.() ?? 0, hosted: this.hosted });
  }

  feedState(state, reason) {
    this.setState(state, reason, state === "offline" ? this.linkTrouble() : null);
    // Reads work again: don't make a waiting outbox sit out its retry delay.
    if ((state === "connected" || state === "polling") && this.retryTimer != null) {
      this.cancel(this.retryTimer);
      this.retryTimer = null;
      this.flush();
    }
  }

  /** Hosted pairs: envelopes that did not open (dropped messages; presence read as lastSeen / device only). */
  get undecryptable() { return this.fb.stats?.dropped ?? 0; }

  /** The presence of `seat`: from the hosted presence stream while it is live, else a GET. */
  async readPresence(seat) {
    if (this.presenceStream?.live) return this.presenceStream.get(seat);
    return this.fb.get(`presence/${seat}`, { timeoutMs: this.t.presenceTimeoutMs });
  }

  get readsWork() { return this._state === "connected" || this._state === "polling"; }

  // ---- receiving ----

  handleBatch(children, backlog) {
    const now = this.clock();
    const msgs = [];
    for (const [key, value] of Object.entries(children)) {
      const m = decodeChild(key, value, now);
      if (m) msgs.push(m);
    }
    msgs.sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const fresh = [];
    for (const m of msgs) {
      if (m.from === this.seat) {
        // My seat (home Mac / another web / my own echo): never shown; keeps my timestamps strictly increasing.
        this.lastSentTs = Math.max(this.lastSentTs, m.ts);
        // v0.26: one that looked failed (a timeout, a reload mid-send) went out after all: no 「没发出去」 any more.
        if (this.failed.includes(m.id)) this.clearFailed(m.id, true);
        if (!this.sentIds.has(m.id) && !this.ownSeen.has(m.id)) {
          this.ownSeen.add(m.id);
          this.emit("own", { msg: m });
        }
        continue;
      }
      if (this.delivered.has(m.id)) continue;
      this.delivered.add(m.id);
      fresh.push(m);
    }
    const { folded, kept } = queueFold(fresh);
    for (const m of folded) { this.cursor().delivered(m.id, m.ts); this.markRead(m); }
    if (folded.length) this.emit("folded", { count: folded.length });
    for (const m of kept) this.cursor().delivered(m.id, m.ts);
    if (!kept.length) return;
    if (backlog) this.emit("backlog", { msgs: kept });
    else for (const m of kept) this.emit("message", { msg: m, live: true });
  }

  cursor() {
    if (!this.readCursor) this.readCursor = new ReadCursor(this.lastReadTs);
    return this.readCursor;
  }

  /**
   * The message has been shown / dismissed. The cursor never passes a delivered message that is still unread
   * (PairChannel.markRead); it only moves forward. The shared cursor read/{seat} follows, throttled.
   */
  markRead(msg) {
    if (!msg || typeof msg.id !== "string" || !Number.isInteger(msg.ts)) return;
    const c = this.cursor().markRead(msg.id, msg.ts, this.clock());
    if (c > this.lastReadTs) {
      this.setLastRead(c);
      this.scheduleCursorWrite();
    }
  }

  setLastRead(ts) {
    this.lastReadTs = ts;
    this.store.set("lastReadTs", ts);
  }

  async loadSharedCursor(s) {
    try {
      const v = await this.fb.get(`read/${this.seat}`, { timeoutMs: this.t.presenceTimeoutMs });
      if (s !== this.session) return;
      const ts = Number.isInteger(v?.ts) ? v.ts : 0;
      this.sharedReadTs = Math.max(this.sharedReadTs, ts);
      const c = clampCursor(Math.max(this.lastReadTs, ts), this.clock());
      if (c > this.lastReadTs) this.setLastRead(c);
    } catch {
      // Unreachable: the local cursor alone (at worst a few repeats).
    }
  }

  scheduleCursorWrite() {
    if (!this.active || this.cursorTimer != null) return;
    const wait = Math.max(0, this.lastCursorWriteAt + this.t.cursorWriteMs - this.clock());
    this.cursorTimer = this.later(() => { this.cursorTimer = null; this.writeCursor(); }, wait);
  }

  /** PUT read/{seat} = {ts, device, at} when the cursor moved past what is there. */
  async writeCursor({ keepalive = false } = {}) {
    const value = Math.max(this.lastReadTs, this.sharedReadTs);
    if (value <= Math.max(this.sharedWritten, this.sharedReadTs)) return;
    if (!keepalive && !this.active) return;
    const now = this.clock();
    this.lastCursorWriteAt = now;
    const before = this.sharedWritten;
    this.sharedWritten = value;
    try {
      await this.fb.put(`read/${this.seat}`, { ts: value, device: this.deviceId, at: now },
        { timeoutMs: keepalive ? this.t.signOffTimeoutMs : this.t.presenceTimeoutMs, keepalive });
    } catch {
      if (this.sharedWritten === value) this.sharedWritten = before;
      if (!keepalive) this.scheduleCursorWrite();
    }
  }

  // ---- sending ----

  /**
   * Queues the message (persisted) and sends it as an idempotent PUT to its own push key. v0.26: tried 4 times within
   * ≈ 14 s (no more tries while the relay holds us), then 「没发出去」 (`sendFailed`), also when parked (400 / 413 / 422;
   * 401 / 403 while reads work). Never sent later by itself: `resend(id)` sends it again. `from` is my seat; `character` /
   * `outfit` default to my seat's identity (my own look while owning the seat, see `outfit`), `trip` to
   * `opts.trip`, else `msg.trip`, else "local" (v2 §4.1: "deliver" only when the little world really went out);
   * `ts` is made strictly increasing. Returns the message as queued (with its `id` = Firebase key). Messages queued
   * before start() go out once started.
   */
  send(msg, { trip } = {}) {
    const m = { ...msg };
    delete m.localId;
    m.from = this.seat;
    if (m.character == null) m.character = this.identity.character;
    const outfit = this.outfit;
    if (m.outfit == null && outfit) m.outfit = outfit;
    if (trip != null) m.trip = trip;
    if (m.trip == null) m.trip = "local";
    const now = this.clock();
    m.ts = Math.max(Number.isInteger(m.ts) ? m.ts : now, this.lastSentTs + 1);
    this.lastSentTs = m.ts;
    if (!isValidPushKey(m.id)) m.id = generatePushKey(m.ts);
    this.sentIds.add(m.id);
    this.store.set("sentKeys", [...this.sentIds].slice(-SENT_KEYS_KEPT));
    this.outbox.push(m);
    this.persistOutbox();
    this.flush();
    return { ...m };
  }

  persistOutbox() {
    if (!this.outbox.length && !this.failed.length) { this.store.remove("outbox"); return; }
    const failed = this.failed.slice(-MAX_FAILED_KEPT);
    this.store.set("outbox", {
      pairCode: this.config.pairCode, seat: this.seat, messages: this.outbox, failed,
      failedMsgs: this.failedMsgs.filter((m) => failed.includes(m.id)),
    });
  }

  /** v0.26: the message did not go out: 「没发出去 · 重发」 (kept across reloads until resent or seen on the server). */
  markFailed(m, { status = null, trouble = null } = {}) {
    this.outbox = this.outbox.filter((x) => x.id !== m.id);
    this.tries.delete(m.id);
    if (!this.failed.includes(m.id)) this.failed.push(m.id);
    if (!this.failedMsgs.some((x) => x.id === m.id)) this.failedMsgs.push({ ...m });
    while (this.failedMsgs.length > MAX_FAILED_KEPT) this.failedMsgs.shift();
    this.persistOutbox();
    this.emit("sendFailed", { msg: { ...m }, status, trouble });
    if (trouble == null) this.emit("parked", { msg: { ...m }, status });
  }

  clearFailed(id, wentOut = false) {
    if (!this.failed.includes(id) && !this.failedMsgs.some((x) => x.id === id)) return;
    this.failed = this.failed.filter((x) => x !== id);
    this.failedMsgs = this.failedMsgs.filter((x) => x.id !== id);
    this.persistOutbox();
    if (wentOut) this.emit("sendOk", { id });
  }

  /**
   * 「重发」: a message of mine that did not go out is sent again as a NEW message (new ts and key: TA's stream only
   * takes messages newer than what TA has seen). The old one goes ("unsent" {id}: drop it from the record). Returns the
   * new message (as queued), or null when `id` is not a failed message.
   */
  resend(id) {
    const old = this.failedMsgs.find((m) => m.id === id);
    if (!old) return null;
    this.clearFailed(id);
    this.emit("unsent", { id });
    const m = { ...old };
    delete m.id;
    delete m.ts;
    m.trip = "local";   // no little world runs for a resend
    return this.send(m);
  }

  async flush() {
    if (this.flushing || !this.active || this.retryTimer != null) return;
    this.flushing = true;
    const s = this.session;
    try {
      while (s === this.session && this.outbox.length) {
        const next = this.outbox[0];
        try {
          await this.fb.put(`messages/${next.id}`, encodePayload(next), { timeoutMs: this.t.sendTimeoutMs });
          this.tries.delete(next.id);
          if (this.outbox[0]?.id === next.id) this.outbox.shift();
          this.persistOutbox();
          if (s === this.session) this.emit("sent", { msg: { ...next } });
        } catch (e) {
          if (s !== this.session) break;
          const status = e?.kind === "http" ? e.status : null;
          if (outboxVerdict(status, this.readsWork) === "park") {
            // The server refuses this very message for good: 「没发出去」, carry on with the rest.
            this.markFailed(next, { status });
            continue;
          }
          const tries = (this.tries.get(next.id) ?? 0) + 1;
          this.tries.set(next.id, tries);
          // v0.26: the relay holds us (too full) or the quick tries are used up → 「没发出去 · 重发」, never later by itself.
          if (e?.kind === "throttled" || tries >= this.t.sendTries) {
            // The ones queued behind it waited through the same trouble: they did not go out either (else each would
            // take its own ≈ 14 s, one after the other). Same as the Mac.
            const trouble = this.linkTrouble(e);
            for (const m of [...this.outbox]) this.markFailed(m, { status, trouble });
            continue;
          }
          this.retryTimer = this.later(() => { this.retryTimer = null; this.flush(); }, this.t.sendRetryMs * 2 ** (tries - 1));
          break;
        }
      }
    } finally {
      this.flushing = false;
    }
  }

  // ---- presence (§4.2 seat yield) ----

  /** Read my seat; adopt my Mac's identity; heartbeat unless my Mac is online there. */
  async seatTick(s, reschedule) {
    if (s !== this.session) return;
    let mine, ok = false;
    try {
      mine = decodePresence(await this.readPresence(this.seat));
      ok = true;
    } catch {
      // Network trouble: not a read; keep the last decision.
    }
    if (s !== this.session) return;
    const now = this.clock();
    if (ok) {
      this.lastSeatReadAt = now;
      const before = { presence: this.mySeatPresence, yielding: this.yielding, identity: this.identity };
      this.mySeatPresence = mine ?? null;
      // §4.3: copy my Mac's identity; a seat written by a web client (which copied it earlier) only until a Mac's is known.
      if (mine && !isWebDevice(mine.device)) { this.identity = adoptIdentity(mine, this.seat, this.defaultOutfits); this.identityFromMac = true; }
      else if (mine && !this.identityFromMac) this.identity = adoptIdentity(mine, this.seat, this.defaultOutfits);
      this.yielding = seatYield({ mine: mine ?? null, myDevice: this.deviceId, now }) === "yield";
      if (before.presence === undefined || !same(before.presence, this.mySeatPresence) || before.yielding !== this.yielding || !same(before.identity, this.identity)) {
        this.emit("mySeat", { presence: this.mySeatPresence, yielding: this.yielding, identity: { ...this.identity } });
      }
    }
    if (!this.yielding && !this.signedOff && now - this.lastBeatAt >= this.t.heartbeatMs) await this.beat(s);
    if (reschedule && s === this.session) this.later(() => this.seatTick(s, true), this.t.seatCheckMs);
  }

  async beat(s) {
    const now = this.clock();
    this.lastBeatAt = now;
    this.beaten = true;
    // v0.25.1: the next keep-alive exactly heartbeatMs after this beat (also after a change beat between two seat
    // ticks), not at the first 10 s tick past it: the gap TA sees stays at 55 s.
    this.cancel(this.keepAliveTimer);
    this.keepAliveTimer = this.later(() => {
      this.keepAliveTimer = null;
      if (s === this.session && !this.yielding && !this.signedOff && this.clock() - this.lastBeatAt >= this.t.heartbeatMs - 1000) this.beat(s);
    }, this.t.heartbeatMs);
    this.beatInFlight = true;
    try {
      await this.fb.put(`presence/${this.seat}`, heartbeatBody(this.myIdentity(), now, this.extras(now)),
        { timeoutMs: this.t.presenceTimeoutMs });
      this.beatInFlight = false;
      this.lastBeatOkAt = now;
      this.beatBackoff.reset();
    } catch {
      this.beatInFlight = false;
      // v0.25.1: with a 55 s keep-alive a lost beat matters (TA's 75 s window): try again in beatRetryMs (at a seat
      // tick), not a whole keep-alive later — then ~20 s, ~40 s, … ≤ a keep-alive while it keeps failing, and not
      // before the server's hold is over (= the Mac's PresenceWritePolicy.failed + beatBackoff). VM test v0.26: a fixed
      // 10 s retry wrote presence 6× a minute to a relay answering 503 (Retry-After not readable cross-origin).
      const retryIn = Math.min(Math.max(this.beatBackoff.next(), afterHold(this.fb.retryIn?.() ?? 0)), this.t.heartbeatMs);
      if (this.lastBeatAt === now) this.lastBeatAt = now - this.t.heartbeatMs + retryIn;
    }
  }

  /**
   * v0.27.1: the room's socket is back after `downSince` (it went down: a relay / Durable Object restart may have lost
   * the presence it held in memory), or the room switched to REST + SSE: heartbeat now instead of at the next
   * keep-alive (TA would see me offline for up to one). Coalesced: nothing while a heartbeat is on its way or when one
   * went through since the socket went down; a pending change beat rides on this one; it counts as the keep-alive.
   * Only once my seat was read (the first beat waits for the seat rule) and while this tab owns my seat.
   */
  socketBack(s, downSince) {
    if (s !== this.session || !this.active || this.yielding || this.signedOff || !this.lastSeatReadAt) return;
    if (this.beatInFlight || this.lastBeatOkAt >= downSince) return;
    this.cancel(this.lookTimer);
    this.lookTimer = null;
    this.lookAt = Infinity;
    this.reconnectBeats++;
    this.beat(s);
  }

  myIdentity() { return { ...this.identity, outfit: this.outfit, device: this.deviceId }; }

  /** {dnd, focus, pose} for presence.js: only what is on right now (a passed `until` = off). */
  extras(now) {
    const x = { pose: normalizePose(this.look.pose) };
    if (dndActive(this.dnd, now)) x.dnd = { mood: this.dnd.mood, until: this.dnd.until };
    if (focusActive(this.focus, now)) x.focus = { phase: this.focus.phase, until: this.focus.until };
    return x;
  }

  // ---- my look / 勿扰 / 专注 (v2 §4.4) ----

  /**
   * This web pet's outfit / pose (`pose` = PresenceLook.derive's word: idle | doze | quiet | focus | dnd | hidden |
   * weather:<look>). A field left undefined keeps its value; null clears it (outfit → my Mac's / the default).
   */
  setLook({ outfit, pose } = {}) {
    const next = { ...this.look };
    if (outfit !== undefined) next.outfit = cleanOutfit(outfit);
    if (pose !== undefined) next.pose = pose == null ? "idle" : normalizePose(pose);
    if (same(next, this.look)) return;
    this.look = next;
    this.lookChanged();
  }

  /** 勿扰 on this web: {mood, until} (Unix ms, 0 = until turned off), or null = off. */
  setDnd(dnd) {
    const next = dnd && typeof dnd === "object"
      ? { mood: typeof dnd.mood === "string" ? dnd.mood : "unsaid", until: Number.isFinite(dnd.until) ? Math.trunc(dnd.until) : 0 }
      : null;
    if (same(next, this.dnd)) return;
    this.dnd = next;
    this.lookChanged(true);
  }

  /** Pomodoro focus round running (not paused): {phase: "focus", until: Unix ms}, or null. */
  setFocus(focus) {
    const next = focus && typeof focus === "object" && Number.isFinite(focus.until)
      ? { phase: typeof focus.phase === "string" ? focus.phase : "focus", until: Math.trunc(focus.until) }
      : null;
    if (same(next, this.focus)) return;
    this.focus = next;
    this.lookChanged(true);
  }

  /**
   * A change to publish — only while owning my seat (= the Mac's PresenceWritePolicy). `urgent` (勿扰 / 专注): at once,
   * at least urgentBeatGapMs after the previous write; outfit / pose only (TA's 想 TA bubble): not sooner than
   * lookBeatMinMs (30 s) after the previous write of any kind. Changes in between ride on the one pending beat, which
   * counts as the keep-alive.
   */
  lookChanged(urgent = false) {
    if (!this.active || this.yielding || this.signedOff) return;
    const s = this.session;
    const now = this.clock();
    const gap = Math.min(urgent ? this.t.urgentBeatGapMs : this.t.lookBeatMinMs, this.t.heartbeatMs);
    const at = Math.max(now, this.lastBeatAt + gap);
    if (this.lookTimer != null && this.lookAt <= at) return;
    this.cancel(this.lookTimer);
    this.lookAt = at;
    // Even "now" waits for the end of this task: the shell sets look + 勿扰 + 专注 together, and they must leave in one beat.
    this.lookTimer = this.later(() => {
      this.lookTimer = null;
      if (s !== this.session || this.yielding || this.signedOff) return;
      this.beat(s);
    }, at - now);
  }

  /**
   * Clean sign-off (pagehide; also callable): `lastSeen: 0`, only when the last writer of my seat is this tab
   * (my Mac online there must never be signed off). No heartbeat after it until start() again.
   * Resolves true when the sign-off was written.
   */
  async signOff() {
    this.signedOff = true;
    const lastWriterIsMe = this.mySeatPresence?.device === this.deviceId || (this.beaten && this.lastBeatAt >= this.lastSeatReadAt);
    if (!this.beaten || this.yielding || !lastWriterIsMe) return false;
    try {
      const x = this.extras(this.clock());
      await this.fb.put(`presence/${this.seat}`, signOffBody(this.myIdentity(), x.dnd ? { dnd: x.dnd } : {}),
        { keepalive: true, timeoutMs: this.t.signOffTimeoutMs });
      return true;
    } catch {
      return false;
    }
  }

  async partnerTick(s) {
    if (s !== this.session) return;
    try {
      const p = decodePresence(await this.readPresence(this.partnerSeat)) ?? null;
      if (s !== this.session) return;
      this.partnerRead(p);
    } catch {
      // Network trouble: keep the last known presence.
    }
    if (s === this.session) this.later(() => this.partnerTick(s), this.t.partnerPollMs);
  }

  partnerRead(p) {
    const online = isOnline(p?.lastSeen, this.clock());
    if (!same(p, this.partnerPresence) || online !== this.partnerOnline) {
      this.partnerPresence = p;
      this.partnerOnline = online;
      this.emit("partner", { presence: p, online });
    }
  }

  /**
   * 偷看 (v2 §4.1): read the partner's presence right now (works before start() too). Resolves the decoded
   * presence, null = never written; a change also fires `partner`. Network trouble → the last known presence, or
   * the FirebaseError when nothing was ever read.
   */
  async peekPartner() {
    let p;
    try {
      p = decodePresence(await this.fb.get(`presence/${this.partnerSeat}`, { timeoutMs: this.t.presenceTimeoutMs })) ?? null;
    } catch (e) {
      if (this.partnerPresence !== undefined) return this.partnerPresence;
      throw e;
    }
    this.partnerRead(p);
    return p;
  }
}

// W1 presence.js v2 bodies: heartbeatPayload(identity, now, {dnd?, focus?, pose}) / signOffPayload(identity, {dnd?}).
const heartbeatBody = (identity, now, extras) => heartbeatPayload(identity, now, extras);
const signOffBody = (identity, extras) => signOffPayload(identity, extras);

/*
 * EVENT SHAPES (event.detail). `Msg` = W1's decodeChild() result: {id, from, kind, ts, text?, stickerId?, remind?,
 * ackOf?, answer?, character?, outfit?, trip?, v?, …}; `Presence` = W1's decodePresence() result.
 *
 *   connection {state, reason}   state: "connecting" | "connected" (stream) | "polling" (SSE fallback, reads work) |
 *                                "offline" (retrying) | "misconfigured" (reason: Chinese text, e.g.
 *                                "数据库规则拒绝访问 (HTTP 401)") | "elsewhere" (another tab owns the connection);
 *                                reason is null except for "misconfigured". v0.26: with "offline" also
 *                                trouble: "offline" (no network here) | "busy" (噜噜中转 too full) | "unreachable".
 *   backlog    {msgs: Msg[]}     partner messages that arrived while away (first put of a connection / first poll),
 *                                oldest first, at most 50, only ones not delivered before. For the summary card.
 *   message    {msg: Msg, live: true}   one live partner message (never repeated).
 *   folded     {count}           older backlog messages beyond the newest 50: already marked read, only counted.
 *   partner    {presence: Presence|null, online: boolean}   on every change of the partner's presence (null = never written).
 *   mySeat     {presence: Presence|null, yielding: boolean, identity: {character, mode, outfit?, place?}}
 *                                my seat as last read; yielding = my Mac is online there, so this tab does not heartbeat.
 *   sendFailed {msg: Msg, status: number|null, trouble: "offline"|"busy"|"unreachable"|null}   v0.26: the message did
 *                                not go out (quick tries used up / relay holding us / refused for good: trouble null):
 *                                「没发出去 · 重发」 (ch.unsent, ch.resend(id)). Never sent later by itself.
 *   sendOk     {id}              a message that looked failed went out after all (its echo came).
 *   unsent     {id}              resend(id): the old failed message leaves the record (a new one comes with the send).
 *   parked     {msg: Msg, status: number|null}   the server refused this message for good (also a sendFailed).
 *   sent       {msg: Msg}        (extra) the message reached the server.
 *   own        {msg: Msg}        (extra) a message from MY seat written elsewhere (home Mac / another web): not shown,
 *                                for sticker send counts and the 记录 history (history-db.js put).
 *
 * HEARTBEAT (PUT presence/{seat}, only while not yielding): {lastSeen, character, mode, device: "web-…", client: "web",
 * outfit?, place?, pose, dnd?: {mood, until}, focus?: {phase, until}} — outfit = setLook's while owning the seat
 * (else my Mac's); dnd / focus only while on. Sign-off: {lastSeen: 0, character, mode, device, client, outfit?,
 * place?, dnd?} (no pose / focus).
 */
