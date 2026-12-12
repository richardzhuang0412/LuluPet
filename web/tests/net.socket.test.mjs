// v0.27 「连接方式升级」: hosted pairs and groups talk over one WebSocket per room (js/net/relay-socket.js,
// relay/core/socket.js). Frames against the shared goldens; the real channels against the Node relay over sockets
// (almost no HTTP), with a relay that refuses sockets (fallback to REST + SSE, remembered), mixed socket / REST
// devices in one pair and one group, refusals as statuses, and self-hosted rooms untouched.
import { test, after, afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createChannel } from "../js/net/channel.js";
import { createMemoryStore } from "../js/net/store.js";
import { validateConfig } from "../js/core/config.js";
import { generateHostedCode } from "../js/core/e2e.js";
import { createFirebase, FirebaseError } from "../js/net/firebase.js";
import { createGroupDb } from "../js/net/group-db.js";
import { GroupChannel, joinGroup } from "../js/net/group-channel.js";
import {
  routeOf, clientFrame, parseServerFrame, refusalOf, socketURL, isFallback, resetSockets, socketTransport, clientTag, withClientTag, setClientVersion,
} from "../js/net/relay-socket.js";
import { startRelay as startInProcess } from "../../relay/node/server.mjs";
import { makeEventSource, faultyFetch, waitFor, sleep, record, FAST } from "./net.helpers.mjs";

const GOLDENS = JSON.parse(readFileSync(fileURLToPath(new URL("../../relay/spec/ws-frames.json", import.meta.url)), "utf8"));
const TIMING = { ...FAST, feed: { ...FAST.feed }, presence: { backoffMinMs: 100, backoffMaxMs: 400, idleTimeoutMs: 10_000 } };

const relays = [];
const open = [];
async function relay(opts = {}) {
  const r = await startInProcess({ port: 0, log: () => {}, ...opts });
  relays.push(r);
  return r;
}
beforeEach(() => resetSockets());
afterEach(async () => {
  for (const ch of open.splice(0)) ch.stop();
  await sleep(50);
});
after(async () => { for (const r of relays) await r.close(); });

function seat(url, code, s, { ws = true } = {}) {
  const v = validateConfig({ server: "hosted", pairCode: code, seat: s }, { relayURL: () => url });
  assert.ok(v.ok, v.reason);
  const f = faultyFetch();
  const ch = createChannel({
    config: v.config, store: createMemoryStore(), deviceId: `web-${s}-${Math.random().toString(36).slice(2, 8)}`,
    // A WebSocket class of its own per device: one socket per room per device (a page shares one per room).
    fetch: f, EventSource: makeEventSource(), WebSocket: ws ? class extends globalThis.WebSocket {} : undefined,
    timing: TIMING, lock: false, lifecycle: false, isHidden: () => false,
  });
  open.push(ch);
  return { ch, log: record(ch), fetch: f };
}
const connected = (log) => waitFor(() => log.of("connection").some((c) => c.state === "connected"), { what: "connected", timeout: 8000 });

test("frames: URL → route, client frames = the goldens, relay frames decoded, refusal codes", () => {
  const base = "https://relay.example";
  assert.equal(socketURL(base + "/", "pairs", "abc"), "wss://relay.example/pairs/abc/ws");
  assert.equal(socketURL("http://127.0.0.1:9", "groups", "g"), "ws://127.0.0.1:9/groups/g/ws");
  assert.equal(socketURL("ftp://x", "pairs", "a"), null);
  assert.deepEqual(routeOf(`${base}/pairs/abc/messages.json?orderBy=%22ts%22&startAt=5`, base, "pairs", "abc"),
    { path: "messages", query: "orderBy=%22ts%22&startAt=5" });
  assert.deepEqual(routeOf(`${base}/pairs/abc/presence/lulu.json`, base, "pairs", "abc"), { path: "presence/lulu", query: "" });
  assert.deepEqual(routeOf(`${base}/pairs/abc.json`, base, "pairs", "abc"), { path: "", query: "" });
  assert.equal(routeOf(`${base}/pairs/abcd/x.json`, base, "pairs", "abc"), null, "another room");
  assert.equal(routeOf(`${base}/_relay/health`, base, "pairs", "abc"), null);
  for (const s of GOLDENS.sessions) {
    for (const step of s.steps) {
      if (typeof step.send === "string") continue;
      const { op, id, ...rest } = step.send;
      assert.deepEqual(JSON.parse(clientFrame(op, id, rest)), step.send, "client frame");
      for (const text of step.receive) {
        const f = parseServerFrame(text);
        const raw = JSON.parse(text);
        if (raw.op === "pong") assert.deepEqual(f, { kind: "pong" });
        else if ("id" in raw) assert.deepEqual(f, { kind: "ack", id: raw.id, status: raw.status, body: raw.body, etag: raw.etag ?? null, retryAfter: raw.retryAfter ?? null });
        else assert.deepEqual(f, { kind: "event", sub: raw.sub, ev: raw.ev, data: raw.data });
      }
    }
  }
  assert.deepEqual(refusalOf(4429, '{"retryAfter":30}'), { status: 429, retryAfter: 30 });
  assert.deepEqual(refusalOf(4404, ""), { status: 404, retryAfter: null });
  assert.equal(refusalOf(1006, ""), null);
  assert.equal(refusalOf(1000, "deleted"), null);
});

