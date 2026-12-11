// v0.27 「连接方式升级」: what one device costs the hosted relay per hour, before (REST + SSE, v0.26) and after (one
// WebSocket per room). Real web channels against the Node relay, with time sped up ×SPEED (client periods ÷ SPEED,
// the relay's clock × SPEED, so its hourly / 10-minute bookkeeping happens at the same points of the "hour").
//
//   node --disable-warning=ExperimentalWarning relay/scripts/measure-sockets.mjs [--speed 100]
//
// Billing model (Workers Paid, docs/upgrade-compat.md §30):
//   Worker requests = HTTP requests + socket upgrades            (an SSE stream is one request for its whole life)
//   DO requests     = HTTP requests + socket upgrades + frames / 20  (the Worker-held SSE bridge sends nothing in)
//   rows written    = the relay's write statements (one row each, + an index entry when `last_write` moves)
import { startRelay } from "../node/server.mjs";
import { createChannel } from "../../web/js/net/channel.js";
import { createMemoryStore } from "../../web/js/net/store.js";
import { GroupChannel, joinGroup } from "../../web/js/net/group-channel.js";
import { validateConfig } from "../../web/js/core/config.js";
import { generateHostedCode } from "../../web/js/core/e2e.js";
import { resetSockets } from "../../web/js/net/relay-socket.js";
import { makeEventSource } from "../../web/tests/net.helpers.mjs";

const args = process.argv.slice(2);
const SPEED = Number(args[args.indexOf("--speed") + 1] || 100);
const HOUR = 3_600_000 / SPEED;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const scaled = (ms) => Math.max(10, Math.round(ms / SPEED));
const PAIR_TIMING = {
  seatCheckMs: scaled(10_000), heartbeatMs: scaled(55_000), beatRetryMs: scaled(10_000), partnerPollMs: scaled(15_000),
  cursorWriteMs: scaled(10_000), lookBeatMinMs: scaled(30_000),
};
const GROUP_TIMING_FAST = { heartbeatMs: scaled(45_000), beatRetryMs: scaled(10_000), presencePollMs: scaled(15_000), cursorWriteMs: scaled(5000) };

async function relay() {
  const t0 = Date.now();
  return startRelay({ port: 0, log: () => {}, now: () => t0 + (Date.now() - t0) * SPEED });
}
const snap = (r) => ({ ...r.counters, rows: r.relay.store.writeStatements });
function cost(a, b, devices) {
  const http = b.http - a.http, up = b.upgrades - a.upgrades, frames = b.frames - a.frames, rows = b.rows - a.rows;
  return {
    worker: (http + up) / devices,
    durable: (http + up + frames / 20) / devices,
    rows: rows / devices,
    raw: { http: http / devices, upgrades: up / devices, frames: frames / devices },
  };
}
const wsFor = (socket) => (socket ? class extends globalThis.WebSocket {} : undefined);

async function pairScenario(socket, { messagesPerHour = 0 } = {}) {
  resetSockets();
  const r = await relay();
  const code = generateHostedCode();
  const chans = ["lulu", "lumei"].map((seat) => {
    const v = validateConfig({ server: "hosted", pairCode: code, seat }, { relayURL: () => r.url });
    return createChannel({
      config: v.config, store: createMemoryStore(), deviceId: `web-${seat}-measure`, fetch: globalThis.fetch,
      EventSource: makeEventSource(), WebSocket: wsFor(socket), timing: PAIR_TIMING, lock: false, lifecycle: false, isHidden: () => false,
    });
  });
  for (const ch of chans) {
    ch.addEventListener("message", (e) => { if (!e.detail.backlog) setTimeout(() => ch.markRead?.(e.detail.msg), 50); });
    await ch.start();
  }
  await sleep(HOUR / 12);   // 5 minutes of warm-up (start-up reads are not part of the hourly cost)
  const a = snap(r);
  const end = Date.now() + HOUR;
  if (messagesPerHour) {
    const every = HOUR / messagesPerHour;
    let i = 0;
    while (Date.now() + every < end) {
      await sleep(every);
      chans[i++ % 2].send({ kind: "text", text: `light ${i}`, v: 1 });
    }
  }
  await sleep(Math.max(0, end - Date.now()));
  const b = snap(r);
  for (const ch of chans) ch.stop();
  await sleep(200);
  await r.close();
  return cost(a, b, 2);
}

async function groupScenario(socket, members = 3) {
  resetSockets();
  const r = await relay();
  const configs = [];
  let secret = null;
  for (let i = 0; i < members; i++) {
    const c = await joinGroup({ server: "hosted", databaseURL: r.url, secret, profile: { nick: `m${i}`, character: "lulu", color: i } },
      { fetch: globalThis.fetch, EventSource: makeEventSource() });
    secret = c.secret;
    configs.push(c);
  }
  const chans = configs.map((config, i) => new GroupChannel({
    config, deviceId: `web-g${i}`, store: createMemoryStore(), fetch: globalThis.fetch, EventSource: makeEventSource(),
    WebSocket: wsFor(socket), timing: GROUP_TIMING_FAST, lock: false, lifecycle: false, isHidden: () => false,
  }));
  for (const ch of chans) await ch.start();
  await sleep(HOUR / 12);
  const a = snap(r);
  await sleep(HOUR);
  const b = snap(r);
  for (const ch of chans) ch.stop();
  await sleep(200);
  await r.close();
  return cost(a, b, members);
}

const fmt = (c) => `Worker ${c.worker.toFixed(1)}  DO ${c.durable.toFixed(1)}  rows ${c.rows.toFixed(1)}   (http ${c.raw.http.toFixed(1)}, upgrades ${c.raw.upgrades.toFixed(1)}, frames ${c.raw.frames.toFixed(1)})`;
const out = {};
for (const [name, run] of [
  ["idle pair", (s) => pairScenario(s)],
  ["light pair (20 messages / h, read)", (s) => pairScenario(s, { messagesPerHour: 20 })],
  ["idle group (3 members)", (s) => groupScenario(s)],
]) {
  const before = await run(false);
  const after = await run(true);
  out[name] = { before, after };
  console.log(`${name}, per device per hour\n  before (REST + SSE): ${fmt(before)}\n  after  (socket):     ${fmt(after)}`);
}
console.log(JSON.stringify(out));
process.exit(0);
