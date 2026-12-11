// v0.25.1 efficiency: server back-pressure (core/retry.js + the per-server gate in net/firebase.js) and the presence
// keep-alive policy (net/channel.js). The Mac port should use the same numbers (docs/upgrade-compat.md §27).
import { test } from "node:test";
import assert from "node:assert/strict";
import { RELAY_THROTTLE, holdFor, retryDelay, parseRetryAfter, isDailyLimit, RetryGate, RetryBackoff, jittered, afterHold } from "../js/core/retry.js";
import { createFirebase, FirebaseError, gateFor, MessageFeed } from "../js/net/firebase.js";
import { CHANNEL_TIMING } from "../js/net/channel.js";
import { HEARTBEAT_INTERVAL_S, ONLINE_THRESHOLD_MS } from "../js/core/presence.js";

const mid = () => 0.5;

test("holds (= the Mac's RelayThrottle.hold): 429 → Retry-After or 30 s; daily limit → RA or 30 min, ≥ 10 min; 503 + RA; ≤ 1 h", () => {
  const H = (status, ra, body) => holdFor(status, { retryAfterMs: ra, body });
  assert.equal(H(429, null, '{"error":"Too many requests"}'), 30_000);
  assert.equal(H(429, 5_000, ""), 5_000);
  assert.equal(H(429, 0, ""), 1_000, "at least 1 s");
  assert.equal(H(429, null, "error code: 1027"), 1_800_000, "Cloudflare daily limit");
  assert.equal(H(429, 60_000, "error code: 1027"), 600_000, "daily limit: at least 10 min");
  assert.equal(H(503, null, "Worker exceeded free tier daily request limit"), 1_800_000);
  assert.equal(H(503, 60_000, '{"error":"Relay busy"}'), 60_000, "503 + Retry-After (the Worker's answer)");
  assert.equal(H(503, 1_000, ""), 5_000, "503: at least 5 s");
  assert.equal(H(503, null, ""), null, "503 without Retry-After: no hold, only the loop's own backoff");
  assert.equal(H(500, 30_000, ""), null);
  assert.equal(H(429, 1e9, ""), RELAY_THROTTLE.maxHoldMs, "≤ 1 h");
  assert.ok(isDailyLimit("<title>Error 1027</title>") && isDailyLimit("daily limit") && !isDailyLimit("busy"));
  assert.equal(parseRetryAfter("30"), 30_000);
  assert.equal(parseRetryAfter("soon"), null);
  const now = Date.UTC(2026, 11, 10, 12, 0, 0);
  assert.equal(parseRetryAfter(new Date(now + 120_000).toUTCString(), now), 120_000);
});

test("loop backoff (= RetryBackoff / RelayThrottle.retryDelay): [d/2, d], doubling, 1 min network / 5 min server, after holds", () => {
  const b = new RetryBackoff({ baseMs: 1000, capMs: 3_600_000 });
  assert.equal(b.next(() => 0), 500);
  assert.equal(b.next(() => 1), 2000);
  b.reset();
  for (let i = 0; i < 12; i++) b.next(mid);
  assert.equal(retryDelay(b, { random: () => 1 }), 60_000, "network: at most 1 min");
  assert.equal(retryDelay(b, { serverAnswered: true, random: () => 1 }), 300_000, "server errors: at most 5 min");
  b.reset();
  assert.equal(retryDelay(b, { holdMs: 30_000, random: () => 0 }), 31_000, "never before the hold is over (+1–5 s)");
  assert.equal(jittered(10_000, () => 0), 5_000);
  assert.equal(afterHold(0), 0);
});

test("RetryGate: holds only what holdFor says; never shortened; remembers server trouble for 5 min", () => {
  let t = 0;
  const g = new RetryGate({ now: () => t });
  assert.equal(g.onResponse(500), 0);
  assert.equal(g.blockedFor(), 0, "500: no hold");
  assert.ok(g.serverTrouble());
  assert.equal(g.onResponse(429), 30_000);
  t = 10_000;
  assert.equal(g.blockedFor(), 20_000);
  g.onResponse(429, { body: "error code: 1027" });
  g.onResponse(429, { retryAfter: "5" });
  assert.equal(g.blockedFor(), 1_800_000, "a shorter answer never shortens a longer hold");
  t = 10_000 + 300_001;
  assert.ok(!g.serverTrouble());
});