test("a hosted pair over sockets: everything works, and after the start nothing goes over HTTP", async () => {
  const r = await relay();
  const code = generateHostedCode();
  const a = seat(r.url, code, "lulu");
  const b = seat(r.url, code, "lumei");
  await a.ch.start();
  await b.ch.start();
  await connected(a.log);
  await connected(b.log);
  await waitFor(() => b.log.of("partner").some((p) => p.online), { what: "lumei sees lulu" });
  await waitFor(() => a.log.of("partner").some((p) => p.online), { what: "lulu sees lumei" });
  const http0 = r.counters.http, rest0 = a.fetch.calls.length + b.fetch.calls.length;
  const frames0 = r.counters.frames;
  const t = a.ch.send({ kind: "text", text: "over the socket", v: 1 });
  await waitFor(() => b.log.of("message").some((m) => m.msg.id === t.id), { what: "text delivered" });
  const s = b.ch.send({ kind: "sticker", stickerId: "hug", text: "[表情] 抱抱", v: 1 });
  await waitFor(() => a.log.of("message").some((m) => m.msg.id === s.id), { what: "sticker delivered" });
  await sleep(700);   // heartbeats (300 ms at FAST timing)
  assert.equal(r.counters.http, http0, "no HTTP request after the start");
  assert.equal(a.fetch.calls.length + b.fetch.calls.length, rest0, "the REST fetch is not used");
  assert.equal(r.counters.upgrades, 2, "one socket per device (messages + presence + writes on it)");
  assert.ok(r.counters.frames - frames0 >= 4, "writes went as frames");
  assert.ok(r.relay.metrics().presenceHeld > 0, "keep-alives held in the socket state, not written as rows");
});

test("fallback: a relay (or proxy) without sockets → REST + SSE, remembered for the page; messages still flow", async () => {
  const r = await relay({ ws: false });
  const code = generateHostedCode();
  const a = seat(r.url, code, "lulu");
  const b = seat(r.url, code, "lumei");
  await a.ch.start();
  await b.ch.start();
  await connected(a.log);
  await connected(b.log);
  const t = a.ch.send({ kind: "text", text: "over REST", v: 1 });
  await waitFor(() => b.log.of("message").some((m) => m.msg.id === t.id), { what: "text delivered", timeout: 8000 });
  await waitFor(() => isFallback(r.url), { what: "fallback remembered" });
  const upgrades = r.counters.upgrades;
  assert.ok(upgrades <= 4, `a few tries only (${upgrades})`);
  const t2 = b.ch.send({ kind: "text", text: "still REST", v: 1 });
  await waitFor(() => a.log.of("message").some((m) => m.msg.id === t2.id), { what: "second text" });
  await sleep(500);
  assert.equal(r.counters.upgrades, upgrades, "no more socket attempts once decided");
});

