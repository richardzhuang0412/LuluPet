// 噜噜中转 crypto + wire format (design/hosted/DESIGN.md §1–§2): web/js/core/e2e.js and hosted.js against the shared
// vectors in relay/spec/e2e-vectors.json (the Mac's CryptoKit port checks the same file), plus pair-db.js's
// seal / open table, tampering, padding and "no key material is ever logged".
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as E from "../js/core/e2e.js";
import * as H from "../js/core/hosted.js";
import { isValid as oldIsValid, normalize as oldNormalize } from "../js/core/paircode.js";
import { validateConfig, storedConfig, parseStoredConfig } from "../js/core/config.js";
import { openAt, sealAt } from "../js/net/pair-db.js";

const SPEC = fileURLToPath(new URL("../../relay/spec/", import.meta.url));
const V = JSON.parse(readFileSync(SPEC + "e2e-vectors.json", "utf8"));
const EXTRA_PATH = SPEC + "vectors-web-extra.json";
const EXTRA = existsSync(EXTRA_PATH) ? JSON.parse(readFileSync(EXTRA_PATH, "utf8")) : null;
const fromHex = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const keysOf = async (v = V) => E.derive(v.secret);

test("code: parse / format / stored form; vector code; old apps reject R1 codes", () => {
  assert.equal(E.parseHostedCode(V.code), V.secret);
  assert.equal(E.parseHostedCode(V.code.toLowerCase().replace(/-/g, " ")), V.secret, "case / spaces / dashes don't matter");
  assert.equal(E.formatHostedCode(V.secret), V.code);
  assert.equal(E.storedHostedCode(V.secret), "R1" + V.secret);
  assert.equal(E.parseHostedCode("R1" + V.secret), V.secret);
  assert.equal(E.parseHostedCode(V.secret), null, "a 24-char self-hosted code is not a hosted code");
  assert.equal(E.parseHostedCode("R1-" + V.secret.slice(1)), null, "23 chars");
  assert.equal(E.parseHostedCode("R1-" + V.secret.slice(1) + "0"), null, "0 is not in the alphabet");
  assert.equal(E.parseHostedCode(null), null);
  // Released web / Windows (and Mac ≤ 0.22) only know 24-char codes: the R1 form, with or without dashes, is invalid.
  assert.equal(oldIsValid(oldNormalize(V.code)), false);
  assert.equal(oldIsValid(oldNormalize(V.code.replace(/-/g, ""))), false);
});

test("code: generate uses the CSPRNG, 24 alphabet chars, no bias, different every time", () => {
  const seen = new Set();
  const counts = new Map();
  for (let i = 0; i < 400; i++) {
    const c = E.generateHostedCode();
    assert.match(c, /^R1(-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}){4}$/);
    const s = E.parseHostedCode(c);
    assert.ok(s);
    seen.add(s);
    for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  assert.equal(seen.size, 400);
  assert.equal(counts.size, 32, "every alphabet char shows up");
  // Byte → char is b & 31: all 256 byte values map evenly onto the 32 chars.
  const all = E.generateHostedCode((n) => Uint8Array.from({ length: n }, (_, i) => i * 11));
  assert.equal(E.parseHostedCode(all).length, 24);
  const src = readFileSync(fileURLToPath(new URL("../js/core/e2e.js", import.meta.url)), "utf8");
  assert.match(src, /crypto\.getRandomValues/);
  assert.doesNotMatch(src, /Math\.random/);
});

test("KDF: routing id and key bytes match the vectors; the key is a non-extractable AES-GCM key", async () => {
  const k = await keysOf();
  assert.equal(k.routingId, V.routingId);
  assert.match(k.routingId, /^[a-z2-7]{32}$/);
  assert.equal(hex(await E.hkdfBytes(V.secret, E.INFO.e2e, 32)), V.keyHex);
  assert.equal(k.key.extractable, false);
  assert.equal(k.key.algorithm.name, "AES-GCM");
  assert.equal(k.key.algorithm.length, 256);
  await assert.rejects(crypto.subtle.exportKey("raw", k.key));
  await assert.rejects(E.derive("SHORT"));
});

