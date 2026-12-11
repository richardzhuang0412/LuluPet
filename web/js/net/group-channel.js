// The web client's connection to its group (噜噜客厅, docs/group-protocol.md). Separate from the pair's channel:
// own config (`lulupet.group`), own Web Lock, own record database; a browser can be in a pair and a group at once.
//
//   const ch = new GroupChannel({config, deviceId, store});
//   ch.addEventListener("members" | "presence" | "room" | "message" | "meta" | "connection", (e) => e.detail);
//   my own sends: "sent" (at once) → "sendOk" | "sendFailed" (3 tries; kept in `outbox` / store "outbox" across
//   restarts until ch.resend(id), which emits "unsent" for the old one and sends a fresh copy)
//   await ch.start();  ch.sendText("hi", {to: "m2"});  ch.writeRoom(pos);  ch.setRoomOpen(true);  ch.stop();
//
// Only the active device writes: the tab holding the Web Lock, and only while the group seat rule lets it
// (core/seat.js groupShouldWrite = the Mac's GroupSeat: the device in use keeps my slot, an idle one hands it over,
// a desktop takes over from an idle web tab, dragging my pet takes over at once, nothing before the first presence
// snapshot). The heartbeat carries `activeAt` (last input on this device) sealed, like the Mac's. Streams: messages
// (MessageFeed, same backoff / polling fallback as pairs) and presence (PresenceStream with the slots m1…m8; heartbeats
// arrive as patches at /<slot>, positions as puts at /<slot>/room). Members and meta are read on start and when a
// join / leave / rename / recode message arrives.

import { generatePushKey } from "../core/pushkey.js";
import { groupShouldWrite } from "../core/group-seat.js";
import {
  GROUP_SLOTS, HEARTBEAT_MS, baseMessage, groupOnline, newClaimKey, generateGroupSecret, GATHER_MS, clip,
  GROUP_NAME_UI_MAX, TEXT_MAX, isRoomPos,
} from "../core/group.js";
import { groupErrorReason, groupFeedReason, cleanProfile } from "../core/group-config.js";
import { MessageFeed, FirebaseError } from "./firebase.js";
import { classifyLink } from "../core/link.js";
import { createGroupDb } from "./group-db.js";
import { createLocalStore } from "./store.js";
import { PresenceStream } from "./presence-stream.js";
import { createScheduler } from "./scheduler.js";

export const GROUP_LOCK_NAME = "lulupet-group";
export const GROUP_TIMING = Object.freeze({
  heartbeatMs: HEARTBEAT_MS,   // PATCH presence/<slot> every 45 s while this device is in use, and at once when the inner
                               // presence changes; v0.25.1: ×idleKeepAliveFactor (90 s) when there was no input since
  idleKeepAliveFactor: 2,      // the last write (GroupPresence.idleKeepAliveFactor; online window 120 s)
  beatRetryMs: 10_000,         // a failed heartbeat: again after 10 s, doubling (at most a keep-alive later)
  lookMinMs: 1500,             // … but not more often than this for look changes
  presencePollMs: 15_000,      // fallback GET of presence while the stream is not live
  cursorWriteMs: 5000,
  leaveRefreshMs: 3000,        // members are read again this long after a leave message (the records go after it)
  firstBacklogDays: 7,         // a new member sees the last week of the record
  housekeepAfterMs: 60_000,    // own Firebase: old messages are cleaned this long after start…
  housekeepEveryMs: 86_400_000, // …at most once a day per browser
  retentionMs: 365 * 86_400_000, // messages older than a year go (the relay does it server-side)
});

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const OUTBOX_MAX = 30;
const BASE_FIELDS = new Set(["id", "from", "k", "nick", "kind", "ts", "v", "character", "outfit", "color"]);
const SYSTEM_REFRESH = new Set(["join", "leave", "rename", "recode"]);
export const REMOVED_REASON = "你已经不在这个群里了（在别的设备上退出了，或者这个位置换了人）";
export const DELETED_REASON = "这个群已经被删掉了（有人点了「删除我们的群数据」）";

