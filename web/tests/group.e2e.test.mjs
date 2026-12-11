// End to end, groups (docs/group-protocol.md): three real web GroupChannels in ONE group, on both backends a group
// can live on — the Node relay (relay/node/server.mjs --mode hosted, SQLite on disk) and tools/fake_firebase.py
// (stand-in for a self-hosted Firebase). create / join ×2 (concurrently) / second device / presence / positions
// converge / text to everyone + @one / sticker / 集合 + replies / rename / leave / re-code / delete; then a grep of
// the relay's SQLite files (incl. WAL) and of the fake's dump for plaintext, the code and the key.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GroupChannel, joinGroup, createGroup, peekGroup, GroupFullError } from "../js/net/group-channel.js";
import { createMemoryStore } from "../js/net/store.js";
import { openGroupLog, createGroupMemory } from "../js/net/group-log.js";
import { RoomModel } from "../js/core/room.js";
import { deriveGroup, formatGroupCode, GROUP_KEY_INFO } from "../js/core/group.js";
import { hkdfBytes } from "../js/core/e2e.js";
import { startRelay, startFake, makeEventSource, waitFor, sleep, faultyFetch } from "./net.helpers.mjs";

let dir, relay, fake;
before(async () => {
  dir = mkdtempSync(join(tmpdir(), "lulupet-group-"));
  relay = await startRelay(dir);
  fake = await startFake();   // random free port (never 18765)
});
after(async () => { await relay?.stop(); await fake?.stop(); if (dir) rmSync(dir, { recursive: true, force: true }); });

const TIMING = {
  heartbeatMs: 400, lookMinMs: 50, presencePollMs: 300, cursorWriteMs: 200, leaveRefreshMs: 300,
  feed: { backoffMinMs: 100, backoffMaxMs: 400, misconfiguredRetryMs: 500, firstPutTimeoutMs: 2000, pollVisibleMs: 150, pollHiddenMs: 300, sseRetryMs: 60_000, idleTimeoutMs: 10_000 },
  presence: { backoffMinMs: 100, backoffMaxMs: 400, idleTimeoutMs: 10_000 },
};
const deps = () => ({ fetch, EventSource: makeEventSource() });
const SECRET = { text: "今晚开黑吗 暗号 MANGO-5150", at: "小美你来不来 KIWI-2626", name: "周五开黑小分队", nick: ["小王", "阿杰", "小美"] };

function channel(config, device) {
  const events = [];
  const ch = new GroupChannel({
    config, deviceId: device, store: createMemoryStore(), ...deps(), timing: TIMING, lock: false, lifecycle: false, isHidden: () => false,
  });
  for (const t of ["message", "members", "presence", "room", "meta", "connection"]) ch.addEventListener(t, (e) => events.push({ type: t, ...e.detail }));
  events.of = (t) => events.filter((e) => e.type === t);
  events.msgs = (kind) => events.of("message").map((e) => e.msg).filter((m) => !kind || m.kind === kind);
  return { ch, events };
}

