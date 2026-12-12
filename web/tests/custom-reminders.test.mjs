// 自定义提醒: the shared vectors (also checked by LuluCoreTests) plus hand-checked rules, the sync merge and the
// controller (claim / watch / done / snooze across two "devices" sharing one fake tools tree).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as C from "../js/core/custom-reminders.js";
import { localToMs } from "../js/core/tz.js";

const V = JSON.parse(readFileSync(new URL("./vectors/custom-reminders.json", import.meta.url), "utf8"));

test("vectors: constants", () => {
  for (const [k, v] of Object.entries(V.constants)) assert.equal(C[k], v, k);
});

test("vectors: input parsing", () => {
  for (const c of V.parseDaily) assert.deepEqual(C.parseDailyTimes(c.input), c.minutes, JSON.stringify(c.input));
  for (const c of V.parseInterval) assert.equal(C.parseInterval(c.input), c.minutes, JSON.stringify(c.input));
  for (const c of V.titles) assert.equal(C.checkTitle(c.input).title ?? null, c.title, JSON.stringify(c.input));
});

test("vectors: wire decode / encode", () => {
  for (const c of V.decode) {
    const r = C.decodeItem(c.key, c.value);
    assert.deepEqual(r, c.decoded, c.key);
    assert.deepEqual(r ? C.encodeItem(r) : null, c.encoded, c.key);
  }
});

test("vectors: merge", () => {
  for (const c of V.merge) {
    const r = C.mergeItems(C.decodeItems(c.local), C.decodeItems(c.remote));
    assert.deepEqual(Object.fromEntries(Object.entries(r.items).map(([id, x]) => [id, C.encodeItem(x)])), c.winners, c.name);
    assert.deepEqual(r.upload, c.upload, c.name);
    assert.deepEqual(r.changed, c.changed, c.name);
  }
});

test("vectors: schedule / due / claim / watch", () => {
  for (const c of V.schedule) {
    const r = C.decodeItem("0b0e6c4e-8f37-4d0a-9a7b-1f2e3d4c5b6a", c.rem);
    for (const e of c.expect) {
      assert.equal(C.nextOccurrence(r, e.at, c.tz), e.next, `${c.name} next @${e.at}`);
      assert.equal(C.latestOccurrence(r, e.at, c.tz), e.latest, `${c.name} latest @${e.at}`);
    }
  }
  for (const c of V.due) assert.deepEqual(C.due(C.decodeItem("0b0e6c4e-8f37-4d0a-9a7b-1f2e3d4c5b6a", c.rem), c.run, c.now, c.tz), c.expect, c.name);
  for (const c of V.claim) assert.deepEqual(C.claim(c), c.expect, c.name);
  for (const c of V.watch) assert.deepEqual(C.watch(c), c.expect, c.name);
});

// ---- hand-checked (independent of the generator) ----
const SH = "Asia/Shanghai", LA = "America/Los_Angeles";
const ID = "0b0e6c4e-8f37-4d0a-9a7b-1f2e3d4c5b6a";
const at = (tz, y, mo, d, h, mi = 0) => localToMs(y, mo, d, h, mi, tz);
const rem = (schedule, anchor, extra = {}) => ({ id: ID, title: "x", schedule, enabled: true, anchor, updatedAt: anchor, device: "d", ...extra });