export class GroupChannel extends EventTarget {
  constructor({ config, deviceId, store, log = null, fetch, EventSource, WebSocket, scheduler, timing = {}, lock = true,
                lockName = GROUP_LOCK_NAME, lifecycle, isHidden, now, activeAt, isOnline } = {}) {
    super();
    this.config = config;
    this.slot = config.slot;
    this.k = config.k;
    this.profile = cleanProfile(config.profile);
    this.deviceId = deviceId;
    this.store = store;
    this.log = log;
    this.t = { ...GROUP_TIMING, ...timing };
    this.feedTiming = timing.feed ?? {};
    this.presenceTiming = timing.presence ?? {};
    this.useLock = lock;
    this.lockName = lockName;
    this.lifecycle = lifecycle ?? (typeof window !== "undefined" && typeof document !== "undefined");
    this.isHidden = isHidden;
    this.clock = now ?? (() => Date.now());
    this.isOnline = isOnline ?? (() => globalThis.navigator?.onLine !== false);
    // Last keyboard / mouse input on this device (ms). Default: noteInput() calls; Windows passes the system idle time.
    this.lastInput = this.clock();
    this.activeAtFn = activeAt ?? (() => this.lastInput);
    this.presenceLoaded = false;   // nobody writes before the first presence snapshot (who holds my slot)
    this.givenScheduler = scheduler ?? null;
    this.db = createGroupDb({ databaseURL: config.databaseURL, secret: config.secret, hosted: config.server !== "firebase" }, { fetch, EventSource, WebSocket });

    this.session = null;
    this.active = false;
    this.timers = new Set();
    this._state = null;
    this._reason = null;
    this.members = {};        // slot → member (validated)
    this.presence = {};       // slot → opened presence node (lastSeen, device, inner…, room)
    this.meta = { name: null, closed: null };
    this.yielding = false;
    this.look = { pose: "idle", dnd: null, focus: null, roomOpen: false };
    this.lastBeatAt = -Infinity;
    this.lookTimer = null;
    this.delivered = new Set();
    this.sentIds = new Set();
    const stored = Number(store?.get("cursorTs"));
    this.cursorTs = Number.isSafeInteger(stored) && stored > 0 ? stored : 0;
    this.readTs = Number(store?.get("readTs")) || 0;
    // Messages that did not go out (3 tries failed): kept in the store across restarts, shown as 「没发出去 · 重发」.
    const box = store?.get("outbox");
    this.outbox = Array.isArray(box) ? box.filter((m) => isObj(m) && typeof m.id === "string" && typeof m.kind === "string" && Number.isSafeInteger(m.ts)).slice(-OUTBOX_MAX) : [];
    this.readWritten = 0;
    this.cursorTimer = null;
    this.onPageHide = () => { this.writeRead({ keepalive: true }); };
    this.onOnline = () => this.feed?.nudge();
    this.onVisible = () => { if (typeof document !== "undefined" && document.visibilityState === "visible") this.feed?.nudge(); };
  }

  get state() { return this._state; }
  get reason() { return this._reason; }
  /** v0.26: while state is "offline": "offline" (no network here) | "busy" (噜噜中转 too full) | "unreachable". */
  get trouble() { return this._trouble ?? null; }
  /** v0.26: the group lives on 噜噜中转 (not an own Firebase). */
  get isHosted() { return this.config.server !== "firebase"; }
  /** v0.26: why the server can't be reached (core/link.js), from `e` and what this server's gate saw. */
  linkTrouble(e = null) {
    const held = (this.db.retryIn?.() ?? 0) > 0;
    const status = e?.status ?? (this.db.serverTrouble?.() ? 503 : null);
    return classifyLink({ kind: held ? "throttled" : e?.kind ?? null, status, online: this.isOnline(),
      failures: this.db.netFailures?.() ?? 0, hosted: this.isHosted });
  }
  get running() { return this.session !== null; }
  /** Can this device write (heartbeat, room)? */
  get writing() { return this.canWrite && this.presenceLoaded && !this.yielding; }
  /** Could write at all (holds the tab lock, group usable): dragging my pet here then takes my slot over. */
  get canWrite() { return this.active && !["closed", "removed", "unsupported"].includes(this._state); }
  /** ms of the last input on this device (never in the future). */
  activeAt() { const t = Number(this.activeAtFn()); return Number.isFinite(t) ? Math.min(this.clock(), Math.round(t)) : 0; }
  /** Keyboard / mouse input on this device (the room's views and the page call it). */
  noteInput(t = this.clock()) { if (t > this.lastInput) this.lastInput = t; }
  me() { return { ...this.profile, slot: this.slot, k: this.k }; }

