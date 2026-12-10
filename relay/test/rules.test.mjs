// Hosted-mode rules, limits, housekeeping and the SSE protocol, against the core directly (no network).
import { test } from "node:test";
import assert from "node:assert/strict";
import { local, sse, fakeSealed, rid } from "./helpers.mjs";

const P = (r, p) => `/pairs/${r}/${p}.json`;

test("hosted: ids are routing ids; today's 24-char pair codes and junk get 404", async () => {
  const { call } = local();
  assert.equal((await call("GET", P(rid(), "messages"))).status, 200);
  assert.equal((await call("GET", P("ABCDEFGHJKLMNPQRSTUVWXYZ", "messages"))).status, 404);
  assert.equal((await call("GET", P("A".repeat(32), "messages"))).status, 404, "upper case is not a routing id");
  assert.equal((await call("GET", "/pairs/x/../y.json")).status, 404);
  assert.equal((await call("GET", "/")).status, 200, "health");
});

test("hosted: messages must be sealed envelopes; plaintext is refused", async () => {
  const { call, clock } = local();
  const r = rid();
  const now = clock.t;
  assert.equal((await call("PUT", P(r, "messages/k1"), fakeSealed("lulu", now))).status, 200);
  const plain = { from: "lulu", kind: "text", text: "hi", ts: now, v: 1 };
  assert.equal((await call("PUT", P(r, "messages/k2"), plain)).status, 403, "plaintext message");
  assert.equal((await call("PUT", P(r, "messages/k3"), fakeSealed("lulu", now, { text: "leak" }))).status, 403, "extra plaintext field");
  assert.equal((await call("PUT", P(r, "messages/k4"), fakeSealed("someone", now))).status, 403, "bad seat");
  assert.equal((await call("PUT", P(r, "messages/k5"), fakeSealed("lulu", now + 2 * 86_400_000))).status, 403, "ts too far ahead");
  assert.equal((await call("PUT", P(r, "messages/k6"), fakeSealed("lulu", now, { p: "x" }))).status, 403, "bad push hint");
  assert.equal((await call("PUT", P(r, "messages/k7"), fakeSealed("lulu", now, { n: "short" }))).status, 403, "bad nonce");
  assert.equal((await call("PUT", P(r, "messages/k8"), fakeSealed("lulu", now, { c: "Q".repeat(7000) }))).status, 413, "ciphertext too long");
  assert.equal((await call("PUT", P(r, "messages/k1/text"), JSON.stringify("x"))).status, 403, "no writes inside a message");
  assert.equal((await call("PUT", P(r, "messages"), {})).status, 403, "no whole-list PUT");
  assert.equal((await call("DELETE", P(r, "messages"))).status, 403, "no whole-list DELETE");
  assert.equal((await call("PUT", P(r, "secrets/x"), 1)).status, 403, "unknown section");
  assert.deepEqual(Object.keys(await (await call("GET", P(r, "messages"))).json()), ["k1"]);
});

test("hosted: presence keeps only routing fields in the clear; tools are sealed leaves; devices / push caps", async () => {
  const { call, clock } = local();
  const r = rid();
  const sealed = { n: "AAAAAAAAAAAAAAAA", c: "Q".repeat(40) };
  assert.equal((await call("PUT", P(r, "presence/lulu"), { lastSeen: clock.t, device: "web-1", q: 0, ...sealed })).status, 200);
  assert.equal((await call("PUT", P(r, "presence/lulu"), { lastSeen: clock.t, outfit: "lace" })).status, 403, "outfit in the clear");
  assert.equal((await call("PUT", P(r, "presence/lulu"), { lastSeen: clock.t, place: { name: "上海" } })).status, 403, "city in the clear");
  assert.equal((await call("PUT", P(r, "presence/lulu/lastSeen"), 0)).status, 200, "sign-off of the lastSeen leaf");
  assert.equal((await call("PUT", P(r, "presence/bob"), { lastSeen: 1 })).status, 403, "unknown seat");

  assert.equal((await call("PUT", P(r, "tools/lulu/eyedrops/settings"), sealed)).status, 200);
  assert.equal((await call("PUT", P(r, "tools/lulu/eyedrops/days/2026-12-08"), sealed)).status, 200);
  assert.equal((await call("PUT", P(r, "tools/lulu/eyedrops/settings"), { times: ["08:00"] })).status, 403, "plaintext tool data");

  assert.equal((await call("PUT", P(r, "read/lulu"), { ts: 5, device: "web-1", at: 6 })).status, 200);
  assert.equal((await call("PUT", P(r, "read/lulu"), { ts: "5" })).status, 403);

  for (let i = 0; i < 8; i++) assert.equal((await call("PUT", P(r, `devices/lulu/d${i}`), { kind: "web", activeAt: 1, at: 2 })).status, 200);
  assert.equal((await call("PUT", P(r, "devices/lulu/d8"), { kind: "web", activeAt: 1, at: 2 })).status, 403, "9th device");
  const sub = { endpoint: "https://push.example.test/abc", keys: { p256dh: "x", auth: "y" }, prefs: {} };
  assert.equal((await call("PUT", P(r, "push/lumei/s1"), sub)).status, 200);
  assert.equal((await call("PUT", P(r, "push/lumei/s2"), { ...sub, ua: "Safari · iOS" })).status, 403, "no user agent on the hosted relay");
  assert.equal((await call("PUT", P(r, "push/lumei/s3"), { ...sub, endpoint: "http://x" })).status, 403);
});

