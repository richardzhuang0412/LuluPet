// Groups on the relay core (/groups/<id>/…, docs/group-protocol.md): paths, sealed-only rules, slot claiming with
// if-match, ETags, closed groups, streams, limits, housekeeping, and isolation from pairs. No network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { local, rid, sse, fakeSealed } from "./helpers.mjs";
import { claimSlot, deriveGroup, sealMember, sealPresence, sealRoom, sealGroupMessage, newClaimKey, openGroup } from "../spec/group-e2e.mjs";

const G = (id, path) => `/groups/${id}/${path}.json`;
const ENV = { n: "AAAAAAAAAAAAAAAA", c: "Q".repeat(64) };
const member = (k = "abcdefghijklmnop", at = 1) => ({ k, at, ...ENV });
const presence = (lastSeen = 1) => ({ lastSeen, ...ENV });
const msg = (from, ts) => ({ from, ts, kind: "sealed", v: 2, p: "m", ...ENV });
const vectors = JSON.parse(readFileSync(new URL("../spec/group-vectors.json", import.meta.url), "utf8"));

/** fetch-like function over an in-process relay (for claimSlot). */
const fetcher = (relay) => (url, init = {}) => relay.fetch(new Request(`http://relay.test${url}`, init), { ip: "192.0.2.1" });

test("paths: sections, slots m1–m8, meta children; bad ids 404; groups exist in compat mode too", async () => {
  const { call } = local();
  const g = rid();
  assert.equal((await call("PUT", G(g, "members/m1"), member())).status, 200);
  assert.equal((await call("PUT", G(g, "members/m8"), member("bbbbbbbbbbbbbbbb"))).status, 200);
  for (const p of ["members/m9", "members/m0", "members/lulu", "presence/lumei", "tools/m1", "devices/m1", "push/m1", "meta/other"]) {
    assert.equal((await call("PUT", G(g, p), member())).status, 403, p);
  }
  assert.equal((await call("GET", G("NOT-A-ROUTING-ID", "members"))).status, 404);
  assert.equal((await call("GET", `/groups/${g.toUpperCase()}/members.json`)).status, 404);
  assert.equal((await call("GET", G(g, "") .replace("/.json", ".json"))).status, 403, "no full read of the root");
  assert.deepEqual(await (await call("GET", `/groups/${g}.json?shallow=true`)).json(), { members: true });
  const compat = local({ mode: "compat" });
  assert.equal((await compat.call("PUT", G(g, "members/m1"), member())).status, 200, "compat relays serve groups");
  assert.equal((await compat.call("PUT", G(g, "members/m2"), { k: "cccccccccccccccc", at: 1, nick: "x" })).status, 403,
    "…and groups are sealed-only there too");
  assert.equal((await compat.call("PUT", G(g, "messages"), { a: msg("m1", 1) })).status, 403, "no whole-list PUT for groups");
});

test("sealed-only bodies and structure checks", async () => {
  const { call, clock } = local();
  const g = rid();
  const bad = [
    ["members/m1", { k: "abcdefghijklmnop", at: 1, nick: "小王", ...ENV }, "plaintext nick"],
    ["members/m1", { k: "short", at: 1, ...ENV }, "bad claim key"],
    ["members/m1", { k: "abcdefghijklmnop", at: 1 }, "no envelope"],
    ["meta/name", { at: 1, name: "plain", ...ENV }, "plaintext name"],
    ["meta/closed", { at: 1, why: "x" }, "closed: only at"],
  ];
  for (const [p, body, why] of bad) assert.equal((await call("PUT", G(g, p), body)).status, 403, why);
  assert.equal((await call("PUT", G(g, "presence/m1"), presence())).status, 403, "presence needs a member");
  assert.equal((await call("PUT", G(g, "read/m1"), { ts: 1 })).status, 403, "read cursor needs a member");
  assert.equal((await call("PUT", G(g, "members/m1"), member())).status, 200);
  assert.equal((await call("PUT", G(g, "presence/m1"), { ...presence(), dnd: "busy" })).status, 403, "plaintext presence");
  assert.equal((await call("PUT", G(g, "presence/m1"), { lastSeen: 1 })).status, 403, "presence is sealed");
  assert.equal((await call("PUT", G(g, "presence/m1"), presence())).status, 200);
  assert.equal((await call("PUT", G(g, "presence/m1/room"), ENV)).status, 200, "room position envelope");
  assert.equal((await call("PUT", G(g, "presence/m1/room"), { ...ENV, x: 0.5 })).status, 403, "room position is sealed");
  assert.equal((await call("PATCH", G(g, "presence/m1"), { lastSeen: 2, ...ENV })).status, 200, "heartbeat PATCH keeps room");
  assert.deepEqual(Object.keys(await (await call("GET", G(g, "presence/m1"))).json()).sort(), ["c", "lastSeen", "n", "room"]);
  assert.equal((await call("PUT", G(g, "read/m1"), { ts: 5, device: "web-1", at: 6 })).status, 200);
  assert.equal((await call("PUT", G(g, "messages/k1"), msg("m1", clock.t))).status, 200);
  assert.equal((await call("PUT", G(g, "messages/k2"), msg("lulu", clock.t))).status, 403, "from must be a slot");
  assert.equal((await call("PUT", G(g, "messages/k3"), { ...msg("m1", clock.t), to: "m2" })).status, 403, "`to` is sealed");
  assert.equal((await call("PUT", G(g, "messages/k4"), { ...msg("m1", clock.t), text: "hi" })).status, 403);
  assert.equal((await call("PUT", G(g, "messages/k5"), msg("m1", clock.t + 2 * 86_400_000))).status, 403, "future ts");
  assert.equal((await call("PUT", G(g, "messages/k6"), { ...msg("m1", clock.t), c: "Q".repeat(7000) })).status, 413, "too big");
  assert.equal((await call("PUT", G(g, "meta/name"), { at: 1, ...ENV })).status, 200);
});

