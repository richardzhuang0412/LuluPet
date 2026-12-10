// The shared room (客厅, docs/group-protocol.md §4): positions only, no shared room state. Pure.
//
//   RoomModel   receiver side: newest `at` per slot wins; each pet is animated locally from where it is shown now to
//               the sample's (x, y) over `dur` ms of *this* clock (never the writer's `at`); after `dur`, walk / drag
//               turn into idle. Entering pets come in from the door (right edge), leaving pets walk out to it.
//   RoomWriter  writer side: drag ≤ 2 Hz + one final sample on drop; idle wandering = one sample per walk with `dur`.

import { isRoomPos, GROUP_SLOTS } from "./group.js";

// The constants below are shared with the Mac (Sources/LuluCore/GroupRoom.swift) through relay/spec/group-room.json
// (web/tests/room-parity.test.mjs): every client must put a pet in the same place.
export const DRAG_INTERVAL_MS = 500;
export const DROP_DUR_MS = 300;
export const MIN_X = 0.06;             // the walkable floor
export const MAX_X = 0.86;
export const DOOR_X = 0.93;            // entering members appear here and walk in
export const WALK_SPEED = 0.07;        // floor widths per second
export const WALK_MIN_MS = 1500;
export const WALK_MAX_MS = 8000;
export const WANDER_MEAN_MS = 15_000;  // at most one walk every ~15 s on average
export const GATHER_MIDDLE = 0.46;
export const GATHER_ASIDE = Object.freeze({ left: 0.1, right: 0.8 });
const MOVING = new Set(["walk", "drag"]);

const clamp01 = (v) => Math.min(1, Math.max(0, v));
export const round3 = (v) => Math.round(clamp01(v) * 1000) / 1000;

/** Where a member stands when nothing else is known, by slot — interleaved so 3–4 members are already spread out. */
export const HOMES = Object.freeze([0.14, 0.46, 0.74, 0.3, 0.6, 0.22, 0.84, 0.38]);
export function homeX(slot) {
  return HOMES[Math.max(0, GROUP_SLOTS.indexOf(slot))];
}

/** Walk time for a distance (ms): distance / 0.07 per s, 1.5–8 s (as the Mac's RoomWander.walk). */
export const walkDur = (dx) => Math.min(WALK_MAX_MS, Math.max(WALK_MIN_MS, Math.round((Math.abs(dx) / WALK_SPEED) * 1000)));

/** 开黑集合: the middle spot of the `index`-th of `count` members who are coming (sorted by slot). */
export function gatherX(index, count) {
  const spacing = Math.min(0.2, 0.75 / Math.max(1, count));
  return clamp01(GATHER_MIDDLE + (index - (count - 1) / 2) * spacing);
}

/**
 * Speech bubbles of pets standing close must not cover each other: oldest first, a bubble that would overlap one
 * already placed rises above it (`gap` px), so the newer words sit higher. boxes = [{minX, maxX, bottom, height}] with
 * y up, oldest first → each box's lift. Same rule as the Mac (RoomLayout.bubbleLifts; cases in group-room.json).
 */
export function bubbleLifts(boxes, gap = 3) {
  const placed = [];
  return boxes.map((b) => {
    let y = b.bottom, moved = true;
    while (moved) {
      moved = false;
      for (const o of placed) {
        if (b.minX < o.maxX && o.minX < b.maxX && y < o.top + gap && o.bottom < y + b.height + gap) { y = o.top + gap; moved = true; }
      }
    }
    placed.push({ minX: b.minX, maxX: b.maxX, bottom: y, top: y + b.height });
    return y - b.bottom;
  });
}

/** Slots coming to a 集合: the caller plus everyone whose latest answer is 来了, in slot order. */
export function comingSlots(gather) {
  if (!gather) return [];
  const s = new Set(Object.entries(gather.replies ?? {}).filter(([, a]) => a === "in").map(([slot]) => slot));
  if (gather.from) s.add(gather.from);
  return GROUP_SLOTS.filter((x) => s.has(x));
}

