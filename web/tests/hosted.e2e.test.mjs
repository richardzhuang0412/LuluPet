// End to end, 噜噜中转: the real web channel (two seats) against the Node relay (relay/node/server.mjs --mode hosted,
// SQLite file on disk) — pairing via an R1 code, presence via the stream, text / sticker / reminder + answer, read
// cursor, history paging, tools, a relay restart, undecryptable envelopes, 「删除我们的数据」, and finally a grep of the
// relay's SQLite files (incl. WAL) for any plaintext, the code or the key. Plus: Mac-format envelopes (the shared
// vectors) open through the web's pair-db.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createChannel } from "../js/net/channel.js";
import { createMemoryStore } from "../js/net/store.js";
import { createPairDb } from "../js/net/pair-db.js";
import { createToolsSync } from "../js/net/tools-sync.js";
import { openHistory, createMemoryBackend, messagesFetcher } from "../js/net/history-db.js";
import { generateHostedCode, parseHostedCode, derive, hkdfBytes, INFO } from "../js/core/e2e.js";
import { validateConfig } from "../js/core/config.js";
import { replyMessage } from "../js/core/remind.js";
import { startRelay, makeEventSource, faultyFetch, waitFor, sleep, record, FAST } from "./net.helpers.mjs";

const VECTORS = JSON.parse(readFileSync(fileURLToPath(new URL("../../relay/spec/e2e-vectors.json", import.meta.url)), "utf8"));

let dir, relay;
before(async () => { dir = mkdtempSync(join(tmpdir(), "lulupet-hosted-")); relay = await startRelay(dir); });
after(async () => { await relay?.stop(); if (dir) rmSync(dir, { recursive: true, force: true }); });

const TIMING = { ...FAST, feed: { ...FAST.feed }, presence: { backoffMinMs: 100, backoffMaxMs: 400, idleTimeoutMs: 10_000 } };
const open = [];
function seatOf(code, seat, { fetch } = {}) {
  const v = validateConfig({ server: "hosted", pairCode: code, seat }, { relayURL: () => relay.url });
  assert.ok(v.ok, v.reason);
  const f = fetch ?? faultyFetch();
  const ch = createChannel({
    config: v.config, store: createMemoryStore(), deviceId: `web-${seat}-` + Math.random().toString(36).slice(2, 8),
    fetch: f, EventSource: makeEventSource(), timing: TIMING, lock: false, lifecycle: false, isHidden: () => false,
  });
  open.push(ch);
  return { ch, config: v.config, log: record(ch), fetch: f };
}
after(() => { for (const ch of open) ch.stop(); });
// Each device holds two streams (messages + presence); the relay caps a pair at 10 (relay/core/limits.js maxStreams).
afterEach(() => { for (const ch of open.splice(0)) ch.stop(); });
const connected = (log) => waitFor(() => log.of("connection").some((c) => c.state === "connected"), { what: "connected" });

/** Raw relay access by routing id (what the server holds). */
async function raw(code) {
  const { routingId } = await derive(parseHostedCode(code));
  const u = (p) => `${relay.url}/pairs/${routingId}/${p}.json`;
  return { routingId, get: async (p) => (await fetch(u(p))).json(), put: (p, v) => fetch(u(p), { method: "PUT", body: JSON.stringify(v) }) };
}

const SECRET_TEXT = "今晚吃火锅吗？暗号 PINEAPPLE-7731";
const PLACE = "苏州暗号城";
const code = generateHostedCode();