for (const backend of ["relay", "firebase"]) {
  test(`${backend}: three members in one group — the whole P1 flow`, { timeout: 60_000 }, async () => {
    const databaseURL = backend === "relay" ? relay.url : fake.url;
    const server = backend === "relay" ? "hosted" : "firebase";
    const t0 = Date.now();

    // create + two concurrent joins
    const cfgA = await createGroup({ server, databaseURL, name: SECRET.name, profile: { nick: SECRET.nick[0], character: "lulu", color: 0, outfit: "classic" } }, deps());
    assert.equal(cfgA.slot, "m1");
    const peek = await peekGroup(cfgA, deps());
    assert.equal(peek.name, SECRET.name);
    assert.deepEqual(Object.keys(peek.members), ["m1"]);
    const [cfgB, cfgC] = await Promise.all([
      joinGroup({ server, databaseURL, secret: cfgA.secret, profile: { nick: SECRET.nick[1], character: "lulu", color: 1, outfit: "bear" } }, deps()),
      joinGroup({ server, databaseURL, secret: cfgA.secret, profile: { nick: SECRET.nick[2], character: "lumei", color: 2 } }, deps()),
    ]);
    assert.deepEqual([cfgB.slot, cfgC.slot].sort(), ["m2", "m3"]);
    assert.notEqual(cfgB.k, cfgC.k);
    // a second device of A: same slot, same claim key, no new member
    const cfgA2 = await joinGroup({ server, databaseURL, secret: cfgA.secret, asSlot: "m1", profile: {} }, deps());
    assert.equal(cfgA2.k, cfgA.k);
    assert.equal(cfgA2.profile.nick, SECRET.nick[0]);

    const logA = await openGroupLog((await deriveGroup(cfgA.secret)).routingId, { backend: createGroupMemory() });
    const A = channel(cfgA, "web-a"), B = channel(cfgB, "web-b"), C = channel(cfgC, "web-c");
    A.ch.log = logA;
    try {
      await Promise.all([A.ch.start(), B.ch.start(), C.ch.start()]);
      for (const x of [A, B, C]) x.ch.setRoomOpen(true);

      // presence: everyone sees three online members, with roomOpen
      await waitFor(() => [A, B, C].every((x) => x.ch.onlineSlots().length === 3), { timeout: 8000, what: "3 online everywhere" });
      await waitFor(() => A.ch.presence[cfgC.slot]?.roomOpen === true, { what: "roomOpen sealed in presence" });
      assert.equal(A.ch.presence[cfgB.slot].outfit, "bear");
      for (const x of [A, B, C]) assert.deepEqual(Object.keys(x.ch.members).sort(), ["m1", "m2", "m3"]);
      // join messages of B and C reached A (backlog or live)
      await waitFor(() => A.events.msgs("join").length >= 3, { what: "join lines" });

      // positions converge (newest `at` wins), heartbeats keep them (PATCH leaves `room`)
      const now = Date.now();
      await A.ch.writeRoom({ x: 0.25, facing: "r", action: "walk", at: now, dur: 2000 });
      await B.ch.writeRoom({ x: 0.6, facing: "l", action: "idle", at: now + 1 });
      await B.ch.writeRoom({ x: 0.7, y: 0.2, facing: "l", action: "drag", at: now + 2, dur: 500 });
      await C.ch.writeRoom({ x: 0.9, facing: "l", action: "happy", at: now + 3 });
      await waitFor(() => [A, B, C].every((x) => x.ch.presence.m1?.room?.x === 0.25 && x.ch.presence[cfgB.slot]?.room?.x === 0.7
        && x.ch.presence[cfgC.slot]?.room?.action === "happy"), { timeout: 8000, what: "positions everywhere" });
      await sleep(TIMING.heartbeatMs * 2);
      assert.equal(C.ch.presence.m1.room.x, 0.25, "heartbeat PATCH kept the room child");
      const model = new RoomModel();
      for (const e of C.events.of("room")) model.accept(e.slot, e.pos, Date.now());
      assert.equal(model.shown(cfgB.slot, Date.now() + 1000).x, 0.7);
      assert.ok(!model.accept(cfgB.slot, { x: 0.1, facing: "r", action: "idle", at: now + 1 }, Date.now()), "older sample dropped");

      // text to everyone, @one (visible to all), sticker, poke
      await A.ch.sendText(SECRET.text);
      await B.ch.sendText(SECRET.at, { to: cfgC.slot });
      await C.ch.sendSticker("wave");
      await B.ch.poke({ to: "m1" });
      for (const x of [A, B, C]) {
        await waitFor(() => x.events.msgs("text").length === 2 && x.events.msgs("sticker").length === 1 && x.events.msgs("poke").length === 1,
          { timeout: 8000, what: "messages everywhere" });
      }
      const atMsg = A.events.msgs("text").find((m) => m.text === SECRET.at);
      assert.equal(atMsg.to, cfgC.slot, "@one is delivered to (and readable by) everyone");
      assert.equal(atMsg.nick, SECRET.nick[1]);
      assert.ok(A.events.of("message").find((e) => e.msg.text === SECRET.text).own);
      assert.ok(!B.events.of("message").find((e) => e.msg.text === SECRET.text).own);

      // 开黑集合 + replies
      const g = await A.ch.gather();
      assert.ok(g.until - g.ts === 30 * 60_000);
      await waitFor(() => B.events.msgs("gather").length === 1 && C.events.msgs("gather").length === 1, { what: "gather" });
      const gid = B.events.msgs("gather")[0].id;
      assert.equal(gid, g.id);
      await B.ch.gatherReply(gid, "in");
      await C.ch.gatherReply(gid, "later");
      await waitFor(() => A.events.msgs("gatherReply").length === 2, { what: "replies" });
      assert.deepEqual(A.events.msgs("gatherReply").map((m) => [m.from, m.of, m.answer]).sort(),
        [[cfgB.slot, gid, "in"], [cfgC.slot, gid, "later"]].sort());

      // rename (meta + record line), profile change
      await B.ch.rename("新名字");
      await waitFor(() => A.ch.meta.name?.name === "新名字" && C.ch.meta.name?.by === cfgB.slot, { what: "rename" });
      await C.ch.updateProfile({ nick: "美美", outfit: "lace" });
      // no message for a profile change: C's next heartbeat names its newer member record (memberAt), A reads members
      await waitFor(() => A.ch.members[cfgC.slot]?.nick === "美美" && B.ch.members[cfgC.slot]?.nick === "美美", { timeout: 4000, what: "profile seen without a restart" });

      // read cursor goes forward only
      A.ch.markRead(g.ts);
      A.ch.markRead(g.ts - 5);
      await sleep(TIMING.cursorWriteMs * 3);

      // leave: C's member record, presence and read go; its messages stay
      await C.ch.leave();
      await waitFor(() => A.events.msgs("leave").length === 1, { what: "leave line" });
      await waitFor(() => !A.ch.members[cfgC.slot], { what: "C gone from members" });
      await waitFor(() => !A.ch.online(cfgC.slot), { timeout: 4000, what: "C offline" });
      assert.equal(A.events.msgs("sticker")[0].from, cfgC.slot, "messages sent before leaving stay");
      assert.ok((await logA.recent()).some((m) => m.text === SECRET.text), "A's group record has the text");

      // re-code: A makes a new group, the old one closes; B sees "moved"
      const fresh = await createGroup({ server, databaseURL, name: "新群", profile: A.ch.profile }, deps());
      assert.notEqual(fresh.secret, cfgA.secret);
      await A.ch.closeForRecode();
      await waitFor(() => B.ch.state === "closed", { timeout: 8000, what: "B sees closed" });
      assert.match(B.ch.reason, /新群码/);
      const recodeMsg = B.events.msgs("recode")[0];
      assert.ok(recodeMsg && !JSON.stringify(recodeMsg).includes(fresh.secret), "recode never carries the new code");
      // leaving the closed group works (the relay and the Firebase rules refuse writes to it): forgotten here
      await B.ch.leave();

      // a full group: 8 slots then "full"
      const full = await createGroup({ server, databaseURL, profile: { nick: "满1" } }, deps());
      const joins = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => joinGroup({ server, databaseURL, secret: full.secret, profile: { nick: "满" + (i + 2) } }, deps())));
      assert.equal(joins.filter((r) => r.status === "fulfilled").length, 7);
      assert.ok(joins.find((r) => r.status === "rejected").reason instanceof GroupFullError);

      // delete: the whole group is gone, and the others notice (Windows VM run 2: they stayed "connected" and their
      // heartbeats wrote presence/<slot> back into the deleted group)
      const cfgE = await joinGroup({ server, databaseURL, secret: fresh.secret, profile: { nick: "阿E" } }, deps());
      const D = channel(fresh, "web-d"), E = channel(cfgE, "web-e");
      try {
        await Promise.all([D.ch.start(), E.ch.start()]);
        await waitFor(() => E.ch.onlineSlots().length === 2, { timeout: 8000, what: "E sees D" });
        await D.ch.deleteGroup();
        await waitFor(() => E.ch.state === "removed", { timeout: 8000, what: "E sees the group deleted" });
        assert.match(E.ch.reason, /删/);
        await sleep(TIMING.heartbeatMs * 3);
        assert.deepEqual((await peekGroup(fresh, deps())).members, {});
        if (backend === "firebase") {
          const { routingId: rid } = await deriveGroup(fresh.secret);
          assert.equal(await (await fetch(`${databaseURL}/groups/${rid}.json`)).json(), null, "nothing written back after the delete");
        }
        await E.ch.leave();   // leaving a deleted group: nothing left to delete, forgotten here
      } finally { D.ch.stop(); E.ch.stop(); }
      await new GroupChannel({ config: full, deviceId: "web-x", store: createMemoryStore(), ...deps(), lock: false, lifecycle: false }).deleteGroup();

      // grep what the server holds for plaintext / code / key
      const { routingId } = await deriveGroup(cfgA.secret);
      const keyHex = Buffer.from(await hkdfBytes(cfgA.secret, GROUP_KEY_INFO, 32)).toString("hex");
      let blob;
      if (backend === "relay") {
        const files = readdirSync(dir).filter((f) => f.startsWith("relay.sqlite"));
        assert.ok(files.includes("relay.sqlite"));
        blob = Buffer.concat(files.map((f) => readFileSync(join(dir, f))));
        assert.ok(blob.includes(Buffer.from(routingId)), "positive control: the routing id is in the database");
      } else {
        blob = Buffer.from(JSON.stringify(await (await fetch(`${databaseURL}/groups/${routingId}.json`)).json()));
        assert.ok(blob.includes(Buffer.from(cfgA.k)), "positive control: the claim key is plaintext");
      }
      for (const s of [SECRET.text, SECRET.at, SECRET.name, ...SECRET.nick, "美美", "新名字", "wave", "MANGO-5150", cfgA.secret,
        formatGroupCode(cfgA.secret), keyHex, "roomOpen", "gatherReply", "happy"]) {
        assert.ok(!blob.includes(Buffer.from(s)), `server holds no "${s}"`);
      }
      assert.ok(Date.now() - t0 < 60_000);
    } finally {
      for (const x of [A, B, C]) x.ch.stop();
    }
  });
}