test("schedule: fixed grid, daily times, DST", () => {
  const a = at(SH, 2026, 12, 11, 9);
  const i = rem({ kind: "interval", minutes: 45 }, a);
  assert.equal(C.nextOccurrence(i, a, SH), a + 45 * 60_000);
  assert.equal(C.latestOccurrence(i, at(SH, 2026, 12, 11, 10, 31), SH), at(SH, 2026, 12, 11, 10, 30));
  const d = rem({ kind: "daily", minutes: [600, 960] }, a);
  assert.equal(C.nextOccurrence(d, at(SH, 2026, 12, 11, 16), SH), at(SH, 2026, 12, 12, 10), "strictly after");
  assert.equal(C.latestOccurrence(d, at(SH, 2026, 12, 11, 9, 59), SH), null, "nothing before the anchor");
  // LA spring-forward 2027-03-14: 02:30 does not exist → 03:00 PDT = 10:00 UTC
  const s = rem({ kind: "daily", minutes: [150] }, at(LA, 2027, 3, 13, 12));
  assert.equal(C.nextOccurrence(s, at(LA, 2027, 3, 13, 12), LA), Date.UTC(2027, 2, 14, 10, 0));
  // fall-back 2027-11-07: 01:30 twice → once (the first, PDT = 08:30 UTC), then the next day
  const f = rem({ kind: "daily", minutes: [90] }, at(LA, 2027, 11, 6, 12));
  assert.equal(C.nextOccurrence(f, at(LA, 2027, 11, 6, 12), LA), Date.UTC(2027, 10, 7, 8, 30));
  assert.equal(C.nextOccurrence(f, Date.UTC(2027, 10, 7, 8, 30), LA), Date.UTC(2027, 10, 8, 9, 30));
  assert.equal(C.nextOccurrence({ ...i, enabled: false }, a, SH), null, "paused");
});

test("due: catch-up window and snooze", () => {
  const a = at(SH, 2026, 12, 11, 9);
  const d = rem({ kind: "daily", minutes: [600] }, a);
  const ten = at(SH, 2026, 12, 11, 10);
  assert.deepEqual(C.due(d, { handled: 0 }, ten + 2 * 3_600_000, SH), { action: "show", occ: ten, snoozed: false }, "exactly 2 h late still shows");
  assert.deepEqual(C.due(d, { handled: 0 }, ten + 2 * 3_600_000 + 1, SH), { action: "skip", occ: ten });
  assert.deepEqual(C.due(d, { handled: ten, snooze: { occ: ten, until: ten + C.SNOOZE_MS } }, ten + C.SNOOZE_MS, SH), { action: "show", occ: ten, snoozed: true });
});

test("edit keeps the anchor only when the schedule stays on and unchanged", () => {
  const prev = rem({ kind: "interval", minutes: 30 }, 1000);
  assert.equal(C.edit(prev, { title: "改名", schedule: { kind: "interval", minutes: 30 }, enabled: true }, 5000, "web-1").anchor, 1000);
  assert.equal(C.edit(prev, { title: "x", schedule: { kind: "interval", minutes: 31 }, enabled: true }, 5000, "web-1").anchor, 5000);
  assert.equal(C.edit({ ...prev, enabled: false }, { title: "x", schedule: { kind: "interval", minutes: 30 }, enabled: true }, 5000, "web-1").anchor, 5000, "switching on restarts");
  const e = C.edit(prev, { title: "x", schedule: prev.schedule, enabled: true }, 5000, "web-1");
  assert.equal(e.updatedAt, 5000);
  assert.equal(e.device, "web-1");
});

test("wire: daily times on the wire are HH:mm strings, ids lower case, tombstones prune after 30 days", () => {
  const r = rem({ kind: "daily", minutes: [570, 960] }, 5);
  assert.deepEqual(C.encodeItem(r).schedule, { kind: "daily", times: ["09:30", "16:00"] });
  assert.equal(C.decodeItem(ID.toUpperCase(), C.encodeItem(r)).id, ID);
  assert.ok(C.isId(C.newId("0B0E6C4E-8F37-4D0A-9A7B-1F2E3D4C5B6A")));
  const t = C.tombstone(ID, 0, "d");
  assert.equal(C.prunable(t, C.TOMBSTONE_KEEP_MS), false);
  assert.equal(C.prunable(t, C.TOMBSTONE_KEEP_MS + 1), true);
  assert.equal(C.summary(r), "每天 09:30、16:00");
  assert.equal(C.summary({ ...r, enabled: false, schedule: { kind: "interval", minutes: 45 } }), "已暂停 · 每隔 45 分钟");
});

test("claim / watch: one device shows, the others follow it", () => {
  const N = 10_000_000, O = N - 1000;
  const leaf = (state, device, t, until) => C.occLeaf({ occ: O, state, device, at: t, until });
  // Two devices race: both claimed; whoever's write the record kept stays, the other closes.
  assert.equal(C.watch({ occ: O, leaf: leaf("shown", "web-b", N), me: "mac-a", now: N + 60_000, claimedAt: N - 5, activeAt: N }).action, "taken");
  assert.equal(C.watch({ occ: O, leaf: leaf("shown", "web-b", N), me: "web-b", now: N + 60_000, claimedAt: N, activeAt: 0 }).action, "keep");
  // A claim from a clock far in the future does not hold for ever.
  assert.equal(C.claim({ occ: O, leaf: leaf("shown", "x", N + 3_600_000), me: "y", now: N, inUse: true, synced: true }).action, "show");
});

