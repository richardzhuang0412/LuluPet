// The Windows client (windows/, Electron) serves web/ unchanged except for the modules listed in
// windows/overrides.json, which it swaps by URL. These tests fail when a web change would make an override drift:
// same exported names and function signatures, relative imports that still resolve next to the original file.
// They also pin the Windows identity rule (docs/upgrade-compat.md §21; windows/renderer/desktop-seat.js) for every
// seat combination: Mac↔Windows, Windows↔Windows, Windows + web, Mac + Windows on one seat — couple and friend mode.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, mkdtempSync, cpSync, copyFileSync, rmSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { adoptIdentity as webAdopt, seatYield as webYield, cityHint as webCityHint, seatRowText as webSeatRow } from "../js/core/seat.js";
import { startFake, testPairCode, rest, makeEventSource, waitFor, sleep, FAST } from "./net.helpers.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = resolve(HERE, "..");
const WIN = resolve(HERE, "../../windows");
const OVERRIDES = JSON.parse(readFileSync(join(WIN, "overrides.json"), "utf8"));
const src = (p) => readFileSync(p, "utf8");

/** Exported names (+ the parameter text of exported functions) by a plain source scan: no DOM needed. */
function exportsOf(code) {
  const out = new Map();
  for (const m of code.matchAll(/^export\s+(?:async\s+)?function\s*\*?\s*(\w+)\s*\(([^)]*(?:\([^)]*\)[^)]*)*)\)/gm)) out.set(m[1], `fn(${m[2].replace(/\s+/g, " ").trim()})`);
  for (const m of code.matchAll(/^export\s+(?:const|let|var|class)\s+(\w+)/gm)) if (!out.has(m[1])) out.set(m[1], "value");
  for (const m of code.matchAll(/^export\s*\{([^}]*)\}/gm)) {
    for (const part of m[1].split(",")) { const n = part.trim().split(/\s+as\s+/).pop(); if (n) out.set(n, "value"); }
  }
  return out;
}

test("windows/overrides.json: every swapped web module exists, and its override keeps the same API", () => {
  assert.deepEqual(Object.keys(OVERRIDES).sort(), ["/js/core/seat.js", "/js/ui/menu.js", "/js/ui/world/sound.js"],
    "a new override needs an entry here and in windows/README.md");
  for (const [url, file] of Object.entries(OVERRIDES)) {
    const original = join(WEB, url);
    const override = join(WIN, "renderer", file);
    assert.ok(existsSync(original), `${url} is gone from web/ — update windows/overrides.json`);
    assert.ok(existsSync(override), `windows/renderer/${file} missing`);
    const want = exportsOf(src(original)), have = exportsOf(src(override));
    for (const [name, kind] of want) {
      assert.ok(have.has(name), `web${url} exports ${name}, windows/renderer/${file} does not — sync the override`);
      if (kind.startsWith("fn(")) assert.equal(have.get(name), kind, `${name}: signature changed in web${url} — sync windows/renderer/${file}`);
    }
    // Served at the original URL, so its relative imports must resolve next to the original.
    for (const m of src(override).matchAll(/^\s*import\s[^;]*?from\s+["'](\.[^"']+)["']/gm)) {
      assert.ok(existsSync(resolve(dirname(original), m[1])), `windows/renderer/${file} imports ${m[1]}, missing next to web${url}`);
    }
  }
});

// ---- the identity rule ----

// The override, loaded as it is served: a copy of web/js/{core,net} with core/seat.js swapped.
let tmp, W;
const SEATS = ["lulu", "lumei"];
before(async () => {
  tmp = mkdtempSync(join(tmpdir(), "lulupet-win-"));
  for (const d of ["core", "net"]) cpSync(join(WEB, "js", d), join(tmp, "js", d), { recursive: true });
  copyFileSync(join(WIN, "renderer", OVERRIDES["/js/core/seat.js"]), join(tmp, "js/core/seat.js"));
  W = {
    seat: await import(pathToFileURL(join(tmp, "js/core/seat.js")).href),
    channel: await import(pathToFileURL(join(tmp, "js/net/channel.js")).href),
    store: await import(pathToFileURL(join(tmp, "js/net/store.js")).href),
  };
});
after(() => { if (tmp) rmSync(tmp, { recursive: true, force: true }); });