test("the real sealed records of group-vectors.json pass the rules", async () => {
  const { call } = local({ start: 1_765_000_000_000 });
  const id = vectors.routingId;
  const byPath = Object.fromEntries(vectors.cases.map((c) => [c.path, c.envelope]));
  assert.equal((await call("PUT", G(id, "members/m1"), byPath["members/m1"])).status, 200);
  assert.equal((await call("PUT", G(id, "members/m2"), { k: "a2b3c4d5e6f7g2h3", at: 1, ...ENV })).status, 200);
  assert.equal((await call("PATCH", G(id, "presence/m2"), byPath["presence/m2"])).status, 200);
  assert.equal((await call("PUT", G(id, "presence/m2/room"), byPath["presence/m2/room"])).status, 200);
  for (const c of vectors.cases.filter((x) => x.path.startsWith("messages/"))) {
    assert.equal((await call("PUT", G(id, c.path), c.envelope)).status, 200, c.path);
  }
  assert.equal((await call("PUT", G(id, "meta/name"), byPath["meta/name"])).status, 200);
});

test("slot claiming: if-match null_etag, the claim key, concurrent claimers get distinct slots, 9th finds it full", async () => {
  const { call, relay } = local();
  const g = rid();
  const put = (p, body, h = {}) => relay.fetch(new Request(`http://relay.test${G(g, p)}`, { method: "PUT", body: JSON.stringify(body), headers: h }));
  assert.equal((await put("members/m1", member("aaaaaaaaaaaaaaaa"), { "if-match": "null_etag" })).status, 200);
  const lost = await put("members/m1", member("bbbbbbbbbbbbbbbb"), { "if-match": "null_etag" });
  assert.equal(lost.status, 412);
  assert.equal((await lost.json()).k, "aaaaaaaaaaaaaaaa", "412 carries the current value");
  assert.ok(lost.headers.get("etag"));
  assert.equal((await put("members/m1", member("bbbbbbbbbbbbbbbb"))).status, 403, "without if-match: the claim key protects the slot");
  assert.equal((await put("members/m1", member("aaaaaaaaaaaaaaaa", 2))).status, 200, "the member itself updates (same k)");
  assert.equal((await call("DELETE", G(g, "members/m1"))).status, 200, "leaving frees the slot");

  const g2 = rid();
  const f = fetcher(relay);
  const claims = await Promise.all(Array.from({ length: 9 }, () => {
    const k = newClaimKey();
    return claimSlot(f, `/groups/${g2}`, () => member(k));
  }));
  const got = claims.filter(Boolean).sort();
  assert.deepEqual(got, ["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8"], "8 distinct slots");
  assert.equal(claims.filter((c) => c === null).length, 1, "the 9th: group full");
});

