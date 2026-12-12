// v0.30 (§40): the relay's own Web Push — WebCrypto VAPID + RFC 8291 against the RFC's vectors and an independent
// node:crypto decryption ("the push service" here is a function that decrypts with the subscription's private key),
// hosted subscription rules, device-aware targeting (the functions/src/rules.js matrix), coalescing, 404 / 410
// clean-up, 勿扰, statistics, and the sealed envelope opening with the pair key on the "browser".
import { test } from "node:test";
import assert from "node:assert/strict";
import { local, rid } from "./helpers.mjs";
import { fakeBrowser, decrypt, newVapid, checkVapid } from "./fakepush.mjs";
import { startRelay } from "../node/server.mjs";
import { encryptPayload, importPrivate, importVapid, vapidAuthorization, pushRequest, unb64u, b64u, MAX_PLAINTEXT } from "../core/webpush.js";
import {
  PushSender, whereIs, shouldSend, messageTargets, messagePlan, buildPayload, decodeSubs, vapidFromEnv, isQuiet,
  ACTIVE_WINDOW_MS, VISIBLE_FRESH_MS, STALE_MS, FUTURE_SLACK_MS, ONLINE_THRESHOLD_MS, MAX_AGE_MS,
} from "../core/push.js";
import { isPushEndpoint } from "../core/rules.js";
import { derive, sealMessage, open } from "../spec/e2e.mjs";
import * as webDevices from "../../web/js/core/devices.js";
import { ONLINE_THRESHOLD_MS as WEB_ONLINE } from "../../web/js/core/presence.js";
import { MAX_AGE_MS as FN_MAX_AGE } from "../../functions/src/rules.js";

const P = (r, p) => `/pairs/${r}/${p}.json`;

// ---- crypto ----

