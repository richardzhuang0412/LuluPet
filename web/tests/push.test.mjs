// Web Push client (js/net/push.js) and the service worker's 'push' / notificationclick (sw.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import {
  DEFAULT_PREFS, cleanPrefs, createPush, isIOS, isPhoneDevice, keyBytes, subIdFor, subscriptionRecord, supportOf,
} from "../js/net/push.js";

const KEY = "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U";
const IPHONE = { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Version/17.4 Mobile/15E148 Safari/604.1", maxTouchPoints: 5, platform: "iPhone" };
const MAC_CHROME = { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0 Safari/537.36", maxTouchPoints: 0, platform: "MacIntel", userAgentData: { mobile: false } };
const IPAD = { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/17.4 Safari/605.1.15", maxTouchPoints: 5, platform: "MacIntel" };

test("helpers: key bytes, device kind, support, prefs, record", async () => {
  const b = keyBytes(KEY);
  assert.equal(b.length, 65);
  assert.equal(b[0], 4);
  assert.equal(isIOS(IPHONE), true);
  assert.equal(isIOS(IPAD), true);
  assert.equal(isIOS(MAC_CHROME), false);
  assert.equal(isPhoneDevice(IPHONE), true);
  assert.equal(isPhoneDevice(MAC_CHROME), false);
  assert.equal(isPhoneDevice({ userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile Safari/537.36" }), true);
  assert.equal(supportOf({ key: "", nav: MAC_CHROME, standalone: false, hasPush: true }), "no-key");
  assert.equal(supportOf({ key: KEY, nav: IPHONE, standalone: false, hasPush: false }), "ios-install");
  assert.equal(supportOf({ key: KEY, nav: IPHONE, standalone: true, hasPush: true }), "ok");
  assert.equal(supportOf({ key: KEY, nav: MAC_CHROME, standalone: false, hasPush: false }), "unsupported");
  assert.deepEqual(cleanPrefs(null), DEFAULT_PREFS);
  assert.deepEqual(cleanPrefs({ messages: 0, dnd: "loud", junk: 1 }), { messages: true, reminders: true, eyedrops: true, onlyWhenAway: true, dnd: "silent" });
  assert.deepEqual(cleanPrefs({ messages: false, dnd: "skip" }).dnd, "skip");
  const rec = subscriptionRecord({ json: { endpoint: "https://push.example.invalid/x", keys: { p256dh: "p", auth: "a" } }, deviceId: "web-1",
    phone: true, tz: "Asia/Shanghai", ua: "Safari · iOS", prefs: {}, now: 5, key: KEY });
  assert.deepEqual(rec, { endpoint: "https://push.example.invalid/x", keys: { p256dh: "p", auth: "a" }, device: "web-1", phone: true,
    tz: "Asia/Shanghai", ua: "Safari · iOS", at: 5, key: KEY.slice(0, 16), prefs: DEFAULT_PREFS });
  const id = await subIdFor("https://push.example.invalid/x");
  assert.match(id, /^[0-9a-f]{20}$/);
  assert.equal(id, await subIdFor("https://push.example.invalid/x"));
});

/** Browser stand-ins: a push manager, Notification, a fetch that records REST calls. */
function browser({ permission = "granted", endpoint = "https://push.example.invalid/sub-1" } = {}) {
  const calls = [];
  let current = null;
  const mkSub = (ep) => ({
    endpoint: ep,
    options: { applicationServerKey: keyBytes(KEY).buffer },
    toJSON: () => ({ endpoint: ep, keys: { p256dh: "pk", auth: "ak" } }),
    unsubscribe: async () => { current = null; return true; },
  });
  const pushManager = {
    getSubscription: async () => current,
    subscribe: async (opts) => { assert.equal(opts.userVisibleOnly, true); current = mkSub(endpoint); return current; },
  };
  const nav = { ...IPHONE, serviceWorker: { ready: Promise.resolve({ pushManager }) } };
  globalThis.Notification = { permission, requestPermission: async () => permission };
  const fetch = async (url, init) => {
    calls.push({ method: init.method, path: new URL(url).pathname.replace(/^\/pairs\/[^/]+\//, ""), body: init.body ? JSON.parse(init.body) : undefined });
    return { ok: true, status: 200, text: async () => init.body ?? "null" };
  };
  const mem = new Map();
  const store = { get: (k, f = null) => (mem.has(k) ? structuredClone(mem.get(k)) : f), set: (k, v) => mem.set(k, structuredClone(v)), remove: (k) => mem.delete(k) };
  return { calls, nav, fetch, store, pushManager, setEndpoint: (e) => { current = mkSub(e); }, drop: () => { current = null; } };
}

const CONFIG = { databaseURL: "http://127.0.0.1:9", pairCode: "ABCDEFGHJKLMNPQRSTUVWXYZ", seat: "lulu" };

test("enable → PUT push/{seat}/{subId}; prefs → PUT …/prefs; disable → DELETE", async () => {
  const b = browser();
  const push = createPush({ config: CONFIG, deviceId: "web-phone", store: b.store, fetch: b.fetch, key: KEY, nav: b.nav, now: () => 42 });
  assert.equal(push.status().on, false);
  await push.enable();
  const id = await subIdFor("https://push.example.invalid/sub-1");
  assert.equal(b.calls[0].method, "PUT");
  assert.equal(b.calls[0].path, `push/lulu/${id}.json`);
  assert.equal(b.calls[0].body.device, "web-phone");
  assert.equal(b.calls[0].body.phone, true);
  assert.equal(b.calls[0].body.key, KEY.slice(0, 16));
  assert.doesNotMatch(JSON.stringify(b.calls[0].body), /ABCDEFGHJKLMNPQRSTUVWXYZ|127\.0\.0\.1/);
  assert.equal(push.status().on, true);

  await push.setPrefs({ eyedrops: false });
  const p = b.calls.at(-1);
  assert.deepEqual([p.method, p.path], ["PUT", `push/lulu/${id}/prefs.json`]);
  assert.equal(p.body.eyedrops, false);
  assert.equal(push.status().prefs.eyedrops, false);

  await push.disable();
  assert.deepEqual([b.calls.at(-1).method, b.calls.at(-1).path], ["DELETE", `push/lulu/${id}.json`]);
  assert.equal(push.status().on, false);
  assert.equal(await b.pushManager.getSubscription(), null);
});

test("enable: permission refused → a Chinese error, nothing stored", async () => {
  const b = browser({ permission: "denied" });
  const push = createPush({ config: CONFIG, deviceId: "web-phone", store: b.store, fetch: b.fetch, key: KEY, nav: b.nav });
  await assert.rejects(push.enable(), /通知被拒绝了/);
  assert.equal(b.calls.length, 0);
  assert.equal(push.status().on, false);
});

test("refresh: renewed endpoint is re-stored (old record deleted); a lost subscription is forgotten", async () => {
  const b = browser();
  const push = createPush({ config: CONFIG, deviceId: "web-phone", store: b.store, fetch: b.fetch, key: KEY, nav: b.nav });
  await push.enable();
  const oldId = await subIdFor("https://push.example.invalid/sub-1");
  b.setEndpoint("https://push.example.invalid/sub-2");
  assert.equal(await push.refresh(), "ok");
  const newId = await subIdFor("https://push.example.invalid/sub-2");
  assert.ok(b.calls.some((c) => c.method === "PUT" && c.path === `push/lulu/${newId}.json`));
  assert.ok(b.calls.some((c) => c.method === "DELETE" && c.path === `push/lulu/${oldId}.json`));

  b.drop();
  globalThis.Notification.permission = "default";   // can't silently subscribe again
  assert.equal(await push.refresh(), "lost");
  assert.equal(push.status().on, false);
  assert.ok(b.calls.some((c) => c.method === "DELETE" && c.path === `push/lulu/${newId}.json`));
});

// ---- sw.js

function loadSW() {
  const listeners = {};
  const shown = [];
  const opened = [];
  const posted = [];
  const clientsList = [];
  const self = {
    registration: {
      scope: "https://app.example.invalid/",
      showNotification: async (title, options) => { shown.push(JSON.parse(JSON.stringify({ title, options }))); },  // out of the vm realm
    },
    location: { origin: "https://app.example.invalid" },
    addEventListener: (type, fn) => { listeners[type] = fn; },
    clients: {
      matchAll: async () => clientsList,
      openWindow: async (u) => { opened.push(u); },
      claim: async () => {},
    },
    skipWaiting: async () => {},
    Notification: { maxActions: 2 },
  };
  const store = new Map();
  const caches = { open: async () => ({ put: async (k, v) => store.set(k, v), match: async () => undefined }), keys: async () => [] };
  vm.runInNewContext(readFileSync(new URL("../sw.js", import.meta.url), "utf8"),
    { self, caches, URL, Response, Promise, JSON, Date, fetch: async () => ({ ok: false }) });
  const fire = async (type, ev) => {
    let p = null;
    listeners[type]({ ...ev, waitUntil: (x) => { p = x; } });
    await p;
  };
  return { fire, shown, opened, posted, clientsList, pending: store };
}

const pushEvent = (obj) => ({ data: { json: () => (typeof obj === "string" ? JSON.parse(obj) : obj) } });

test("sw push: message / partner reminder / eye drops are shown like notify.js, with data.push", async () => {
  const sw = loadSW();
  await sw.fire("push", pushEvent({ v: 1, kind: "message", title: "噜妹说：", body: "在吗", tag: "msg-k1", key: "k1" }));
  await sw.fire("push", pushEvent({ v: 1, kind: "partner-remind", title: "噜妹说：", body: "噜妹叫你喝水啦 💧", tag: "msg-r1", key: "r1", remind: "water", silent: true }));
  await sw.fire("push", pushEvent({ v: 1, kind: "eyedrops", title: "👁️💧 眼药水", body: "该滴眼药水啦（12:00 · 今天第 2 次）", tag: "eyedrops", slot: "2026-10-12/1200" }));
  const [m, r, e] = sw.shown;
  assert.equal(m.title, "噜妹说：");
  assert.equal(m.options.body, "在吗");
  assert.equal(m.options.tag, "msg-k1");
  assert.equal(m.options.actions.length, 0);
  assert.deepEqual({ ...m.options.data }, { kind: "message", key: "k1", remind: null, slot: null, push: true });
  assert.deepEqual(r.options.actions.map((a) => a.title), ["马上", "等会儿"]);
  assert.equal(r.options.silent, true);
  assert.equal(r.options.data.remind, "water");
  assert.deepEqual(e.options.actions.map((a) => a.action), ["done", "later"]);
  assert.equal(e.options.tag, "eyedrops");
  assert.equal(e.options.data.slot, "2026-10-12/1200");
});

test("sw push: a broken payload still shows something (every push must)", async () => {
  const sw = loadSW();
  await sw.fire("push", { data: { json: () => { throw new Error("bad"); } } });
  await sw.fire("push", { data: null });
  assert.equal(sw.shown.length, 2);
  assert.equal(sw.shown[0].title, "噜噜桌宠");
  assert.equal(sw.shown[0].options.body, "有新消息");
});

test("sw click: pushed eye drop 等会儿 opens nothing; 滴了 with no page keeps the action and opens the app", async () => {
  const sw = loadSW();
  const note = (data) => ({ data, close() {} });
  await sw.fire("notificationclick", { action: "later", notification: note({ kind: "eyedrops", slot: "2026-10-12/1200", push: true }) });
  assert.deepEqual(sw.opened, []);
  assert.equal(sw.pending.size, 0);
  await sw.fire("notificationclick", { action: "done", notification: note({ kind: "eyedrops", slot: "2026-10-12/1200", push: true }) });
  assert.deepEqual(sw.opened, ["https://app.example.invalid/"]);
  assert.equal(sw.pending.size, 1);
  // iOS: no buttons — a tap is "open"
  await sw.fire("notificationclick", { action: "", notification: note({ kind: "partner-remind", key: "r1", remind: "water", push: true }) });
  assert.equal(sw.opened.length, 2);
});

// ---- v0.30 (§40): 噜噜中转 pushes ----

/** The smallest IndexedDB the push key store and sw.js use: open / upgrade / one store / get / put / delete. */
function fakeIDB() {
  const dbs = new Map();
  const later = (fn) => setTimeout(fn, 0);
  return {
    dbs,
    open(name) {
      const req = {};
      later(() => {
        let stores = dbs.get(name);
        const fresh = !stores;
        if (fresh) { stores = new Map(); dbs.set(name, stores); }
        const db = {
          createObjectStore: (s) => { stores.set(s, new Map()); },
          close() {},
          transaction(s) {
            const tx = {};
            const map = stores.get(s);
            const op = (fn) => { const r = {}; later(() => { r.result = fn(); r.onsuccess?.(); later(() => tx.oncomplete?.()); }); return r; };
            tx.objectStore = () => ({ get: (k) => op(() => map.get(k)), put: (v, k) => op(() => { map.set(k, v); return k; }), delete: (k) => op(() => { map.delete(k); }) });
            return tx;
          },
        };
        req.result = db;
        if (fresh) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };
}

const HOSTED = { server: "hosted", databaseURL: "http://127.0.0.1:9", pairCode: "R1ABCDEFGHJKLMNPQRSTUVWXYZ", seat: "lumei" };

test("hosted: record without ua / tz, no eye drops; the pair key goes to IndexedDB while push is on", async () => {
  const { readPairKey } = await import("../js/net/push-keys.js");
  const { derive, parseHostedCode } = await import("../js/core/e2e.js");
  const b = browser();
  const idb = fakeIDB();
  const push = createPush({ config: HOSTED, deviceId: "web-phone", store: b.store, fetch: b.fetch, key: KEY, nav: b.nav, now: () => 42, idb });
  await push.enable();
  const put = b.calls.find((c) => c.method === "PUT" && c.path.startsWith("push/lumei/"));
  assert.ok(put, "subscription stored under the routing id");
  assert.equal(put.body.ua, undefined);
  assert.equal(put.body.tz, undefined);
  assert.equal(put.body.prefs.eyedrops, false);
  assert.deepEqual(Object.keys(put.body).sort(), ["at", "device", "endpoint", "key", "keys", "phone", "prefs"]);
  const rec = await readPairKey(idb);
  assert.equal(rec.routingId, (await derive(parseHostedCode(HOSTED.pairCode))).routingId);
  assert.equal(rec.key.extractable, false, "the stored key's bytes can never be read back");
  await push.setPrefs({ eyedrops: true });
  assert.equal(b.calls.at(-1).body.eyedrops, false, "no eye-drop pushes on the relay");
  await push.disable();
  assert.equal(await readPairKey(idb), null, "key removed with push");
});

test("hosted: the relay's push key is fetched once a day and cached; 404 = no pushes", async () => {
  const { fetchRelayPushKey } = await import("../js/net/push.js");
  const mem = new Map();
  const store = { get: (k, f = null) => (mem.has(k) ? mem.get(k) : f), set: (k, v) => mem.set(k, v) };
  let t = 1000, calls = 0, answer = { status: 200, body: { publicKey: KEY } };
  const fetch = async (url) => {
    calls++;
    assert.equal(url, "https://relay.example.invalid/_relay/push/key");
    if (answer === null) throw new Error("offline");
    return { ok: answer.status === 200, status: answer.status, json: async () => answer.body };
  };
  const get = () => fetchRelayPushKey({ relayURL: "https://relay.example.invalid", store, fetch, now: () => t });
  assert.equal(await get(), KEY);
  assert.equal(await get(), KEY);
  assert.equal(calls, 1, "cached");
  t += 86_400_000; answer = null;
  assert.equal(await get(), KEY, "offline: the cached key");
  answer = { status: 404 };
  assert.equal(await get(), "");
});

const SW_KEY = "R1ABCDEFGHJKLMNPQRSTUVWXYZ";

/** sw.js with IndexedDB holding the pair key the page stored (push-keys.js), and real WebCrypto. */
async function loadHostedSW({ storeKey = true } = {}) {
  const { savePairKey } = await import("../js/net/push-keys.js");
  const idb = fakeIDB();
  if (storeKey) await savePairKey({ server: "hosted", pairCode: SW_KEY }, idb);
  const listeners = {};
  const shown = [];
  const self = {
    registration: { scope: "https://app.example.invalid/", showNotification: async (title, options) => { shown.push(JSON.parse(JSON.stringify({ title, options }))); } },
    location: { origin: "https://app.example.invalid" },
    addEventListener: (type, fn) => { listeners[type] = fn; },
    clients: { matchAll: async () => [], openWindow: async () => {}, claim: async () => {} },
    skipWaiting: async () => {}, Notification: { maxActions: 2 }, indexedDB: idb,
  };
  const ctx = { self, caches: { open: async () => ({}), keys: async () => [] }, URL, Response, Promise, JSON, Date, fetch: async () => ({ ok: false }),
    crypto: globalThis.crypto, TextEncoder, TextDecoder, atob, Intl, setTimeout };
  vm.runInNewContext(readFileSync(new URL("../sw.js", import.meta.url), "utf8"), ctx);
  const fire = async (ev) => { let p = null; listeners.push({ ...ev, waitUntil: (x) => { p = x; } }); await p; };
  return { fire, shown, ctx };
}

async function sealedPush(msg, key, { p = "m", tamper = false, silent = false } = {}) {
  const { derive, parseHostedCode, sealMessage } = await import("../js/core/e2e.js");
  const k = await derive(parseHostedCode(SW_KEY));
  const env = await sealMessage(k, key, msg, p);
  if (tamper) env.ts += 1;
  const payload = { v: 1, kind: "sealed", key, tag: "msg-" + key, p, title: "噜噜桌宠", body: "TA 给你发了一条消息", sealed: env };
  if (silent) payload.silent = true;
  return pushEvent(payload);
}

test("sw: a relay push is opened with the stored pair key and shown like the own-Firebase push", async () => {
  const sw = await loadHostedSW();
  const now = Date.now();
  await sw.fire(await sealedPush({ from: "lulu", kind: "text", text: "今晚吃火锅吗？", ts: now, v: 1, character: "lulu" }, "k1"));
  await sw.fire(await sealedPush({ from: "lulu", kind: "remind", remind: "water", ts: now, v: 1 }, "r1", { p: "r", silent: true }));
  const [m, r] = sw.shown;
  assert.equal(m.title, "噜噜说：");
  assert.equal(m.options.body, "今晚吃火锅吗？");
  assert.equal(m.options.tag, "msg-k1");
  assert.deepEqual({ ...m.options.data }, { kind: "message", key: "k1", remind: null, slot: null, push: true });
  assert.equal(r.options.body, "噜噜叫你喝水啦 💧");
  assert.deepEqual(r.options.actions.map((a) => a.title), ["马上", "等会儿"]);
  assert.equal(r.options.data.remind, "water");
  assert.equal(r.options.silent, true);
});

test("sw: no key / tampered / missing envelope → the relay's content-free line (still a notification)", async () => {
  const now = Date.now();
  const msg = { from: "lumei", kind: "text", text: "秘密", ts: now, v: 1 };
  const none = await loadHostedSW({ storeKey: false });
  await none.fire(await sealedPush(msg, "k1"));
  const bad = await loadHostedSW();
  await bad.fire(await sealedPush(msg, "k2", { tamper: true }));
  await bad.fire(pushEvent({ v: 1, kind: "sealed", key: "k3", tag: "msg-k3", p: "a", title: "噜噜桌宠", body: "TA 回复了你的提醒" }));
  for (const s of [none.shown[0], bad.shown[0]]) {
    assert.equal(s.title, "噜噜桌宠");
    assert.equal(s.options.body, "TA 给你发了一条消息");
    assert.doesNotMatch(JSON.stringify(s), /秘密/);
  }
  assert.equal(bad.shown[1].options.body, "TA 回复了你的提醒");
  assert.equal(bad.shown[1].options.tag, "msg-k3");
});

test("sw: the notification copy of an opened message equals functions/src/rules.js messagePush", async () => {
  const { messagePush } = await import("../../functions/src/rules.js");
  const { ctx } = await loadHostedSW();
  const now = Date.now();
  const long = "这是一段很长的话".repeat(20) + "😀";
  const cases = [
    { from: "lulu", kind: "text", text: "在吗", ts: now, character: "lulu" },
    { from: "lumei", kind: "text", text: "  多个   空格\n换行 ", ts: now },
    { from: "lumei", kind: "text", text: long, ts: now },
    { from: "lulu", kind: "text", text: "", ts: now },
    { from: "lulu", kind: "sticker", stickerId: "fart", text: "[表情] 放个屁", ts: now },
    { from: "lulu", kind: "sticker", stickerId: "x", ts: now },
    { from: "lumei", kind: "poke", ts: now },
    { from: "lumei", kind: "visit", ts: now, character: "lulu" },
    { from: "lulu", kind: "remind", remind: "water", ts: now },
    { from: "lulu", kind: "remind", remind: "stand", ts: now },
    { from: "lulu", kind: "remind", remind: "water", ackOf: "r1", ts: now },
    { from: "lulu", kind: "remind", remind: "stand.later", ackOf: "r1", ts: now },
    { from: "lulu", kind: "remind", remind: "water", ackOf: "r1", late: true, ts: now },
    { from: "lulu", kind: "remind", remind: "dance", ts: now },
    { from: "lulu", kind: "ack", ackOf: "x", ts: now },
  ];
  for (const msg of cases) {
    const fn = messagePush("k", { ...msg, v: 1 }, now);
    const sw = ctx.sealedCopy({ ...msg, v: 1 });
    if (!fn) { assert.equal(sw, null, JSON.stringify(msg)); continue; }
    const want = { kind: fn.payload.kind, title: fn.payload.title, body: fn.payload.body, ...(fn.payload.remind ? { remind: fn.payload.remind } : {}) };
    assert.deepEqual(JSON.parse(JSON.stringify(sw)), want, JSON.stringify(msg));
  }
});

test("hosted device activity: written only while the seat has a push subscription (checked every 10 min)", async () => {
  const { createPushGate, HOSTED_PUSH_CHECK_MS } = await import("../js/net/devices.js");
  let t = 0, asked = 0, subs = false;
  const gate = createPushGate({ now: () => t, hasSubs: async () => { asked++; return subs; } });
  assert.equal(await gate.allowed(), false);
  subs = true;
  t += 60_000;
  assert.equal(await gate.allowed(), false, "not asked again within 10 min");
  gate.recheck();
  assert.equal(await gate.allowed(), true, "asked again after push was turned on");
  t += HOSTED_PUSH_CHECK_MS;
  subs = false;
  assert.equal(await gate.allowed(), false);
  assert.equal(asked, 3);
});
