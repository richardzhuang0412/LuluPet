// v0.27 「连接方式升级」: one WebSocket per room per device (core/socket.js, docs/upgrade-compat.md §30). Frames go
// through the REST code (rules, limits, ETags); presence written over a socket stays in the socket's state and reaches
// SQLite at most every 10 minutes (and when the socket goes); REST / SSE clients keep seeing it live; nothing relies
// on memory that a hibernating Durable Object would lose; and the frame goldens (spec/ws-frames.json) hold.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { local, RID, rid, sse } from "./helpers.mjs";
import { createRelay, SqlStore, PRESENCE_PERSIST_MS } from "../core/relay.js";
import { sqliteAdapter, startRelay } from "../node/server.mjs";
import { newSocketState, onFrame, onSocketGone, admitSocket, SOCKET_LIMITS, PING, PONG } from "../core/socket.js";

const ENV = { n: "AAAAAAAAAAAAAAAA", c: "Q".repeat(64) };
const P = (path) => `/pairs/${RID}/${path}.json`;
const goldens = JSON.parse(readFileSync(new URL("../spec/ws-frames.json", import.meta.url), "utf8"));

/** An in-process socket on `relay` (what the Node server / Durable Object do), with the frames it was sent. */
function fakeSocket(relay, root = "pairs", id = RID) {
  const admitted = admitSocket(relay, { root, id });
  assert.ok(admitted.rid, JSON.stringify(admitted));
  const out = [];
  const h = {
    state: newSocketState({ root, id, ip: "192.0.2.9", now: relay.now() }),
    sent: out, closed: null,
    send: (t) => out.push(t),
    close: (code, reason) => { h.closed = { code, reason }; },
    save() {},
  };
  relay.addSocket(admitted.rid, h);
  const rid_ = admitted.rid;
  h.frame = async (f) => {
    const r = await onFrame(relay, rid_, h, typeof f === "string" ? f : JSON.stringify(f));
    if (r?.close) h.closed = r.close;
    return r;
  };
  h.take = () => out.splice(0).map((t) => JSON.parse(t));
  h.gone = () => { relay.removeSocket(rid_, h); onSocketGone(relay, rid_, h); };
  return h;
}

test("frames are REST: put / get with ETag / conditional put (412 + current value) / delete / errors", async () => {
  const { relay } = local();
  const g = rid();
  const s = fakeSocket(relay, "groups", g);
  const member = { k: "abcdefghijklmnop", at: 1, ...ENV };
  await s.frame({ op: "put", id: 1, path: "members/m1", body: member, ifMatch: "null_etag" });
  assert.deepEqual(s.take(), [{ id: 1, status: 200, body: member }]);
  await s.frame({ op: "put", id: 2, path: "members/m1", body: { ...member, k: "bbbbbbbbbbbbbbbb" }, ifMatch: "null_etag" });
  const [taken] = s.take();
  assert.equal(taken.status, 412);
  assert.deepEqual(taken.body, member, "412 carries the holder's record");
  assert.ok(typeof taken.etag === "string" && taken.etag.length >= 16, "with its ETag");
  await s.frame({ op: "get", id: 3, path: "members/m1", etag: true });
  const [got] = s.take();
  assert.equal(got.etag, taken.etag);
  await s.frame({ op: "get", id: 4, path: "members", query: "shallow=true" });
  assert.deepEqual(s.take()[0].body, { m1: true });
  await s.frame({ op: "put", id: 5, path: "members/m9", body: member });
  assert.equal(s.take()[0].status, 403);
  await s.frame({ op: "frobnicate", id: 6 });
  assert.equal(s.take()[0].status, 400);
  await s.frame({ op: "delete", id: 7, path: "members/m1" });
  assert.deepEqual(s.take(), [{ id: 7, status: 200, body: null }]);
  assert.equal(relay.store.node(`g:${g}`, "members/m1"), null);
  // 「删除我们的数据」 over a socket: the others are closed at once, the asking socket after its answer.
  const other = fakeSocket(relay, "groups", g);
  await s.frame({ op: "put", id: 8, path: "members/m1", body: member });
  const r = await s.frame({ op: "delete", id: 9, path: "" });
  assert.deepEqual(s.take().at(-1), { id: 9, status: 200, body: null });
  assert.deepEqual(r.close, { code: 1000, reason: "deleted" });
  assert.equal(other.closed?.code, 1000);
});