test("mixed pair: a socket device and an old REST + SSE device see each other's messages and presence", async () => {
  const r = await relay();
  const code = generateHostedCode();
  const a = seat(r.url, code, "lulu");               // new: socket
  const b = seat(r.url, code, "lumei", { ws: false }); // old: REST + SSE
  await a.ch.start();
  await b.ch.start();
  await connected(a.log);
  await connected(b.log);
  await waitFor(() => b.log.of("partner").some((p) => p.online), { what: "the REST device sees the socket device online" });
  await waitFor(() => a.log.of("partner").some((p) => p.online), { what: "the socket device sees the REST device online" });
  const t = a.ch.send({ kind: "text", text: "from the socket", v: 1 });
  await waitFor(() => b.log.of("message").some((m) => m.msg.id === t.id), { what: "socket → REST" });
  const t2 = b.ch.send({ kind: "text", text: "from REST", v: 1 });
  await waitFor(() => a.log.of("message").some((m) => m.msg.id === t2.id), { what: "REST → socket" });
  assert.equal(r.counters.upgrades, 1);
  assert.ok(b.fetch.calls.length > 0);
});

test("refusals are statuses: a full room answers 429 + Retry-After (the gate holds); a sealed write over the socket keeps its 403", async () => {
  const r = await relay({ limits: { maxStreams: 0 } });
  const fb = createFirebase({ databaseURL: r.url, pairCode: "b".repeat(32), socket: true, fetch: faultyFetch(), WebSocket: globalThis.WebSocket });
  await assert.rejects(fb.put("presence/lulu", { lastSeen: 1, n: "AAAAAAAAAAAAAAAA", c: "Q".repeat(64) }),
    (e) => e instanceof FirebaseError && e.kind === "http" && e.status === 429);
  assert.ok(fb.retryIn() > 20_000, "Retry-After honoured");
  const r2 = await relay();
  const fb2 = createFirebase({ databaseURL: r2.url, pairCode: "c".repeat(32), socket: true, fetch: faultyFetch(), WebSocket: globalThis.WebSocket });
  await assert.rejects(fb2.put("messages/k", { from: "lulu", ts: 1, kind: "text", text: "plain" }),
    (e) => e instanceof FirebaseError && e.status === 403);
  assert.equal(r2.counters.http, 0, "…over the socket");
  // Self-hosted rooms never get a socket.
  const t = socketTransport({ databaseURL: "ftp://nope", root: "pairs", id: "x", WebSocket: globalThis.WebSocket, fetch: () => {}, EventSource: null });
  assert.equal(t.socket, undefined);
});

test("a socket the relay refuses right after accepting it: a request that finds it already closed gets the refusal's status", async () => {
  const r = await relay();
  // Accepts the upgrade, then closes with 4404 on the next turn (what the relay does for a room it refuses).
  class Refusing {
    constructor() { this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.({}); setTimeout(() => { this.readyState = 3; this.onclose?.({ code: 4404, reason: "" }); }, 0); }, 0); }
    close() {} send() {}
  }
  const t = socketTransport({ databaseURL: r.url, root: "pairs", id: "e".repeat(32), WebSocket: Refusing, fetch: globalThis.fetch,
    EventSource: null, timing: { restAfterMs: 2000, openTimeoutMs: 5000 } });
  await t.socket.ensureOpen();
  await sleep(50);   // the close has been handled: the frame cannot go out any more
  const ack = await t.socket.call(1, "{}");
  assert.equal(ack.status, 404);
  t.socket.close();
});

test("a socket that never finishes opening (a proxy holding the upgrade) does not hold requests up: REST after restAfterMs", async () => {
  const r = await relay();
  class Hanging { constructor() { this.readyState = 0; } close() { this.onclose?.({ code: 1006, reason: "" }); } send() {} }
  const t = socketTransport({ databaseURL: r.url, root: "pairs", id: "d".repeat(32), WebSocket: Hanging, fetch: globalThis.fetch,
    EventSource: null, timing: { restAfterMs: 200, openTimeoutMs: 5000 } });
  const t0 = Date.now();
  const res = await t.fetch(`${r.url}/pairs/${"d".repeat(32)}/read/lulu.json`, { method: "GET" });
  assert.equal(res.status, 200);
  assert.ok(Date.now() - t0 < 2000, `went over REST after ~200 ms (${Date.now() - t0} ms)`);
  assert.equal(r.counters.http, 1);
  t.socket.close();
});