// ---- the controller over a fake tools tree (two devices of one seat) ----

function fakeTree() {
  const root = {};
  const nodeAt = (path, make) => {
    let n = root;
    for (const s of path.split("/")) {
      if (n[s] === undefined) { if (!make) return undefined; n[s] = {}; }
      n = n[s];
    }
    return n;
  };
  const clone = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
  let down = false;
  const net = (fn) => async (...a) => { if (down) throw new Error("offline"); return fn(...a); };
  return {
    root, setDown: (v) => { down = v; },
    sync: (deviceId) => ({
      getAll: net(async () => clone(nodeAt("reminders")) ?? {}),
      putItem: net(async (id, leaf) => { nodeAt("reminders/items", true)[id] = clone(leaf); }),
      deleteItem: net(async (id) => { delete nodeAt("reminders/items", true)[id]; delete nodeAt("reminders/occ", true)[id]; }),
      getOcc: net(async (id) => clone(nodeAt("reminders/occ", true)[id])),
      putOcc: net(async (id, leaf) => { nodeAt("reminders/occ", true)[id] = clone(leaf); }),
      deviceId,
    }),
  };
}

function memStore() {
  const m = new Map();
  return { get: (k, d) => (m.has(k) ? JSON.parse(m.get(k)) : d), set: (k, v) => m.set(k, JSON.stringify(v)), remove: (k) => m.delete(k) };
}

function fakeScheduler(clock) {
  const timers = new Map();
  let n = 0;
  return {
    setTimeout: (fn, ms) => { timers.set(++n, { fn, at: clock.now + ms }); return n; },
    clearTimeout: (id) => timers.delete(id),
    async advance(ms) {
      const end = clock.now + ms;
      for (;;) {
        const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > end) break;
        timers.delete(next[0]);
        clock.now = Math.max(clock.now, next[1].at);
        await next[1].fn();
        await flush();
      }
      clock.now = end;
    },
  };
}
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

async function device(tree, name, clock, { inUse = true, synced = true } = {}) {
  const { createCustomReminders } = await import("../js/ui/custom-reminders.js");
  const shown = [];
  const state = { inUse, activeAt: inUse ? clock.now : 0 };
  const sched = fakeScheduler(clock);
  const ctl = createCustomReminders({
    sync: synced ? tree.sync(name) : null, deviceId: name, scheduler: sched, store: memStore(), tz: SH,
    now: () => clock.now, inUse: () => state.inUse, activeAt: () => (state.inUse ? clock.now : state.activeAt),
    show: (r, occ) => shown.push({ id: r.id, occ, open: true }),
    hide: (id) => { for (const s of shown) if (s.id === id) s.open = false; },
    onChange: () => {}, intervals: false,
  });
  await flush();
  return { ctl, shown, state, sched, open: () => shown.filter((s) => s.open) };
}

test("controller: create on one device → appears on the other; only the device in use shows; 完成了 closes it everywhere", async () => {
  const tree = fakeTree();
  const clock = { now: at(SH, 2026, 12, 11, 9) };
  const mac = await device(tree, "mac-1", clock, { inUse: true });
  const web = await device(tree, "web-1", clock, { inUse: false });
  const r = mac.ctl.save({ title: "休息一下", schedule: { kind: "interval", minutes: 30 }, enabled: true });
  assert.ok(r.ok);
  await flush();
  await web.ctl.refresh();
  assert.deepEqual(web.ctl.list().map((x) => x.title), ["休息一下"]);
  // 09:30: the Mac (in use) claims and shows; the web (not in use) waits.
  await Promise.all([mac.sched.advance(30 * 60_000), web.sched.advance(0)]);
  await web.sched.advance(60_000);
  await mac.sched.advance(0);
  assert.equal(mac.open().length, 1);
  assert.equal(web.open().length, 0);
  // The web page becomes the one in use, but the Mac's claim is fresh: it still waits.
  web.state.inUse = true;
  await web.sched.advance(60_000);
  assert.equal(web.open().length, 0);
  // 完成了 on the Mac → recorded; the web never shows this occurrence.
  mac.ctl.done(r.id);
  await flush();
  assert.equal(tree.root.reminders.occ[r.id].state, "done");
  await web.sched.advance(10 * 60_000);
  assert.equal(web.open().length, 0);
  assert.equal(mac.open().length, 0);
});