test("seal: every vector byte for byte (message, presence, tools), and opens back", async () => {
  const k = await keysOf();
  for (const c of V.cases) {
    const { n, c: _c, ...outer } = c.envelope;
    assert.equal(E.canonical(outer), c.aadOuter, c.path);
    const env = await E.seal(k, c.path, outer, c.inner, fromHex(c.nonceHex));
    assert.equal(JSON.stringify(env), JSON.stringify(c.envelope), c.path);
    assert.deepEqual(await E.open(k, c.path, c.envelope), c.inner, c.path);
  }
  // The message case through sealMessage (outer built from the message + push hint).
  const m = V.cases[0];
  const env = await E.sealMessage(k, m.path.split("/")[1], m.inner, H.pushHint(m.inner), fromHex(m.nonceHex));
  assert.equal(JSON.stringify(env), JSON.stringify(m.envelope));
  // The presence case through splitPresence (what pair-db writes): same outer, same envelope.
  const p = V.cases[1];
  const body = { lastSeen: p.envelope.lastSeen, device: p.envelope.device, ...p.inner };
  const { outer, inner } = H.splitPresence(body);
  assert.equal(E.canonical(outer), p.aadOuter);
  assert.equal(JSON.stringify(await E.seal(k, p.path, outer, inner, fromHex(p.nonceHex))), JSON.stringify(p.envelope));
});

test("extra vectors (relay/spec/vectors-web-extra.json), when present", { skip: !EXTRA }, async () => {
  // The relay's reference implementation (relay/spec/e2e.mjs) must agree too: same routing id, envelopes open.
  const ref = await import(new URL("../../relay/spec/e2e.mjs", import.meta.url).href);
  for (const v of EXTRA.sets ?? []) {
    assert.equal(E.parseHostedCode(v.code), v.secret);
    const k = await E.derive(v.secret);
    const rk = await ref.derive(v.secret);
    assert.equal(k.routingId, v.routingId);
    assert.equal(rk.routingId, v.routingId);
    for (const c of v.cases) {
      const { n, c: _c, ...outer } = c.envelope;
      assert.equal(E.canonical(outer), c.aadOuter, c.path);
      const env = await E.seal(k, c.path, outer, c.inner, fromHex(c.nonceHex));
      assert.equal(JSON.stringify(env), JSON.stringify(c.envelope), c.path);
      assert.deepEqual(await E.open(k, c.path, c.envelope), c.inner);
      assert.deepEqual(await ref.open(rk, c.path, c.envelope), c.inner, `reference open ${c.path}`);
      // What the client had → what goes on the wire (push hint, presence split).
      if (c.path.startsWith("messages/")) assert.equal(H.pushHint(c.body), c.envelope.p ?? "0", c.path);
      if (c.path.startsWith("presence/")) assert.deepEqual(H.splitPresence(c.body), { outer, inner: c.inner }, c.path);
    }
  }
});