test("queries: orderBy ts with startAt / endAt / limits; shallow; errors like Firebase", async () => {
  const { call, clock } = local();
  const r = rid();
  for (const [k, ts] of [["a", 30], ["b", 10], ["c", 20], ["d", 20]]) await call("PUT", P(r, `messages/${k}`), fakeSealed("lumei", ts));
  const q = async (s) => Object.keys((await (await call("GET", P(r, "messages") + "?" + s)).json()) ?? {});
  assert.deepEqual(await q('orderBy="ts"&startAt=20'), ["c", "d", "a"]);
  assert.deepEqual(await q('orderBy="ts"&endAt=20'), ["b", "c", "d"]);
  assert.deepEqual(await q('orderBy="ts"&limitToFirst=2'), ["b", "c"]);
  assert.deepEqual(await q('orderBy="ts"&endAt=29&limitToLast=2'), ["c", "d"]);
  assert.deepEqual(await (await call("GET", P(r, "messages") + "?shallow=true")).json(), { a: true, b: true, c: true, d: true });
  assert.equal((await call("GET", P(r, "messages") + "?startAt=1")).status, 400, "startAt without orderBy");
  assert.equal((await call("GET", P(r, "messages") + '?orderBy="from"')).status, 400, "only ts is indexed");
  assert.equal((await call("GET", P(r, "messages") + '?orderBy="ts"&limitToFirst=1&limitToLast=1')).status, 400);
  assert.equal(clock.t > 0, true);
});

test("SSE: snapshot put, live put per child (query-filtered), patch, keep-alive shape; pair delete closes it", async () => {
  const { call, relay } = local({ limits: { keepAliveMs: 50 } });
  const r = rid();
  await call("PUT", P(r, "messages/old"), fakeSealed("lulu", 100));
  const res = await call("GET", P(r, "messages") + '?orderBy="ts"&startAt=101', undefined, { accept: "text/event-stream" });
  assert.equal(res.headers.get("content-type"), "text/event-stream");
  const s = sse(res);
  assert.deepEqual(await s.next(), { event: "put", data: { path: "/", data: null } });
  await call("PUT", P(r, "messages/new"), fakeSealed("lumei", 200));
  assert.deepEqual(await s.next(), { event: "put", data: { path: "/new", data: fakeSealed("lumei", 200) } });
  await call("PUT", P(r, "messages/older"), fakeSealed("lumei", 50));   // below startAt: not sent
  await call("PATCH", P(r, "messages"), { old: null, new: null });
  let ev = await s.next();
  while (ev.event === "keep-alive") ev = await s.next();
  assert.deepEqual(ev, { event: "patch", data: { path: "/", data: { old: null, new: null } } });
  assert.deepEqual(await s.next(), { event: "keep-alive", data: null });
  assert.equal(relay.metrics().streamsOpen, 1);
  assert.equal((await call("DELETE", `/pairs/${r}.json`)).status, 200, "删除我们的数据");
  await assert.rejects(async () => { for (;;) await s.next(); }, /stream ended/);
  assert.equal(relay.metrics().streamsOpen, 0);
  assert.equal(await (await call("GET", P(r, "messages"))).json(), null, "everything is gone");
});

test("SSE on a seat node: writes below and above the streamed path", async () => {
  const { call } = local();
  const r = rid();
  const s = sse(await call("GET", P(r, "presence/lumei"), undefined, { accept: "text/event-stream" }));
  assert.deepEqual((await s.next()).data, { path: "/", data: null });
  await call("PUT", P(r, "presence/lumei"), { lastSeen: 7 });
  assert.deepEqual((await s.next()).data, { path: "/", data: { lastSeen: 7 } });
  await call("PUT", P(r, "presence/lumei/lastSeen"), 0);
  assert.deepEqual((await s.next()).data, { path: "/lastSeen", data: 0 });
  await call("PUT", P(r, "presence/lulu"), { lastSeen: 9 });   // other seat: nothing
  await call("PUT", P(r, "presence/lumei/q"), 0);
  assert.deepEqual((await s.next()).data, { path: "/q", data: 0 });
  s.close();
});