test("two seats on one R1 code: presence via the stream, text, sticker, reminder + answer, read cursor", async () => {
  const a = seatOf(code, "lulu");
  const b = seatOf(code, "lumei");
  a.ch.identity = { ...a.ch.identity, place: { name: PLACE, latitude: 31.3, longitude: 120.6, timezone: "Asia/Shanghai" } };
  await a.ch.start();
  await b.ch.start();
  await connected(a.log);
  await connected(b.log);
  // Presence: each sees the other online, with the sealed fields (place) opened.
  await waitFor(() => b.log.of("partner").some((p) => p.online && p.presence?.place?.name === PLACE), { what: "lumei sees lulu (opened place)" });
  await waitFor(() => a.log.of("partner").some((p) => p.online), { what: "lulu sees lumei" });
  // While the stream is live the 10 s / 15 s presence GETs are gone.
  await waitFor(() => a.ch.presenceStream?.live && b.ch.presenceStream?.live, { what: "presence streams live" });
  const before = a.fetch.calls.filter((c) => c.method === "GET" && /\/presence\/\w+\.json/.test(c.url)).length;
  await sleep(600);   // ≥ 4 seat / partner ticks at FAST timing
  assert.equal(a.fetch.calls.filter((c) => c.method === "GET" && /\/presence\/\w+\.json/.test(c.url)).length, before, "no presence polling");
  assert.ok(a.fetch.calls.some((c) => c.method === "PUT" && /\/presence\/lulu\.json/.test(c.url)), "heartbeats still PUT");
  assert.ok(a.fetch.calls.every((c) => !c.url.includes(parseHostedCode(code))), "the code never goes on the wire");

  // Text.
  const t = a.ch.send({ kind: "text", text: SECRET_TEXT, v: 1 });
  await waitFor(() => b.log.of("message").some((m) => m.msg.id === t.id), { what: "text delivered" });
  const got = b.log.of("message").find((m) => m.msg.id === t.id).msg;
  assert.equal(got.text, SECRET_TEXT);
  assert.equal(got.from, "lulu");
  const r = await raw(code);
  const stored = await r.get(`messages/${t.id}`);
  assert.deepEqual(Object.keys(stored).sort(), ["c", "from", "kind", "n", "p", "ts", "v"]);
  assert.equal(stored.kind, "sealed");
  assert.equal(stored.p, "m");
  // Sticker.
  const s = a.ch.send({ kind: "sticker", stickerId: "lulu_heart_secret", v: 1 });
  await waitFor(() => b.log.of("message").some((m) => m.msg.id === s.id && m.msg.stickerId === "lulu_heart_secret"), { what: "sticker" });
  // Reminder + answer.
  const rem = a.ch.send({ kind: "remind", remind: "water", v: 1 });
  await waitFor(() => b.log.of("message").some((m) => m.msg.id === rem.id && m.msg.remind === "water"), { what: "reminder" });
  assert.equal((await r.get(`messages/${rem.id}`)).p, "r");
  const ans = b.ch.send(replyMessage("water", "later", "lumei", rem.id, Date.now()));
  await waitFor(() => a.log.of("message").some((m) => m.msg.id === ans.id && m.msg.ackOf === rem.id && m.msg.answer === "later"), { what: "answer" });
  assert.equal((await r.get(`messages/${ans.id}`)).p, "a");
  // Read cursor: plaintext {ts, device, at} on the relay.
  for (const m of b.log.of("message")) b.ch.markRead(m.msg);
  await waitFor(async () => (await r.get("read/lumei"))?.ts >= rem.ts, { what: "read cursor written" });
  assert.deepEqual(Object.keys(await r.get("read/lumei")).sort(), ["at", "device", "ts"]);
  // Presence on the relay: only lastSeen / device (/ q) in clear.
  const pres = await r.get("presence/lulu");
  assert.deepEqual(Object.keys(pres).filter((k) => !["n", "c"].includes(k)).sort(), ["device", "lastSeen"]);
  // 勿扰 → q appears (the relay can mute pushes), the mood stays sealed.
  a.ch.setDnd({ mood: "secretmood", until: 0 });
  await waitFor(async () => (await r.get("presence/lulu"))?.q === 0, { what: "q written" });
  await waitFor(() => b.log.of("partner").some((p) => p.presence?.dnd?.mood === "secretmood"), { what: "partner sees mood" });
  assert.equal(a.ch.undecryptable + b.ch.undecryptable, 0);
});