const SH = { name: "上海", latitude: 31.23, longitude: 121.47, timezone: "Asia/Shanghai" };
const BJ = { name: "北京", latitude: 39.9, longitude: 116.4, timezone: "Asia/Shanghai" };
const TOKYO = { name: "東京", latitude: 35.68, longitude: 139.69, timezone: "Asia/Tokyo" };
const MAC_ID = "6F1C0D2A-0000-4000-8000-00000000AAAA";

function memStorage(init = {}) {
  const m = new Map(Object.entries(init).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
}
const fakeFetch = (node, log = []) => async (url) => {
  log.push(url);
  if (node instanceof Error) throw node;
  return { ok: true, status: 200, text: async () => JSON.stringify(node) };
};

test("rule: Mac on the seat → copy, never local; no Mac (checked) → local; unknown → copy", () => {
  const { windowsIdentity, devicesShowMac, isMacDevice } = W.seat;
  const local = { character: "lumei", mode: "friend", place: TOKYO };
  for (const seat of SEATS) {
    for (const mode of ["couple", "friend"]) {
      const macP = { device: MAC_ID, character: seat, mode, place: SH, outfit: "classic", lastSeen: 1 };
      const webP = { ...macP, device: "web-abc" };
      // Mac wrote it last (online or not): exactly the web rule.
      assert.deepEqual(windowsIdentity({ presence: macP, seat, local, macOnSeat: false }), webAdopt(macP, seat));
      assert.deepEqual(windowsIdentity({ presence: macP, seat, local, macOnSeat: null }), webAdopt(macP, seat));
      // A web / Windows device wrote it last but a Mac is known on the seat: still the web rule (no flip-flop).
      assert.deepEqual(windowsIdentity({ presence: webP, seat, local, macOnSeat: true }), webAdopt(webP, seat));
      // Not known yet: the web rule.
      assert.deepEqual(windowsIdentity({ presence: webP, seat, local, macOnSeat: null }), webAdopt(webP, seat));
      // Never a Mac: the local settings win (any character, either mode, own city).
      assert.deepEqual(windowsIdentity({ presence: webP, seat, local, macOnSeat: false }),
        { character: "lumei", mode: "friend", outfit: "classic", place: TOKYO });
      assert.deepEqual(windowsIdentity({ presence: null, seat, local: { mode }, macOnSeat: false, defaultOutfits: { lulu: "classic", lumei: "lace" } }),
        { character: seat, mode, outfit: seat === "lulu" ? "classic" : "lace", place: null });
    }
  }
  assert.equal(isMacDevice(MAC_ID), true);
  assert.equal(isMacDevice("web-1"), false);
  assert.equal(isMacDevice(""), false);
  assert.equal(devicesShowMac({ "web-1": { kind: "web", at: 1 }, "web-2": { kind: "phone", at: 1 } }), false);
  assert.equal(devicesShowMac({ "web-1": { kind: "web", at: 1 }, [MAC_ID]: { kind: "mac", at: 1 } }), true);
  assert.equal(devicesShowMac({ [MAC_ID]: { at: 1 } }), true, "a non-web device id is a Mac even without kind");
  assert.equal(devicesShowMac({ "web-x": { kind: "mac", at: 1 } }), true);
  assert.equal(devicesShowMac(null), false);
  assert.equal(devicesShowMac([1]), false);
});

test("tracker: devices probe, presence, remembered per pair + seat, retry after a failed probe", async () => {
  const { createMacTracker, MAC_SEEN_KEY, seatKey } = W.seat;
  const cfg = { databaseURL: "https://demo-default-rtdb.firebaseio.com", pairCode: "ABCDEFGHJKLMNPQRSTUVWXYZ", seat: "lulu" };
  const own = { device: "web-me", lastSeen: 1 };

  // Windows↔anything, no Mac ever on my seat: probe says no → false (local identity allowed).
  let log = [];
  let s = memStorage({ "lulupet.config": cfg });
  let t = createMacTracker({ storage: s, fetch: fakeFetch({ "web-me": { kind: "web", at: 1 } }, log) });
  let r = t.observe(own);
  assert.equal(r.mac, null, "unknown until the probe answers");
  await r.probe;
  assert.equal(t.mac, false);
  assert.match(log[0], /\/pairs\/ABCDEFGHJKLMNPQRSTUVWXYZ\/devices\/lulu\.json$/, "reads my own seat's devices only");
  assert.equal(s.getItem(MAC_SEEN_KEY), null, "\"no Mac\" is never remembered — re-checked every launch");

  // A Mac record under my seat (Mac ≥ 0.19 offline, Windows wrote presence last) → true, remembered.
  s = memStorage({ "lulupet.config": cfg });
  t = createMacTracker({ storage: s, fetch: fakeFetch({ [MAC_ID]: { kind: "mac", at: 1 } }) });
  await t.observe(own).probe;
  assert.equal(t.mac, true);
  assert.deepEqual(JSON.parse(s.getItem(MAC_SEEN_KEY)), { key: seatKey(cfg) });

  // Next launch: devices pruned (Mac off > 7 days) — the remembered Mac still counts; no probe needed.
  log = [];
  t = createMacTracker({ storage: s, fetch: fakeFetch(null, log) });
  assert.equal(t.observe(own).mac, true);
  assert.equal(log.length, 0);

  // Another pair or seat: the remembered answer does not carry over.
  s.setItem("lulupet.config", JSON.stringify({ ...cfg, seat: "lumei" }));
  r = t.observe(own);
  assert.equal(r.mac, null);
  await r.probe;
  assert.equal(t.mac, false);

  // An old Mac (< 0.19, writes no devices record) seen in presence → true at once.
  s = memStorage({ "lulupet.config": cfg });
  t = createMacTracker({ storage: s, fetch: fakeFetch(null) });
  assert.equal(t.observe({ device: MAC_ID, lastSeen: 0 }).mac, true);

  // Network trouble: stays unknown (copy, like the web), retried after 30 s.
  let clock = 0;
  log = [];
  s = memStorage({ "lulupet.config": cfg });
  t = createMacTracker({ storage: s, fetch: fakeFetch(new TypeError("offline"), log), now: () => clock });
  await t.observe(own).probe;
  assert.equal(t.mac, null);
  assert.equal(t.observe(own).probe, undefined, "no retry storm");
  clock = 30_000;
  await t.observe(own).probe;
  assert.equal(log.length, 2);

  // Not paired yet: nothing to check.
  t = createMacTracker({ storage: memStorage(), fetch: fakeFetch(null) });
  assert.equal(t.observe(null).mac, null);
});

// ---- end to end: the real channel (web/js/net/channel.js) running the override, against tools/fake_firebase.py ----

let fake;
before(async () => { fake = await startFake(); });
after(async () => { await fake?.stop(); });
const open = [];
after(() => { for (const ch of open) ch.stop(); });
const realStorage = globalThis.localStorage;
after(() => { globalThis.localStorage = realStorage; });

/** A Windows client on `seat` (one at a time: the override reads this page's localStorage). */
function windowsClient({ code, seat, local }) {
  globalThis.localStorage = memStorage({ "lulupet.config": { databaseURL: fake.url, pairCode: code, seat }, ...(local ? { "lulupet.winIdentity": local } : {}) });
  const ch = W.channel.createChannel({
    config: { databaseURL: fake.url, pairCode: code, seat }, store: W.store.createMemoryStore(), deviceId: "web-win-" + seat,
    EventSource: makeEventSource(), timing: FAST, lock: false, lifecycle: false, isHidden: () => false,
  });
  open.push(ch);
  return ch;
}
async function webClient({ code, seat }) {
  const { createChannel } = await import("../js/net/channel.js");
  const { createMemoryStore } = await import("../js/net/store.js");
  const ch = createChannel({
    config: { databaseURL: fake.url, pairCode: code, seat }, store: createMemoryStore(), deviceId: "web-browser-" + seat,
    EventSource: makeEventSource(), timing: FAST, lock: false, lifecycle: false, isHidden: () => false,
  });
  open.push(ch);
  return ch;
}
const ident = (p) => p && { character: p.character, mode: p.mode, place: p.place?.name ?? null };
/** Samples my seat's presence for `ms`; returns the distinct identities seen. */
async function watchSeat(r, seat, ms = 1500) {
  const seen = new Set();
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) seen.add(JSON.stringify(ident(await r.get(`presence/${seat}`))));
  return [...seen].map((x) => JSON.parse(x));
}