test("relay without /groups/ (an old relay answers 404) → 「中转还不支持群」", async () => {
  const notFound = async () => new Response('{"error":"not found"}', { status: 404 });
  const { routingId: _ } = await deriveGroup("GRPVECTQRSTUVWXYZ2345678");
  const ch = new GroupChannel({
    config: { server: "hosted", databaseURL: "http://127.0.0.1:9", secret: "GRPVECTQRSTUVWXYZ2345678", slot: "m1", k: "aaaaaaaaaaaaaaaa", profile: { nick: "x" } },
    deviceId: "web-z", store: createMemoryStore(), fetch: notFound, EventSource: makeEventSource(), lock: false, lifecycle: false, timing: TIMING,
  });
  await ch.start();
  assert.equal(ch.state, "unsupported");
  assert.match(ch.reason, /中转还不支持群/);
  ch.stop();
});

test("firebase: a browser that cannot send if-match (CORS preflight fails) claims with a guarded plain PUT", async () => {
  const databaseURL = fake.url;
  const noIfMatch = async (url, init = {}) => {
    if (init.headers && Object.keys(init.headers).some((h) => h.toLowerCase() === "if-match")) throw new TypeError("Failed to fetch");
    return fetch(url, init);
  };
  const a = await createGroup({ server: "firebase", databaseURL, profile: { nick: "甲" } }, { fetch: noIfMatch });
  assert.equal(a.slot, "m1");
  const b = await joinGroup({ server: "firebase", databaseURL, secret: a.secret, profile: { nick: "乙" } }, { fetch: noIfMatch });
  assert.equal(b.slot, "m2", "m1 was seen as taken");
  const peek = await peekGroup(a, { fetch });
  assert.equal(peek.members.m1.k, a.k, "the first holder kept m1");
  assert.equal(peek.members.m2.k, b.k);
});