test("RFC 8291 §5 / Appendix A: the example message encrypts to the RFC's exact bytes", async () => {
  const asPub = unb64u("BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8");
  const asPriv = await importPrivate("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", asPub, "ECDH");
  const body = await encryptPayload(
    { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" },
    new TextDecoder().decode(unb64u("V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24")),
    { salt: unb64u("DGv6ra1nlYgDCS1FRnbzlw"), sender: { publicRaw: asPub, privateKey: asPriv } });
  assert.equal(b64u(body),
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6Tlz"
    + "AC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
});

test("encryption round-trips through an independent decryption; size limit; bad keys refused", async () => {
  const b = fakeBrowser();
  const text = "噜妹说：今晚吃火锅吗？🍲";
  assert.equal(decrypt(b, await encryptPayload(b.keys, text)), text);
  const max = "x".repeat(MAX_PLAINTEXT);
  const body = await encryptPayload(b.keys, max);
  assert.equal(body.length, 4096, "the largest payload fills exactly one 4096-byte push message");
  assert.equal(decrypt(b, body), max);
  await assert.rejects(encryptPayload(b.keys, max + "x"), /too large/);
  await assert.rejects(encryptPayload({ p256dh: b.keys.p256dh, auth: "AAAA" }, "x"), /bad subscription keys/);
});

test("VAPID: ES256 JWT for the endpoint's origin, cached per origin, refreshed before it ends", async () => {
  const v = await newVapid();
  const vapid = await importVapid(v);
  const t0 = 1_765_000_000_000;
  const a = await vapidAuthorization(vapid, "https://fcm.googleapis.com/fcm/send/abc", t0);
  await checkVapid(a, v, "https://fcm.googleapis.com/fcm/send/abc", t0 / 1000);
  assert.equal(await vapidAuthorization(vapid, "https://fcm.googleapis.com/fcm/send/other", t0 + 60_000), a, "same origin: same JWT");
  const apple = await vapidAuthorization(vapid, "https://web.push.apple.com/QGx", t0);
  assert.notEqual(apple, a);
  await checkVapid(apple, v, "https://web.push.apple.com/QGx", t0 / 1000);
  const later = t0 + 11.5 * 3_600_000;
  assert.notEqual(await vapidAuthorization(vapid, "https://fcm.googleapis.com/fcm/send/abc", later), a, "re-signed in its last hour");
  assert.equal((await importVapid({ ...v, subject: "ftp://x" })).subject, "mailto:lulupet@example.invalid");
  await assert.rejects(importVapid({ ...v, privateKey: "AAAA" }));

  const b = fakeBrowser();
  const { url, init } = await pushRequest({ sub: { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: b.keys }, payload: { hi: 1 }, vapid, ttl: 7200, urgency: "high", topic: "msg", now: t0 });
  assert.equal(url, "https://fcm.googleapis.com/fcm/send/abc");
  assert.deepEqual({ ...init.headers, Authorization: "-" }, { Authorization: "-", "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "7200", Urgency: "high", Topic: "msg" });
  assert.deepEqual(JSON.parse(decrypt(b, init.body)), { hi: 1 });
  assert.deepEqual(vapidFromEnv({ VAPID_PUBLIC_KEY: v.publicKey, VAPID_PRIVATE_KEY: v.privateKey, VAPID_SUBJECT: v.subject }),
    { publicKey: v.publicKey, privateKey: v.privateKey, subject: v.subject });
  assert.equal(vapidFromEnv({ VAPID_PUBLIC_KEY: v.publicKey }), null, "half a key pair = no pushes");
});

// ---- rules ----

test("constants agree with the web (devices / presence) and the functions", () => {
  assert.equal(ACTIVE_WINDOW_MS, webDevices.ACTIVE_WINDOW_MS);
  assert.equal(VISIBLE_FRESH_MS, webDevices.VISIBLE_FRESH_MS);
  assert.equal(STALE_MS, webDevices.STALE_MS);
  assert.equal(FUTURE_SLACK_MS, webDevices.FUTURE_SLACK_MS);
  assert.equal(ONLINE_THRESHOLD_MS, WEB_ONLINE);
  assert.equal(MAX_AGE_MS, FN_MAX_AGE);
});

test("endpoints: only the browsers' push services", () => {
  for (const ok of ["https://fcm.googleapis.com/fcm/send/x", "https://web.push.apple.com/QGx", "https://updates.push.services.mozilla.com/wpush/v2/x",
    "https://wns2-par02p.notify.windows.com/w/?token=x"]) assert.ok(isPushEndpoint(ok), ok);
  for (const bad of ["http://fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.example/x", "https://evil.example/fcm.googleapis.com",
    "https://user:pw" + "\u0040" + "fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x", "https://127.0.0.1/x", "https://notify.windows.com.evil/x"]) assert.ok(!isPushEndpoint(bad), bad);
});

const NOW = 1_765_000_000_000;
const sub = (o = {}) => ({ id: "s", endpoint: "https://web.push.apple.com/x", keys: {}, device: "web-phone", phone: true, key: "", prefs: { messages: true, reminders: true, onlyWhenAway: true, dnd: "silent" }, vis: null, ...o });
const dev = (id, o = {}) => ({ id, activeAt: 0, at: NOW - 1000, vis: null, ...o });

test("routing matrix (spec §2.1, same as functions/test rules)", () => {
  const macIdle = dev("mac-1", { activeAt: NOW - 3_600_000 });
  const macUsed = dev("mac-1", { activeAt: NOW - 10_000 });
  const presenceMac = { lastSeen: NOW - 5000, device: "mac-1" };
  // home Mac awake but idle, phone in the pocket → push the phone
  assert.equal(whereIs(sub(), presenceMac, NOW, [macIdle]), "away");
  // Mac in use → not the phone (unless 「不管在不在电脑前」)
  assert.equal(whereIs(sub(), presenceMac, NOW, [macUsed]), "elsewhere");
  assert.equal(shouldSend(sub(), presenceMac, NOW, [macUsed]), false);
  assert.equal(shouldSend(sub({ prefs: { ...sub().prefs, onlyWhenAway: false } }), presenceMac, NOW, [macUsed]), true);
  // the phone app is open (visible within 90 s) → here, whatever the prefs
  assert.equal(whereIs(sub(), null, NOW, [dev("web-phone", { vis: "visible", at: NOW - 30_000 })]), "here");
  assert.equal(whereIs(sub(), null, NOW, [dev("web-phone", { vis: "visible", at: NOW - VISIBLE_FRESH_MS - 1 })]), "away", "stale visible");
  // the phone holds the seat presence but its page is hidden (iOS froze it) → push
  assert.equal(whereIs(sub(), { lastSeen: NOW - 5000, device: "web-phone" }, NOW, [dev("web-phone", { vis: "hidden" })]), "away");
  // a laptop tab holding the presence → here (a desktop tab notifies itself)
  assert.equal(whereIs(sub({ device: "web-laptop", phone: false }), { lastSeen: NOW - 5000, device: "web-laptop" }, NOW, []), "here");
  // nothing in use → push; a Mac without a record (0.18) never suppresses
  assert.equal(whereIs(sub(), null, NOW, []), "away");
  assert.equal(whereIs(sub(), { lastSeen: NOW - 1000, device: "mac-old" }, NOW, []), "away");
  // a device record older than 7 days is ignored
  const plan = messagePlan({ kind: "sealed", from: "lulu", ts: NOW, p: "m" }, NOW);
  const node = { s1: { endpoint: "https://web.push.apple.com/x", keys: { p256dh: "p", auth: "a" }, device: "web-phone", phone: true } };
  assert.equal(messageTargets({ plan, subsNode: node, presenceRaw: null, devicesRaw: { m: { activeAt: NOW - 10_000, at: NOW - STALE_MS - 1 } }, now: NOW }).length, 1);
  assert.equal(messageTargets({ plan, subsNode: node, presenceRaw: null, devicesRaw: { m: { activeAt: NOW - 10_000, at: NOW - 1000 } }, now: NOW }).length, 0);
});

test("plans, categories, 勿扰 and keys", () => {
  assert.equal(messagePlan({ kind: "sealed", from: "lulu", ts: NOW, p: "0" }, NOW), null, "acks are not pushed");
  assert.equal(messagePlan({ kind: "sealed", from: "lulu", ts: NOW }, NOW), null, "no hint, no push");
  assert.equal(messagePlan({ kind: "sealed", from: "lulu", ts: NOW - MAX_AGE_MS - 1, p: "m" }, NOW), null, "too old");
  assert.deepEqual(messagePlan({ kind: "sealed", from: "lumei", ts: NOW, p: "r" }, NOW), { p: "r", to: "lulu", category: "reminders", ttl: 7200, urgency: "high" });
  assert.equal(messagePlan({ kind: "sealed", from: "lulu", ts: NOW, p: "a" }, NOW).category, "reminders");
  const node = (prefs, key = "") => ({ s1: { endpoint: "https://web.push.apple.com/x", keys: { p256dh: "p", auth: "a" }, device: "d", prefs, key } });
  const m = messagePlan({ kind: "sealed", from: "lulu", ts: NOW, p: "m" }, NOW);
  assert.equal(messageTargets({ plan: m, subsNode: node({ messages: false }), now: NOW }).length, 0, "messages switched off");
  assert.equal(messageTargets({ plan: m, subsNode: node({}, "OLDKEYOLDKEYOLDK"), now: NOW, publicKey: "BNEWKEY".padEnd(87, "x") }).length, 0, "made with another key");
  assert.equal(isQuiet({ q: 0 }, NOW), true);
  assert.equal(isQuiet({ q: NOW + 1 }, NOW), true);
  assert.equal(isQuiet({ q: NOW - 1 }, NOW), false);
  assert.equal(isQuiet({}, NOW), false);
  assert.deepEqual(messageTargets({ plan: m, subsNode: node({}), presenceRaw: { lastSeen: 0, q: 0 }, now: NOW }).map((t) => t.silent), [true]);
  assert.equal(messageTargets({ plan: m, subsNode: node({ dnd: "skip" }), presenceRaw: { lastSeen: 0, q: 0 }, now: NOW }).length, 0);
  assert.equal(decodeSubs({ bad: { endpoint: "https://evil.example/x", keys: { p256dh: "p", auth: "a" } } }).length, 0, "never sends to a foreign host");
  const big = buildPayload("k", { c: "Q".repeat(5000) }, m);
  assert.equal(big.sealed, undefined, "an envelope that does not fit is left out (fallback line only)");
  assert.equal(big.body, "TA 给你发了一条消息");
});

// ---- the relay with a push sender ----

/** A relay + push sender whose "network" decrypts every push with the right browser and answers per endpoint. */
async function setup({ statusFor = () => 201, coalesceMs } = {}) {
  const { relay, call, clock } = local();
  const v = await newVapid();
  const browsers = new Map();   // endpoint → fake browser
  const got = [];
  const statsBatches = [];
  const fetch = async (url, init) => {
    const b = browsers.get(url);
    assert.ok(b, `push to a known endpoint (${url})`);
    await checkVapid(init.headers.Authorization, v, url, clock.t / 1000);
    got.push({ url, headers: init.headers, payload: JSON.parse(decrypt(b, init.body)) });
    return new Response(null, { status: statusFor(url) });
  };
  const sender = PushSender.attach(relay, { vapid: v, fetch, now: () => clock.t, statsSink: (raw) => statsBatches.push(raw), ...(coalesceMs !== undefined ? { coalesceMs } : {}) });
  const room = rid();
  const subscribe = async (seat, name, extra = {}) => {
    const b = fakeBrowser();
    const endpoint = `https://fcm.googleapis.com/fcm/send/${name}`;
    browsers.set(endpoint, b);
    const rec = { endpoint, keys: b.keys, device: `web-${name}`, phone: false, at: clock.t, key: v.publicKey.slice(0, 16),
      prefs: { messages: true, reminders: true, eyedrops: false, onlyWhenAway: true, dnd: "silent" }, ...extra };
    const r = await call("PUT", P(room, `push/${seat}/${name}`), rec);
    assert.equal(r.status, 200, await r.clone().text());
    return endpoint;
  };
  const send = async (key, envelope) => {
    const r = await call("PUT", P(room, `messages/${key}`), envelope);
    assert.equal(r.status, 200);
    await sender.idle();
  };
  return { relay, call, clock, v, got, statsBatches, sender, room, subscribe, send };
}

const env = (from, ts, p = "m") => ({ from, ts, kind: "sealed", v: 2, p, n: "AAAAAAAAAAAAAAAA", c: "Q".repeat(64) });

test("subscriptions: CRUD on push/<seat>/<id>; 8 per seat; the key endpoint", async () => {
  const s = await setup();
  for (let i = 0; i < 8; i++) await s.subscribe("lulu", `d${i}`);
  const b = fakeBrowser();
  assert.equal((await s.call("PUT", P(s.room, "push/lulu/d8"), { endpoint: "https://fcm.googleapis.com/fcm/send/d8", keys: b.keys })).status, 403, "9th subscription");
  assert.equal((await s.call("PUT", P(s.room, "push/lulu/d0/prefs"), { messages: false, reminders: true, eyedrops: false, onlyWhenAway: true, dnd: "skip" })).status, 200);
  assert.equal((await s.call("PUT", P(s.room, "push/lulu/d0/prefs"), { messages: "no" })).status, 403);
  assert.equal((await s.call("PUT", P(s.room, "push/lulu/d0/vis"), { hidden: true, at: 5 })).status, 200);
  assert.equal((await (await s.call("GET", P(s.room, "push/lulu/d0/prefs"))).json()).dnd, "skip");
  assert.equal((await s.call("DELETE", P(s.room, "push/lulu/d0"))).status, 200);
  assert.equal(Object.keys(await (await s.call("GET", P(s.room, "push/lulu"))).json()).length, 7);
  const key = await (await s.call("GET", "/_relay/push/key")).json();
  assert.deepEqual(key, { publicKey: s.v.publicKey });
  assert.equal((await local().call("GET", "/_relay/push/key")).status, 404, "a relay without VAPID says so");
});

test("a new message is pushed to the other seat with its sealed envelope, which the browser opens with the pair key", async () => {
  const s = await setup();
  await s.subscribe("lumei", "phone", { phone: true });
  await s.subscribe("lulu", "own");   // the sender's own seat: never pushed
  const pair = await derive("ABCDEFGHJKLMNPQRSTUVWXYZ");
  // the room in the test is a random id; seal for the same routing id so the "browser" can open it
  const k = { ...pair, routingId: s.room };
  const msg = { from: "lulu", kind: "text", text: "今晚吃火锅吗？", ts: s.clock.t, v: 1, character: "lulu" };
  await s.send("-OAbcdefghijklmnopqr", await sealMessage(k, "-OAbcdefghijklmnopqr", msg, "m"));
  assert.equal(s.got.length, 1);
  const { payload, headers, url } = s.got[0];
  assert.equal(url, "https://fcm.googleapis.com/fcm/send/phone");
  assert.equal(headers.TTL, "21600");
  assert.equal(headers.Urgency, "normal");
  assert.deepEqual({ ...payload, sealed: "-" }, { v: 1, kind: "sealed", key: "-OAbcdefghijklmnopqr", tag: "msg--OAbcdefghijklmnopqr", p: "m",
    title: "噜噜桌宠", body: "TA 给你发了一条消息", sealed: "-" });
  assert.doesNotMatch(JSON.stringify(payload), new RegExp(s.room), "no routing id in the payload");
  assert.deepEqual(await open(k, `messages/${payload.key}`, payload.sealed), msg, "the envelope opens on the browser");
  // the same message PUT again (a client retry) is not pushed twice, even after the coalescing window
  s.clock.t += 60_000;
  await s.send("-OAbcdefghijklmnopqr", await sealMessage(k, "-OAbcdefghijklmnopqr", msg, "m"));
  assert.equal(s.got.length, 1, "a retried PUT is not a new message");
  // acks (p "0") and groups are never pushed
  await s.send("-OAck000000000000000", env("lulu", s.clock.t, "0"));
  assert.equal(s.got.length, 1);
  const st = s.statsBatches.flatMap((b) => b.hours.flatMap((h) => Object.entries(h.x)));
  assert.deepEqual(st, [["pairs|relay|push.fcm|2xx", 1]]);
});

test("coalescing: one push per subscription per 30 s for messages; reminders always go", async () => {
  const s = await setup();
  await s.subscribe("lumei", "phone");
  await s.send("m1", env("lulu", s.clock.t));
  s.clock.t += 5_000;
  await s.send("m2", env("lulu", s.clock.t));
  s.clock.t += 5_000;
  await s.send("r1", env("lulu", s.clock.t, "r"));
  assert.deepEqual(s.got.map((g) => g.payload.key), ["m1", "r1"]);
  assert.equal(s.got[1].headers.Urgency, "high");
  assert.equal(s.got[1].payload.body, "TA 给你发了一个提醒");
  s.clock.t += 31_000;
  await s.send("m3", env("lulu", s.clock.t));
  assert.deepEqual(s.got.map((g) => g.payload.key), ["m1", "r1", "m3"]);
  const st = Object.assign({}, ...s.statsBatches.flatMap((b) => b.hours.map((h) => h.x)));
  assert.ok("pairs|relay|push.coalesced|skip" in st);
});

test("device-aware: a device in use or an open page holds the push back; 勿扰 makes it silent", async () => {
  const s = await setup();
  await s.subscribe("lumei", "phone", { phone: true });
  // the laptop of the same seat is in use (record written by web/js/net/devices.js) → the phone stays quiet
  await s.call("PUT", P(s.room, "devices/lumei/web-laptop"), { kind: "web", activeAt: s.clock.t - 10_000, at: s.clock.t - 10_000, vis: "visible" });
  await s.send("a1", env("lulu", s.clock.t));
  assert.equal(s.got.length, 0);
  // the phone's own page is on screen → here
  s.clock.t += ACTIVE_WINDOW_MS + 1000;
  await s.call("PUT", P(s.room, "devices/lumei/web-phone"), { kind: "phone", activeAt: s.clock.t, at: s.clock.t, vis: "visible" });
  await s.send("a2", env("lulu", s.clock.t));
  assert.equal(s.got.length, 0);
  // phone hidden, nothing in use, recipient in 勿扰 (q) → silent push
  await s.call("PUT", P(s.room, "devices/lumei/web-phone"), { kind: "phone", activeAt: s.clock.t, at: s.clock.t, vis: "hidden" });
  s.clock.t += ACTIVE_WINDOW_MS + 1000;
  await s.call("PUT", P(s.room, "presence/lumei"), { lastSeen: s.clock.t, device: "mac-1", q: 0, n: "AAAAAAAAAAAAAAAA", c: "Q".repeat(40) });
  await s.send("a3", env("lulu", s.clock.t));
  assert.equal(s.got.length, 1);
  assert.equal(s.got[0].payload.silent, true);
});

test("404 / 410 from the push service delete that subscription; other errors keep it", async () => {
  const s = await setup({ statusFor: (u) => (u.endsWith("/gone") ? 410 : u.endsWith("/busy") ? 503 : 201) });
  await s.subscribe("lumei", "gone");
  await s.subscribe("lumei", "busy");
  await s.subscribe("lumei", "ok");
  await s.send("g1", env("lulu", s.clock.t));
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(Object.keys(await (await s.call("GET", P(s.room, "push/lumei"))).json()).sort(), ["busy", "ok"]);
  const st = Object.assign({}, ...s.statsBatches.flatMap((b) => b.hours.map((h) => h.x)));
  assert.deepEqual(st, { "pairs|relay|push.fcm|gone": 1, "pairs|relay|push.fcm|5xx": 1, "pairs|relay|push.fcm|2xx": 1 });
});

test("groups and compat-mode pairs are never pushed", async () => {
  const s = await setup();
  await s.subscribe("lumei", "phone");
  // a PATCH that only deletes is not a new message either
  await s.call("PATCH", P(s.room, "messages"), { nope: null });
  await s.sender.idle();
  assert.equal(s.got.length, 0);
  // compat relay: the hook is a no-op
  const { relay } = local({ mode: "compat" });
  const v = await newVapid();
  let calls = 0;
  const c = PushSender.attach(relay, { vapid: v, fetch: async () => { calls++; return new Response(null, { status: 201 }); } });
  c.onWrite({ rid: "ABCDEFGHJKLMNPQRSTUVWXYZ", segs: ["messages", "k"], kind: "put", value: env("lulu", Date.now()), fresh: new Set(["k"]) });
  s.sender.onWrite({ rid: "g:" + rid(), segs: ["messages", "k"], kind: "put", value: env("lulu", s.clock.t), fresh: new Set(["k"]) });
  await c.idle();
  await s.sender.idle();
  assert.equal(calls, 0);
  assert.equal(s.got.length, 0);
});

test("Node server: --vapid-file / vapid option, a real HTTP fake push service decrypts what the relay sends", async () => {
  const http = await import("node:http");
  const v = await newVapid();
  const b = fakeBrowser();
  const received = [];
  const fake = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => { received.push({ path: req.url, headers: req.headers, body: Buffer.concat(chunks) }); res.writeHead(201); res.end(); });
  });
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));
  const port = fake.address().port;
  // the relay "sends to FCM"; the network is rerouted to the local fake push service
  const pushFetch = (url, init) => { const u = new URL(url); return fetch(`http://127.0.0.1:${port}${u.pathname}`, init); };
  const srv = await startRelay({ port: 0, vapid: v, pushFetch, log: () => {}, metricsMs: 3_600_000 });
  try {
    const room = rid();
    const put = (p, body) => fetch(`${srv.url}/pairs/${room}/${p}.json`, { method: "PUT", body: JSON.stringify(body) });
    assert.deepEqual(await (await fetch(`${srv.url}/_relay/push/key`)).json(), { publicKey: v.publicKey });
    assert.equal((await put("push/lulu/s1", { endpoint: "https://fcm.googleapis.com/fcm/send/s1", keys: b.keys, device: "web-x", key: v.publicKey.slice(0, 16) })).status, 200);
    assert.equal((await put("messages/k1", env("lumei", Date.now(), "a"))).status, 200);
    await srv.push.idle();
    assert.equal(received.length, 1);
    assert.equal(received[0].path, "/fcm/send/s1");
    assert.equal(received[0].headers["content-encoding"], "aes128gcm");
    await checkVapid(received[0].headers.authorization, v, "https://fcm.googleapis.com/fcm/send/s1", Date.now() / 1000);
    const payload = JSON.parse(decrypt(b, received[0].body));
    assert.equal(payload.body, "TA 回复了你的提醒");
    assert.equal(payload.sealed.p, "a");
  } finally {
    await srv.close();
    await new Promise((r) => fake.close(r));
  }
});