test("ETag: GET with X-Firebase-ETag, conditional PUT / DELETE, 412 on a stale tag; not on PATCH / POST", async () => {
  const { relay } = local();
  const g = rid();
  const req = (method, p, body, headers = {}) => relay.fetch(new Request(`http://relay.test${G(g, p)}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  }));
  const r0 = await req("GET", "members/m3", undefined, { "X-Firebase-ETag": "true" });
  const nullTag = r0.headers.get("etag");
  assert.ok(nullTag);
  assert.equal((await req("GET", "members/m3")).headers.get("etag"), null, "only when asked");
  assert.equal((await req("PUT", "members/m3", member(), { "if-match": nullTag })).status, 200, "the ETag of null works too");
  const t1 = (await req("GET", "members/m3", undefined, { "X-Firebase-ETag": "true" })).headers.get("etag");
  assert.notEqual(t1, nullTag);
  assert.equal((await req("PUT", "members/m3", member(undefined, 2), { "if-match": t1 })).status, 200);
  const stale = await req("PUT", "members/m3", member(undefined, 3), { "if-match": t1 });
  assert.equal(stale.status, 412);
  assert.equal((await stale.json()).at, 2);
  assert.equal((await req("DELETE", "members/m3", undefined, { "if-match": t1 })).status, 412);
  assert.equal((await req("DELETE", "members/m3", undefined, { "if-match": stale.headers.get("etag") })).status, 200);
  assert.equal((await req("PATCH", "members/m3", { at: 4 }, { "if-match": "null_etag" })).status, 400);
  // pairs have ETags too (same protocol)
  const pr = rid();
  const pres = await relay.fetch(new Request(`http://relay.test/pairs/${pr}/presence/lulu.json`, { headers: { "X-Firebase-ETag": "true" } }));
  assert.ok(pres.headers.get("etag"));
  assert.match(pres.headers.get("access-control-expose-headers"), /ETag/);
});

test("closed group: no writes except deleting the whole group", async () => {
  const { call } = local();
  const g = rid();
  await call("PUT", G(g, "members/m1"), member());
  await call("PUT", G(g, "messages/a"), msg("m1", 1));
  assert.equal((await call("PUT", G(g, "meta/closed"), { at: 5 })).status, 200);
  assert.equal((await call("PUT", G(g, "messages/b"), msg("m1", 2))).status, 403);
  assert.equal((await call("PUT", G(g, "members/m2"), member("bbbbbbbbbbbbbbbb"))).status, 403);
  assert.equal((await call("DELETE", G(g, "meta/closed"))).status, 403, "cannot reopen");
  assert.deepEqual(await (await call("GET", G(g, "meta/closed"))).json(), { at: 5 }, "still readable");
  assert.equal((await call("DELETE", `/groups/${g}.json`)).status, 200);
  assert.equal(await (await call("GET", G(g, "messages"))).json(), null);
  assert.equal((await call("PUT", G(g, "members/m1"), member())).status, 200, "a deleted group is empty again");
});

test("pairs and groups with the same id never see each other", async () => {
  const { call, relay } = local();
  const id = rid();
  await call("PUT", G(id, "members/m1"), member());
  await call("PUT", G(id, "messages/a"), msg("m1", 1));
  await call("PUT", `/pairs/${id}/messages/a.json`, fakeSealed("lulu", 2));
  assert.equal((await (await call("GET", `/pairs/${id}/messages/a.json`)).json()).from, "lulu");
  assert.equal((await (await call("GET", G(id, "messages/a"))).json()).from, "m1");
  assert.equal((await call("DELETE", `/pairs/${id}.json`)).status, 200);
  assert.equal((await (await call("GET", G(id, "messages/a"))).json()).from, "m1", "deleting the pair leaves the group");
  assert.equal(relay.metrics().groups, 1);
});

test("streams: presence stream sees heartbeats (patch) and room positions (put at /<slot>/room); 48 streams per group", async () => {
  const { call } = local({ limits: { groups: { maxStreams: 3 } } });
  const g = rid();
  const k = await deriveGroup("GRPVECTQRSTUVWXYZ2345678");
  await call("PUT", G(g, "members/m2"), member());
  const s = sse(await call("GET", G(g, "presence"), undefined, { accept: "text/event-stream" }));
  assert.deepEqual((await s.next()).data, { path: "/", data: null });
  const hb = await sealPresence({ ...k, routingId: g }, "m2", { lastSeen: 10, device: "mac-1", roomOpen: true });
  await call("PATCH", G(g, "presence/m2"), hb);
  assert.deepEqual((await s.next()), { event: "patch", data: { path: "/m2", data: hb } });
  const pos = { x: 0.25, facing: "r", action: "drag", at: 11, dur: 500 };
  const room = await sealRoom({ ...k, routingId: g }, "m2", pos);
  await call("PUT", G(g, "presence/m2/room"), room);
  const ev = await s.next();
  assert.deepEqual(ev, { event: "put", data: { path: "/m2/room", data: room } });
  assert.deepEqual(await openGroup({ ...k, routingId: g }, "presence/m2/room", ev.data.data), pos);
  const s2 = await call("GET", G(g, "messages"), undefined, { accept: "text/event-stream" });
  const s3 = await call("GET", G(g, "members"), undefined, { accept: "text/event-stream" });
  assert.equal(s2.status, 200);
  assert.equal(s3.status, 200);
  assert.equal((await call("GET", G(g, "read"), undefined, { accept: "text/event-stream" })).status, 429);
  s.close();
  const { relay } = local();
  assert.equal(relay.groupLimits.maxStreams, 48);
  assert.equal(relay.limits.maxStreams, 20, "pairs unchanged");
});

test("limits: per-member presence rate, group message rate; pair limits unchanged", async () => {
  const { call, clock, relay } = local({ limits: { groups: { presenceBurstPerSlot: 4, presencePerMinPerSlot: 120 } } });
  const g = rid();
  await call("PUT", G(g, "members/m1"), member());
  await call("PUT", G(g, "members/m2"), member("bbbbbbbbbbbbbbbb"));
  for (let i = 0; i < 4; i++) assert.equal((await call("PUT", G(g, "presence/m1"), presence(i))).status, 200);
  assert.equal((await call("PUT", G(g, "presence/m1/room"), ENV)).status, 429, "m1 is over its rate");
  assert.equal((await call("PUT", G(g, "presence/m2"), presence())).status, 200, "per member");
  clock.t += 500;   // 120 / min = one every 0.5 s
  assert.equal((await call("PUT", G(g, "presence/m1/room"), ENV)).status, 200);
  assert.equal(relay.groupLimits.messagesPerMin, 120);
  assert.equal(relay.limits.messagesPerMin, 60);
  const m = local({ limits: { groups: { messageBurst: 2 } } });
  await m.call("PUT", G(g, "members/m1"), member());
  assert.equal((await m.call("PUT", G(g, "messages/a"), msg("m1", 1))).status, 200);
  assert.equal((await m.call("PUT", G(g, "messages/b"), msg("m1", 2))).status, 200);
  assert.equal((await m.call("PUT", G(g, "messages/c"), msg("m1", 3))).status, 429);
});

test("housekeeping: group messages older than a year go (read or not); idle groups are deleted after 180 days", async () => {
  const { call, clock, relay } = local();
  const day = 86_400_000;
  const g = rid(), idle = rid();
  await call("PUT", G(g, "members/m1"), member());
  await call("PUT", G(g, "messages/old"), msg("m1", clock.t - 400 * day));
  await call("PUT", G(g, "messages/new"), msg("m1", clock.t - 10 * day));
  await call("PUT", G(idle, "members/m1"), member());
  assert.deepEqual(relay.housekeep(clock.t), { pairs: 0, groups: 0, messages: 1 });
  assert.deepEqual(Object.keys(await (await call("GET", G(g, "messages"))).json()), ["new"]);
  clock.t += 179 * day;
  await call("PUT", G(g, "members/m1"), member(undefined, 2));
  clock.t += 2 * day;
  const done = relay.housekeep(clock.t);
  assert.equal(done.groups, 1);
  assert.equal(relay.store.pair("g:" + idle), null);
  assert.notEqual(relay.store.pair("g:" + g), null);
});

test("a message sealed to one member is still stored for everyone (`to` inside the ciphertext)", async () => {
  const { call } = local({ start: 1_765_000_020_000 });
  const k = await deriveGroup(vectors.secret);
  await call("PUT", G(k.routingId, "members/m1"), await sealMember(k, "m1", { k: newClaimKey(), at: 1, nick: "a" }));
  const m = { from: "m1", nick: "a", kind: "poke", to: "m3", ts: 1_765_000_020_000, v: 1 };
  const env = await sealGroupMessage(k, "kpoke", m, "m");
  assert.equal((await call("PUT", G(k.routingId, "messages/kpoke"), env)).status, 200);
  const back = await (await call("GET", G(k.routingId, "messages/kpoke"))).json();
  assert.equal(back.to, undefined);
  assert.equal((await openGroup(k, "messages/kpoke", back)).to, "m3");
});
