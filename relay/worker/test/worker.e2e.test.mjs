// The Cloudflare adapter run locally (`wrangler dev --local`, Miniflare / workerd on 127.0.0.1; no account, no
// deploy): the real web channel talks through Worker → Durable Object (SQLite) with SSE held by the Worker over a
// hibernatable WebSocket; and a hosted (sealed) message goes through the hosted-mode Worker.
// Needs `npm install` in relay/ (wrangler is a pinned devDependency). Skipped when wrangler is not installed.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createChannel } from "../../../web/js/net/channel.js";
import { createMemoryStore } from "../../../web/js/net/store.js";
import { makeEventSource, waitFor, record, FAST, freePort } from "../../../web/tests/net.helpers.mjs";
import { generate as generatePairCode } from "../../test/paircode.mjs";
import { derive, sealMessage, open, CODE_ALPHABET } from "../../spec/e2e.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const RELAY = join(HERE, "../..");
const WRANGLER = join(RELAY, "node_modules/.bin/wrangler");
const skip = !existsSync(WRANGLER) && "wrangler not installed (npm install in relay/)";
const tmp = mkdtempSync(join(tmpdir(), "lulurelay-wrangler-"));
const procs = [];

async function startWorker(mode) {
  const port = await freePort();
  const config = join(HERE, "../wrangler.toml");
  if (!existsSync(config)) copyFileSync(join(HERE, "../wrangler.toml.template"), config);
  const proc = spawn(WRANGLER, ["dev", "--local", "-c", config, "--ip", "127.0.0.1", "--port", String(port),
    "--inspector-port", String(await freePort()), "--var", `RELAY_MODE:${mode}`, "--persist-to", join(tmp, mode)], {
    cwd: RELAY, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", XDG_CONFIG_HOME: join(tmp, "xdg"), CI: "1", NO_COLOR: "1" },
  });
  procs.push(proc);
  let out = "";
  proc.stdout.on("data", (d) => { out += d; });
  proc.stderr.on("data", (d) => { out += d; });
  const url = `http://127.0.0.1:${port}`;
  await waitFor(async () => { try { return (await fetch(url + "/_relay/health")).ok; } catch { return false; } },
    { timeout: 60_000, step: 250, what: `wrangler dev (${mode}): ${out.slice(-400)}` });
  return url;
}

let compatURL, hostedURL;
before(async () => {
  if (skip) return;
  compatURL = await startWorker("compat");
  hostedURL = await startWorker("hosted");
});
const channels = [];
after(async () => {
  for (const ch of channels) ch.stop();
  for (const p of procs) {
    p.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 500));
    if (p.exitCode === null) p.kill("SIGKILL");
  }
  rmSync(tmp, { recursive: true, force: true });
});

function device(url, seat, code) {
  const ch = createChannel({
    config: { databaseURL: url, pairCode: code, seat }, store: createMemoryStore(), deviceId: `web-${seat}-wrk`,
    EventSource: makeEventSource(), timing: { ...FAST, feed: { ...FAST.feed } }, lock: false, lifecycle: false, isHidden: () => false,
  });
  channels.push(ch);
  return { ch, log: record(ch) };
}

test("worker (compat): two seats pair, talk over SSE, answer a reminder, share the read cursor", { skip }, async () => {
  const code = generatePairCode();
  const lulu = device(compatURL, "lulu", code);
  const lumei = device(compatURL, "lumei", code);
  await lulu.ch.start();
  await lumei.ch.start();
  for (const d of [lulu, lumei]) await waitFor(() => d.log.of("connection").some((c) => c.state === "connected"), { what: "connected" });
  await waitFor(() => lumei.log.of("partner").some((p) => p.online), { what: "partner online" });
  const hi = lulu.ch.send({ kind: "text", text: "你好呀", v: 1 });
  await waitFor(() => lumei.log.of("message").some((m) => m.msg.id === hi.id), { what: "text over the worker" });
  const rem = lumei.ch.send({ kind: "remind", remind: "stand", v: 1 });
  await waitFor(() => lulu.log.of("message").some((m) => m.msg.id === rem.id), { what: "reminder" });
  const ack = lulu.ch.send({ kind: "remind", remind: "stand", ackOf: rem.id, answer: "now", v: 1 });
  await waitFor(() => lumei.log.of("message").some((m) => m.msg.id === ack.id), { what: "answer" });
  const got = lumei.log.of("message").find((m) => m.msg.id === hi.id).msg;
  lumei.ch.markRead(got);
  await waitFor(async () => (await (await fetch(`${compatURL}/pairs/${code}/read/lumei.json`)).json())?.ts === got.ts, { what: "read cursor" });
  assert.equal((await fetch(`${compatURL}/pairs/${code}/messages/x.json`, { method: "PUT", body: '{"from":"lulu"}' })).status, 403, "rules run in the object");
});