for (const seat of SEATS) {
  const other = seat === "lulu" ? "lumei" : "lulu";

  test(`Mac ↔ Windows / Windows ↔ Windows: no Mac on my ${seat} seat → Windows publishes its own character / mode / city`, async () => {
    const code = testPairCode();
    const r = rest(fake.url, code);
    // TA's seat: a Mac (or another Windows — it does not matter to my seat).
    await r.put(`presence/${other}`, { lastSeen: Date.now(), device: MAC_ID, character: other, mode: "friend", place: SH });
    await r.put(`devices/${other}/${MAC_ID}`, { kind: "mac", activeAt: 0, at: Date.now() });
    const local = { character: other, mode: "friend", place: TOKYO };   // friend mode: any character
    const ch = windowsClient({ code, seat, local });
    await ch.start();
    await waitFor(async () => (await r.get(`presence/${seat}`))?.place?.name === "東京", { what: "local identity published" });
    assert.deepEqual(await watchSeat(r, seat, 800), [{ character: other, mode: "friend", place: "東京" }]);
    ch.stop();
  });

  test(`Mac + Windows on the same ${seat} seat: the Mac's identity wins, before and after the Mac goes offline`, async () => {
    const code = testPairCode();
    const r = rest(fake.url, code);
    const mac = { lastSeen: Date.now(), device: MAC_ID, character: seat, mode: "couple", place: SH, outfit: "classic", pose: "idle" };
    await r.put(`presence/${seat}`, mac);
    await r.put(`devices/${seat}/${MAC_ID}`, { kind: "mac", activeAt: 0, at: Date.now() });
    const ch = windowsClient({ code, seat, local: { character: other, mode: "friend", place: TOKYO } });
    await ch.start();
    for (let i = 0; i < 4; i++) { await r.put(`presence/${seat}`, { ...mac, lastSeen: Date.now() }); await sleep(120); }
    assert.equal((await r.get(`presence/${seat}`)).device, MAC_ID, "Windows yields to the online Mac");
    await r.put(`presence/${seat}`, { ...mac, lastSeen: 0 });          // Mac signs off; Windows takes over the seat
    await waitFor(async () => (await r.get(`presence/${seat}`)).device === "web-win-" + seat, { what: "take over" });
    assert.deepEqual(await watchSeat(r, seat), [{ character: seat, mode: "couple", place: "上海" }], "Mac's identity, no flip-flop");
    ch.stop();

    // Windows restarts while the Mac is still off (presence now says web-…): the devices record keeps the Mac's identity.
    const again = windowsClient({ code, seat, local: { character: other, mode: "friend", place: TOKYO } });
    await again.start();
    assert.deepEqual(await watchSeat(r, seat), [{ character: seat, mode: "couple", place: "上海" }]);
    again.stop();
  });

  test(`Windows + web on the same ${seat} seat, no Mac: both publish the Windows identity`, async () => {
    const code = testPairCode();
    const r = rest(fake.url, code);
    const win = windowsClient({ code, seat, local: { character: seat, mode: "friend", place: BJ } });
    await win.start();
    await waitFor(async () => (await r.get(`presence/${seat}`))?.place?.name === "北京", { what: "windows identity" });
    const web = await webClient({ code, seat });
    await web.start();
    await sleep(600);
    assert.deepEqual(await watchSeat(r, seat), [{ character: seat, mode: "friend", place: "北京" }]);
    web.stop();
    win.stop();
  });

  test(`Windows first, a Mac joins the ${seat} seat later: Windows switches to the Mac's identity and keeps it`, async () => {
    const code = testPairCode();
    const r = rest(fake.url, code);
    const ch = windowsClient({ code, seat, local: { character: other, mode: "friend", place: TOKYO } });
    await ch.start();
    await waitFor(async () => (await r.get(`presence/${seat}`))?.place?.name === "東京", { what: "local identity" });
    const mac = { device: MAC_ID, character: seat, mode: "couple", place: SH, outfit: "classic", pose: "idle" };
    for (let i = 0; i < 4; i++) { await r.put(`presence/${seat}`, { ...mac, lastSeen: Date.now() }); await sleep(120); }
    await r.put(`presence/${seat}`, { ...mac, lastSeen: 0 });
    await waitFor(async () => (await r.get(`presence/${seat}`)).device === "web-win-" + seat, { what: "take over" });
    assert.deepEqual(await watchSeat(r, seat), [{ character: seat, mode: "couple", place: "上海" }]);
    ch.stop();
  });
}

