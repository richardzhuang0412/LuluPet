// v0.26.1 「选不了座位」: pairing (web / Windows, js/ui/setup.js) never depends on reading the seats. When the read
// fails (relay busy / over its limit / 503 / a Cloudflare 1027 page = network error / no network) both seats are still
// offered with a gentle note, the person's character is preselected when known, 「再读一次」 fills the labels in
// without losing the pick, and a pick made blind is checked once the app can read the seats (core/seat-pick.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// ---- a tiny DOM, just enough for js/ui/dom.js's h() and the setup form ----
class Node {}
class Text extends Node {
  constructor(t) { super(); this.data = String(t); }
  get textContent() { return this.data; }
}
const BOOL = new Set(["hidden", "disabled", "checked"]);
class El extends Node {
  constructor(tag) {
    super();
    this.tagName = tag.toUpperCase();
    this.childNodes = [];
    this.attrs = {};
    this.dataset = {};
    this.listeners = {};
    this.value = "";
    this.hidden = false; this.disabled = false; this.checked = false;
    const cls = new Set();
    this.classList = { add: (...c) => c.forEach((x) => cls.add(x)), remove: (...c) => c.forEach((x) => cls.delete(x)),
      contains: (c) => cls.has(c), toggle: (c, on) => ((on ?? !cls.has(c)) ? cls.add(c) : cls.delete(c)), _set: cls };
    this.ownerDocument = { defaultView: globalThis };
  }
  set className(v) { this.classList._set.clear(); String(v).split(/\s+/).filter(Boolean).forEach((c) => this.classList._set.add(c)); }
  get className() { return [...this.classList._set].join(" "); }
  setAttribute(k, v) {
    if (BOOL.has(k)) this[k] = true;
    else if (k === "value") this.value = v;
    else this.attrs[k] = v;
  }
  getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(t, fn) { (this.listeners[t] ??= []).push(fn); }
  dispatch(t) { for (const fn of this.listeners[t] ?? []) fn({ currentTarget: this, target: this }); }
  click() { if (!this.disabled) this.dispatch("click"); }
  append(...n) { for (const c of n) this.childNodes.push(c instanceof Node ? c : new Text(c)); }
  replaceChildren(...n) { this.childNodes = []; this.append(...n); }
  insertAdjacentElement() {}
  select() {}
  focus() {}
  get textContent() { return this.childNodes.map((c) => c.textContent).join(""); }
  set textContent(v) { this.childNodes = v ? [new Text(v)] : []; }
  matches(sel) {
    const m = /^([a-z0-9-]+)?((?:[.#][\w-]+)*)$/i.exec(sel);
    if (!m) return false;
    if (m[1] && m[1].toUpperCase() !== this.tagName) return false;
    for (const p of m[2].match(/[.#][\w-]+/g) || []) {
      if (p[0] === "." && !this.classList.contains(p.slice(1))) return false;
      if (p[0] === "#" && this.id !== p.slice(1)) return false;
    }
    return true;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => { for (const c of n.childNodes) if (c instanceof El) { if (c.matches(sel)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  /** Visible text: hidden subtrees left out. */
  get shown() { return this.hidden ? "" : this.childNodes.map((c) => (c instanceof El ? c.shown : c.textContent)).join(""); }
}
globalThis.Node = Node;
globalThis.document = { createElement: (t) => new El(t), createTextNode: (t) => new Text(t), querySelector: () => null, baseURI: "http://x/" };
globalThis.location = { search: "", href: "http://x/", hostname: "x", reload() {} };
const mem = new Map();
globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k),
  key: (i) => [...mem.keys()][i] ?? null, get length() { return mem.size; } };

const { createSetup } = await import("../js/ui/setup.js");
const { store } = await import("../js/ui/store.js");
const SP = await import("../js/core/seat-pick.js");
const { FirebaseError } = await import("../js/net/firebase.js");

const R1 = "R1-ABCDEF-GHJKLM-NPQRST-UVWXYZ";
const tick = () => new Promise((r) => setTimeout(r, 0));
const err = (o) => Object.assign(new Error("x"), o);

/** A setup form whose seat reads answer from `answers` (an Error = that read fails), in order. */
function form({ current = null, answers, online = true, hosted = true } = {}) {
  mem.clear();
  const saved = [];
  let n = 0;
  const next = async () => { const a = answers[Math.min(n++, answers.length - 1)]; if (a instanceof Error) throw a; return a; };
  const { el } = createSetup({ current, onSave: (cfg) => saved.push(cfg), isOnline: () => online,
    hostedSeatsReader: next, seatsReader: next });
  if (hosted) {
    const code = el.querySelector("input#rcode");
    code.value = R1;
    code.dispatch("input");
  } else {
    el.querySelectorAll("input").find((i) => i.attrs.name === "server" && i.value === "firebase").dispatch("change");
    el.querySelector("input#db").value = "https://demo-default-rtdb.firebaseio.com";
    el.querySelector("input#code").value = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  }
  const btn = (text) => el.querySelectorAll("button").find((b) => b.textContent === text && !b.hidden);
  const box = () => el.querySelector(".seat-box");
  const radios = () => box().querySelectorAll("input").filter((i) => i.attrs.name === "seat");
  const confirm = () => box().querySelectorAll("button.primary")[0];
  return { el, saved, btn, box, radios, confirm, reads: () => n };
}

const NOW = Date.now();
const SEATS = { lulu: { lastSeen: NOW - 5_000, character: "lulu", device: "mac-1", app: "0.26.0" }, lumei: null };

for (const [name, e, expect] of [
  ["429", err({ status: 429 }), "噜噜中转现在太挤了 (HTTP 429)"],
  ["503", err({ status: 503 }), "噜噜中转现在太挤了 (HTTP 503)"],
  ["throttled (our own hold)", new FirebaseError("throttled"), "噜噜中转现在太挤了"],
  ["network error (a 1027 page has no CORS headers)", err({ status: null }), "暂时连不上噜噜中转"],
]) {
  test(`relay seat read fails (${name}): both seats offered, a gentle note, no 「网络断开」`, async () => {
    const f = form({ answers: [e] });
    f.btn("下一步：选座位").click();
    await tick();
    const text = f.box().shown;
    assert.equal(f.radios().length, 2, text);
    assert.match(text, /噜噜座：现在看不到状态/);
    assert.match(text, /噜妹座：现在看不到状态/);
    assert.ok(text.includes(`暂时看不到两边的状态（${expect}），可以先按你的角色选那一边，之后会自动对上`), text);
    assert.doesNotMatch(text, /未连接|网络断开/);
    assert.ok(f.btn("再读一次"), "retry button");
    assert.equal(f.confirm().disabled, true, "first run, character unknown: nothing preselected");
    f.radios()[1].dispatch("change");
    assert.equal(f.confirm().disabled, false, "开始 enabled once a seat is picked");
    f.confirm().click();
    assert.equal(f.saved.length, 1);
    assert.equal(f.saved[0].seat, "lumei");
    assert.deepEqual(store.get("seatUnverified"), { seat: "lumei", character: null }, "the app checks the pick later");
    assert.equal(store.get("config").seat, "lumei");
  });
}

test("relay keeps failing while online → 太挤了 after a few tries; really offline → 网络断开 (only then)", async () => {
  const f = form({ answers: [err({}), err({}), err({})] });
  f.btn("下一步：选座位").click(); await tick();
  assert.match(f.box().shown, /暂时连不上噜噜中转/);
  f.btn("再读一次").click(); await tick();
  f.btn("再读一次").click(); await tick();
  assert.match(f.box().shown, /（噜噜中转现在太挤了）/);
  assert.match(f.box().shown, /又读了一次，还是读不到（第 3 次）/, "a retry that fails again still says so");
  const off = form({ answers: [err({})], online: false });
  off.btn("下一步：选座位").click(); await tick();
  assert.match(off.box().shown, /（这台电脑现在网络断开了）/);
  assert.equal(off.radios().length, 2);
});

test("一个人用 → 和 TA 配对: the solo character is preselected when the seats can't be read; 保存 enabled", async () => {
  const f = form({ current: { server: "solo", character: "lumei", seat: "lumei" }, answers: [err({ status: 503 })] });
  f.btn("下一步：选座位").click(); await tick();
  assert.deepEqual(f.radios().map((r) => r.checked), [false, true]);
  assert.equal(f.confirm().disabled, false);
  assert.equal(f.confirm().textContent, "开始", "solo → pair is a new pair");
  f.confirm().click();
  assert.deepEqual(store.get("seatUnverified"), { seat: "lumei", character: "lumei" });
});

test("「再读一次」 that works: labels get presence / 最后在线 / too-old warning, the pick stays, no flag", async () => {
  const old = { lulu: { lastSeen: NOW - 5_000, character: "lulu", device: "mac-1", app: "0.20.0" }, lumei: null };
  const f = form({ current: { server: "solo", character: "lulu", seat: "lulu" }, answers: [err({ status: 429 }), old] });
  f.btn("下一步：选座位").click(); await tick();
  f.radios()[1].dispatch("change");   // picks 噜妹座 by hand
  f.btn("再读一次").click(); await tick();
  const text = f.box().shown;
  assert.match(text, /噜噜座：现在在线/);
  assert.match(text, /噜妹座：还没人坐过/);
  assert.match(text, /版本太旧/);
  assert.doesNotMatch(text, /暂时看不到/);
  assert.equal(f.btn("再读一次"), undefined, "no retry once read");
  assert.deepEqual(f.radios().map((r) => r.checked), [false, true], "the pick survived");
  f.confirm().click();
  assert.equal(f.saved[0].seat, "lumei");
  assert.equal(store.get("seatUnverified"), null, "seats were seen: nothing to check later");
});

test("a read that works first time: unchanged (no preselect for new pairs, no note)", async () => {
  const f = form({ answers: [SEATS] });
  f.btn("下一步：选座位").click(); await tick();
  assert.match(f.box().shown, /噜噜座：现在在线/);
  assert.equal(f.confirm().disabled, true);
  assert.doesNotMatch(f.box().shown, /暂时看不到/);
});

test("own Firebase: wrong address / rules still stop with the reason; an outage offers the seats", async () => {
  const bad = form({ hosted: false, answers: [err({ status: 404 })] });
  bad.btn("下一步：选座位").click(); await tick();
  assert.match(bad.box().shown, /未连接：数据库地址有误 \(HTTP 404\)/);
  assert.equal(bad.radios().length, 0);
  const down = form({ hosted: false, answers: [err({})] });
  down.btn("下一步：选座位").click(); await tick();
  assert.equal(down.radios().length, 2);
  assert.match(down.box().shown, /连不上数据库（公司网络或代理可能拦了 firebaseio.com）/);
  assert.match(down.box().shown, /先选你那台 Mac 坐的那一边/);
  assert.doesNotMatch(down.box().shown, /网络断开/);
});

test("editing a saved pair (same code) keeps its seat preselected even when the read fails", async () => {
  const current = { server: "hosted", pairCode: "R1ABCDEFGHJKLMNPQRSTUVWXYZ", seat: "lumei", databaseURL: "http://127.0.0.1:9" };
  const f = form({ current, answers: [err({ status: 503 })] });
  f.btn("下一步：选座位").click(); await tick();
  assert.deepEqual(f.radios().map((r) => r.checked), [false, true]);
  assert.equal(f.confirm().textContent, "保存");
});

// ---- pure parts ----

test("seatReadFailure / initialPick", () => {
  assert.deepEqual(SP.seatReadFailure(err({ status: 403 }), { hosted: false }), { blocking: true, text: "数据库规则拒绝访问 (HTTP 403)" });
  assert.equal(SP.seatReadFailure(err({ status: 403 }), { hosted: true }).blocking, false, "the relay never blocks the pick");
  assert.equal(SP.seatReadFailure(err({ status: 500 }), { hosted: false }).text, "数据库暂时出错了 (HTTP 500)");
  assert.equal(SP.initialPick({ preferred: "lulu", read: true }), null);
  assert.equal(SP.initialPick({ preferred: "lulu", read: false }), "lulu");
  assert.equal(SP.initialPick({ preferred: "cat", read: false }), null);
  assert.equal(SP.initialPick({ current: { pairCode: "X", seat: "lumei" }, code: "X", preferred: "lulu", read: false }), "lumei");
});

test("blindSeatHint: another device on my seat + the other seat never used → hint; otherwise quiet", () => {
  const me = "web-me";
  const ta = { lastSeen: NOW - 1000, character: "lulu", device: "mac-ta" };
  const h = SP.blindSeatHint({ mine: ta, partner: null, myDevice: me, myCharacter: null, seat: "lulu" });
  assert.match(h.text, /你选的噜噜座上已经有另一台设备（噜噜 · Mac），噜妹座还没人坐过/);
  assert.match(h.text, /设置 → 连接 → 改连接设置 换到噜妹座/);
  assert.equal(SP.blindSeatHint({ mine: ta, partner: { lastSeen: 1 }, myDevice: me, seat: "lulu" }), null, "other seat used");
  assert.equal(SP.blindSeatHint({ mine: { ...ta, device: me }, partner: null, myDevice: me, seat: "lulu" }), null, "my own beat");
  assert.equal(SP.blindSeatHint({ mine: null, partner: null, myDevice: me, seat: "lulu" }), null, "empty seat");
  assert.equal(SP.blindSeatHint({ mine: ta, partner: null, myDevice: me, myCharacter: "lulu", seat: "lulu" }), null, "same character: my own Mac");
  assert.match(SP.blindSeatHint({ mine: { lastSeen: 1, device: "web-x" }, partner: null, myDevice: me, seat: "lumei" }).text, /（网页版 \/ Windows）/);
});

test("createSeatCheck: waits for both reads, uses the first read of my seat, hints once, clears the flag", () => {
  const kv = new Map();
  const st = { get: (k) => kv.get(k) ?? null, remove: (k) => kv.delete(k) };
  const shown = [];
  kv.set(SP.SEAT_UNVERIFIED_KEY, { seat: "lulu", character: null });
  const c = SP.createSeatCheck({ config: { server: "hosted", seat: "lulu" }, myDevice: "web-me", st, show: (t) => shown.push(t) });
  c.mySeat({ lastSeen: NOW, device: "mac-ta", character: "lulu" });
  c.mySeat({ lastSeen: NOW, device: "web-me" });   // my own heartbeat landed: ignored
  assert.equal(shown.length, 0, "TA's seat not read yet");
  assert.ok(kv.has(SP.SEAT_UNVERIFIED_KEY));
  c.partner(null);
  c.partner(null);
  assert.equal(shown.length, 1);
  assert.equal(kv.has(SP.SEAT_UNVERIFIED_KEY), false);

  // the connection was changed to the other seat since → the flag goes, nothing shown
  kv.set(SP.SEAT_UNVERIFIED_KEY, { seat: "lulu", character: null });
  const d = SP.createSeatCheck({ config: { server: "hosted", seat: "lumei" }, myDevice: "web-me", st, show: (t) => shown.push(t) });
  assert.equal(d.active, false);
  assert.equal(kv.has(SP.SEAT_UNVERIFIED_KEY), false);
  // no flag → nothing at all
  const e = SP.createSeatCheck({ config: { server: "hosted", seat: "lulu" }, myDevice: "web-me", st, show: (t) => shown.push(t) });
  e.mySeat({ device: "mac-ta" }); e.partner(null);
  assert.equal(shown.length, 1);
});

test("both app shells feed the check; no 「网络断开」 left in the setup texts", () => {
  const src = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
  for (const f of ["../js/app.js", "../js/ui/minimal/run.js"]) {
    const s = src(f);
    assert.match(s, /const blindSeat = watchBlindSeat\(config\);/, f);
    assert.match(s, /blindSeat\.mySeat\(presence\);/, f);
    assert.match(s, /blindSeat\.partner\(presence\);/, f);
  }
  assert.doesNotMatch(src("../js/ui/setup.js"), /网络断开/);
});