test("subscriptions: snapshot then live events; SSE and socket clients see each other's writes; unsub", async () => {
  const { relay, call, clock } = local();
  const a = fakeSocket(relay);
  await a.frame({ op: "sub", id: 1, path: "messages", query: `orderBy=%22ts%22&startAt=${clock.t}` });
  assert.deepEqual(a.take(), [{ id: 1, status: 200, body: null }, { sub: 1, ev: "put", data: { path: "/", data: null } }]);
  const stream = sse(await call("GET", P("messages") + `?orderBy=%22ts%22&startAt=${clock.t}`, undefined, { accept: "text/event-stream" }));
  assert.equal((await stream.next()).event, "put");
  const m = { from: "lulu", ts: clock.t + 1, kind: "sealed", v: 2, p: "m", ...ENV };
  await a.frame({ op: "put", id: 2, path: "messages/k1", body: m });
  const frames = a.take();
  assert.deepEqual(frames.find((f) => f.sub === 1), { sub: 1, ev: "put", data: { path: "/k1", data: m } });
  assert.deepEqual(frames.find((f) => f.id === 2), { id: 2, status: 200, body: m });
  assert.deepEqual((await stream.next()).data, { path: "/k1", data: m }, "an SSE client sees the socket's write");
  const m2 = { ...m, from: "lumei", ts: clock.t + 2 };
  assert.equal((await call("PUT", P("messages/k2"), m2)).status, 200);
  assert.deepEqual(a.take(), [{ sub: 1, ev: "put", data: { path: "/k2", data: m2 } }], "the socket sees a REST write");
  await a.frame({ op: "unsub", id: 3, sub: 1 });
  assert.deepEqual(a.take(), [{ id: 3, status: 200, body: null }]);
  await call("PUT", P("messages/k3"), { ...m, ts: clock.t + 3 });
  assert.deepEqual(a.take(), []);
  stream.close();
});

test("presence over a socket: one row at first, then held (broadcast, read live by REST), stored every 10 min and when the socket goes", async () => {
  const { relay, call, clock } = local();
  const w = fakeSocket(relay);
  const rows = () => relay.store.writeStatements;
  const reader = sse(await call("GET", P("presence"), undefined, { accept: "text/event-stream" }));
  await reader.next();
  const pres = (c = "Q") => ({ lastSeen: clock.t, ...ENV, c: c.repeat(64) });
  let before = rows();
  await w.frame({ op: "put", id: 1, path: "presence/lulu", body: pres() });
  assert.ok(rows() - before >= 1, "the first write is stored (a new node)");
  await reader.next();
  for (let i = 2; i < 12; i++) {
    clock.t += 55_000;
    before = rows();
    const v = pres(i % 2 ? "R" : "S");
    await w.frame({ op: "put", id: i, path: "presence/lulu", body: v });
    assert.equal(rows(), before, `keep-alive ${i} is not stored`);
    assert.deepEqual((await reader.next()).data, { path: "/lulu", data: v }, "…but SSE readers get it live");
    assert.deepEqual(await (await call("GET", P("presence/lulu"))).json(), v, "…and REST reads see it");
    assert.deepEqual(await (await call("GET", P("presence"))).json(), { lulu: v });
  }
  assert.equal(relay.metrics().presenceHeld, 10);
  clock.t += PRESENCE_PERSIST_MS;   // the stored copy is 10 min old
  before = rows();
  await w.frame({ op: "put", id: 20, path: "presence/lulu", body: pres("T") });
  assert.ok(rows() > before, "stored again after 10 minutes");
  assert.equal(relay.store.node(RID, "presence/lulu").c[0], "T");
  clock.t += 55_000;
  await w.frame({ op: "put", id: 21, path: "presence/lulu", body: pres("U") });
  assert.equal(relay.store.node(RID, "presence/lulu").c[0], "T", "held");
  w.gone();
  assert.equal(relay.store.node(RID, "presence/lulu").c[0], "U", "the socket closed: its last value is stored");
  reader.close();
});