  emit(type, detail = {}) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  setState(state, reason = null, trouble = null) {
    if (this._state === state && this._reason === reason && (this._trouble ?? null) === trouble) return;
    this._state = state;
    this._reason = reason;
    this._trouble = trouble;
    this.emit("connection", trouble ? { state, reason, trouble } : { state, reason });
  }

  online(slot, now = this.clock()) { return groupOnline(this.presence[slot]?.lastSeen, now); }
  onlineSlots(now = this.clock()) { return GROUP_SLOTS.filter((s) => this.members[s] && this.online(s, now)); }

  // ---- lifecycle ----

  async start() {
    if (this.session) this.stop();
    const s = (this.session = {});
    this.setState("connecting");
    if (this.lifecycle) this.listen(true);
    if (!(await this.acquireLock(s)) || s !== this.session) return;
    this.sched = this.givenScheduler ?? createScheduler();
    this.ownsScheduler = !this.givenScheduler;
    this.active = true;
    this.setState("connecting");
    // v0.27.1: the room's socket came back (relay / Durable Object restart, network) → heartbeat at once.
    this.offSocketBack = this.db.onSocketBack?.((since) => this.socketBack(s, since)) ?? null;
    if (this.log) {
      try { this.cursorTs = Math.max(this.cursorTs, await this.log.maxTs()); } catch { /* fresh log */ }
    }
    if (!this.cursorTs) this.cursorTs = this.clock() - this.t.firstBacklogDays * 86_400_000;

    try {
      await Promise.all([this.refreshMeta(), this.refreshMembers()]);
    } catch (e) {
      if (s !== this.session) return;
      const reason = groupErrorReason(e, this.config.server);
      if (reason) { this.setState(e?.status === 404 && this.config.server !== "firebase" ? "unsupported" : "misconfigured", reason); this.halt(); return; }
      // offline: keep going, the feed retries and the members are read again on the next system message / tick
    }
    if (s !== this.session || this.halted()) return;

    this.presenceLoaded = false;
    this.membersTimer = null;
    this.presenceStream = new PresenceStream({
      fb: this.db, sched: this.sched, timing: this.presenceTiming, seats: GROUP_SLOTS, nested: true,
      onSeat: (slot, node) => { if (s === this.session) this.onPresence(slot, node); },
      onSnapshot: () => { if (s === this.session) this.presenceSnapshot(); },
    });
    this.presenceStream.start();
    // Also one plain read, so the first heartbeat does not wait for the stream (who holds my slot must be known).
    this.db.get("presence", { timeoutMs: 10_000 }).then((all) => {
      if (s !== this.session || this.presenceLoaded) return;
      for (const slot of GROUP_SLOTS) this.onPresence(slot, isObj(all) ? all[slot] ?? null : null);
      this.presenceSnapshot();
    }).catch(() => { /* offline: the stream or the poll below */ });
    this.feed = new MessageFeed({
      fb: this.db,
      since: () => this.cursorTs,
      onBatch: (children, backlog) => { if (s === this.session) this.handleBatch(children, backlog); },
      onState: (state, reason) => {
        if (s !== this.session || this.halted()) return;
        this.setState(state, state === "misconfigured" ? groupFeedReason(reason, this.config.server) : reason,
          state === "offline" ? this.linkTrouble() : null);
      },
      sched: this.sched, timing: this.feedTiming, isHidden: this.isHidden,
    });
    this.feed.start();
    this.beat();
    this.later(() => this.tick(s), this.t.heartbeatMs);
    this.later(() => this.presenceTick(s), this.t.presencePollMs);
    if (this.config.server === "firebase") this.later(() => this.housekeep(s), this.t.housekeepAfterMs);
  }

  /**
   * Own Firebase has no server-side housekeeping (the relay deletes messages older than a year itself): whoever is
   * online cleans them, at most once a day per device (group-protocol §7; the documented `groups` rules let any
   * member delete). Returns how many messages went.
   */
  async housekeep(s = this.session) {
    if (s !== this.session || !s || this.config.server !== "firebase" || !this.canWrite) return 0;
    const now = this.clock();
    const last = Number(this.store?.get("cleanedAt")) || 0;
    if (now - last < this.t.housekeepEveryMs) return 0;
    try {
      const n = await this.db.deleteOld(now - this.t.retentionMs, { timeoutMs: 20_000 });
      this.store?.set("cleanedAt", now);
      if (n) this.emit("housekept", { deleted: n });
      return n;
    } catch { return 0; }
  }