test("tampering: another path / pair / outer field / byte → open throws; pair-db drops and counts", async () => {
  const k = await keysOf();
  const [msg, pres, tool] = V.cases;
  const bad = [
    [msg.path.replace("AbC", "XyZ"), msg.envelope],
    [msg.path, { ...msg.envelope, ts: msg.envelope.ts + 1 }],
    [msg.path, { ...msg.envelope, from: "lumei" }],
    [msg.path, { ...msg.envelope, p: "0" }],
    [msg.path, { ...msg.envelope, c: msg.envelope.c.slice(0, -2) + (msg.envelope.c.endsWith("AA") ? "BA" : "AA") }],
    ["presence/lulu", pres.envelope],
    [pres.path, { ...pres.envelope, lastSeen: 1 }],
    [pres.path, { ...pres.envelope, device: "web-other" }],
    ["tools/lulu/eyedrops/settings", tool.envelope],
  ];
  for (const [path, env] of bad) await assert.rejects(E.open(k, path, env), path);
  const other = await E.derive("ABCDEFGHJKLMNPQRSTUVWXYZ");
  await assert.rejects(E.open(other, msg.path, msg.envelope), "another pair's key");
  await assert.rejects(E.open({ ...k, routingId: other.routingId }, msg.path, msg.envelope), "another routing id");
  // Inner from / ts must equal the outer ones.
  const lie = await E.seal(k, "messages/k1", { from: "lulu", ts: 5, kind: "sealed", v: 2 }, { from: "lumei", ts: 5, kind: "text" });
  await assert.rejects(E.open(k, "messages/k1", lie));

  const stats = { dropped: 0 };
  const key = msg.path.split("/")[1];
  const children = { [key]: msg.envelope, moved: msg.envelope, plain: { from: "lulu", ts: 1, kind: "text", text: "hi" } };
  assert.deepEqual(await openAt(k, "messages", children, stats), { [key]: msg.inner });
  assert.equal(stats.dropped, 2);
  assert.equal(await openAt(k, "messages/moved", msg.envelope, stats), null);
  // Presence that does not open = its plaintext part only.
  assert.deepEqual(await openAt(k, "presence/lulu", pres.envelope, stats), { lastSeen: pres.envelope.lastSeen, device: pres.envelope.device });
  assert.deepEqual(await openAt(k, "presence", { lumei: pres.envelope }, stats), { lumei: { ...pres.inner, lastSeen: pres.envelope.lastSeen, device: pres.envelope.device } });
  // Tools: leaves open at their own path; a moved or plaintext leaf is left out.
  assert.deepEqual(await openAt(k, "tools/lumei/eyedrops", { settings: tool.envelope, days: { "2026-12-08": { "0800": tool.envelope } }, x: 3 }, stats),
    { settings: tool.inner, days: { "2026-12-08": {} } });
  assert.equal(stats.dropped, 5);
  // read / devices / push stay plaintext.
  assert.deepEqual(await openAt(k, "read/lulu", { ts: 1, device: "web-a", at: 2 }), { ts: 1, device: "web-a", at: 2 });
});

test("pair-db sealAt: message / presence / tools / patch / plaintext sections round-trip through openAt", async () => {
  const k = await keysOf();
  const msg = { from: "lumei", kind: "remind", remind: "water", ts: 1765000000123, v: 1, character: "lumei", trip: "local" };
  const env = await sealAt(k, "messages/-Abc", msg);
  assert.deepEqual(Object.keys(env), ["from", "ts", "kind", "v", "p", "n", "c"]);
  assert.deepEqual({ ...env, n: 0, c: 0 }, { from: "lumei", ts: msg.ts, kind: "sealed", v: 2, p: "r", n: 0, c: 0 });
  assert.match(env.n, /^[A-Za-z0-9_-]{16}$/);
  assert.equal(E.unb64url(env.c).length, 128 + 16, "padded to the 128 bucket + tag");
  assert.deepEqual(await openAt(k, "messages/-Abc", env), msg);

  const hb = { lastSeen: 1765000000999, character: "lulu", mode: "couple", device: "web-1", client: "web", outfit: "classic", pose: "idle",
    dnd: { mood: "busy", until: 1765000900000 }, place: { name: "上海", latitude: 31.23, longitude: 121.47, timezone: "Asia/Shanghai" } };
  const penv = await sealAt(k, "presence/lulu", hb);
  assert.deepEqual(Object.keys(penv).sort(), ["c", "device", "lastSeen", "n", "q"]);
  assert.equal(penv.q, 1765000900000);
  assert.doesNotMatch(JSON.stringify(penv), /上海|busy|classic|couple/);
  assert.deepEqual(await openAt(k, "presence/lulu", penv), hb);
  const off = await sealAt(k, "presence/lulu", { lastSeen: 0, character: "lulu", device: "web-1", client: "web" });
  assert.equal("q" in off, false, "no 勿扰 / 专注 → no q");

  const leaf = { done: 1765000000000, device: "web-1" };
  const tenv = await sealAt(k, "tools/lulu/eyedrops/days/2026-12-08/0800", leaf);
  assert.deepEqual(Object.keys(tenv), ["n", "c"]);
  assert.deepEqual(await openAt(k, "tools/lulu/eyedrops/days/2026-12-08", { "0800": tenv }), { "0800": leaf });

  const patch = await sealAt(k, "messages", { "-A": msg, "-B": null }, { patch: true });
  assert.equal(patch["-B"], null);
  assert.deepEqual(await openAt(k, "messages/-A", patch["-A"]), msg);
  assert.deepEqual(await sealAt(k, "read/lulu", { ts: 5, device: "web-1", at: 6 }), { ts: 5, device: "web-1", at: 6 });
});

