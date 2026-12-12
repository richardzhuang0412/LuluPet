// 眼药水 controller (web/js/ui/eyedrops.js): a 滴了 from another device closes the bubble on the next once-a-minute
// replan, not only at the next 15-minute nag. Node with a localStorage stub, mocked timers / Date and a fake sync.
import { test, mock } from "node:test";
import assert from "node:assert/strict";

const mem = new Map();
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
// A whole stub (not just `hidden`): with --test-isolation=none other files share this global, and push.js listens
// for visibilitychange when it sees a document.
globalThis.document ??= { hidden: false, visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
globalThis.location ??= { search: "" };

const { createEyedrops } = await import("../js/ui/eyedrops.js");
const { TZ } = await import("../js/ui/deps.js");
const E = await import("../js/core/eyedrops.js");

const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

test("a check-in from the Mac closes the bubble and 「👁️ 该滴了」 within a minute", async () => {
  const day = "2026-10-12";
  const t0 = E.slotInstant(day, "12:00", TZ) + 60_000;
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: t0 });
  try {
    const settings = { enabled: true, times: ["08:00", "12:00"], notify: false, at: E.slotInstant("2026-10-01", "09:00", TZ), device: "mac-1" };
    let remoteDay = null;
    const gets = [];
    const sync = {
      getSettings: async () => settings,
      putSettings: async () => {},
      getDay: async (d) => { gets.push(d); return remoteDay; },
      putDone: async () => {}, deleteDone: async () => {},
    };
    const shown = [], hidden = [];
    const ed = createEyedrops({
      sync, deviceId: "web-test", scheduler: { setTimeout, clearTimeout },
      show: (x) => shown.push(x.slot), hide: () => hidden.push(Date.now()), onChange: () => {},
    });
    await flush();
    assert.deepEqual(shown, [E.slotId(day, "12:00")]);
    assert.equal(ed.titleBit(), "👁️ 该滴了");

    // a minute later, nothing checked in yet: still up, no new bubble
    mock.timers.tick(60_000); await flush();
    assert.equal(shown.length, 1);
    assert.equal(hidden.length, 0);
    assert.equal(ed.titleBit(), "👁️ 该滴了");

    // the Mac checks in → the next once-a-minute replan closes it (long before the 15-minute nag)
    remoteDay = { "1200": { done: Date.now(), device: "mac-1" } };
    const before = gets.length;
    mock.timers.tick(60_000); await flush();
    assert.ok(gets.length > before, "asked the remote while the bubble was up");
    assert.equal(hidden.length, 1);
    assert.equal(ed.showing(), null);
    assert.equal(ed.titleBit(), "👁️ 1/2");
    assert.equal(ed.entry("12:00").device, "mac-1");

    // and it stays closed
    mock.timers.tick(20 * 60_000); await flush();
    assert.equal(shown.length, 1);
  } finally {
    mock.timers.reset();
  }
});

test("§42: remote days older than 30 are pruned once a day; a 413 prunes at once, without a retry loop", async () => {
  const t0 = E.slotInstant("2027-02-10", "09:00", TZ);
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: t0 });
  mem.clear();
  try {
    const settings = { enabled: true, times: ["08:00"], notify: false, at: t0 - 86_400_000, device: "mac-1" };
    let remoteDays = ["2026-11-01", "2026-12-31", E.dayKey(t0 - 30 * 86_400_000, TZ), "2027-02-09", "2027-02-10"];
    const lists = [], deletes = [], puts = [];
    let full = false;
    const sync = {
      getSettings: async () => settings,
      putSettings: async () => {},
      getDay: async () => ({}),
      putDone: async (d, s) => {
        puts.push(s);
        if (full) throw Object.assign(new Error("HTTP 413"), { kind: "http", status: 413 });
      },
      deleteDone: async () => {},
      listDays: async () => { lists.push(Date.now()); return remoteDays; },
      deleteDays: async (ks) => { deletes.push(ks); remoteDays = remoteDays.filter((k) => !ks.includes(k)); full = false; },
    };
    const ed = createEyedrops({ sync, deviceId: "web-test", scheduler: { setTimeout, clearTimeout }, show: () => {}, hide: () => {}, onChange: () => {} });
    await flush();
    assert.equal(lists.length, 1, "pruned on the first pull");
    assert.deepEqual(deletes, [["2026-11-01", "2026-12-31"]], "older than 30 days only; the 30th day back is kept");

    // pulls every 30 min, but the prune is once a day (also across a reload: eyedropsPrunedAt)
    mock.timers.tick(2 * 3_600_000); await flush();
    assert.equal(lists.length, 1);
    mock.timers.tick(22 * 3_600_000); await flush();
    assert.equal(lists.length, 2, "a day later");

    // an old client filled the node: the check-in gets 413 → prune now; the write stays pending, retried at the next pull
    remoteDays.push("2026-10-01");
    full = true;
    const before = lists.length;
    ed.markDone(E.slotId(E.dayKey(Date.now(), TZ), "08:00"));
    await flush();
    assert.equal(lists.length, before + 1, "413 → one prune");
    assert.ok(deletes.at(-1).includes("2026-10-01"));
    assert.equal(ed.syncLine(), "同步失败，稍后重试", "the user sees it failed (pending), not a silent loop");
    const putsAfter = puts.length;
    mock.timers.tick(60_000); await flush();
    assert.equal(puts.length, putsAfter, "no retry within the minute");
    mock.timers.tick(30 * 60_000); await flush();
    assert.equal(puts.length, putsAfter + 1, "retried with the next pull");
    assert.equal(ed.syncLine(), "已和家里的 Mac 同步 ✓");
  } finally {
    mock.timers.reset();
  }
});