test("presence: a sign-off (lastSeen 0) is stored at once; a REST write replaces a held value; groups' PATCH heartbeats keep the room child", async () => {
  const { relay, call, clock } = local();
  const w = fakeSocket(relay);
  await w.frame({ op: "put", id: 1, path: "presence/lulu", body: { lastSeen: clock.t, ...ENV } });
  clock.t += 55_000;
  await w.frame({ op: "put", id: 2, path: "presence/lulu", body: { lastSeen: clock.t, ...ENV } });
  assert.equal(relay.store.node(RID, "presence/lulu").lastSeen, clock.t - 55_000);
  await w.frame({ op: "put", id: 3, path: "presence/lulu", body: { lastSeen: 0, ...ENV } });
  assert.equal(relay.store.node(RID, "presence/lulu").lastSeen, 0, "sign-off stored");
  clock.t += 1000;
  await w.frame({ op: "put", id: 4, path: "presence/lulu", body: { lastSeen: clock.t, ...ENV } });
  assert.equal(relay.store.node(RID, "presence/lulu").lastSeen, 0, "next keep-alive held");
  // An old (REST) client of the same seat writes: its value wins, the held copy is dropped.
  assert.equal((await call("PUT", P("presence/lulu"), { lastSeen: clock.t + 5, ...ENV })).status, 200);
  assert.equal((await (await call("GET", P("presence/lulu"))).json()).lastSeen, clock.t + 5);
  w.gone();
  assert.equal(relay.store.node(RID, "presence/lulu").lastSeen, clock.t + 5, "closing does not bring the older value back");

  const g = rid();
  const s = fakeSocket(relay, "groups", g);
  await s.frame({ op: "put", id: 1, path: "members/m1", body: { k: "abcdefghijklmnop", at: 1, ...ENV }, ifMatch: "null_etag" });
  await s.frame({ op: "patch", id: 2, path: "presence/m1", body: { lastSeen: clock.t, ...ENV } });
  await s.frame({ op: "put", id: 3, path: "presence/m1/room", body: ENV });
  for (let i = 0; i < 5; i++) {
    clock.t += 500;
    await s.frame({ op: "put", id: 10 + i, path: "presence/m1/room", body: { ...ENV, c: "R".repeat(64 + i) } });
  }
  clock.t += 45_000;
  await s.frame({ op: "patch", id: 20, path: "presence/m1", body: { lastSeen: clock.t, ...ENV } });
  const live = await (await call("GET", G(g, "presence/m1"))).json();
  assert.equal(live.lastSeen, clock.t);
  assert.equal(live.room.c.length, 68, "the heartbeat PATCH kept the newest held room position");
  assert.ok(s.take().every((f) => f.status === 200), "all accepted");
});
const G = (id, path) => `/groups/${id}/${path}.json`;