export class RoomModel {
  constructor() {
    this.pets = new Map();   // slot → {from:{x,y}, to:{x,y}, start, dur, facing, action, at, leaving?}
  }

  has(slot) { return this.pets.has(slot); }
  slots() { return [...this.pets.keys()]; }

  /**
   * A position sample from the wire (or our own). Returns true if it was taken (newer than what we have). `now` =
   * this device's clock.
   */
  accept(slot, pos, now) {
    if (!isRoomPos(pos)) return false;
    const p = this.pets.get(slot);
    if (p && p.at !== null && pos.at <= p.at) return false;
    const cur = p ? this.shownXY(p, now) : null;
    const to = { x: pos.x, y: pos.y ?? 0 };
    const dur = cur ? pos.dur ?? 0 : 0;   // a pet we were not showing appears at its place
    this.pets.set(slot, { from: cur ?? to, to, start: now, dur, facing: pos.facing, action: pos.action, at: pos.at, leaving: false });
    return true;
  }

  /** A member came online and we have no sample: walk in from the door to `x` (their home spot by default). */
  enter(slot, now, x = homeX(slot)) {
    if (this.pets.has(slot) && !this.pets.get(slot).leaving) return;
    const from = { x: DOOR_X, y: 0 };
    this.pets.set(slot, { from, to: { x, y: 0 }, start: now, dur: walkDur(DOOR_X - x), facing: "l", action: "walk", at: null, leaving: false });
  }

  /** A member went offline / left: walk out to the door, then gone (see prune()). */
  leave(slot, now) {
    const p = this.pets.get(slot);
    if (!p || p.leaving) return;
    const cur = this.shownXY(p, now);
    this.pets.set(slot, { from: cur, to: { x: DOOR_X, y: 0 }, start: now, dur: walkDur(DOOR_X - cur.x), facing: "r", action: "walk", at: p.at, leaving: true });
  }

  /** Plays a one-off action (an emote) where the pet stands, without moving it. */
  act(slot, action, now) {
    const p = this.pets.get(slot);
    if (!p || p.leaving) return;
    const cur = this.shownXY(p, now);
    this.pets.set(slot, { ...p, from: cur, to: cur, start: now, dur: 0, action });
  }

  /** Puts a pet at (x, y) at once without touching the sample order (my own pet, dropped after a drag). */
  place(slot, { x, y = 0 }, now) {
    const p = this.pets.get(slot);
    const to = { x, y };
    this.pets.set(slot, { facing: "r", at: null, ...(p ?? {}), from: to, to, start: now, dur: 0, action: "idle", leaving: false });
  }

  remove(slot) { this.pets.delete(slot); }

  /** Drops pets that finished walking out. Returns the removed slots. */
  prune(now) {
    const gone = [];
    for (const [slot, p] of this.pets) if (p.leaving && now >= p.start + p.dur) { this.pets.delete(slot); gone.push(slot); }
    return gone;
  }

  shownXY(p, now) {
    if (p.dur <= 0 || now >= p.start + p.dur) return { ...p.to };
    const t = Math.max(0, (now - p.start) / p.dur);
    return { x: p.from.x + (p.to.x - p.from.x) * t, y: p.from.y + (p.to.y - p.from.y) * t };
  }

  /** What to draw for `slot` at `now`: {x, y, facing, action, moving} or null. */
  shown(slot, now) {
    const p = this.pets.get(slot);
    if (!p) return null;
    const xy = this.shownXY(p, now);
    const done = p.dur <= 0 || now >= p.start + p.dur;
    const action = done && MOVING.has(p.action) && !p.leaving ? "idle" : p.action;
    let facing = p.facing;
    if (!done && Math.abs(p.to.x - p.from.x) > 0.002) facing = p.to.x < p.from.x ? "l" : "r";
    return { x: xy.x, y: xy.y, facing, action, moving: !done && (p.to.x !== p.from.x || p.to.y !== p.from.y), leaving: p.leaving };
  }
}