test("groups over sockets: claims (if-match → 200 / 412), a socket member and a REST member see each other's room positions", async () => {
  const r = await relay();
  const deps = { fetch: faultyFetch(), EventSource: makeEventSource(), WebSocket: globalThis.WebSocket };
  const restDeps = { fetch: faultyFetch(), EventSource: makeEventSource() };
  const profile = (nick) => ({ nick, character: "lulu", color: 0 });
  const c1 = await joinGroup({ server: "hosted", databaseURL: r.url, secret: null, profile: profile("甲"), name: "测试群" }, deps);
  const c2 = await joinGroup({ server: "hosted", databaseURL: r.url, secret: c1.secret, profile: profile("乙") }, restDeps);
  assert.deepEqual([c1.slot, c2.slot], ["m1", "m2"]);
  const db = createGroupDb({ databaseURL: r.url, secret: c1.secret, hosted: true }, deps);
  assert.equal(await db.claim("m1", { k: "abcdefghijklmnop", nick: "x", at: 1 }), "taken", "412 over the socket");
  const mk = (config, d, id) => {
    const ch = new GroupChannel({ config, deviceId: id, store: createMemoryStore(), ...d, timing: { ...TIMING }, lock: false, lifecycle: false, isHidden: () => false });
    open.push(ch);
    return ch;
  };
  const g1 = mk(c1, deps, "mac-g1");
  const g2 = mk(c2, restDeps, "web-g2");
  await g1.start();
  await g2.start();
  const got = { g1: [], g2: [] };
  for (const [n, ch] of [["g1", g1], ["g2", g2]]) {
    for (const t of ["message", "room", "presence"]) ch.addEventListener(t, (e) => got[n].push({ t, ...e.detail }));
  }
  await waitFor(() => g1.members.m2 && g2.members.m1, { what: "members", timeout: 8000 });
  await waitFor(() => got.g2.some((e) => e.t === "presence" && e.slot === "m1" && e.presence)
    && got.g1.some((e) => e.t === "presence" && e.slot === "m2" && e.presence), { what: "each other's heartbeat", timeout: 8000 });
  g1.sendText("socket says hi");
  await waitFor(() => got.g2.some((e) => e.t === "message" && e.msg.text === "socket says hi"), { what: "socket → REST member" });
  g2.sendText("REST says hi");
  await waitFor(() => got.g1.some((e) => e.t === "message" && e.msg.text === "REST says hi"), { what: "REST → socket member" });
  const pos = { x: 0.4, facing: "l", action: "walk", at: Date.now(), dur: 1000 };
  await g1.writeRoom(pos);
  await waitFor(() => got.g2.some((e) => e.t === "room" && e.slot === "m1" && e.pos.x === 0.4), { what: "room position over the socket" });
  assert.equal(r.counters.upgrades, 1, "only the socket member opened a socket");
  assert.ok(r.counters.frames > 0);
});

// v0.27.1 (Windows VM test v0.27): after a relay / Durable Object restart the socket comes back, and the web client
// must write its presence at once — not at its next 55 s keep-alive (TA saw it offline for up to one). One write.
function spySockets() {
  const sockets = [];
  class Spy extends globalThis.WebSocket {
    constructor(...a) { super(...a); this.sent = []; sockets.push(this); }
    send(text) { try { this.sent.push(JSON.parse(text)); } catch { /* not JSON */ } return super.send(text); }
  }
  return { sockets, Spy, frames: (op, path) => sockets.flatMap((w) => w.sent).filter((f) => f.op === op && f.path === path).length };
}

test("reconnect: the socket comes back → one presence write at once; none extra while it stays up", async () => {
  const r = await relay();
  const code = generateHostedCode();
  const { sockets, Spy, frames } = spySockets();
  const puts = () => frames("put", "presence/lulu");
  const v = validateConfig({ server: "hosted", pairCode: code, seat: "lulu" }, { relayURL: () => r.url });
  const ch = createChannel({
    config: v.config, store: createMemoryStore(), deviceId: "web-reconnect", fetch: faultyFetch(), EventSource: makeEventSource(),
    WebSocket: Spy, timing: { ...TIMING, heartbeatMs: 60_000 }, lock: false, lifecycle: false, isHidden: () => false,
  });
  open.push(ch);
  const log = record(ch);
  await ch.start();
  await connected(log);
  await waitFor(() => puts() === 1, { what: "the first heartbeat" });
  await sleep(600);
  assert.equal(puts(), 1, "steady state: no extra write");
  assert.equal(ch.reconnectBeats, 0);

  // The socket drops (as when the Durable Object restarts): the streams reconnect, the socket opens again.
  sockets[0].close();
  await waitFor(() => sockets.length >= 2 && sockets.at(-1).readyState === 1, { what: "socket reopened", timeout: 8000 });
  await waitFor(() => puts() === 2, { what: "presence written right after the reconnect", timeout: 3000 });
  await sleep(800);
  assert.equal(puts(), 2, "exactly one write for the reconnect (coalesced)");
  assert.equal(ch.reconnectBeats, 1);
  assert.ok(sockets.at(-1).sent.some((f) => f.op === "put" && f.path === "presence/lulu"), "…over the new socket");
});