  halted() { return ["closed", "removed", "unsupported", "misconfigured"].includes(this._state) && !this.feed; }

  /** Stops the loops but keeps the state (closed / removed / unsupported) for the UI. */
  halt() {
    this.feed?.stop(); this.feed = null;
    this.presenceStream?.stop(); this.presenceStream = null;
    for (const h of this.timers) this.sched?.clearTimeout(h);
    this.timers.clear();
    this.active = false;
  }

  stop() {
    this.session = null;
    this.offSocketBack?.();
    this.offSocketBack = null;
    this.halt();
    this.cursorTimer = null;
    this.lookTimer = null;
    if (this.ownsScheduler) this.sched?.dispose();
    this.sched = null;
    this.lockWait?.abort(); this.lockWait = null;
    this.releaseLock?.(); this.releaseLock = null;
    if (this.lifecycle) this.listen(false);
    this.setState(null);
  }

  listen(on) {
    const w = globalThis;
    if (typeof w.addEventListener !== "function") return;
    const m = on ? "addEventListener" : "removeEventListener";
    w[m]("pagehide", this.onPageHide);
    w[m]("online", this.onOnline);
    if (typeof document !== "undefined") document[m]("visibilitychange", this.onVisible);
  }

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
        locks.request(this.lockName, { signal: ac.signal }, () => { this.lockWait = null; return hold(); }).catch(() => resolve(false));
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
  cancel(h) { if (h != null && this.sched) { this.sched.clearTimeout(h); this.timers.delete(h); } }

  tick(s) {
    if (s !== this.session) return;
    const now = this.clock();
    const every = this.activeAt() > this.lastBeatAt ? this.t.heartbeatMs : this.t.heartbeatMs * this.t.idleKeepAliveFactor;
    if (now - this.lastBeatAt >= every || now >= (this.retryAt ?? Infinity)) this.beat();
    this.later(() => this.tick(s), Math.min(5000, this.t.heartbeatMs));
  }

  async presenceTick(s) {
    if (s !== this.session) return;
    if (!this.presenceStream?.live) {
      try {
        const all = await this.db.get("presence", { timeoutMs: 10_000 });
        if (s === this.session) {
          for (const slot of GROUP_SLOTS) this.onPresence(slot, isObj(all) ? all[slot] ?? null : null);
          this.presenceSnapshot();
        }
      } catch { /* offline */ }
    }
    this.later(() => this.presenceTick(s), this.t.presencePollMs);
  }

  // ---- reading ----

  async refreshMembers() {
    const v = await this.db.get("members", { timeoutMs: 10_000 });
    this.members = isObj(v) ? v : {};
    this.emit("members", { members: { ...this.members } });
    const mine = this.members[this.slot];
    if (!mine || mine.k !== this.k) {
      // No members at all = 「删除我们的群数据」 (the whole group went); otherwise my record went or was replaced.
      this.setState("removed", Object.keys(this.members).length ? REMOVED_REASON : DELETED_REASON);
      this.halt();
    } else if (mine.nick !== this.profile.nick || mine.character !== this.profile.character || mine.color !== this.profile.color
      || (mine.outfit ?? null) !== (this.profile.outfit ?? null)) {
      // Changed on another device of mine: take it over.
      this.profile = cleanProfile(mine);
      this.emit("profile", { profile: { ...this.profile } });
    }
  }

  refreshMembersSoon() {
    if (this.membersTimer) return;
    this.membersTimer = this.later(() => { this.membersTimer = null; this.refreshMembers().catch(() => {}); }, 300) ?? null;
    if (this.membersTimer === null) this.refreshMembers().catch(() => {});   // not started (tests)
  }

  async refreshMeta() {
    const v = await this.db.get("meta", { timeoutMs: 10_000 });
    this.meta = { name: v?.name ?? null, closed: v?.closed ?? null };
    this.emit("meta", { meta: { ...this.meta } });
    if (this.meta.closed) {
      this.setState("closed", "这个群换了新群码，问问朋友要新码");
      this.halt();
    }
  }