test("limits: request / write / message rates, streams, new pairs per address, storage caps → 429 / 413", async () => {
  {
    const { call } = local({ limits: { requestBurst: 5, requestsPerMin: 1 } });
    const r = rid();
    for (let i = 0; i < 5; i++) assert.equal((await call("GET", P(r, "presence/lulu"))).status, 200);
    assert.equal((await call("GET", P(r, "presence/lulu"))).status, 429);
    assert.equal((await call("GET", P(rid(), "presence/lulu"))).status, 200, "per pair");
  }
  {
    const { call, clock } = local({ limits: { messageBurst: 3, messagesPerMin: 60 } });
    const r = rid();
    for (let i = 0; i < 3; i++) assert.equal((await call("PUT", P(r, `messages/m${i}`), fakeSealed("lulu", i))).status, 200);
    assert.equal((await call("PUT", P(r, "messages/m3"), fakeSealed("lulu", 3))).status, 429, "too many messages");
    clock.t += 1000;   // 60 / min → one more after a second
    assert.equal((await call("PUT", P(r, "messages/m3"), fakeSealed("lulu", 3))).status, 200);
  }
  {
    const { call } = local({ limits: { maxStreams: 2 } });
    const r = rid();
    const a = await call("GET", P(r, "messages"), undefined, { accept: "text/event-stream" });
    const b = await call("GET", P(r, "messages"), undefined, { accept: "text/event-stream" });
    assert.equal((await call("GET", P(r, "messages"), undefined, { accept: "text/event-stream" })).status, 429);
    await a.body.cancel();
    const c = await call("GET", P(r, "messages"), undefined, { accept: "text/event-stream" });
    assert.equal(c.status, 200, "a slot is free again");
    await b.body.cancel();
    await c.body.cancel();
  }
  {
    const { call } = local({ limits: { newPairsPerHourPerIp: 2 } });
    for (let i = 0; i < 2; i++) assert.equal((await call("PUT", P(rid(), "read/lulu"), { ts: 1 })).status, 200);
    assert.equal((await call("PUT", P(rid(), "read/lulu"), { ts: 1 })).status, 429, "third new pair from one address");
    assert.equal((await call("PUT", P(rid(), "read/lulu"), { ts: 1 }, { ip: "192.0.2.99" })).status, 200, "another address");
  }
  {
    const { call } = local({ limits: { maxMessages: 2 } });
    const r = rid();
    await call("PUT", P(r, "messages/a"), fakeSealed("lulu", 1));
    await call("PUT", P(r, "messages/b"), fakeSealed("lulu", 2));
    assert.equal((await call("PUT", P(r, "messages/c"), fakeSealed("lulu", 3))).status, 413, "message count cap");
    assert.equal((await call("PUT", P(r, "messages/b"), fakeSealed("lumei", 2))).status, 200, "overwrite is not a new message");
  }
  {
    const { call, relay } = local({ limits: { maxPairBytes: 700 } });
    const r = rid();
    for (let i = 0; i < 5; i++) await call("PUT", P(r, `messages/m${i}`), fakeSealed("lulu", i));
    const res = await call("PUT", P(r, "messages/m9"), fakeSealed("lulu", 9));
    assert.equal(res.status, 413, "byte cap");
    assert.ok(relay.store.pair(r).bytes <= 700);
    assert.equal((await call("PUT", P(r, "messages/x"), "x".repeat(70_000))).status, 413, "body cap");
  }
});

test("housekeeping: idle pairs are deleted; old messages pruned only once both seats have read them", async () => {
  const day = 86_400_000;
  const { call, relay, clock } = local({ limits: { idleTtlMs: 10 * day, messageRetentionMs: 2 * day } });
  const idle = rid(), live = rid();
  await call("PUT", P(idle, "read/lulu"), { ts: 1 });
  const t0 = clock.t;
  await call("PUT", P(live, "messages/a"), fakeSealed("lulu", t0 - 5 * day));
  await call("PUT", P(live, "messages/b"), fakeSealed("lumei", t0 - 4 * day));
  await call("PUT", P(live, "messages/c"), fakeSealed("lulu", t0 - day));
  await call("PUT", P(live, "read/lumei"), { ts: t0 - 4 * day });
  assert.deepEqual(relay.housekeep(clock.t), { pairs: 0, groups: 0, messages: 0 }, "only one seat's cursor: nothing pruned");
  await call("PUT", P(live, "read/lulu"), { ts: t0 - day });
  assert.deepEqual(relay.housekeep(clock.t), { pairs: 0, groups: 0, messages: 2 }, "a and b: old and read by both");
  assert.deepEqual(Object.keys(await (await call("GET", P(live, "messages"))).json()), ["c"]);
  clock.t += 11 * day;
  await call("PUT", P(live, "presence/lulu"), { lastSeen: clock.t });
  const done = relay.housekeep(clock.t);
  assert.equal(done.pairs, 1, "the idle pair");
  assert.equal(relay.store.pair(idle), null);
  assert.notEqual(relay.store.pair(live), null);
});

test("metrics carry counts only (no ids, no paths)", async () => {
  const { call, relay } = local();
  const r = rid();
  await call("PUT", P(r, "messages/a"), fakeSealed("lulu", 1));
  const m = JSON.stringify(relay.metrics());
  assert.ok(!m.includes(r));
  assert.ok(!m.includes("messages/"));
  assert.equal(relay.metrics().messagesWritten, 1);
});