/**
 * Writer side for my own pet. `send(pos)` writes presence/<slot>/room; `clock()` = ms; `sched` = {setTimeout,
 * clearTimeout}. Samples are numbered by `at` = max(clock, last at + 1), so they are strictly increasing even when
 * two land in the same millisecond.
 */
export class RoomWriter {
  constructor({ send, clock = () => Date.now(), sched = globalThis, random = Math.random }) {
    this.send = send;
    this.clock = clock;
    this.sched = sched;
    this.random = random;
    this.lastAt = 0;
    this.lastDragSent = -Infinity;
    this.pending = null;
    this.timer = null;
    this.current = null;   // last position written {x, y, facing, action}
  }

  stamp() {
    this.lastAt = Math.max(this.clock(), this.lastAt + 1);
    return this.lastAt;
  }

  emit(pos) {
    const out = { x: round3(pos.x), facing: pos.facing === "l" ? "l" : "r", action: String(pos.action || "idle").slice(0, 24), at: this.stamp() };
    if (pos.y) out.y = round3(pos.y);
    if (pos.dur) out.dur = Math.min(60_000, Math.max(0, Math.round(pos.dur)));
    this.current = { x: out.x, y: out.y ?? 0, facing: out.facing, action: out.action };
    this.send(out);
    return out;
  }

  /** While dragging: at most one sample every 500 ms; the latest position is sent when the interval is up. */
  drag(x, y = 0, facing = this.current?.facing ?? "r") {
    this.pending = { x, y, facing, action: "drag", dur: DRAG_INTERVAL_MS };
    const wait = this.lastDragSent + DRAG_INTERVAL_MS - this.clock();
    if (wait <= 0) return this.flushDrag();
    if (this.timer === null) this.timer = this.sched.setTimeout(() => { this.timer = null; this.flushDrag(); }, wait);
    return null;
  }

  flushDrag() {
    if (!this.pending) return null;
    const p = this.pending;
    this.pending = null;
    this.lastDragSent = this.clock();
    return this.emit(p);
  }

  /** Drop: cancel any pending drag sample, send the final one at once. */
  drop(x, facing = this.current?.facing ?? "r") {
    this.cancelTimer();
    this.pending = null;
    this.lastDragSent = -Infinity;
    return this.emit({ x, y: 0, facing, action: "idle", dur: DROP_DUR_MS });
  }

  /** One sample for one walk to `x` (dur from the distance). */
  walkTo(x, from = this.current?.x ?? x) {
    return this.emit({ x, facing: x < from ? "l" : "r", action: "walk", dur: walkDur(x - from) });
  }

  /** An action where the pet stands (happy, sleep, quiet, focus, wave…): one sample on change. */
  action(action, { x = this.current?.x ?? 0.5, facing = this.current?.facing ?? "r" } = {}) {
    if (this.current && this.current.action === action && this.current.x === round3(x)) return null;
    return this.emit({ x, facing, action });
  }

  /**
   * Next wander target and the wait before it (exponential-ish around WANDER_MEAN_MS, at least 6 s). `others` = where
   * the other pets stand: of a few random spots the one farthest from them wins, so pets rarely end up on top of
   * each other.
   */
  nextWander(fromX = this.current?.x ?? 0.5, others = []) {
    const wait = 6000 + Math.round(-Math.log(1 - this.random() * 0.999) * (WANDER_MEAN_MS - 6000));
    let best = null, bestD = -1;
    for (let i = 0; i < 4; i++) {
      let x = MIN_X + this.random() * (MAX_X - MIN_X);
      if (Math.abs(x - fromX) < 0.12) x = clamp01(fromX + (x < fromX ? -0.15 : 0.15));
      x = Math.min(MAX_X, Math.max(MIN_X, x));
      const d = others.length ? Math.min(...others.map((o) => Math.abs(o - x))) : 1;
      if (d > bestD) { best = x; bestD = d; }
    }
    return { wait, x: round3(best) };
  }

  cancelTimer() {
    if (this.timer !== null) { this.sched.clearTimeout(this.timer); this.timer = null; }
  }

  stop() { this.cancelTimer(); this.pending = null; }
}