  onPresence(slot, node) {
    const was = this.presence[slot] ?? null;
    if (node == null) delete this.presence[slot]; else this.presence[slot] = node;
    // A slot's presence went (a leave, or the whole group deleted): read members, which tells me if I am still in.
    if (node == null && was) this.refreshMembersSoon();
    if (slot === this.slot) this.checkYield();
    this.emit("presence", { slot, presence: node ?? null });
    const room = node?.room;
    if (isRoomPos(room) && JSON.stringify(room) !== JSON.stringify(was?.room ?? null)) this.emit("room", { slot, pos: room });
    if (node && !this.members[slot]) this.refreshMembersSoon();
    // a newer member record than ours (nick / colour / look changed on that side, §3 `memberAt`): read members again
    else if (node && Number.isSafeInteger(node.memberAt) && node.memberAt > (this.members[slot].at ?? 0)) this.refreshMembersSoon();
  }

  /** The first full picture of presence: who holds my slot is known, so this device may decide and beat. */
  presenceSnapshot() {
    if (this.presenceLoaded) return;
    this.presenceLoaded = true;
    this.checkYield(true);
    this.beat();
  }

  /** Another of my devices holds my slot and is in use (or I am idle): this one only watches (groupShouldWrite). */
  checkYield(force = false) {
    const y = !groupShouldWrite({ holder: this.presence[this.slot], myDevice: this.deviceId, myActiveAt: this.activeAt(), now: this.clock() });
    if (y !== this.yielding || force) {
      this.yielding = y;
      this.emit("yield", { yielding: y, writing: this.writing });
    }
  }