test("controller: the claim lapses when nobody uses the first device; 等会儿 on one closes the other", async () => {
  const tree = fakeTree();
  const clock = { now: at(SH, 2026, 12, 11, 9) };
  const mac = await device(tree, "mac-1", clock, { inUse: true });
  const web = await device(tree, "web-1", clock, { inUse: false });
  const r = mac.ctl.save({ title: "喝药", schedule: { kind: "interval", minutes: 30 }, enabled: true });
  await flush();
  await web.ctl.refresh();
  await mac.sched.advance(30 * 60_000);
  assert.equal(mac.open().length, 1);
  // The user walks over to the web page; the Mac sits idle (no renewals) → after CLAIM_MS the web takes over.
  mac.state.inUse = false; mac.state.activeAt = clock.now - 10 * 60_000;
  web.state.inUse = true;
  for (let i = 0; i < 7; i++) { await web.sched.advance(60_000); await mac.sched.advance(0); }
  assert.equal(web.open().length, 1, "web took over");
  await mac.sched.advance(60_000);
  assert.equal(mac.open().length, 0, "the Mac closed its bubble");
  // 等会儿 on the web → snoozed record; 10 minutes later the device in use asks again.
  web.ctl.snooze(r.id);
  await flush();
  assert.equal(tree.root.reminders.occ[r.id].state, "snoozed");
  assert.equal(web.open().length, 0);
  await web.sched.advance(C.SNOOZE_MS + 1000);
  assert.equal(web.open().length, 1, "asked again after 等会儿");
});

test("controller: offline falls back to showing locally; solo never touches the network", async () => {
  const tree = fakeTree();
  const clock = { now: at(SH, 2026, 12, 11, 9) };
  const solo = await device(tree, "web-solo", clock, { inUse: false, synced: false });
  solo.ctl.save({ title: "solo", schedule: { kind: "interval", minutes: 5 }, enabled: true });
  await solo.sched.advance(5 * 60_000);
  assert.equal(solo.open().length, 1, "solo shows even when not in use");
  assert.equal(tree.root.reminders, undefined);
  const web = await device(tree, "web-1", clock, { inUse: true });
  web.ctl.save({ title: "离线", schedule: { kind: "interval", minutes: 5 }, enabled: true });
  await flush();
  tree.setDown(true);
  await web.sched.advance(5 * 60_000);
  assert.equal(web.open().length, 1, "offline: shown locally");
  assert.equal(web.ctl.syncLine(), "同步失败，稍后重试");
});

test("controller: delete is a tombstone; limits", async () => {
  const tree = fakeTree();
  const clock = { now: 1_765_440_000_000 };
  const a = await device(tree, "web-a", clock);
  const b = await device(tree, "web-b", clock);
  const r = a.ctl.save({ title: "要删的", schedule: { kind: "interval", minutes: 30 }, enabled: true });
  await flush();
  await b.ctl.refresh();
  assert.equal(b.ctl.list().length, 1);
  clock.now += 1000;
  a.ctl.remove(r.id);
  await flush();
  assert.equal(tree.root.reminders.items[r.id].deleted, true);
  await b.ctl.refresh();
  assert.equal(b.ctl.list().length, 0);
  assert.equal(a.ctl.save({ title: "", schedule: { kind: "interval", minutes: 30 }, enabled: true }).error, "填一下提醒名称");
  for (let i = 0; i < C.MAX_COUNT; i++) assert.ok(a.ctl.save({ title: `第${i}个`, schedule: { kind: "interval", minutes: 30 }, enabled: true }).ok);
  assert.match(a.ctl.save({ title: "多一个", schedule: { kind: "interval", minutes: 30 }, enabled: true }).error, /最多 20 条/);
});