test("reconnect: a group member heartbeats at once when its room's socket comes back", async () => {
  const r = await relay();
  const { sockets, Spy, frames } = spySockets();
  const deps = { fetch: faultyFetch(), EventSource: makeEventSource(), WebSocket: Spy };
  const cfg = await joinGroup({ server: "hosted", databaseURL: r.url, secret: null, profile: { nick: "甲", character: "lulu", color: 0 }, name: "重连" }, deps);
  const g = new GroupChannel({ config: cfg, deviceId: "web-g-re", store: createMemoryStore(), ...deps, timing: { ...TIMING, heartbeatMs: 60_000 },
    lock: false, lifecycle: false, isHidden: () => false });
  open.push(g);
  const beats = () => frames("patch", `presence/${cfg.slot}`);
  await g.start();
  await waitFor(() => beats() >= 1, { what: "first heartbeat", timeout: 8000 });
  await sleep(600);
  const before = beats();
  for (const w of sockets.filter((x) => x.readyState === 1)) w.close();
  await waitFor(() => beats() > before, { what: "heartbeat right after the reconnect", timeout: 8000 });
  await sleep(800);
  assert.equal(beats(), before + 1, "exactly one");
  assert.equal(g.reconnectBeats, 1);
});

test("§38 client tag: a page names platform + version on its socket (?c=), never on REST; the relay counts it", async () => {
  assert.equal(clientTag({}), null, "a web page before version.json: no tag");
  assert.equal(clientTag({ luluDesktop: { isDesktop: true, platform: "windows", version: "0.29.1" } }), "windows-0.29.1");
  assert.equal(clientTag({ luluDesktop: { isDesktop: true, platform: "linux", version: "0.29.1" } }), "linux-0.29.1");
  assert.equal(clientTag({ luluDesktop: { isDesktop: true, platform: "android", version: "v0.29.1" } }), "android-0.29.1");
  assert.equal(clientTag({ luluDesktop: { isDesktop: true, platform: "something", version: "0.29.1" } }), "windows-0.29.1", "the Windows bridge predates `platform`");
  assert.equal(clientTag({ luluDesktop: { isDesktop: true, version: "junk" } }), null);
  setClientVersion("0.29.1");
  try {
    assert.equal(clientTag({}), "web-0.29.1");
    assert.equal(clientTag({ luluDesktop: { isDesktop: false } }), "web-0.29.1");
    assert.equal(withClientTag("wss://relay.example/pairs/abc/ws"), "wss://relay.example/pairs/abc/ws?c=web-0.29.1");
    assert.equal(withClientTag("wss://relay.example/pairs/abc/ws", null), "wss://relay.example/pairs/abc/ws");

    const token = "t-" + Math.random().toString(36).slice(2);
    const r = await relay({ statsToken: token });
    const code = generateHostedCode();
    const a = seat(r.url, code, "lulu");
    await a.ch.start();
    await connected(a.log);
    assert.equal(r.counters.upgrades, 1);
    for (const c of a.fetch.calls) assert.ok(!JSON.stringify(c).includes("c=web-"), "REST URLs carry nothing extra");
    await r.stats.flush();
    const day = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
    const s = await (await fetch(`${r.url}/_relay/stats?day=${day}`, { headers: { authorization: `Bearer ${token}` } })).json();
    const keys = Object.values(s.hours).flatMap((h) => Object.keys(h.x));
    assert.ok(keys.some((k) => k.startsWith("pairs|web 0.29.1|ws.open|")), keys.join(", "));
  } finally {
    setClientVersion(null);
  }
});