  handleBatch(children, backlog) {
    const msgs = [];
    for (const [key, m] of Object.entries(children ?? {})) {
      if (!isObj(m) || this.delivered.has(key)) continue;
      this.delivered.add(key);
      msgs.push({ ...m, id: key });
    }
    msgs.sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : 1));
    if (!msgs.length) return;
    // A send that looked failed (a timeout) may have reached the server after all: its echo takes it off the outbox.
    if (this.outbox.length) this.dropOutbox(new Set(msgs.map((m) => m.id)));
    const newest = msgs[msgs.length - 1].ts;
    if (newest > this.cursorTs) { this.cursorTs = newest; this.store?.set("cursorTs", newest); }
    this.log?.put(msgs).catch(() => {});
    let refreshM = false, refreshMeta = false;
    for (const m of msgs) {
      const own = m.from === this.slot && m.k === this.k;
      this.emit("message", { msg: m, backlog, own, mine: own && this.sentIds.has(m.id) });
      if (m.kind === "leave") {
        // The leaver deletes their records right after this message: drop them here, read again a bit later.
        if (this.members[m.from]?.k === m.k && m.from !== this.slot) {
          delete this.members[m.from];
          this.emit("members", { members: { ...this.members } });
        }
        this.later(() => this.refreshMembers().catch(() => {}), this.t.leaveRefreshMs);
      } else if (SYSTEM_REFRESH.has(m.kind)) { refreshM = true; if (m.kind === "rename" || m.kind === "recode") refreshMeta = true; }
    }
    if (refreshM) this.refreshMembers().catch(() => {});
    if (refreshMeta) this.refreshMeta().catch(() => {});
    // A recode message comes just before meta/closed is written: read meta again a bit later, or the group would
    // look open here until the next failed write.
    if (msgs.some((m) => m.kind === "recode")) this.later(() => this.refreshMeta().catch(() => {}), this.t.leaveRefreshMs);
  }

  // ---- writing ----

  presenceBody() {
    const body = { lastSeen: this.clock(), device: this.deviceId, character: this.profile.character, pose: this.look.pose, roomOpen: !!this.look.roomOpen, activeAt: this.activeAt() };
    const memberAt = this.members[this.slot]?.at;
    if (Number.isSafeInteger(memberAt) && memberAt > 0) body.memberAt = memberAt;   // receivers re-read members when it is newer
    if (this.profile.outfit) body.outfit = this.profile.outfit;
    if (this.look.dnd) body.dnd = this.look.dnd;
    if (this.look.focus) body.focus = this.look.focus;
    return body;
  }

  /** `takeOver` = the person dragged their pet here: write even though another of my devices holds the slot. */
  async beat({ keepalive = false, takeOver = false } = {}) {
    this.checkYield();
    if (!(this.writing || (takeOver && this.canWrite))) return false;
    this.lastBeatAt = this.clock();
    const started = this.lastBeatAt;
    const body = this.presenceBody();
    const write = this.db.patch(`presence/${this.slot}`, body, { keepalive, timeoutMs: 10_000 });
    if (!this.beaten) this.firstBeat = write.then(() => { this.beaten = true; }, () => {});
    this.beatsInFlight = (this.beatsInFlight ?? 0) + 1;
    try {
      await write;
      this.beatsInFlight--;
      this.lastBeatOkAt = started;
      // Our own write is what the stream will echo: count it now, so the seat rule sees this device as the holder.
      this.presence[this.slot] = { ...(this.presence[this.slot] ?? {}), ...body };
      this.checkYield();
      this.beatFailures = 0;
      this.retryAt = Infinity;
      return true;
    } catch (e) {
      // v0.25.1: retry in 10 s, doubling, at most a keep-alive later; a hold of the server makes it fail locally
      this.beatFailures = (this.beatFailures ?? 0) + 1;
      this.beatsInFlight--;
      this.retryAt = this.clock() + Math.min(this.t.beatRetryMs * 2 ** Math.min(this.beatFailures - 1, 20), this.t.heartbeatMs);
      const reason = groupErrorReason(e, this.config.server);
      if (e instanceof FirebaseError && reason && e.status !== 429) this.refreshMeta().then(() => this.refreshMembers()).catch(() => {});
      return false;
    }
  }

  /**
   * v0.27.1: the room's socket is back after `downSince` (or the room switched to REST + SSE): heartbeat now, as the
   * holder of my slot, unless one is on its way or went through since the socket went down (= the pair channel).
   */
  socketBack(s, downSince) {
    if (s !== this.session || !this.presenceLoaded || this.halted()) return;
    if (this.beatsInFlight > 0 || (this.lastBeatOkAt ?? -Infinity) >= downSince) return;
    this.checkYield();
    if (!this.writing) return;
    this.cancel(this.lookTimer);
    this.lookTimer = null;
    this.reconnectBeats = (this.reconnectBeats ?? 0) + 1;
    this.beat();
  }

  /** Look / status change (pose, dnd, focus, roomOpen): heartbeat at once (at most every lookMinMs). */
  setLook(patch = {}) {
    const next = { ...this.look, ...patch };
    if (JSON.stringify(next) === JSON.stringify(this.look)) return;
    this.look = next;
    if (!this.sched) return;
    const wait = this.lastBeatAt + this.t.lookMinMs - this.clock();
    if (wait <= 0) { this.beat(); return; }
    if (this.lookTimer === null) this.lookTimer = this.later(() => { this.lookTimer = null; this.beat(); }, wait);
  }
  setRoomOpen(open) { this.setLook({ roomOpen: !!open }); }

  /**
   * presence/<slot>/room (my pet's position). Dropped silently while another device of mine holds the slot, unless
   * `takeOver` (a drag here): then a heartbeat first makes this device the holder.
   */
  async writeRoom(pos, { takeOver = false } = {}) {
    if (!isRoomPos(pos)) return false;
    if (takeOver) this.noteInput();
    if (!this.writing) {
      if (!takeOver || !this.canWrite) return false;
      if (!(await this.beat({ takeOver: true }))) return false;
    }
    // The backends take presence/<slot>/room only once the node exists (lastSeen + sealed heartbeat): the first
    // write of a session is the heartbeat PATCH.
    if (!this.beaten) { await (this.firstBeat ?? this.beat()); if (!this.beaten) await this.beat(); }
    if (!this.beaten) return false;
    try { await this.db.put(`presence/${this.slot}/room`, pos, { timeoutMs: 10_000 }); return true; } catch { return false; }
  }

  async send(kind, extra = {}) {
    const ts = Math.max(this.clock(), (this.lastSentTs ?? 0) + 1);
    this.lastSentTs = ts;
    const msg = baseMessage(this.me(), kind, ts, extra);
    const id = generatePushKey(ts);
    this.sentIds.add(id);
    const out = { ...msg, id };
    this.emit("sent", { msg: out });
    const retryMs = this.t.sendRetryMs ?? 800;
    let lastErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await this.db.put(`messages/${id}`, msg, { timeoutMs: 20_000 });
        this.emit("sendOk", { id });
        return out;
      } catch (e) {
        lastErr = e;
        if (e instanceof FirebaseError && (e.kind === "http" || e.kind === "throttled")) break;   // v0.26: held → at once
        await new Promise((r) => setTimeout(r, retryMs * (attempt + 1)));
      }
    }
    // Kept (across restarts) until it is sent again, or its echo shows it went out after all.
    this.outbox = [...this.outbox.filter((m) => m.id !== id), out].slice(-OUTBOX_MAX);
    this.store?.set("outbox", this.outbox);
    // v0.26: why (「噜噜中转现在太挤了」 helper / plain network line); null = the server refused this message.
    const refused = lastErr instanceof FirebaseError && lastErr.kind === "http" && lastErr.status >= 400 && lastErr.status < 500 && lastErr.status !== 429;
    this.emit("sendFailed", { msg: out, trouble: refused ? null : this.linkTrouble(lastErr) });
    throw new Error("send failed");
  }

  dropOutbox(ids) {
    const gone = this.outbox.filter((m) => ids.has(m.id));
    if (!gone.length) return;
    this.outbox = this.outbox.filter((m) => !ids.has(m.id));
    this.store?.set("outbox", this.outbox);
    for (const m of gone) this.emit("sendOk", { id: m.id });
  }

  /**
   * 「重发」: a message of the outbox goes out again as a NEW message (new ts and key: the others' streams only take
   * messages newer than what they have seen). The old line goes ("unsent"), the new one comes with "sent".
   */
  async resend(id) {
    const m = this.outbox.find((o) => o.id === id);
    if (!m || ["closed", "removed"].includes(this._state)) return null;
    this.outbox = this.outbox.filter((o) => o.id !== id);
    this.store?.set("outbox", this.outbox);
    this.emit("unsent", { id });
    const extra = Object.fromEntries(Object.entries(m).filter(([k]) => !BASE_FIELDS.has(k)));
    if (m.kind === "gather") extra.until = this.clock() + GATHER_MS;
    return this.send(m.kind, extra);
  }

  sendText(text, { to } = {}) {
    const t = String(text ?? "").slice(0, TEXT_MAX);
    return this.send("text", to ? { text: t, to } : { text: t });
  }
  sendSticker(stickerId, { to } = {}) { return this.send("sticker", to ? { stickerId, to } : { stickerId }); }
  poke({ to } = {}) { return this.send("poke", to ? { to } : {}); }
  emote(emote) { return this.send("emote", { emote }); }
  gather() { return this.send("gather", { until: this.clock() + GATHER_MS }); }
  gatherReply(of, answer) { return this.send("gatherReply", { of, answer }); }

  /** read/<slot> = newest ts seen (forward only, shared by my devices), written a few seconds after it moves. */
  markRead(ts) {
    if (!Number.isSafeInteger(ts) || ts <= this.readTs) return;
    this.readTs = ts;
    this.store?.set("readTs", ts);
    if (this.cursorTimer === null && this.sched) this.cursorTimer = this.later(() => { this.cursorTimer = null; this.writeRead(); }, this.t.cursorWriteMs);
  }
  writeRead({ keepalive = false } = {}) {
    if (!this.writing || this.readTs <= this.readWritten) return;
    this.readWritten = this.readTs;
    this.db.put(`read/${this.slot}`, { ts: this.readTs, device: this.deviceId }, { keepalive, timeoutMs: 10_000 }).catch(() => {});
  }

  async updateProfile(profile) {
    const p = cleanProfile({ ...this.profile, ...profile });
    const cur = this.members[this.slot];
    const at = this.clock();
    await this.db.put(`members/${this.slot}`, memberBody(this.k, p, cur?.joinedAt || at, at), { timeoutMs: 10_000 });
    this.profile = p;
    this.members[this.slot] = { ...(cur ?? {}), slot: this.slot, k: this.k, ...p, at };   // the heartbeat's memberAt tells the others
    this.emit("members", { members: { ...this.members } });
    this.emit("profile", { profile: { ...p } });
    this.lastBeatAt = -Infinity;
    this.beat();
  }

  async rename(name) {
    const n = clip(name, GROUP_NAME_UI_MAX);
    const at = this.clock();
    await this.db.put("meta/name", { at, name: n, by: this.slot, nick: this.profile.nick }, { timeoutMs: 10_000 });
    this.meta = { ...this.meta, name: { name: n, by: this.slot, nick: this.profile.nick, at } };
    this.emit("meta", { meta: { ...this.meta } });
    await this.send("rename", { name: n });
  }

  /** 退出: a leave message, then my presence, read cursor and member record (in that order). */
  async leave() {
    // A closed group takes no writes (relay, Firebase rules) and a removed / deleted one has nothing of mine left:
    // just forget it here.
    if (this._state === "closed" || this._state === "removed") { this.stop(); return; }
    try { await this.send("leave"); } catch { /* still leave */ }
    const opts = { timeoutMs: 10_000 };
    await this.db.del(`presence/${this.slot}`, opts);
    await this.db.del(`read/${this.slot}`, opts);
    await this.db.del(`members/${this.slot}`, opts);
    this.stop();
  }

  /** 换新群码, old side: a recode message (never the new code), then meta/closed. */
  async closeForRecode() {
    await this.send("recode");
    await this.db.put("meta/closed", { at: this.clock() }, { timeoutMs: 10_000 });
    this.stop();
  }

  /** 删除我们的群数据: DELETE /groups/<id> (everything, for everyone). */
  async deleteGroup() {
    await this.db.delGroup({ timeoutMs: 20_000 });
    this.stop();
  }
}