test("relay: one writer per member — the seat rule between a Mac and a web tab of the same member (§4b)", { timeout: 30_000 }, async () => {
  const cfg = await createGroup({ server: "hosted", databaseURL: relay.url, profile: { nick: "甲" } }, deps());
  const mac = channel(cfg, "mac-0123456789");   // a desktop device id (anything not "web-…": Mac, Windows "win-…")
  const web = channel(cfg, "web-0000");
  const holder = (x) => x.ch.presence[cfg.slot]?.device;
  const idle = (x, ms) => { x.ch.activeAtFn = () => Date.now() - ms; };
  const using = (x) => { x.ch.activeAtFn = () => Date.now(); };
  try {
    // nothing is written before the first presence snapshot
    const early = channel(cfg, "web-early");
    early.ch.active = true;
    assert.equal(early.ch.writing, false, "not before the snapshot");
    assert.equal(await early.ch.beat(), false);

    using(mac);
    await mac.ch.start();
    await waitFor(() => mac.ch.online(cfg.slot) && holder(mac) === "mac-0123456789", { what: "mac holds the slot" });
    using(web);
    await web.ch.start();
    // the Mac is in use: the web tab only watches, even though it is in use too (no flapping)
    await waitFor(() => web.ch.presenceLoaded && web.ch.yielding, { what: "web yields to a Mac in use" });
    assert.equal(await web.ch.writeRoom({ x: 0.5, facing: "r", action: "idle", at: Date.now() }), false);
    assert.equal(await web.ch.beat(), false);

    // the Mac has had no input for a minute (its next heartbeat says so) and the web is in use: the web takes over
    idle(mac, 90_000);
    await waitFor(() => web.ch.presence[cfg.slot]?.activeAt < Date.now() - 60_000, { what: "the Mac's idle heartbeat" });
    await waitFor(() => holder(web) === "web-0000" && !web.ch.yielding, { timeout: 5000, what: "web takes over from an idle Mac" });
    await waitFor(() => holder(mac) === "web-0000" && mac.ch.yielding, { what: "the Mac lets the web tab in use keep it" });

    // the web tab goes idle too: the Mac (a desktop) takes the slot back from an idle web tab, even while idle itself
    idle(web, 120_000);
    await waitFor(() => holder(mac) === "mac-0123456789" && !mac.ch.yielding, { timeout: 5000, what: "desktop takes over from an idle web tab" });
    await waitFor(() => web.ch.yielding, { what: "the idle web tab watches again" });

    // a drag on the web takes over at once
    using(mac);
    await waitFor(() => web.ch.presence[cfg.slot]?.activeAt > Date.now() - 5000, { what: "the Mac in use again" });
    using(web);
    await sleep(600);
    assert.ok(web.ch.yielding, "both in use: the Mac keeps it");
    assert.equal(await web.ch.writeRoom({ x: 0.31, facing: "l", action: "drag", at: Date.now(), dur: 500 }, { takeOver: true }), true);
    await waitFor(() => holder(mac) === "web-0000" && mac.ch.presence[cfg.slot]?.room?.x === 0.31, { what: "drag on the web: takes over, position written" });
    await waitFor(() => mac.ch.yielding, { what: "the Mac yields to the device being dragged on" });
    assert.ok(Number.isSafeInteger(mac.ch.presence[cfg.slot].activeAt), "activeAt is in the (sealed) heartbeat");

    mac.ch.stop();
    // the holder goes offline: after the online window anyone writes (clock moved instead of waiting 2 min)
    web.ch.clock = () => Date.now() + 130_000;
    web.ch.checkYield();
    assert.equal(web.ch.yielding, false);
  } finally { mac.ch.stop(); web.ch.stop(); }
});

