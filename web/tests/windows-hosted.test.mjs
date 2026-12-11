// The Windows client (web/ + windows/overrides.json) in a 噜噜中转 pair, against the Node relay in hosted mode:
// the identity rule of windows/renderer/desktop-seat.js works on sealed presence (`device` is a plaintext outer field,
// the identity comes from the opened inner part), and the Mac tracker's devices probe goes to /pairs/<routingId>/.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, cpSync, copyFileSync, rmSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startRelay, makeEventSource, waitFor, sleep, FAST } from "./net.helpers.mjs";
import { generateHostedCode, parseHostedCode, derive } from "../js/core/e2e.js";
import { sealAt, openAt } from "../js/net/pair-db.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = resolve(HERE, "..");
const WIN = resolve(HERE, "../../windows");
const OVERRIDES = JSON.parse(readFileSync(join(WIN, "overrides.json"), "utf8"));
const MAC_ID = "6F1C0D2A-0000-4000-8000-00000000AAAA";
const SH = { name: "上海", latitude: 31.23, longitude: 121.47, timezone: "Asia/Shanghai" };
const TOKYO = { name: "東京", latitude: 35.68, longitude: 139.69, timezone: "Asia/Tokyo" };

let tmp, W, relay, dir;
const realStorage = globalThis.localStorage;
before(async () => {
  tmp = mkdtempSync(join(tmpdir(), "lulupet-win-hosted-"));
  for (const d of ["core", "net"]) cpSync(join(WEB, "js", d), join(tmp, "js", d), { recursive: true });
  copyFileSync(join(WIN, "renderer", OVERRIDES["/js/core/seat.js"]), join(tmp, "js/core/seat.js"));
  W = {
    seat: await import(pathToFileURL(join(tmp, "js/core/seat.js")).href),
    channel: await import(pathToFileURL(join(tmp, "js/net/channel.js")).href),
    store: await import(pathToFileURL(join(tmp, "js/net/store.js")).href),
  };
  dir = mkdtempSync(join(tmpdir(), "lulupet-win-relay-"));
  relay = await startRelay(dir);
});
after(async () => {
  globalThis.localStorage = realStorage;
  await relay?.stop();
  for (const d of [tmp, dir]) if (d) rmSync(d, { recursive: true, force: true });
});

function memStorage(init = {}) {
  const m = new Map(Object.entries(init).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
}

/** Sealed reads / writes as the server holds them (a Mac would write the same envelopes). */
async function pair(code) {
  const keys = await derive(parseHostedCode(code));
  const u = (p) => `${relay.url}/pairs/${keys.routingId}/${p}.json`;
  return {
    keys,
    put: async (p, v) => { const r = await fetch(u(p), { method: "PUT", body: JSON.stringify(await sealAt(keys, p, v)) }); assert.ok(r.ok, `PUT ${p} ${r.status}`); },
    get: async (p) => openAt(keys, p, await (await fetch(u(p))).json()),
    raw: async (p) => (await fetch(u(p))).json(),
  };
}

const open = [];
after(() => { for (const ch of open) ch.stop(); });
function windowsClient({ code, seat, local }) {
  const stored = { server: "hosted", pairCode: code, seat };
  globalThis.localStorage = memStorage({ "lulupet.config": stored, "lulupet.devRelayURL": relay.url, ...(local ? { "lulupet.winIdentity": local } : {}) });
  const ch = W.channel.createChannel({
    config: { server: "hosted", databaseURL: relay.url, pairCode: "R1" + parseHostedCode(code), seat }, store: W.store.createMemoryStore(),
    deviceId: "web-win-" + seat, EventSource: makeEventSource(), timing: { ...FAST, presence: { backoffMinMs: 100 } },
    lock: false, lifecycle: false, isHidden: () => false,
  });
  open.push(ch);
  return ch;
}

test("hosted, no Mac on my seat: Windows publishes its own identity, sealed; the devices probe uses the routing id", async () => {
  const code = generateHostedCode();
  const r = await pair(code);
  const calls = [];
  const realFetch = globalThis.fetch;
  const RealWS = globalThis.WebSocket;
  globalThis.fetch = (url, init) => { calls.push(String(url)); return realFetch(url, init); };
  // v0.27: hosted rooms talk over one socket per room; a frame's path is relative to the socket's room.
  globalThis.WebSocket = class extends RealWS {
    constructor(url) {
      super(url);
      this.room = String(url).replace(/^ws/, "http").replace(/\/ws$/, "");
    }
    send(text) {
      try { const f = JSON.parse(text); if (typeof f.path === "string") calls.push(`${this.room}/${f.path}.json`); } catch { /* ping */ }
      super.send(text);
    }
  };
  try {
    const ch = windowsClient({ code, seat: "lulu", local: { character: "lumei", mode: "friend", place: TOKYO } });
    await ch.start();
    await waitFor(async () => (await r.get("presence/lulu"))?.place?.name === "東京", { what: "local identity published" });
    const raw = await r.raw("presence/lulu");
    assert.deepEqual(Object.keys(raw).filter((k) => !["n", "c"].includes(k)).sort(), ["device", "lastSeen"]);
    assert.doesNotMatch(JSON.stringify(raw), /東京|friend/);
    assert.ok(calls.some((u) => u === `${relay.url}/pairs/${r.keys.routingId}/devices/lulu.json`), "probe on the relay, by routing id");
    assert.ok(calls.every((u) => !u.includes(parseHostedCode(code))), "the code never goes on the wire");
    ch.stop();
  } finally {
    globalThis.fetch = realFetch;
    globalThis.WebSocket = RealWS;
  }
});

test("hosted, Mac + Windows on one seat: the Mac's sealed identity wins (yield while online, copy after)", async () => {
  const code = generateHostedCode();
  const r = await pair(code);
  const mac = { lastSeen: Date.now(), device: MAC_ID, character: "lumei", mode: "couple", place: SH, outfit: "lace", pose: "idle", app: "0.23.0" };
  await r.put("presence/lumei", mac);
  const ch = windowsClient({ code, seat: "lumei", local: { character: "lulu", mode: "friend", place: TOKYO } });
  await ch.start();
  for (let i = 0; i < 4; i++) { await r.put("presence/lumei", { ...mac, lastSeen: Date.now() }); await sleep(120); }
  assert.equal((await r.get("presence/lumei")).device, MAC_ID, "Windows yields to the online Mac");
  await r.put("presence/lumei", { ...mac, lastSeen: 0 });   // the Mac signs off; Windows takes the seat over
  await waitFor(async () => (await r.get("presence/lumei"))?.device === "web-win-lumei", { what: "take over" });
  const p = await r.get("presence/lumei");
  assert.deepEqual({ character: p.character, mode: p.mode, place: p.place?.name }, { character: "lumei", mode: "couple", place: "上海" },
    "the Mac's identity (opened from its envelope), not the local Windows one");
  ch.stop();
});