test("worker (hosted): a sealed message through Worker → Durable Object → SSE; plaintext refused; delete", { skip }, async () => {
  const secret = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => CODE_ALPHABET[b & 31]).join("");
  const k = await derive(secret);
  const base = `${hostedURL}/pairs/${k.routingId}`;
  const got = [];
  const ES = makeEventSource();
  const es = new ES(`${base}/messages.json?orderBy=%22ts%22&startAt=1`);
  es.addEventListener("put", (e) => got.push(JSON.parse(e.data)));
  await waitFor(() => got.length === 1, { timeout: 10_000, what: "snapshot" });
  const msg = { from: "lumei", kind: "sticker", stickerId: "mwah", ts: Date.now(), v: 1 };
  const res = await fetch(`${base}/messages/k1.json`, { method: "PUT", body: JSON.stringify(await sealMessage(k, "k1", msg, "m")) });
  assert.equal(res.status, 200);
  await waitFor(() => got.length === 2, { timeout: 10_000, what: "live sealed put" });
  assert.deepEqual(await open(k, "messages/k1", got[1].data), msg);
  const plain = await fetch(`${base}/messages/k2.json`, { method: "PUT", body: JSON.stringify(msg) });
  assert.equal(plain.status, 403, "plaintext refused");
  assert.equal((await fetch(`${hostedURL}/pairs/ABCDEFGHJKLMNPQRSTUVWXYZ/messages.json`)).status, 404, "pair codes are not routing ids");
  assert.equal((await fetch(`${base}.json`, { method: "DELETE" })).status, 200);
  assert.equal(await (await fetch(`${base}/messages.json`)).json(), null);
  es.close();
});

test("worker (hosted): a group in its own Durable Object — slot claims, presence stream with room position, isolation, delete", { skip }, async () => {
  const { deriveGroup, generateGroupSecret, claimSlot, newClaimKey, sealMember, sealRoom, sealPresence, openGroup } = await import("../../spec/group-e2e.mjs");
  const g = await deriveGroup(generateGroupSecret());
  const base = `${hostedURL}/groups/${g.routingId}`;
  const rec = (k) => (slot) => sealMember(g, slot, { k, at: Date.now(), nick: "w" });
  const slots = await Promise.all([1, 2, 3].map(() => claimSlot(fetch, base, rec(newClaimKey()))));
  assert.deepEqual(slots.sort(), ["m1", "m2", "m3"], "conditional claims inside the object");
  const got = [];
  const ES = makeEventSource();
  const es = new ES(`${base}/presence.json`);
  es.addEventListener("put", (e) => got.push(JSON.parse(e.data)));
  es.addEventListener("patch", (e) => got.push(JSON.parse(e.data)));
  await waitFor(() => got.length === 1, { timeout: 10_000, what: "snapshot" });
  await fetch(`${base}/presence/m2.json`, { method: "PATCH", body: JSON.stringify(await sealPresence(g, "m2", { lastSeen: Date.now() })) });
  const pos = { x: 0.5, facing: "r", action: "walk", at: Date.now(), dur: 2000 };
  await fetch(`${base}/presence/m2/room.json`, { method: "PUT", body: JSON.stringify(await sealRoom(g, "m2", pos)) });
  await waitFor(() => got.length === 3, { timeout: 10_000, what: "heartbeat + room position" });
  assert.equal(got[2].path, "/m2/room");
  assert.deepEqual(await openGroup(g, "presence/m2/room", got[2].data), pos);
  assert.equal(await (await fetch(`${hostedURL}/pairs/${g.routingId}/presence.json`)).json(), null, "the pair with the same id is another object");
  assert.equal((await fetch(`${base}/members/m9.json`, { method: "PUT", body: "{}" })).status, 403);
  assert.equal((await fetch(`${base}.json`, { method: "DELETE" })).status, 200);
  assert.equal(await (await fetch(`${base}/members.json`)).json(), null);
  es.close();
});
