// web/js/core/room.js: newest `at` per slot wins, local animation over `dur`, walk / drag → idle afterwards,
// entering from the door, leaving; the writer's drag throttle (≤ 2 Hz + final sample) and one sample per walk.
import { test } from "node:test";
import assert from "node:assert/strict";
import { RoomModel, RoomWriter, homeX, walkDur, DOOR_X, DRAG_INTERVAL_MS } from "../js/core/room.js";
import { isRoomPos } from "../js/core/group.js";

test("receiver: newest at wins; animation uses the local clock; walk turns into idle after dur", () => {
  const r = new RoomModel();
  assert.ok(r.accept("m1", { x: 0.2, facing: "r", action: "idle", at: 100 }, 0));
  assert.equal(r.shown("m1", 0).x, 0.2, "first sample: appears at its place");
  assert.ok(r.accept("m1", { x: 0.6, facing: "r", action: "walk", at: 200, dur: 1000 }, 5000));
  assert.ok(Math.abs(r.shown("m1", 5500).x - 0.4) < 1e-9);
  assert.equal(r.shown("m1", 5500).action, "walk");
  assert.equal(r.shown("m1", 6000).action, "idle");
  assert.equal(r.shown("m1", 6000).x, 0.6);
  assert.ok(!r.accept("m1", { x: 0.1, facing: "l", action: "idle", at: 150 }, 6100), "late older sample dropped");
  assert.ok(!r.accept("m1", { x: 2, facing: "l", action: "idle", at: 999 }, 6100), "invalid dropped");
  assert.ok(r.accept("m1", { x: 0.6, facing: "l", action: "happy", at: 300, dur: 500 }, 7000));
  assert.equal(r.shown("m1", 9000).action, "happy", "other actions stay until the next sample");
});

test("receiver: enter from the door, leave to it, act in place", () => {
  const r = new RoomModel();
  r.enter("m3", 0);
  const s = r.shown("m3", 0);
  assert.equal(s.x, DOOR_X);
  assert.equal(s.action, "walk");
  assert.equal(s.facing, "l");
  assert.equal(r.shown("m3", walkDur(DOOR_X - homeX("m3"))).x, homeX("m3"));
  r.act("m3", "wave", 100_000);
  assert.equal(r.shown("m3", 100_001).action, "wave");
  r.leave("m3", 200_000);
  assert.equal(r.shown("m3", 200_001).facing, "r");
  assert.deepEqual(r.prune(200_001), []);
  assert.deepEqual(r.prune(400_000), ["m3"]);
  assert.equal(r.shown("m3", 400_000), null);
  assert.equal(new Set(["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8"].map(homeX)).size, 8);
});

test("writer: drag at most every 500 ms, latest position sent when the interval is up, final sample on drop", () => {
  let t = 1000;
  const sent = [];
  const timers = [];
  const sched = { setTimeout: (fn, ms) => { timers.push({ fn, due: t + ms }); return timers.length; }, clearTimeout: (h) => { timers[h - 1].fn = null; } };
  const w = new RoomWriter({ send: (p) => sent.push(p), clock: () => t, sched });
  w.drag(0.1);
  assert.equal(sent.length, 1);
  for (const x of [0.12, 0.15, 0.2]) { t += 100; w.drag(x); }
  assert.equal(sent.length, 1, "throttled");
  t = 1000 + DRAG_INTERVAL_MS;
  timers.at(-1).fn();
  assert.equal(sent.length, 2);
  assert.equal(sent[1].x, 0.2, "the latest position");
  t += 100; w.drag(0.3);
  t += 50; w.drop(0.31);
  assert.equal(timers.at(-1).fn, null, "pending drag cancelled");
  assert.deepEqual(sent.map((p) => p.action), ["drag", "drag", "idle"]);
  assert.equal(sent[2].dur, 300);
  for (const p of sent) assert.ok(isRoomPos(p), JSON.stringify(p));
  assert.ok(sent[0].at < sent[1].at && sent[1].at < sent[2].at);
  // one sample per walk, with dur from the distance
  const walk = w.walkTo(0.8);
  assert.equal(walk.action, "walk");
  assert.equal(walk.facing, "r");
  assert.equal(walk.dur, walkDur(0.8 - 0.31));
  assert.equal(w.action("happy").action, "happy");
  assert.equal(w.action("happy"), null, "no sample when nothing changed");
});

test("writer: wander waits ≥ 6 s, ~15 s on average, targets on the floor", () => {
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const w = new RoomWriter({ send: () => {}, random });
  let sum = 0;
  for (let i = 0; i < 2000; i++) {
    const n = w.nextWander(0.5);
    assert.ok(n.wait >= 6000 && n.x >= 0.05 && n.x <= 0.88);
    sum += n.wait;
  }
  const mean = sum / 2000;
  assert.ok(mean > 12_000 && mean < 18_000, String(mean));
});