test("hibernation-safe: everything a socket needs is in its JSON state (a fresh relay over the same store, states re-read)", async () => {
  // Emulates the Durable Object: after every frame the object hibernates — a new Relay, each socket's state
  // deserialized from its attachment (JSON); nothing else survives. No timers either (grep below).
  const adapter = sqliteAdapter();
  const store = new SqlStore(adapter);
  let t = 1_765_000_000_000;
  const attachments = new Map();   // name → JSON text
  let relay;
  const wake = () => {
    const handles = [...attachments.keys()].map((name) => {
      const h = { name, state: JSON.parse(attachments.get(name)), sent: [] };
      h.save = () => attachments.set(name, JSON.stringify(h.state));
      h.send = (x) => { sent.push([name, JSON.parse(x)]); };
      h.close = () => {};
      return h;
    });
    relay = createRelay({ store, now: () => t, sockets: () => handles });
    return handles;
  };
  const sent = [];
  attachments.set("a", JSON.stringify(newSocketState({ root: "pairs", id: RID, now: t })));
  attachments.set("b", JSON.stringify(newSocketState({ root: "pairs", id: RID, now: t })));
  const frame = async (name, f) => {
    const hs = wake();
    const h = hs.find((x) => x.name === name);
    await onFrame(relay, RID, h, JSON.stringify(f));
  };
  await frame("b", { op: "sub", id: 1, path: "presence" });
  await frame("a", { op: "put", id: 1, path: "presence/lulu", body: { lastSeen: t, ...ENV } });
  t += 55_000;
  sent.length = 0;
  await frame("a", { op: "put", id: 2, path: "presence/lulu", body: { lastSeen: t, ...ENV } });
  assert.deepEqual(sent.find(([n]) => n === "b")?.[1], { sub: 1, ev: "put", data: { path: "/lulu", data: { lastSeen: t, ...ENV } } },
    "b's subscription survived the hibernation");
  assert.equal(store.node(RID, "presence/lulu").lastSeen, t - 55_000, "held");
  wake();
  assert.equal((await (await relay.fetch(new Request(`http://r${P("presence/lulu")}`))).json()).lastSeen, t,
    "a REST read after a wake-up sees the held value (it is in a's attachment)");
  const [a] = wake().filter((h) => h.name === "a");
  onSocketGone(relay, RID, a);
  assert.equal(store.node(RID, "presence/lulu").lastSeen, t, "a's close stores it");
  for (const f of ["../core/socket.js", "../core/relay.js"]) {
    const src = readFileSync(new URL(f, import.meta.url), "utf8");
    const timers = src.split("\n").filter((l) => /set(Timeout|Interval)\(/.test(l) && !/openSSE|keepAlive|timer =/.test(l));
    assert.deepEqual(timers, [], `${f}: no timers on the socket path`);
  }
});

test("limits: per-socket frame rate (429, then closed 1008), subscriptions per socket, sockets per room, big frames", async () => {
  const { relay, clock } = local({ limits: { maxStreams: 3 } });
  const s = fakeSocket(relay);
  for (let i = 1; i <= SOCKET_LIMITS.pairs.frameBurst; i++) await s.frame({ op: "get", id: i, path: "read/lulu" });
  assert.ok(s.take().every((f) => f.status === 200));
  await s.frame({ op: "get", id: 999, path: "read/lulu" });
  assert.deepEqual(s.take(), [{ id: 999, status: 429, body: { error: "Too many frames" }, retryAfter: 30 }]);
  for (let i = 0; i < SOCKET_LIMITS.strikes; i++) await s.frame({ op: "get", id: 1000 + i, path: "read/lulu" });
  assert.equal(s.closed?.code, 1008, "an abusive socket is closed");
  clock.t += 60_000;
  const t = fakeSocket(relay);
  for (let i = 1; i <= 3; i++) await t.frame({ op: "sub", id: i, path: "presence" });
  await t.frame({ op: "sub", id: 4, path: "presence" });
  assert.equal(t.take().filter((f) => f.id === 4)[0].status, 429, "subscriptions count against maxStreams");
  assert.deepEqual(admitSocket(relay, { root: "pairs", id: RID }).status, 429, "a full room takes no more sockets");
  assert.equal(admitSocket(relay, { root: "pairs", id: "nope" }).status, 404);
  const u = fakeSocket(local().relay);
  await u.frame("x".repeat(SOCKET_LIMITS.maxFrameBytes + 1));
  assert.equal(u.closed.code, 1009);
  await u.frame(PING);
  assert.deepEqual(u.sent.at(-1), PONG);
});

test("goldens (spec/ws-frames.json): the relay answers each frame with exactly these bytes", async () => {
  for (const session of goldens.sessions) {
    const { relay } = local({ start: goldens.now });
    const id = goldens.rooms[session.room];
    const s = fakeSocket(relay, session.room === "group" ? "groups" : "pairs", id);
    for (const step of session.steps) {
      await s.frame(typeof step.send === "string" ? step.send : JSON.stringify(step.send));
      assert.deepEqual(s.sent.splice(0), step.receive, `${session.name}: ${JSON.stringify(step.send)}`);
    }
  }
});

test("Node server: a real WebSocket; refusals close with 4000 + status; --no-ws refuses upgrades; counters", async () => {
  const srv = await startRelay({ port: 0, log: () => {} });
  const nows = await startRelay({ port: 0, log: () => {}, ws: false });
  try {
    const ws = new WebSocket(srv.url.replace("http", "ws") + `/pairs/${RID}/ws`);
    const got = [];
    ws.onmessage = (e) => got.push(JSON.parse(e.data));
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    ws.send(JSON.stringify({ op: "sub", id: 1, path: "presence" }));
    ws.send(JSON.stringify({ op: "put", id: 2, path: "presence/lulu", body: { lastSeen: Date.now(), ...ENV } }));
    ws.send(PING);
    for (let i = 0; i < 100 && got.length < 5; i++) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(got.map((f) => f.id ?? f.sub ?? f.op), [1, 1, 1, 2, "pong"]);
    assert.deepEqual(srv.counters, { http: 0, upgrades: 1, frames: 3 });
    const closed = new Promise((r) => { ws.onclose = r; });
    ws.close();
    await closed;
    for (let i = 0; i < 50 && srv.relay.socketCount(RID); i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(srv.relay.socketCount(RID), 0);

    const bad = new WebSocket(srv.url.replace("http", "ws") + "/pairs/nope/ws");
    const ev = await new Promise((r) => { bad.onclose = r; });
    assert.equal(ev.code, 4404);
    const blocked = new WebSocket(nows.url.replace("http", "ws") + `/pairs/${RID}/ws`);
    const ev2 = await new Promise((r) => { blocked.onclose = r; blocked.onerror = () => {}; });
    assert.equal(ev2.code, 1006, "a proxy-style refusal: no status, no close frame");
  } finally {
    await srv.close();
    await nows.close();
  }
});

test("Node server: stopping it (close / SIGTERM) stores the presence its sockets hold (VM test v0.27: a restart showed a 10-minute-old value)", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "lulu-relay-"));
  const db = join(dir, "relay.sqlite");
  try {
    const srv = await startRelay({ port: 0, log: () => {}, db });
    const ws = new WebSocket(srv.url.replace("http", "ws") + `/pairs/${RID}/ws`);
    const got = [];
    ws.onmessage = (e) => got.push(JSON.parse(e.data));
    ws.onclose = () => {};
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    const first = Date.now() - 60_000, second = Date.now();
    ws.send(JSON.stringify({ op: "put", id: 1, path: "presence/lulu", body: { lastSeen: first, ...ENV } }));
    ws.send(JSON.stringify({ op: "put", id: 2, path: "presence/lulu", body: { lastSeen: second, ...ENV } }));
    for (let i = 0; i < 100 && got.length < 2; i++) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(got.map((f) => f.status), [200, 200]);
    await srv.close();   // the relay stops while the socket is still open (no client close)

    const again = await startRelay({ port: 0, log: () => {}, db });
    try {
      const res = await fetch(again.url + P("presence/lulu"));
      assert.equal((await res.json()).lastSeen, second, "the held keep-alive was stored on the way down");
    } finally {
      await again.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
