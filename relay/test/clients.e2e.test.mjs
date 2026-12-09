// The real web / Windows client (web/js/net/channel.js, unchanged) against the relay in compat mode: two seats
// pair, see each other online, talk over SSE, answer a reminder, move the shared read cursor; the relay restarts
// on the same SQLite file in the middle and nothing is lost. (The full web/tests net suites also run against the
// relay: `npm run test:clients`, see README.)
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startRelay } from "../node/server.mjs";
import { createChannel } from "../../web/js/net/channel.js";
import { createMemoryStore } from "../../web/js/net/store.js";
import { makeEventSource, waitFor, record, FAST, rest } from "../../web/tests/net.helpers.mjs";
import { generate as generatePairCode } from "./paircode.mjs";

const dir = mkdtempSync(join(tmpdir(), "lulurelay-"));
const db = join(dir, "relay.sqlite");
let server, port;
before(async () => { server = await startRelay({ port: 0, db, mode: "compat", log: () => {} }); port = Number(new URL(server.url).port); });
after(async () => { await server?.close(); rmSync(dir, { recursive: true, force: true }); });

const open = [];
after(() => { for (const ch of open) ch.stop(); });
function device(seat, code, deviceId) {
  const ch = createChannel({
    config: { databaseURL: server.url, pairCode: code, seat }, store: createMemoryStore(), deviceId,
    EventSource: makeEventSource(), timing: { ...FAST, feed: { ...FAST.feed } }, lock: false, lifecycle: false, isHidden: () => false,
  });
  open.push(ch);
  return { ch, log: record(ch) };
}
const connected = (d) => waitFor(() => d.log.of("connection").some((c) => c.state === "connected"), { what: "connected" });

test("two seats pair, talk, answer a reminder and share read cursors through the relay (restart in between)", async () => {
  const code = generatePairCode();
  const lulu = device("lulu", code, "web-lulu-1");
  const lumei = device("lumei", code, "web-lumei-1");
  await lulu.ch.start();
  await lumei.ch.start();
  await connected(lulu);
  await connected(lumei);

  // pairing / presence: each sees the other online
  await waitFor(() => lulu.log.of("partner").some((p) => p.online), { what: "lulu sees lumei online" });
  await waitFor(() => lumei.log.of("partner").some((p) => p.online), { what: "lumei sees lulu online" });

  // a text over SSE
  const hi = lulu.ch.send({ kind: "text", text: "在干嘛～", v: 1 });
  await waitFor(() => lumei.log.of("message").some((m) => m.msg.id === hi.id), { what: "text delivered" });
  const got = lumei.log.of("message").find((m) => m.msg.id === hi.id).msg;
  assert.equal(got.text, "在干嘛～");
  assert.equal(got.from, "lulu");

  // a reminder and its answer (ackOf links them)
  const rem = lumei.ch.send({ kind: "remind", remind: "water", v: 1 });
  await waitFor(() => lulu.log.of("message").some((m) => m.msg.id === rem.id), { what: "reminder delivered" });
  const ack = lulu.ch.send({ kind: "remind", remind: "water", ackOf: rem.id, answer: "now", v: 1 });
  await waitFor(() => lumei.log.of("message").some((m) => m.msg.id === ack.id), { what: "answer delivered" });
  assert.equal(lumei.log.of("message").find((m) => m.msg.id === ack.id).msg.ackOf, rem.id);

  // shared read cursor
  lumei.ch.markRead(got);
  const r = rest(server.url, code);
  await waitFor(async () => (await r.get("read/lumei"))?.ts === got.ts, { what: "read/lumei written" });

  // the relay restarts on the same file while both are connected: they reconnect, nothing is replayed or lost
  await server.close();
  server = await startRelay({ port, db, mode: "compat", log: () => {} });
  await waitFor(() => lumei.log.of("connection").filter((c) => c.state === "connected").length >= 2, { timeout: 8000, what: "lumei reconnected" });
  const after = lulu.ch.send({ kind: "sticker", stickerId: "mwah", v: 1 });
  await waitFor(() => lumei.log.of("message").some((m) => m.msg.id === after.id), { timeout: 8000, what: "sticker after restart" });
  assert.equal(lumei.log.of("message").filter((m) => m.msg.id === hi.id).length, 1, "not replayed");
  const all = await r.get("messages");
  assert.deepEqual(Object.keys(all).sort(), [hi.id, rem.id, ack.id, after.id].sort());

  // signing off shows the seat offline to the partner
  await lulu.ch.signOff();
  await waitFor(() => lumei.log.of("partner").at(-1)?.online === false, { what: "lulu offline" });
});

test("the relay answers like Firebase where the clients look at status codes", async () => {
  const code = generatePairCode();
  const base = `${server.url}/pairs/${code}`;
  assert.equal((await fetch(`${base}/messages.json?orderBy=%22ts%22&startAt=1`)).status, 200);
  assert.equal(await (await fetch(`${base}/messages.json`)).json(), null);
  assert.equal((await fetch(`${base}/presence/lulu.json?orderBy=%22ts%22&startAt=1`)).status, 400, "no index outside messages");
  assert.equal((await fetch(`${server.url}/pairs/not-a-code/presence/lulu.json`)).status, 404, "bad pair id → 数据库地址有误");
  const bad = await fetch(`${base}/messages/k1.json`, { method: "PUT", body: JSON.stringify({ from: "lulu", kind: "text" }) });
  assert.equal(bad.status, 403, "rule failure = Permission denied, like Firebase .validate");
  const far = await fetch(`${base}/messages/k2.json`, { method: "PUT", body: JSON.stringify({ from: "lulu", kind: "text", ts: Date.now() + 2 * 86_400_000 }) });
  assert.equal(far.status, 403, "ts more than a day ahead");
  const long = await fetch(`${base}/messages/k3.json`, { method: "PUT", body: JSON.stringify({ from: "lulu", kind: "text", ts: 1, text: "x".repeat(501) }) });
  assert.equal(long.status, 403, "text over 500");
  const post = await (await fetch(`${base}/messages.json`, { method: "POST", body: JSON.stringify({ from: "lulu", kind: "poke", ts: 5 }) })).json();
  assert.match(post.name, /^[-0-9A-Za-z_]{20}$/);
  assert.deepEqual(await (await fetch(`${base}/messages.json?shallow=true`)).json(), { [post.name]: true });
  assert.equal(await (await fetch(`${base}/presence/lulu/lastSeen.json`)).json(), null);
});
