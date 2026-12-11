// v0.25.1 efficiency (docs/upgrade-compat.md §27): a keep-alive of the same size is ONE row written (the pair's
// bookkeeping row is only rewritten when its size changes or its last write is an hour old), 429s say when to come
// back, preflights are cacheable for a day, and the Worker answers a failing Durable Object with 503 + Retry-After.
import { test } from "node:test";
import assert from "node:assert/strict";
import { local, RID } from "./helpers.mjs";
import { TOUCH_EVERY_MS, RETRY_AFTER_S } from "../core/relay.js";
import { unavailable } from "../worker/src/index.js";

const ENV = { n: "AAAAAAAAAAAAAAAA", c: "Q".repeat(64) };
const P = (path) => `/pairs/${RID}/${path}.json`;

test("presence keep-alives of the same size write one row; the pair row follows size changes and hourly", async () => {
  const { relay, call, clock } = local();
  const writes = () => relay.store.writeStatements;
  assert.equal((await call("PUT", P("presence/lulu"), { lastSeen: clock.t, ...ENV })).status, 200);
  const created = relay.store.pair(RID);
  assert.ok(created, "first write creates the pair row");
  let before = writes();
  clock.t += 55_000;
  assert.equal((await call("PUT", P("presence/lulu"), { lastSeen: clock.t, ...ENV })).status, 200);
  assert.equal(writes() - before, 1, "same size: only the node row");
  assert.equal(relay.store.pair(RID).lastWrite, created.lastWrite);

  before = writes();
  clock.t += 55_000;
  await call("PUT", P("presence/lulu"), { lastSeen: clock.t, ...ENV, c: "Q".repeat(68) });
  assert.equal(writes() - before, 2, "size changed: node + the byte count (bytes stay exact)");
  assert.equal(relay.store.pair(RID).lastWrite, created.lastWrite, "…without moving the indexed last_write");
  const bytes = relay.store.pair(RID).bytes;
  assert.equal(bytes, new TextEncoder().encode(JSON.stringify({ lastSeen: clock.t, ...ENV, c: "Q".repeat(68) })).length);

  before = writes();
  clock.t += TOUCH_EVERY_MS;
  await call("PUT", P("presence/lulu"), { lastSeen: clock.t, ...ENV, c: "Q".repeat(68) });
  assert.equal(writes() - before, 2, "an hour later the last write is refreshed (idle clean-up stays right)");
  assert.equal(relay.store.pair(RID).lastWrite, clock.t);
  assert.equal(relay.metrics().writeStatements, writes(), "the Node server's metrics line counts them");
});

test("idle clean-up stays right with the hourly last_write: a room kept alive is kept, one silent for 180 days goes", async () => {
  const { relay, call, clock } = local();
  const ttl = relay.limits.idleTtlMs;
  for (let i = 0; i < 130; i++) {   // ~2 h of 55 s keep-alives
    await call("PUT", P("presence/lulu"), { lastSeen: clock.t, ...ENV });
    clock.t += 55_000;
  }
  const last = clock.t - 55_000;   // the last keep-alive
  assert.ok(last - relay.store.pair(RID).lastWrite < TOUCH_EVERY_MS, "last_write within an hour of the last write");
  clock.t = last + ttl - TOUCH_EVERY_MS - 1;
  assert.equal(relay.housekeep().pairs, 0, "silent for less than the TTL minus an hour: kept");
  assert.ok(relay.store.pair(RID));
  clock.t = last + ttl + 1;
  assert.equal(relay.housekeep().pairs, 1, "silent for the TTL: deleted (at most an hour early)");
  assert.equal(relay.store.pair(RID), null);
});

test("429 carries Retry-After; CORS preflights may be cached for a day", async () => {
  const { call } = local({ limits: { writesPerMin: 1, writeBurst: 1 } });
  assert.equal((await call("PUT", P("presence/lulu"), { lastSeen: 1, ...ENV })).status, 200);
  const r = await call("PUT", P("presence/lulu"), { lastSeen: 2, ...ENV });
  assert.equal(r.status, 429);
  assert.equal(r.headers.get("retry-after"), String(RETRY_AFTER_S));
  // A page on another origin (web app, Windows app) only sees Retry-After when CORS exposes it (VM test v0.26).
  assert.match(r.headers.get("access-control-expose-headers"), /\bRetry-After\b/);
  const o = await call("OPTIONS", P("presence/lulu"));
  assert.equal(o.status, 204);
  assert.equal(o.headers.get("access-control-max-age"), "86400");
});

test("Worker: a Durable Object that throws becomes 503 + Retry-After (longer when it is over a daily limit)", async () => {
  const busy = unavailable(new Error("Durable Object reset because its code was updated"));
  assert.equal(busy.status, 503);
  assert.equal(busy.headers.get("retry-after"), "60");
  assert.equal(busy.headers.get("access-control-allow-origin"), "*");
  assert.match(busy.headers.get("access-control-expose-headers"), /\bRetry-After\b/);
  const daily = unavailable(new Error("Exceeded allowed rows written in Durable Objects free tier"));
  assert.equal(daily.status, 503);
  assert.equal(daily.headers.get("retry-after"), "1800");
});
