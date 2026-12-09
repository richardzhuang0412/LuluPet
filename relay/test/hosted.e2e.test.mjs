// A hosted pair end to end over HTTP: two devices derive the routing id and key from the same R1 code, talk through
// the relay with sealed envelopes (relay/spec/e2e.mjs), and the relay's database never holds the plaintext.
// Also: the pinned vectors, tampering, and what today's released clients do with an R1 code.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startRelay } from "../node/server.mjs";
import { derive, seal, open, sealMessage, parseHostedCode, formatHostedCode, CODE_ALPHABET } from "../spec/e2e.mjs";
import { normalize, isValid } from "../../web/js/core/paircode.js";
import { makeEventSource, waitFor } from "../../web/tests/net.helpers.mjs";

const vectors = JSON.parse(readFileSync(new URL("../spec/e2e-vectors.json", import.meta.url), "utf8"));
const dir = mkdtempSync(join(tmpdir(), "lulurelay-"));
const db = join(dir, "hosted.sqlite");
let server;
before(async () => { server = await startRelay({ port: 0, db, mode: "hosted", log: () => {} }); });
after(async () => { await server?.close(); rmSync(dir, { recursive: true, force: true }); });

const newSecret = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => CODE_ALPHABET[b & 31]).join("");
const rest = (rid) => {
  const u = (p) => `${server.url}/pairs/${rid}/${p}.json`;
  return {
    get: async (p, q = "") => (await fetch(u(p) + q)).json(),
    put: async (p, v) => (await fetch(u(p), { method: "PUT", body: JSON.stringify(v) })).status,
  };
};

test("vectors: routing id, key and envelopes are what e2e-vectors.json pins (CryptoKit checks the same file)", async () => {
  const k = await derive(vectors.secret);
  assert.equal(k.routingId, vectors.routingId);
  assert.equal(k.keyHex, vectors.keyHex);
  assert.equal(parseHostedCode(vectors.code), vectors.secret);
  for (const c of vectors.cases) {
    assert.deepEqual(await open(k, c.path, c.envelope), c.inner);
    const { n: _n, c: _c, ...outer } = c.envelope;
    const nonce = Uint8Array.from(c.nonceHex.match(/../g), (h) => parseInt(h, 16));
    assert.deepEqual(await seal(k, c.path, outer, c.inner, nonce), c.envelope);
  }
});

test("R1 codes: parsed loosely by new clients, rejected by every released client's validator", () => {
  const s = newSecret();
  const code = formatHostedCode(s);
  assert.match(code, /^R1-[A-Z2-9]{6}-[A-Z2-9]{6}-[A-Z2-9]{6}-[A-Z2-9]{6}$/);
  assert.equal(parseHostedCode(code.toLowerCase().replaceAll("-", " ")), s);
  assert.equal(parseHostedCode(s), null, "a bare 24-char code is a self-hosted code, not a hosted one");
  assert.equal(isValid(normalize(code)), false, "web/Mac/Windows ≤ 0.22: 配对码格式不对");
  assert.equal(isValid(normalize(code).replaceAll("-", "")), false, "even with the dashes removed (\"1\" is not in the alphabet)");
});

test("hosted pair: sealed message over SSE, sealed presence, the relay stores no plaintext", async () => {
  const secret = newSecret();
  const a = await derive(secret);            // lulu's Mac
  const b = await derive(secret);            // lumei's browser, same code
  assert.equal(a.routingId, b.routingId);
  const r = rest(a.routingId);

  // lumei listens like MessageFeed does
  const got = [];
  const ES = makeEventSource();
  const es = new ES(`${server.url}/pairs/${b.routingId}/messages.json?orderBy=%22ts%22&startAt=1`);
  es.addEventListener("put", (ev) => got.push(JSON.parse(ev.data)));
  await waitFor(() => got.length === 1, { what: "initial put" });

  const ts = Date.now();
  const msg = { from: "lulu", kind: "text", text: "秘密：今晚吃火锅 🍲", ts, v: 1, character: "lulu", trip: "deliver" };
  const key = "-OdQ7AbCdEfGhIjKlMnO";
  assert.equal(await r.put(`messages/${key}`, await sealMessage(a, key, msg, "m")), 200);
  await waitFor(() => got.length === 2, { what: "live put" });
  assert.equal(got[1].path, `/${key}`);
  assert.deepEqual(Object.keys(got[1].data).sort(), ["c", "from", "kind", "n", "p", "ts", "v"]);
  assert.deepEqual(await open(b, `messages/${key}`, got[1].data), msg);
  es.close();

  // presence: routing fields in the clear, the rest sealed
  const look = { outfit: "pinkhood", pose: "idle", mode: "couple", character: "lumei", place: { name: "杭州", latitude: 30.27, longitude: 120.16, timezone: "Asia/Shanghai" } };
  const outer = { lastSeen: Date.now(), device: "web-test-device", q: 0 };
  assert.equal(await r.put("presence/lumei", await seal(b, "presence/lumei", outer, look)), 200);
  assert.deepEqual(await open(a, "presence/lumei", await r.get("presence/lumei")), look);

  // eye-drop settings: a sealed leaf
  assert.equal(await r.put("tools/lumei/eyedrops/settings", await seal(b, "tools/lumei/eyedrops/settings", {}, { times: ["09:30"] })), 200);

  // nothing readable on disk (WAL included)
  const disk = ["", "-wal"].map((s) => { try { return readFileSync(db + s); } catch { return Buffer.alloc(0); } });
  const bytes = Buffer.concat(disk);
  for (const secretBit of ["今晚吃火锅", "杭州", "pinkhood", "09:30", secret, a.keyHex]) {
    assert.equal(bytes.includes(Buffer.from(secretBit)), false, `relay database holds ${secretBit}`);
  }
  assert.ok(bytes.includes(Buffer.from(a.routingId)), "(sanity: the database file is the one written)");
});

test("tampering: a moved, edited or foreign envelope does not open", async () => {
  const k = await derive(newSecret());
  const other = await derive(newSecret());
  const msg = { from: "lumei", kind: "poke", ts: 1_765_000_000_000, v: 1 };
  const env = await sealMessage(k, "k1", msg, "m");
  assert.deepEqual(await open(k, "messages/k1", env), msg);
  await assert.rejects(open(k, "messages/k2", env), "moved to another key (replayed as a new message)");
  await assert.rejects(open(k, "messages/k1", { ...env, ts: env.ts + 1 }), "server changed the order field");
  await assert.rejects(open(k, "messages/k1", { ...env, from: "lulu" }), "server flipped the sender");
  await assert.rejects(open(k, "messages/k1", { ...env, p: "0" }), "server changed the push hint");
  await assert.rejects(open(other, "messages/k1", env), "another pair's key");
  await assert.rejects(open({ ...k, routingId: other.routingId }, "messages/k1", env), "spliced into another pair");
  // padding: a poke and a short text are the same size on the wire
  const text = await sealMessage(k, "k3", { from: "lumei", kind: "text", text: "好呀", ts: 1, v: 1 }, "m");
  assert.equal(text.c.length, env.c.length, "kinds / short lengths are not told apart by size");
  const pres = await seal(k, "presence/lulu", { lastSeen: 5 }, { pose: "idle" });
  await assert.rejects(open(k, "presence/lumei", pres), "one seat's presence shown as the other's");
});