test("padding buckets: 128 … 4096, longer is not padded", () => {
  for (const [len, want] of [[0, 128], [128, 128], [129, 256], [1000, 1024], [4096, 4096], [4097, 4097]]) {
    const p = E.padded("x".repeat(len));
    assert.equal(p.length, want, String(len));
    assert.ok(p.slice(len).every((b) => b === 0x20));
  }
  assert.equal(E.padded("吃").length, 128, "bytes, not UTF-16 units");
  assert.throws(() => E.canonical({ device: "has space" }));
  assert.throws(() => E.canonical({ x: 1.5 }));
});

test("push hint and quiet-until", () => {
  const P = H.pushHint;
  assert.equal(P({ kind: "text", text: "hi" }), "m");
  assert.equal(P({ kind: "sticker", stickerId: "x" }), "m");
  assert.equal(P({ kind: "poke" }), "m");
  assert.equal(P({ kind: "visit" }), "m");
  assert.equal(P({ kind: "remind", remind: "water" }), "r");
  assert.equal(P({ kind: "remind", remind: "stand.later", ackOf: "-K" }), "a");
  assert.equal(P({ kind: "remind", remind: "water", ackOf: "-K" }), "a");
  assert.equal(P({ kind: "remind", remind: "nap" }), "0");
  assert.equal(P({ kind: "hug" }), "0");
  assert.equal(H.quietUntil({}), undefined);
  assert.equal(H.quietUntil({ dnd: { mood: "x", until: 0 } }), 0);
  assert.equal(H.quietUntil({ dnd: { mood: "x", until: 5 }, focus: { phase: "focus", until: 9 } }), 9);
  assert.equal(H.quietUntil({ dnd: { mood: "x", until: 0 }, focus: { phase: "focus", until: 9 } }), 0);
});