test("the web client itself is unchanged by all this (same yield rule as the override)", () => {
  for (const mine of [null, { device: MAC_ID, lastSeen: Date.now() }, { device: "web-x", lastSeen: Date.now() }, { device: MAC_ID, lastSeen: 0 }]) {
    assert.equal(W.seat.seatYield({ mine, myDevice: "web-me", now: Date.now() }), webYield({ mine, myDevice: "web-me", now: Date.now() }));
  }
});

test("weather card city hint: the web points to the Mac; Windows points to 「设置 → 我」 unless a Mac is on the seat", () => {
  assert.match(webCityHint(), /Mac/);
  const cfg = { databaseURL: "http://127.0.0.1:1", pairCode: "ABCDEFGHJKLMNPQRSTUVWXYZ", seat: "lumei" };
  globalThis.localStorage = memStorage({ "lulupet.config": cfg });
  assert.match(W.seat.cityHint(), /设置 → 我/);
  assert.doesNotMatch(W.seat.cityHint(), /Mac/);
  const hosted = { server: "hosted", pairCode: "R1ABCDEFGHJKLMNPQRSTUVWXYZ", seat: "lulu" };
  globalThis.localStorage = memStorage({ "lulupet.config": hosted, [W.seat.MAC_SEEN_KEY]: { key: W.seat.seatKey(hosted) } });
  assert.equal(W.seat.cityHint(), webCityHint());
});