test("firebase.js: a closed gate fails every request and stream at once (no network) until the wait is over", async () => {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push(`${init.method} ${url}`);
    return calls.length === 1
      ? new Response('{"error":"busy"}', { status: 503, headers: { "Retry-After": "2" } })
      : new Response("{}", { status: 200 });
  };
  let opened = 0;
  class ES { constructor() { opened++; } close() {} addEventListener() {} }
  const fb = createFirebase({ databaseURL: "https://gate-test.example", pairCode: "P", fetch, EventSource: ES });
  await assert.rejects(fb.put("presence/lulu", { lastSeen: 1 }), (e) => e instanceof FirebaseError && e.status === 503 && e.retryInMs > 1000);
  await assert.rejects(fb.get("presence/lumei"), (e) => e.kind === "throttled" && e.retryInMs > 0);
  await assert.rejects(fb.patch("presence/lulu", {}), (e) => e.kind === "throttled");
  assert.throws(() => fb.openEventSource("presence"), (e) => e.kind === "throttled");
  assert.equal(calls.length, 1, "nothing reached the server while it said wait");
  assert.equal(opened, 0);
  assert.ok(fb.retryIn() > 4000 && fb.retryIn() <= 5000, "503 + Retry-After 2 → held 5 s (the minimum)");
  // the page's own sign-off (keepalive) still goes out
  await fb.put("presence/lulu", { lastSeen: 0 }, { keepalive: true });
  assert.equal(calls.length, 2);
  assert.ok(fb.retryIn() > 0, "a hold lasts its time (like the Mac's RelayGate)");
  // one gate per server: another pair on the same relay is held too; another fetch (a test's fake) is not
  assert.equal(gateFor("https://gate-test.example/", fetch), gateFor("https://GATE-test.example", fetch));
  assert.notEqual(gateFor("https://gate-test.example", fetch), gateFor("https://gate-test.example", async () => new Response("{}")));
});

test("firebase.js: writes do not bypass the CORS preflight cache (cache mode only on reads)", async () => {
  const inits = [];
  const fetch = async (url, init) => { inits.push(init); return new Response("null", { status: 200 }); };
  const fb = createFirebase({ databaseURL: "https://cache-test.example", pairCode: "P", fetch });
  await fb.get("presence/lulu");
  await fb.put("presence/lulu", { lastSeen: 1 });
  await fb.patch("presence/lulu", { lastSeen: 2 });
  await fb.del("presence/lulu");
  assert.equal(inits[0].cache, "no-store");
  assert.deepEqual(inits.slice(1).map((i) => i.cache), [undefined, undefined, undefined]);
});

test("MessageFeed: a refused stream waits out the server's back-off before reopening", async () => {
  let t = 0;
  const timers = [];
  const sched = { now: () => t, setTimeout: (fn, ms) => { timers.push({ fn, at: t + ms }); return timers.length; }, clearTimeout: (h) => { if (timers[h - 1]) timers[h - 1].fn = null; } };
  const fb = {
    retryIn: () => 120_000,
    openEventSource: () => { throw new FirebaseError("throttled"); },
    get: async () => { throw new FirebaseError("throttled"); },
  };
  const feed = new MessageFeed({ fb, since: () => 0, onBatch: () => {}, onState: () => {}, sched, timing: {} });
  feed.start();
  await new Promise((r) => setTimeout(r, 10));
  const next = timers.filter((x) => x.fn).map((x) => x.at);
  assert.ok(next.some((at) => at >= 120_000), `reconnect not before the gate: ${next}`);
  feed.stop();
});

test("presence keep-alive: 55 s between beats, inside the 75 s window every receiver uses", () => {
  assert.equal(HEARTBEAT_INTERVAL_S, 55);
  assert.equal(CHANNEL_TIMING.heartbeatMs, 55_000);
  assert.equal(ONLINE_THRESHOLD_MS, 75_000, "receivers' window unchanged (old clients interoperate)");
  // a lost beat is retried at the next seat tick after beatRetryMs: still inside the window
  assert.ok(CHANNEL_TIMING.heartbeatMs + CHANNEL_TIMING.beatRetryMs + CHANNEL_TIMING.seatCheckMs <= ONLINE_THRESHOLD_MS);
  assert.equal(CHANNEL_TIMING.lookBeatMinMs, 30_000, "outfit / pose: ≥ 30 s after the last write");
  assert.ok(CHANNEL_TIMING.urgentBeatGapMs <= 250, "勿扰 / 专注: at once");
});

test("channel: keep-alive every heartbeatMs on its own timer; a change beat restarts it (no extra keep-alive)", async () => {
  const { createChannel } = await import("../js/net/channel.js");
  const { createMemoryStore } = await import("../js/net/store.js");
  const { makeEventSource, faultyFetch, sleep } = await import("./net.helpers.mjs");
  const puts = [];
  const f = faultyFetch((url, init) => {
    if (init.method === "PUT" && url.includes("/presence/")) { puts.push(Date.now()); return new Response("{}", { status: 200 }); }
    if (init.method === "GET") return new Response("null", { status: 200 });
  });
  const ch = createChannel({
    config: { databaseURL: "https://keepalive.example", pairCode: "KEEPALIVETEST0000000000", seat: "lulu" }, store: createMemoryStore(),
    deviceId: "web-k", fetch: f, EventSource: makeEventSource(), lock: false, lifecycle: false, isHidden: () => false,
    timing: { seatCheckMs: 1000, heartbeatMs: 300, partnerPollMs: 60_000, lookBeatMinMs: 0 },
  });
  await ch.start();
  await sleep(1050);
  const n = puts.length;
  assert.ok(n >= 3 && n <= 5, `≈ one beat per 300 ms between 1 s seat ticks: ${n}`);
  const gaps = puts.slice(1).map((t, i) => t - puts[i]);
  assert.ok(gaps.every((g) => g >= 250), `never closer than the keep-alive: ${gaps}`);
  ch.stop();
});