test("relay URL: the real constant, dev override only from storage (local or https), never from the URL", () => {
  assert.equal(H.RELAY_URL, "https://relay.richzlulupet.com");
  assert.equal(H.relayIsPlaceholder(H.RELAY_URL), false);
  assert.equal(H.relayIsPlaceholder("https://relay.example.invalid"), true);
  const st = (v) => ({ getItem: (k) => (k === H.DEV_RELAY_KEY ? v : null) });
  assert.equal(H.relayURLFrom(st(null)), H.RELAY_URL);
  assert.equal(H.relayURLFrom(st("http://127.0.0.1:8787/")), "http://127.0.0.1:8787");
  assert.equal(H.relayURLFrom(st("https://relay.test")), "https://relay.test");
  assert.equal(H.relayURLFrom(st("http://evil.example")), H.RELAY_URL);
  assert.equal(H.relayURLFrom(st("javascript:alert(1)")), H.RELAY_URL);
  assert.equal(H.relayURLFrom({ getItem() { throw new Error("blocked"); } }), H.RELAY_URL);
  assert.equal(H.relayURLFrom(undefined), H.RELAY_URL);
  // The page (and Windows, which serves the same index.html) may connect to exactly this origin.
  const html = readFileSync(fileURLToPath(new URL("../index.html", import.meta.url)), "utf8");
  const connect = /connect-src ([^;]+);/.exec(html)[1].split(/\s+/);
  assert.ok(connect.includes(H.RELAY_URL), "CSP connect-src has the relay origin");
  for (const f of ["../js/ui/deps.js", "../js/core/hosted.js", "../js/ui/setup.js"]) {
    const src = readFileSync(fileURLToPath(new URL(f, import.meta.url)), "utf8");
    assert.doesNotMatch(src, /params\.get\(["']relay/, f);
  }
});

test("config: hosted stored shape ↔ normalized; self-hosted unchanged; version gate", () => {
  const relay = () => "http://127.0.0.1:9";
  const r = validateConfig({ server: "hosted", pairCode: V.code, seat: "lumei" }, { relayURL: relay });
  assert.deepEqual(r, { ok: true, config: { server: "hosted", databaseURL: "http://127.0.0.1:9", pairCode: "R1" + V.secret, seat: "lumei" } });
  assert.deepEqual(storedConfig(r.config), { server: "hosted", pairCode: "R1" + V.secret, seat: "lumei" });
  assert.equal(validateConfig({ server: "hosted", pairCode: V.secret, seat: "lulu" }).ok, false);
  assert.equal(validateConfig({ server: "hosted", pairCode: V.code, seat: "x" }).ok, false);
  assert.equal(parseStoredConfig(JSON.stringify({ server: "hosted", pairCode: V.code, seat: "lulu" })).databaseURL, H.RELAY_URL);
  const self = { databaseURL: "https://demo-default-rtdb.firebaseio.com", pairCode: "ABCDEFGHJKLMNPQRSTUVWXYZ", seat: "lulu" };
  assert.deepEqual(validateConfig(self), { ok: true, config: self });
  assert.deepEqual(storedConfig(self), self);
  assert.equal(validateConfig({ ...self, pairCode: V.code }).ok, false, "an R1 code in the self-hosted form is refused");

  assert.equal(H.partnerTooOld({ app: "0.22.1" }), true);
  assert.equal(H.partnerTooOld({ app: "0.23.0" }), false);
  assert.equal(H.partnerTooOld({ app: "1.0" }), false);
  assert.equal(H.partnerTooOld({ client: "web" }), false, "web clients don't write app");
  assert.equal(H.partnerTooOld(null), false);
});

test("no key material is ever logged, and the crypto / net modules never call console", async () => {
  const said = [];
  const orig = {};
  for (const m of ["log", "info", "warn", "error", "debug", "trace"]) {
    orig[m] = console[m];
    console[m] = (...a) => said.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x) ?? String(x))).join(" "));
  }
  try {
    const k = await keysOf();
    for (const c of V.cases) {
      await E.open(k, c.path, c.envelope);
      await E.open(k, c.path + "x", c.envelope).catch((e) => said.push(String(e?.message), String(e?.stack)));
      await openAt(k, c.path, c.envelope);
      await openAt(k, "messages/zz", c.envelope);
    }
    await E.derive("x").catch((e) => said.push(String(e?.message)));
  } finally {
    Object.assign(console, orig);
  }
  const text = said.join("\n");
  for (const secret of [V.secret, V.keyHex, V.code, V.keyHex.slice(0, 16)]) assert.equal(text.includes(secret), false);
  for (const f of ["../js/core/e2e.js", "../js/core/hosted.js", "../js/net/pair-db.js", "../js/net/presence-stream.js"]) {
    const src = readFileSync(fileURLToPath(new URL(f, import.meta.url)), "utf8");
    assert.doesNotMatch(src, /console\./, f);
    assert.doesNotMatch(src, /exportKey/, f);
  }
});