/**
 * The channel's small state (cursor, read cursor, outbox, cleanedAt) in localStorage `lulupet.groupState.*` belongs to
 * one group: another group (joined after leaving, or a new code) starts from scratch, else its first week of record
 * would be skipped (the old group's cursor) and the old group's unsent lines would show up in it.
 */
export function groupStateStore(storage, routingId) {
  const store = createLocalStore(storage, "lulupet.groupState.");
  if (store.get("rid") !== routingId) {
    for (const k of ["cursorTs", "readTs", "outbox", "cleanedAt"]) store.remove(k);
    store.set("rid", routingId);
  }
  return store;
}

export function memberBody(k, profile, joinedAt, at) {
  const p = cleanProfile(profile);
  const body = { k, at, nick: p.nick, character: p.character, color: p.color, joinedAt };
  if (p.outfit) body.outfit = p.outfit;
  return body;
}

/** {name, members, closed} of a group before joining it (the join screen). Throws FirebaseError. */
export async function peekGroup({ databaseURL, secret }, deps = {}) {
  const db = createGroupDb({ databaseURL, secret }, deps);
  const [meta, members] = await Promise.all([db.get("meta", { timeoutMs: 10_000 }), db.get("members", { timeoutMs: 10_000 })]);
  return { name: meta?.name?.name ?? null, closed: !!meta?.closed, members: isObj(members) ? members : {} };
}

