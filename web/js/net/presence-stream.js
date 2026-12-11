// Hosted pairs only (design/hosted/DESIGN.md §3.2): one SSE stream on `presence` instead of reading my seat every
// 10 s and TA's every 15 s. Keeps the latest (already opened) body of both seats; while it is not live the channel
// falls back to its plain GETs, so a dead stream costs nothing but the old polling.
//
//   const w = new PresenceStream({fb, sched, onSeat: (seat, raw) => …});
//   w.start(); w.live; w.get("lulu"); w.stop();

import { backoffAfter } from "../core/wire.js";
import { jittered, afterHold } from "../core/retry.js";

export const PRESENCE_STREAM_TIMING = Object.freeze({
  backoffMinMs: 1000,
  backoffMaxMs: 60_000,    // v0.25.1 (was 30 s): jittered, 1 min after network errors …
  serverBackoffMaxMs: 300_000,   // … 5 min after the server answered 429 / 5xx; nudge() (network back / visible) at once
  idleTimeoutMs: 90_000,   // the relay sends keep-alive every 25 s
});

const SEATS = ["lulu", "lumei"];
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

export class PresenceStream {
  /**
   * Groups reuse it with `seats` = the slots m1…m8 and `nested` = true: a `put` at /<slot>/<child> (the room
   * position) is merged into that slot's node (pairs never write below a seat, so they keep ignoring deeper paths).
   */
  constructor({ fb, sched, onSeat, onSnapshot = null, timing = {}, seats = SEATS, nested = false }) {
    this.onSnapshot = onSnapshot;   // after each full `put` of the tree (groups: who holds my slot is known)
    this.fb = fb;
    this.seats = seats;
    this.nested = nested;
    this.sched = sched;
    this.onSeat = onSeat;
    this.t = { ...PRESENCE_STREAM_TIMING, ...timing };
    this.nodes = Object.fromEntries(seats.map((s) => [s, null]));
    this.live = false;
    this.running = false;
    this.gen = 0;
    this.es = null;
    this.timers = new Set();
  }

  get(seat) { return this.nodes[seat] ?? null; }

  start() {
    if (this.running) return;
    this.running = true;
    this.backoffMs = this.t.backoffMinMs;
    this.connect();
  }

  /** Network back / tab visible again: a stream waiting out its backoff reconnects now (unless the server said wait). */
  nudge() {
    if (!this.running || this.retryTimer == null || (this.fb.retryIn?.() ?? 0) > 0) return;
    this.cancel(this.retryTimer);
    this.retryTimer = null;
    this.backoffMs = this.t.backoffMinMs;
    this.connect();
  }

  stop() {
    this.running = false;
    this.live = false;
    this.gen++;
    this.close();
    for (const h of this.timers) this.sched.clearTimeout(h);
    this.timers.clear();
  }

  later(fn, ms) {
    const h = this.sched.setTimeout(() => { this.timers.delete(h); fn(); }, ms);
    this.timers.add(h);
    return h;
  }
  cancel(h) { if (h != null) { this.sched.clearTimeout(h); this.timers.delete(h); } }

  close() {
    const es = this.es;
    this.es = null;
    if (!es) return;
    es.onerror = null;
    try { es.close(); } catch { /* ignore */ }
  }

  connect() {
    if (!this.running) return;
    this.close();
    const gen = ++this.gen;
    const began = this.sched.now();
    let idle = null;
    const alive = () => gen === this.gen && this.running;
    const end = () => {
      if (!alive()) return;
      this.gen++;
      this.live = false;
      this.close();
      this.cancel(idle);
      this.backoffMs = backoffAfter(this.backoffMs / 1000, (this.sched.now() - began) / 1000) * 1000;
      // v0.25.1: jittered, never before a hold of this server is over (core/retry.js); a stream refused while the
      // server answers errors backs off up to 5 min (it used to be reopened every 30 s forever).
      const cap = this.fb.serverTrouble?.() ? Math.max(this.t.backoffMaxMs, this.t.serverBackoffMaxMs) : this.t.backoffMaxMs;
      const wait = Math.max(jittered(Math.min(this.backoffMs, cap)), afterHold(this.fb.retryIn?.() ?? 0));
      this.backoffMs = Math.min(this.backoffMs * 2, cap);
      this.retryTimer = this.later(() => { this.retryTimer = null; this.connect(); }, wait);
    };
    const activity = () => {
      this.cancel(idle);
      idle = this.later(end, this.t.idleTimeoutMs);
    };
    let es;
    try { es = this.fb.openEventSource("presence"); } catch { end(); return; }
    this.es = es;
    const onData = (name) => (ev) => {
      if (!alive()) return;
      activity();
      let env;
      try { env = JSON.parse(ev.data); } catch { return; }
      if (!env || typeof env.path !== "string") return;
      const parts = env.path.split("/").filter(Boolean);
      const changed = new Set();
      const set = (seat, v) => {
        if (!this.seats.includes(seat)) return;
        if (JSON.stringify(this.nodes[seat] ?? null) !== JSON.stringify(v ?? null)) changed.add(seat);
        this.nodes[seat] = v ?? null;
      };
      if (parts.length === 0) {
        const d = isObj(env.data) ? env.data : {};
        if (name === "put") for (const seat of this.seats) set(seat, d[seat]);
        else for (const seat of Object.keys(d)) set(seat, d[seat]);
        if (name === "put") this.live = true;
      } else if (parts.length === 1) {
        set(parts[0], name === "patch" && isObj(env.data) ? { ...(this.nodes[parts[0]] ?? {}), ...env.data } : env.data);
      } else if (parts.length === 2 && this.nested && this.seats.includes(parts[0])) {
        const node = { ...(this.nodes[parts[0]] ?? {}) };
        if (env.data === null) delete node[parts[1]]; else node[parts[1]] = env.data;
        set(parts[0], Object.keys(node).length ? node : null);
      }
      // deeper paths (pairs): no client writes fields of a presence node
      for (const seat of changed) this.onSeat?.(seat, this.nodes[seat]);
      if (parts.length === 0 && name === "put") this.onSnapshot?.();
    };
    es.addEventListener("put", onData("put"));
    es.addEventListener("patch", onData("patch"));
    es.addEventListener("keep-alive", () => alive() && activity());
    es.addEventListener("cancel", end);
    es.addEventListener("auth_revoked", end);
    es.onerror = end;
    activity();
  }
}
