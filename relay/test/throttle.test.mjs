// 429 storms (2026-12 zone analytics: 123k 429s a day, most from Windows 0.25.0 which ignores Retry-After): the
// room's request / write bucket refusals are tagged, the Worker repeats them for 2 s without waking the Durable
// Object, and sockets that are already closing never count against a room's stream cap.
import { test } from "node:test";
import assert from "node:assert/strict";
import { local, RID, fakeSealed } from "./helpers.mjs";
import { THROTTLE_HEADER, RETRY_AFTER_S } from "../core/relay.js";
import worker, { PairRelay } from "../worker/src/index.js";
import { THROTTLE_MEMO_MS } from "../worker/src/isolate.js";

const ENV = { n: "AAAAAAAAAAAAAAAA", c: "Q".repeat(64) };
const P = (path) => `/pairs/${RID}/${path}.json`;

test("only the room's request and write buckets tag their 429 (X-Relay-Throttle); other 429s do not", async () => {
  {
    const { call } = local({ limits: { requestsPerMin: 1, requestBurst: 1 } });
    assert.equal((await call("GET", P("presence"))).status, 200);
    const r = await call("GET", P("presence"));
    assert.equal(r.status, 429);
    assert.equal(r.headers.get(THROTTLE_HEADER), "room");
    assert.equal(r.headers.get("retry-after"), String(RETRY_AFTER_S));
    assert.deepEqual(await r.json(), { error: "Too many requests" }, "same body as before");
  }
  {
    const { call } = local({ limits: { writesPerMin: 1, writeBurst: 1 } });
    assert.equal((await call("PUT", P("presence/lulu"), { lastSeen: 1, ...ENV })).status, 200);
    const r = await call("PUT", P("presence/lulu"), { lastSeen: 2, ...ENV });
    assert.equal(r.status, 429);
    assert.equal(r.headers.get(THROTTLE_HEADER), "writes");
    assert.equal((await call("GET", P("presence"))).status, 200, "reads still served");
  }
  {
    const { call, clock } = local({ limits: { messagesPerMin: 1, messageBurst: 1 } });
    assert.equal((await call("PUT", P("messages/-AAAAAAAAAAAAAAAAAA1"), fakeSealed("lulu", clock.t))).status, 200);
    const r = await call("PUT", P("messages/-AAAAAAAAAAAAAAAAAA2"), fakeSealed("lulu", clock.t + 1));
    assert.equal(r.status, 429);
    assert.equal(r.headers.get(THROTTLE_HEADER), null, "the message bucket must not hold back presence writes");
  }
  {
    const { call } = local({ limits: { maxStreams: 1 } });
    const s = await call("GET", P("presence"), undefined, { accept: "text/event-stream" });
    assert.equal(s.status, 200);
    const r = await call("GET", P("messages"), undefined, { accept: "text/event-stream" });
    assert.equal(r.status, 429);
    assert.equal(r.headers.get(THROTTLE_HEADER), null, "the stream cap must not hold back REST");
    await s.body.cancel();
  }
});

/** The Worker with a fake Durable Object namespace whose object answers with `answer(request)`. */
function fakeEnv(answer) {
  const seen = [];
  return {
    seen,
    env: {
      RELAY_MODE: "hosted",
      PAIRS: {
        idFromName: (n) => n,
        get: (id) => ({ fetch: async (req) => { seen.push(`${id} ${req.method}`); return answer(req, id); } }),
      },
    },
  };
}
const tagged = (scope) => new Response(JSON.stringify({ error: "Too many requests" }), {
  status: 429, headers: { "Retry-After": "30", [THROTTLE_HEADER]: scope },
});

test("the Worker repeats a room / writes refusal for 2 s without waking the object; others pass through", async (t) => {
  let now = 1_765_000_000_000;
  t.mock.method(Date, "now", () => now);
  const ROOM = "b".repeat(32), OTHER = "c".repeat(32);
  let scope = "writes";
  const { env, seen } = fakeEnv((req, id) => (id === ROOM && scope && (scope === "room" || req.method !== "GET")
    ? tagged(scope) : new Response("null", { status: 200 })));
  const go = (method, rid = ROOM) => worker.fetch(new Request(`https://relay.test/pairs/${rid}/presence/lulu.json`,
    { method, body: method === "GET" ? undefined : "{}" }), env);

  assert.equal((await go("PUT")).status, 429);
  assert.equal(seen.length, 1);
  const again = await go("PUT");
  assert.equal(again.status, 429, "repeated by the Worker");
  assert.equal(again.headers.get("retry-after"), "30");
  assert.equal(again.headers.get("access-control-allow-origin"), "*", "a page can still read it");
  assert.equal(seen.length, 1, "…without a Durable Object request");
  assert.equal((await go("GET")).status, 200, "a writes refusal does not hold back reads");
  assert.equal((await go("PUT", OTHER)).status, 200, "nor another room");
  assert.equal(seen.length, 3);

  now += THROTTLE_MEMO_MS;
  scope = null;   // the bucket refilled
  assert.equal((await go("PUT")).status, 200, "after 2 s the object decides again");

  scope = "room";
  assert.equal((await go("GET")).status, 429);
  const n = seen.length;
  assert.equal((await go("GET")).status, 429);
  assert.equal((await go("DELETE")).status, 429, "a room refusal covers writes too");
  assert.equal(seen.length, n, "both answered by the Worker");

  // An untagged 429 (message bucket, stream cap, group slot) is never repeated.
  now += THROTTLE_MEMO_MS;
  scope = null;
  const { env: env2, seen: seen2 } = fakeEnv(() => new Response('{"error":"Too many messages"}', { status: 429, headers: { "Retry-After": "30" } }));
  const go2 = () => worker.fetch(new Request(`https://relay.test/pairs/${"d".repeat(32)}/messages/x.json`, { method: "PUT", body: "{}" }), env2);
  await go2();
  await go2();
  assert.equal(seen2.length, 2);
});

test("the Durable Object counts only open sockets as streams (a closing one never fills the cap)", () => {
  const sock = (readyState, attachment) => ({ readyState, deserializeAttachment: () => attachment, send() {}, close() {} });
  const sockets = [
    sock(1, { segs: ["presence"], q: null }),                 // an SSE bridge, open
    sock(2, { segs: ["messages"], q: null }),                 // closing (peer gone without a handshake)
    sock(3, { segs: ["messages"], q: null }),                 // closed
    sock(1, { ws: 1, root: "pairs", id: RID, subs: [{ id: 1, segs: ["messages"], q: null }], vol: {} }),   // a client socket
    sock(3, { ws: 1, root: "pairs", id: RID, subs: [{ id: 1, segs: ["presence"], q: null }], vol: {} }),
  ];
  const obj = Object.create(PairRelay.prototype);
  obj.ctx = { getWebSockets: () => sockets };
  assert.equal(obj.socketSinks().length, 1);
  assert.equal(obj.clientSockets().length, 1);
});