test("channel (= the Mac's beatBackoff): a failing keep-alive is retried after beatRetryMs, then less and less often", async () => {
  // VM test v0.26: a relay answering 503 whose Retry-After the page cannot read (no hold) got a presence PUT every 10 s.
  const { createChannel } = await import("../js/net/channel.js");
  const { createMemoryStore } = await import("../js/net/store.js");
  const { makeEventSource, faultyFetch, sleep } = await import("./net.helpers.mjs");
  const puts = [];
  let down = true;
  const f = faultyFetch((url, init) => {
    if (init.method === "PUT" && url.includes("/presence/")) {
      puts.push(Date.now());
      return down ? new Response('{"error":"busy"}', { status: 503 }) : new Response("{}", { status: 200 });
    }
    if (init.method === "GET") return new Response("null", { status: 200 });
  });
  const ch = createChannel({
    config: { databaseURL: "https://beatbackoff.example", pairCode: "BEATBACKOFFTEST000000000", seat: "lulu" }, store: createMemoryStore(),
    deviceId: "web-b", fetch: f, EventSource: makeEventSource(), lock: false, lifecycle: false, isHidden: () => false,
    timing: { seatCheckMs: 10, heartbeatMs: 1200, beatRetryMs: 100, partnerPollMs: 60_000, lookBeatMinMs: 0 },
  });
  await ch.start();
  try {
    await sleep(1600);
    const failed = puts.length;
    const gaps = puts.slice(1).map((t, i) => t - puts[i]);
    // fixed 100 ms: ~15 tries; doubling from 100 ms (jittered in [d/2, d]) up to the keep-alive: ≤ 6
    assert.ok(failed >= 3 && failed <= 6, `backs off: ${failed} tries, gaps ${gaps}`);
    assert.ok(gaps.at(-1) >= 190, `the gap grows: ${gaps}`);
    down = false;
    await sleep(3000);   // the next try (≤ a keep-alive away) succeeds; after that, one beat per keep-alive
    const after = puts.slice(failed);
    assert.ok(after.length >= 2, `writes again after the server is back: ${after.length}`);
    const okGaps = after.slice(1).map((t, i) => t - after[i]);
    assert.ok(okGaps.every((g) => g >= 1100), `after a success: the keep-alive again, no fast retries: ${okGaps}`);
  } finally {
    ch.stop();
  }
});

test("channel (= PresenceWritePolicy): 勿扰 / 专注 at once, outfit / pose ≥ lookBeatMinMs after the last write, coalesced", async () => {
  const { createChannel } = await import("../js/net/channel.js");
  const { createMemoryStore } = await import("../js/net/store.js");
  const { makeEventSource, faultyFetch, sleep } = await import("./net.helpers.mjs");
  const bodies = [];
  const f = faultyFetch((url, init) => {
    if (init.method === "PUT" && url.includes("/presence/")) { bodies.push(JSON.parse(init.body)); return new Response("{}", { status: 200 }); }
    if (init.method === "GET") return new Response("null", { status: 200 });
  });
  const ch = createChannel({
    config: { databaseURL: "https://lookgap.example", pairCode: "LOOKGAPTEST000000000000", seat: "lulu" }, store: createMemoryStore(),
    deviceId: "web-l", fetch: f, EventSource: makeEventSource(), lock: false, lifecycle: false, isHidden: () => false,
    timing: { seatCheckMs: 60_000, heartbeatMs: 60_000, partnerPollMs: 60_000, lookBeatMinMs: 600, urgentBeatGapMs: 0 },
  });
  await ch.start();
  await sleep(50);
  const n0 = bodies.length;
  assert.ok(n0 >= 1, "the first keep-alive");
  ch.setLook({ pose: "doze" });
  ch.setLook({ outfit: "bear" });
  await sleep(300);
  assert.equal(bodies.length, n0, "a look change waits for the gap after the last write");
  ch.setDnd({ mood: "busy", until: 0 });
  await sleep(50);
  assert.equal(bodies.length, n0 + 1, "勿扰 goes out at once …");
  assert.ok(bodies.at(-1).dnd && bodies.at(-1).outfit === "bear", "… with the pending look change in the same write");
  await sleep(800);
  assert.equal(bodies.length, n0 + 1, "no second write for the look change (coalesced)");
  ch.stop();
});