export class GroupFullError extends Error {
  constructor() { super("这个群满了（最多 8 人）"); this.name = "GroupFullError"; }
}

/**
 * Joins (or, with `secret` absent, creates) a group: claims the first free slot with a conditional PUT, writes the
 * name (create) and a join message. `asSlot` = 「我已经在群里，是 X」 (second device: reuse that slot and its k).
 * Returns the config to store. `now` / deps for tests.
 */
export async function joinGroup({ server = "hosted", databaseURL, secret, profile, asSlot = null, name = null }, deps = {}, now = () => Date.now()) {
  const creating = !secret;
  const sec = secret ?? generateGroupSecret();
  const db = createGroupDb({ databaseURL, secret: sec, hosted: server !== "firebase" }, deps);
  const p = cleanProfile(profile);
  let slot = null, k = null;
  if (asSlot) {
    const m = await db.get(`members/${asSlot}`, { timeoutMs: 10_000 });
    if (!m) throw new Error("这个位置没有人");
    slot = asSlot; k = m.k;
    Object.assign(p, cleanProfile(m));
  } else {
    k = newClaimKey();
    const taken = creating ? new Set() : await db.slotsTaken({ timeoutMs: 10_000 });
    const t = now();
    for (const s of GROUP_SLOTS) {
      if (taken.has(s)) continue;
      if ((await db.claim(s, memberBody(k, p, t, t), { timeoutMs: 10_000 })) === "ok") { slot = s; break; }
    }
    if (!slot) throw new GroupFullError();
  }
  const config = { server, databaseURL, secret: sec, slot, k, profile: p };
  if (!asSlot) {
    if (creating && name) {
      const at = now();
      await db.put("meta/name", { at, name: clip(name, GROUP_NAME_UI_MAX), by: slot, nick: p.nick }, { timeoutMs: 10_000 });
    }
    const ts = now();
    await db.put(`messages/${generatePushKey(ts)}`, baseMessage({ ...p, slot, k }, "join", ts), { timeoutMs: 10_000 });
  }
  return config;
}

export const createGroup = (opts, deps, now) => joinGroup({ ...opts, secret: null }, deps, now);