test("settings 座位 row: the web names the Mac; Windows only when a Mac is (or was) on the seat", () => {
  assert.equal(webSeatRow("噜妹"), "噜妹座（我的 Mac 坐的那边）");
  const cfg = { databaseURL: "http://127.0.0.1:1", pairCode: "ABCDEFGHJKLMNPQRSTUVWXYZ", seat: "lumei" };
  globalThis.localStorage = memStorage({ "lulupet.config": cfg });
  assert.equal(W.seat.seatRowText("噜妹"), "噜妹座");
  const withMac = { ...cfg, pairCode: "BCDEFGHJKLMNPQRSTUVWXYZA" };
  globalThis.localStorage = memStorage({ "lulupet.config": withMac, [W.seat.MAC_SEEN_KEY]: { key: W.seat.seatKey(withMac) } });
  assert.equal(W.seat.seatRowText("噜妹"), webSeatRow("噜妹"));
});

test("main.js: 「双人 Firebase 配置教程」 opens the web help page's #firebase section in the browser", async () => {
  const main = src(join(WIN, "main.js"));
  const { HELP_URL } = await import("../js/ui/help.js");
  const m = /const FIREBASE_GUIDE_URL = "([^"]+)";/.exec(main);
  assert.ok(m, "FIREBASE_GUIDE_URL");
  assert.equal(m[1], HELP_URL + "#firebase");
  const fn = main.slice(main.indexOf("function openFirebaseGuide()"), main.indexOf("function openFirebaseGuide()") + 200);
  assert.match(fn, /isWebURL\(FIREBASE_GUIDE_URL\)\) shell\.openExternal\(FIREBASE_GUIDE_URL\)/);
  assert.doesNotMatch(fn, /openPath|firebase-setup\.md/);
});

test("main.js: native dialogs say 噜噜桌宠 while userData stays put; idle detection is granted (no address bar to fix it)", () => {
  const main = src(join(WIN, "main.js"));
  const named = main.indexOf('app.setName("噜噜桌宠")');
  assert.ok(named > 0, "app.setName(\"噜噜桌宠\")");
  // userData is always set explicitly from appData (not derived from the app name), so the rename does not move it.
  // Windows keeps %APPDATA%\LuluPet-Windows(-<profile>); the Linux build (same file) uses ~/.config/lulupet (linux-desktop.test.mjs).
  assert.match(main, /const DATA_DIR = IS_LINUX \? "lulupet" : "LuluPet-Windows";/);
  assert.match(main, /app\.setPath\("userData", path\.join\(app\.getPath\("appData"\), DATA_DIR\)\)/);
  assert.match(main, /app\.setPath\("userData", path\.join\(app\.getPath\("appData"\), `\$\{DATA_DIR\}-\$\{safe\}`\)\)/);
  assert.ok(!/app\.getPath\("userData"\)/.test(main.slice(0, named)), "nothing reads userData before the rename");
  assert.match(main, /ALLOWED_PERMISSIONS = new Set\(\["notifications", "idle-detection"\]\)/);
  assert.equal((main.match(/ALLOWED_PERMISSIONS\.has\(permission\) && isAppURL\(/g) || []).length, 2, "request + check handlers");
});
