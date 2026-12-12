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
import { fakeBrowser, decrypt, newVapid, checkVapid } from "../../test/fakepush.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const RELAY = join(HERE, "../..");
const WRANGLER = join(RELAY, "node_modules/.bin/wrangler");
const skip = !existsSync(WRANGLER) && "wrangler not installed (npm install in relay/)";
const tmp = mkdtempSync(join(tmpdir(), "lulurelay-wrangler-"));
const procs = [];

async function startWorker(mode, vars = {}) {
  const port = await freePort();
  const config = join(HERE, "../wrangler.toml");
  if (!existsSync(config)) copyFileSync(join(HERE, "../wrangler.toml.template"), config);
  const proc = spawn(WRANGLER, ["dev", "--local", "-c", config, "--ip", "127.0.0.1", "--port", String(port),
    "--inspector-port", String(await freePort()), "--var", `RELAY_MODE:${mode}`,
    ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`]), "--persist-to", join(tmp, mode + Object.keys(vars).join(""))], {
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

/** v0.27: a socket to the Worker; resolves {ws, frames, next(pred)} once open, or {closed: code} when refused. */
async function socket(url, headers = {}) {
  const ws = new WebSocket(url.replace(/^http/, "ws"), { headers });
  const frames = [];
  ws.onmessage = (e) => frames.push(JSON.parse(e.data));
  const r = await new Promise((res) => {
    ws.onopen = () => res({ ws });
    ws.onclose = (e) => res({ closed: e.code, reason: e.reason });
  });
  if (r.closed) return r;
  ws.onclose = (e) => { r.closedWith = e.code; };
  r.frames = frames;
  r.next = (pred, what) => waitFor(() => frames.find(pred), { timeout: 10_000, what });
  return r;
}

test("worker (hosted) v0.27: one socket per device — frames through the Durable Object, mixed with an SSE client; refusals as close codes", { skip }, async () => {
  const secret = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => CODE_ALPHABET[b & 31]).join("");
  const k = await derive(secret);
  const base = `${hostedURL}/pairs/${k.routingId}`;
  const a = await socket(`${base}/ws`);
  assert.ok(a.ws, `socket opened (${a.closed} ${a.reason ?? ""})`);
  a.ws.send('{"op":"ping"}');
  await a.next((f) => f.op === "pong", "pong (auto-response)");
  a.ws.send(JSON.stringify({ op: "sub", id: 1, path: "messages", query: "orderBy=%22ts%22&startAt=1" }));
  a.ws.send(JSON.stringify({ op: "sub", id: 2, path: "presence" }));
  await a.next((f) => f.sub === 2 && f.data.path === "/", "presence snapshot");
  // An old client on the same pair: SSE through the Worker.
  const got = [];
  const ES = makeEventSource();
  const es = new ES(`${base}/messages.json?orderBy=%22ts%22&startAt=1`);
  es.addEventListener("put", (e) => got.push(JSON.parse(e.data)));
  await waitFor(() => got.length === 1, { timeout: 10_000, what: "SSE snapshot" });
  const msg = { from: "lulu", kind: "text", text: "over the socket", ts: Date.now(), v: 1 };
  a.ws.send(JSON.stringify({ op: "put", id: 3, path: "messages/k1", body: await sealMessage(k, "k1", msg, "m") }));
  assert.equal((await a.next((f) => f.id === 3, "ack")).status, 200);
  await waitFor(() => got.length === 2, { timeout: 10_000, what: "the SSE client sees the socket's message" });
  assert.deepEqual(await open(k, "messages/k1", got[1].data), msg);
  const msg2 = { from: "lumei", kind: "text", text: "over REST", ts: Date.now() + 1, v: 1 };
  assert.equal((await fetch(`${base}/messages/k2.json`, { method: "PUT", body: JSON.stringify(await sealMessage(k, "k2", msg2, "m")) })).status, 200);
  const live = await a.next((f) => f.sub === 1 && f.data.path === "/k2", "the socket sees the REST message");
  assert.deepEqual(await open(k, "messages/k2", live.data.data), msg2);
  // Presence over the socket: REST readers see the newest keep-alive.
  for (const c of ["A", "B", "C"]) {
    const body = { lastSeen: Date.now(), n: "AAAAAAAAAAAAAAAA", c: c.repeat(64) };
    a.ws.send(JSON.stringify({ op: "put", id: 10 + c.charCodeAt(0), path: "presence/lulu", body }));
    await a.next((f) => f.id === 10 + c.charCodeAt(0), "presence ack");
    assert.equal((await (await fetch(`${base}/presence/lulu.json`)).json()).c[0], c, "REST read is live");
  }
  a.ws.send(JSON.stringify({ op: "put", id: 20, path: "messages/k3", body: msg }));
  assert.equal((await a.next((f) => f.id === 20, "plaintext ack")).status, 403);
  const bad = await socket(`${hostedURL}/pairs/ABCDEFGHJKLMNPQRSTUVWXYZ/ws`);
  // The Worker accepts and closes at once (a browser cannot read a refused upgrade's status): open, then 4404.
  if (bad.ws) await waitFor(() => bad.closedWith !== undefined, { timeout: 10_000, what: "refused socket closed" });
  assert.equal(bad.closed ?? bad.closedWith, 4404, "unknown room: closed with 4404 by the Worker");
  assert.equal((await fetch(`${base}/ws`)).status, 426, "not an upgrade");
  assert.equal((await fetch(`${base}.json`, { method: "DELETE" })).status, 200);
  await waitFor(() => a.closedWith !== undefined, { timeout: 10_000, what: "socket closed when the pair is deleted" });
  es.close();
});

test("worker (hosted) §38: statistics — REST counted by the isolate, socket frames by the room's object, RelayStats answers with the token only", { skip }, async () => {
  const TOKEN = "stats-" + Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  const url = await startWorker("hosted", { STATS_TOKEN: TOKEN, STATS_FLUSH_S: "0" });
  const auth = { authorization: `Bearer ${TOKEN}` };
  const plain404 = await (await fetch(`${url}/nothing`)).text();
  for (const headers of [{}, { authorization: "Bearer wrong" }]) {
    const r = await fetch(`${url}/_relay/stats?days=7`, { headers });
    assert.equal(r.status, 404);
    assert.equal(await r.text(), plain404, "the stats endpoint looks like any unknown path");
  }
  const MAC = "LuluPet/1234 CFNetwork/1568.200.51 Darwin/24.1.0";
  const WIN = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) lulupet-windows/0.25.0 Chrome/140.0.7339.133 Electron/38.2.0 Safari/537.36";
  const k = await derive(Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => CODE_ALPHABET[b & 31]).join(""));
  const base = `${url}/pairs/${k.routingId}`;
  const env = { n: "AAAAAAAAAAAAAAAA", c: "Q".repeat(64) };
  assert.equal((await fetch(`${base}/presence/lulu.json`, { method: "PUT", headers: { "user-agent": MAC }, body: JSON.stringify({ lastSeen: Date.now(), device: "mac-wrk", ...env }) })).status, 200);
  assert.equal((await fetch(`${base}/presence.json`, { headers: { "user-agent": WIN } })).status, 200);
  const a = await socket(`${base}/ws`, { "user-agent": WIN });
  assert.ok(a.ws, "socket opened");
  a.ws.send(JSON.stringify({ op: "put", id: 1, path: "presence/lumei", body: { lastSeen: Date.now(), device: "win-wrk", ...env } }));
  await a.next((f) => f.id === 1, "presence ack");
  a.ws.send(JSON.stringify({ op: "get", id: 2, path: "presence" }));
  await a.next((f) => f.id === 2, "get ack");
  a.ws.close();
  const day = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
  let body;
  const sum = () => {
    const x = {};
    for (const h of Object.values(body.hours)) for (const [key, n] of Object.entries(h.x)) x[key] = (x[key] ?? 0) + n;
    return x;
  };
  await waitFor(async () => {
    body = await (await fetch(`${url}/_relay/stats?day=${day}`, { headers: auth })).json();
    return sum()["pairs|windows 0.25.0|ws.w.presence|2xx"] === 1;
  }, { timeout: 15_000, what: "the socket's frames counted after it closed" });
  const x = sum();
  assert.equal(x["pairs|mac b1234|rest.w.presence|2xx"], 1);
  assert.equal(x["pairs|windows 0.25.0|rest.r.presence|2xx"], 1);
  assert.equal(x["pairs|windows 0.25.0|ws.open|2xx"], 1);
  assert.equal(x["pairs|windows 0.25.0|ws.r.presence|2xx"], 1);
  assert.deepEqual(body.distinct, { rooms: { pairs: 1, groups: 0 }, devices: 2, devicesByClient: { "mac b1234": 1, "windows 0.25.0": 1 }, final: false });
  const week = await (await fetch(`${url}/_relay/stats?days=7`, { headers: auth })).json();
  assert.equal(week.days.length, 7);
  assert.equal(week.days[6].day, day);
  // 「意见反馈」 inbox in the same object
  const fb = { v: 1, category: "idea", text: "想要更多造型", contact: null, app: { platform: "web", version: "0.28.1" }, lang: "zh" };
  const posted = await fetch(`${url}/_relay/feedback`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(fb) });
  assert.equal(posted.status, 201);
  assert.equal(posted.headers.get("access-control-allow-origin"), "*");
  assert.equal((await fetch(`${url}/_relay/feedback`)).status, 404, "reading needs the token");
  const inbox = await (await fetch(`${url}/_relay/feedback?since=0`, { headers: auth })).json();
  assert.equal(inbox.items.length, 1);
  assert.equal(inbox.items[0].text, "想要更多造型");
  const gone = await fetch(`${url}/_relay/feedback/${inbox.items[0].id}`, { method: "DELETE", headers: auth });
  assert.deepEqual(await gone.json(), { ok: true, deleted: 1 });
  assert.equal((await fetch(`${base}.json`, { method: "DELETE" })).status, 200);
});

test("worker (hosted) v0.30 §40: Web Push from the Durable Object — sealed payload to a fake push service, 410 clean-up, key endpoint, stats", { skip }, async () => {
  const http = await import("node:http");
  // A local stand-in for FCM: the object's pushes go here (PUSH_FAKE_ORIGIN), never to the real push services.
  const received = [];
  const fake = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      received.push({ path: req.url, host: req.headers["x-push-host"], headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(req.url.endsWith("/gone") ? 410 : 201);
      res.end();
    });
  });
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));
  try {
    const v = await newVapid();
    const TOKEN = "stats-" + Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
    const url = await startWorker("hosted", {
      VAPID_PUBLIC_KEY: v.publicKey, VAPID_PRIVATE_KEY: v.privateKey, VAPID_SUBJECT: v.subject,
      PUSH_FAKE_ORIGIN: `http://127.0.0.1:${fake.address().port}`, STATS_TOKEN: TOKEN, STATS_FLUSH_S: "0",
    });
    assert.deepEqual(await (await fetch(`${url}/_relay/push/key`)).json(), { publicKey: v.publicKey });
    assert.equal((await fetch(`${hostedURL}/_relay/push/key`)).status, 404, "no VAPID secrets → no pushes, 404");
    const k = await derive(Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => CODE_ALPHABET[b & 31]).join(""));
    const base = `${url}/pairs/${k.routingId}`;
    const put = (p, body) => fetch(`${base}/${p}.json`, { method: "PUT", body: JSON.stringify(body) });
    const phone = fakeBrowser();
    const sub = (name, keys) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, keys, device: `web-${name}`, phone: true, at: Date.now(), key: v.publicKey.slice(0, 16),
      prefs: { messages: true, reminders: true, eyedrops: false, onlyWhenAway: true, dnd: "silent" } });
    assert.equal((await put("push/lumei/phone", sub("phone", phone.keys))).status, 200);
    assert.equal((await put("push/lumei/gone", sub("gone", fakeBrowser().keys))).status, 200);
    assert.equal((await put("push/lumei/evil", { ...sub("x", phone.keys), endpoint: "https://evil.example/x" })).status, 403, "only push services");
    const msg = { from: "lulu", kind: "text", text: "下班一起吃饭", ts: Date.now(), v: 1 };
    assert.equal((await put("messages/-OWorkerPush0000001", await sealMessage(k, "-OWorkerPush0000001", msg, "m"))).status, 200);
    await waitFor(() => received.length === 2, { timeout: 10_000, what: "two pushes from the Durable Object" });
    const got = received.find((r) => r.path === "/fcm/send/phone");
    assert.equal(got.host, "fcm.googleapis.com");
    assert.equal(got.headers["content-encoding"], "aes128gcm");
    await checkVapid(got.headers.authorization, v, "https://fcm.googleapis.com/fcm/send/phone", Date.now() / 1000);
    const payload = JSON.parse(decrypt(phone, got.body));
    assert.equal(payload.kind, "sealed");
    assert.deepEqual(await open(k, `messages/${payload.key}`, payload.sealed), msg, "the phone opens the message with the pair key");
    await waitFor(async () => Object.keys((await (await fetch(`${base}/push/lumei.json`)).json()) ?? {}).join() === "phone",
      { timeout: 10_000, what: "the 410 subscription deleted" });
    const day = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
    await waitFor(async () => {
      const body = await (await fetch(`${url}/_relay/stats?day=${day}`, { headers: { authorization: `Bearer ${TOKEN}` } })).json();
      const x = {};
      for (const h of Object.values(body.hours)) for (const [key, n] of Object.entries(h.x)) x[key] = (x[key] ?? 0) + n;
      return x["pairs|relay|push.fcm|2xx"] === 1 && x["pairs|relay|push.fcm|gone"] === 1;
    }, { timeout: 15_000, what: "pushes counted in the daily stats" });
    assert.equal((await fetch(`${base}.json`, { method: "DELETE" })).status, 200);
  } finally {
    await new Promise((r) => fake.close(r));
  }
});