for (const backend of ["relay", "firebase"]) {
  test(`${backend}: a send that fails stays visible (outbox, across a restart) and 重发 sends a fresh copy`, { timeout: 20_000 }, async () => {
    const databaseURL = backend === "relay" ? relay.url : fake.url;
    const server = backend === "relay" ? "hosted" : "firebase";
    const cfg = await createGroup({ server, databaseURL, profile: { nick: "甲" } }, deps());
    const cfgB = await joinGroup({ server, databaseURL, secret: cfg.secret, profile: { nick: "乙" } }, deps());
    const offline = (u, init) => (init.method === "PUT" && /\/messages\//.test(u) ? Promise.reject(new TypeError("Failed to fetch")) : undefined);
    const store = createMemoryStore();
    const mk = (fetchImpl) => new GroupChannel({ config: cfg, deviceId: "web-a", store, fetch: fetchImpl, EventSource: makeEventSource(), lock: false, lifecycle: false,
      timing: { ...TIMING, sendRetryMs: 10 } });
    const a = mk(faultyFetch(offline));
    const B = channel(cfgB, "web-b");
    const events = [];
    for (const t of ["sent", "sendOk", "sendFailed", "unsent"]) a.addEventListener(t, (e) => events.push([t, e.detail.msg?.id ?? e.detail.id, e.detail.trouble]));
    let a2 = null;
    try {
      await a.start();
      await B.ch.start();
      await assert.rejects(a.sendText("没网的时候说的话", { to: cfgB.slot }));
      const failedId = events.find(([t]) => t === "sendFailed")?.[1];
      assert.ok(failedId && events[0][0] === "sent" && events[0][1] === failedId, JSON.stringify(events));
      // v0.26: why — never 「网络断开」 while the device is online; 「太挤了」 only on 噜噜中转
      const trouble = events.find(([t]) => t === "sendFailed")[2];
      if (backend === "relay") assert.ok(trouble === "busy" || trouble === "unreachable", trouble);
      else assert.equal(trouble, "unreachable");
      assert.deepEqual(a.outbox.map((m) => [m.id, m.text, m.to]), [[failedId, "没网的时候说的话", cfgB.slot]]);
      assert.equal(store.get("outbox").length, 1, "kept in the store");
      a.stop();

      // restart (network back): the outbox is still there; 重发 = a NEW message (new ts / key), the old one goes
      a2 = mk(fetch);
      const ev2 = [];
      for (const t of ["sent", "sendOk", "unsent"]) a2.addEventListener(t, (e) => ev2.push([t, e.detail.msg?.id ?? e.detail.id]));
      assert.equal(a2.outbox[0]?.id, failedId);
      await a2.start();
      const out = await a2.resend(failedId);
      assert.ok(out && out.id !== failedId, "a fresh copy");
      assert.deepEqual(ev2.map(([t]) => t), ["unsent", "sent", "sendOk"]);
      assert.deepEqual(a2.outbox, []);
      assert.deepEqual(store.get("outbox"), []);
      await waitFor(() => B.events.msgs("text").some((m) => m.text === "没网的时候说的话" && m.to === cfgB.slot && m.id === out.id), { timeout: 8000, what: "the resent text reaches the other member" });
      assert.ok(!B.events.msgs("text").some((m) => m.id === failedId), "the failed copy never existed on the server");
    } finally { a.stop(); a2?.stop(); B.ch.stop(); }
  });
}

test("firebase (own database): messages older than a year are cleaned by a member, once a day; newer ones stay; never on the relay", { timeout: 20_000 }, async () => {
  const cfg = await createGroup({ server: "firebase", databaseURL: fake.url, profile: { nick: "甲" } }, deps());
  const { routingId } = await deriveGroup(cfg.secret);
  const day = 86_400_000, now = Date.now();
  const base = `${fake.url}/groups/${routingId}/messages`;
  // old envelopes as they sit in the database (only the outer ts matters to the cleaner; nothing is opened)
  for (let i = 0; i < 5; i++) {
    await fetch(`${base}/old${i}.json`, { method: "PUT", body: JSON.stringify({ from: "m1", ts: now - 400 * day - i, kind: "sealed", v: 2, p: "m", n: "x", c: "y" }) });
  }
  await fetch(`${base}/young.json`, { method: "PUT", body: JSON.stringify({ from: "m1", ts: now - 300 * day, kind: "sealed", v: 2, p: "m", n: "x", c: "y" }) });
  const store = createMemoryStore();
  const ch = new GroupChannel({ config: cfg, deviceId: "web-a", store, fetch, EventSource: makeEventSource(), lock: false, lifecycle: false,
    timing: { ...TIMING, housekeepAfterMs: 100 } });
  try {
    await ch.start();
    await waitFor(() => Number(store.get("cleanedAt")) > 0, { timeout: 5000, what: "the cleaner ran" });
    const left = await (await fetch(`${base}.json?shallow=true`)).json();
    assert.ok(!Object.keys(left).some((k) => k.startsWith("old")), JSON.stringify(left));
    assert.ok(left.young, "a message younger than a year stays");
    assert.equal(await ch.housekeep(), 0, "at most once a day");
    await sleep(300);
    assert.equal(ch.db.stats.dropped, 0, "the deletions did not reach the record as broken messages");
  } finally { ch.stop(); }

  // on the relay the server does it: a client never sends the cleaning query
  const cfgR = await createGroup({ server: "hosted", databaseURL: relay.url, profile: { nick: "甲" } }, deps());
  const f = faultyFetch();
  const r = new GroupChannel({ config: cfgR, deviceId: "web-a", store: createMemoryStore(), fetch: f, EventSource: makeEventSource(), lock: false, lifecycle: false,
    timing: { ...TIMING, housekeepAfterMs: 50 } });
  try {
    await r.start();
    assert.equal(await r.housekeep(), 0);
    await sleep(300);
    assert.ok(!f.calls.some((c) => /endAt=/.test(c.url)), "no cleaning query on the relay");
  } finally { r.stop(); }
});