test("undecryptable / moved envelopes are dropped and counted, never shown, never thrown", async () => {
  const a = seatOf(code, "lulu");
  const b = seatOf(code, "lumei");
  await a.ch.start(); await b.ch.start();
  await connected(b.log);
  const r = await raw(code);
  const ts = Date.now();
  // Garbage that looks sealed, and a real envelope copied under another key.
  await r.put("messages/-ZZZZZZZZZZZZZZZZZZZ", { from: "lulu", ts, kind: "sealed", v: 2, p: "m", n: "AAAAAAAAAAAAAAAA", c: "Q".repeat(64) });
  const real = a.ch.send({ kind: "text", text: "copied", v: 1 });
  await waitFor(() => b.log.of("message").some((m) => m.msg.id === real.id), { what: "real" });
  await r.put("messages/-YYYYYYYYYYYYYYYYYYY", await r.get(`messages/${real.id}`));
  await waitFor(() => b.ch.undecryptable >= 2, { what: "dropped counted" });
  assert.ok(!b.log.of("message").some((m) => m.msg.id.startsWith("-ZZZ") || m.msg.id.startsWith("-YYY")));
  assert.notEqual(b.ch.state, null);
});

test("history paging on sealed messages, tools sealed, relay restart, then 删除我们的数据", { timeout: 30_000 }, async () => {
  const a = seatOf(code, "lulu");
  const b = seatOf(code, "lumei");
  await a.ch.start(); await b.ch.start();
  await connected(a.log).catch((e) => { throw new Error("a " + JSON.stringify(a.log.of("connection")) + " " + a.fetch.calls.slice(-5).map((c) => c.method + " " + c.url).join(" | ")); });
  await connected(b.log).catch((e) => { throw new Error("b " + JSON.stringify(b.log.of("connection"))); });
  const sent = [];
  for (let i = 0; i < 6; i++) sent.push(a.ch.send({ kind: "text", text: `page ${i} ${SECRET_TEXT}`, v: 1 }));
  await waitFor(() => sent.every((m) => b.log.of("message").some((x) => x.msg.id === m.id)), { what: "batch" });

  // History: backfill from the relay (opened), then page.
  const h = await openHistory({ pairCode: b.config.pairCode, seat: "lumei" }, { backend: createMemoryBackend() });
  await h.backfill(messagesFetcher(b.config));
  const rows = await h.page({ limit: 4 });
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.slice(-2).map((m) => m.text), [`page 4 ${SECRET_TEXT}`, `page 5 ${SECRET_TEXT}`]);
  const older = await h.page({ beforeTs: rows[0].ts, beforeId: rows[0].id, limit: 100 });
  assert.ok(older.some((m) => m.text === `page 0 ${SECRET_TEXT}`), "older page reaches the first of the batch");
  assert.ok([...older, ...rows].every((m) => m.kind !== "sealed"));

  // Tools: eye-drop settings round-trip, leaves sealed on the relay.
  const tools = createToolsSync({ config: a.config, deviceId: "web-lulu-t" });
  await tools.putSettings({ enabled: true, times: ["08:00", "21:30"], notify: true });
  await tools.putDone("2026-12-08", "08:00", { done: 1765000000000 });
  assert.deepEqual((await tools.getSettings()).times, ["08:00", "21:30"]);
  assert.deepEqual(Object.keys(await tools.getDay("2026-12-08")), ["0800"]);
  const r = await raw(code);
  assert.deepEqual(Object.keys(await r.get("tools/lulu/eyedrops/settings")).sort(), ["c", "n"]);

  // Relay restart: a message sent while it is down goes out afterwards (outbox), and arrives once.
  await relay.stop();
  const during = a.ch.send({ kind: "text", text: "sent while the relay was down", v: 1 });
  await sleep(300);
  await relay.restart();
  const seen = (id) => b.log.of("message").filter((m) => m.msg.id === id).length + b.log.of("backlog").flatMap((x) => x.msgs).filter((m) => m.id === id).length;
  await waitFor(() => seen(during.id) === 1, { timeout: 10_000, what: "after restart (live or in the reconnect backlog)" })
    .catch(async (e) => { throw new Error(JSON.stringify({ b: b.log.of("connection").slice(-4), a: a.log.of("connection").slice(-4), pending: a.ch.pending.length, stored: !!(await r.get(`messages/${during.id}`)), last: b.fetch.calls.slice(-3).map((c) => c.method + " " + c.url.slice(-60)) })); });
  await waitFor(() => b.log.of("partner").at(-1)?.online, { what: "presence back" });

  // 删除我们的数据: the whole pair goes; a still-running seat writes its presence again (as the dialog says).
  // The deleting tab leaves the pair right away (app.js leaveRelay: channel.stop(), config removed, reload).
  await createPairDb(b.config).delPair();
  b.ch.stop();
  assert.equal(await r.get("messages"), null);
  assert.equal(await r.get("tools"), null);
  await waitFor(async () => (await r.get("presence/lulu"))?.lastSeen > 0, { timeout: 5000, what: "presence written again" });
  assert.equal(await r.get("messages"), null, "deleted messages are not resent");
  await sleep(1000);   // > 3 heartbeats at FAST timing
  assert.equal(await r.get("presence/lumei"), null, "the deleting seat, once stopped, writes nothing (no heartbeat, no sign-off)");
});

test("interop: the Mac's envelopes (shared vectors) open through pair-db as a self-hosted payload would read", async () => {
  // The vectors are what CryptoKit produces (relay/spec/check_vectors.swift); pair-db must read them as plain JSON.
  const keys = await derive(VECTORS.secret);
  assert.equal(keys.routingId, VECTORS.routingId);
  const { openAt } = await import("../js/net/pair-db.js");
  for (const c of VECTORS.cases) {
    const got = await openAt(keys, c.path, c.envelope);
    if (c.path.startsWith("presence/")) assert.deepEqual(got, { ...c.inner, lastSeen: c.envelope.lastSeen, device: c.envelope.device });
    else assert.deepEqual(got, c.inner);
  }
  // And a web channel on the vectors' code receives the Mac-sealed message from the relay.
  const vcode = VECTORS.code;
  const b = seatOf(vcode, "lumei");
  const r = await raw(vcode);
  const msg = VECTORS.cases[0];
  const fresh = { ...msg.envelope };   // ts 1765000000000 is in the past: within the stream's startAt window from 0
  await r.put(msg.path, fresh);
  await b.ch.start();
  await waitFor(() => b.log.of("backlog").some((x) => x.msgs.some((m) => m.text === msg.inner.text))
    || b.log.of("message").some((x) => x.msg.text === msg.inner.text), { what: "Mac-sealed message received" });
  await createPairDb(b.config).delPair();
});

test("the relay's SQLite files (db + WAL) hold no plaintext, no code, no key", async () => {
  for (const ch of open) ch.stop();
  // Positive control: something the relay is meant to store in clear (a read cursor's device) must be found.
  const canary = await raw(generateHostedCode());
  await canary.put("read/lulu", { ts: 1, device: "web-canary-4242", at: 2 });
  await sleep(200);
  const files = readdirSync(dir).filter((f) => f.startsWith("relay.sqlite"));
  assert.ok(files.includes("relay.sqlite"));
  assert.ok(files.includes("relay.sqlite-wal"), "the WAL is grepped too (relay still running)");
  const blob = Buffer.concat(files.map((f) => readFileSync(join(dir, f))));
  assert.ok(blob.length > 0);
  const secret = parseHostedCode(code);
  const keyHex = Buffer.from(await hkdfBytes(secret, INFO.e2e, 32)).toString("hex");
  const keyRaw = Buffer.from(keyHex, "hex");
  const needles = [SECRET_TEXT, "PINEAPPLE-7731", "火锅", PLACE, "secretmood", "lulu_heart_secret", "sent while the relay was down",
    "21:30", "page 3", secret, code, keyHex, "copied"];
  for (const n of needles) assert.equal(blob.includes(Buffer.from(n, "utf8")), false, `found ${JSON.stringify(n)} in ${files.join(", ")}`);
  assert.equal(blob.includes(keyRaw), false, "raw key bytes");
  assert.ok(blob.includes(Buffer.from("web-canary-4242")), "positive control: plaintext the relay stores is visible to this grep");
});
