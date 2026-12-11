#!/usr/bin/env node
// §38: a sample daily report from synthetic local traffic (no network): eight days of made-up devices go through the
// real counting code (StatsCollector for REST / SSE, per-socket tallies for WebSocket frames), sealBatch, StatsStore
// and FeedbackStore over node:sqlite, then scripts/relay_daily_report.mjs renders the last day.
//
//   node --disable-warning=ExperimentalWarning relay/scripts/make-stats-sample.mjs [out.md]
//   (default out: design/reports/daily/SAMPLE.md)
//
// The traffic model is invented (deterministic PRNG) but shaped like the real relay: socket clients ≥ 0.27 write
// presence every 55 s over one WebSocket, Windows 0.25.0 writes presence over REST every 10 s and ignores Retry-After
// (429s, most repeated by the Worker), old Macs use REST + SSE, a few browsers sit behind proxies without WebSocket.

import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sqliteAdapter } from "../node/server.mjs";
import { StatsCollector, StatsStore, sealBatch, tallyFrame, socketBatch, addDays, TZ_OFFSET_MS } from "../core/stats.js";
import { FeedbackStore } from "../core/feedback.js";
import { buildReport, macVersionsFromGit } from "../../scripts/relay_daily_report.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const OUT = resolve(process.argv[2] ?? join(ROOT, "design/reports/daily/SAMPLE.md"));
const DAY = "2026-12-10";
const FIRST = addDays(DAY, -7);

let seed = 20261210;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const poisson = (l) => { let k = 0, p = Math.exp(-l), s = p; const u = rnd(); while (u > s && k < 50) { k++; p *= l / k; s += p; } return k; };
const id = (n = 12) => Array.from({ length: n }, () => "abcdefghijklmnopqrstuvwxyz234567"[Math.floor(rnd() * 32)]).join("");

// Mac builds that map to real versions (git), so the report shows "mac 0.28.1" etc.
const mv = macVersionsFromGit(ROOT);
const macBuild = (v) => { const e = mv.find((x) => x.version === v); return e ? `mac b${e.build + 3}` : `mac ${v}`; };

const MIX = [   // [client, devices, style]
  [macBuild("0.28.1"), 26, "socket"], [macBuild("0.27.1"), 9, "socket"], [macBuild("0.25.1"), 5, "oldmac"],
  ["windows 0.28.1", 22, "socket"], ["windows 0.27.2", 6, "socket"], ["windows 0.25.0", 9, "oldwin"],
  ["linux 0.28.1", 3, "socket"], ["web", 16, "web"], ["web mobile", 6, "web"], ["ios app", 4, "socket"], ["android app", 3, "socket"],
];
const COUNTRIES = [["CN", 0.86], ["US", 0.05], ["JP", 0.03], ["SG", 0.03], ["CA", 0.03]];
const country = () => { let u = rnd(); for (const [c, p] of COUNTRIES) { if ((u -= p) < 0) return c; } return "CN"; };

// devices, rooms (pairs of 2 devices, some groups of 3–6)
const devices = [];
for (const [client, n, style] of MIX) for (let i = 0; i < n; i++) devices.push({ client, style, dev: `${client.split(" ")[0]}-${id(8)}`, cc: country(), proxy: style === "web" && rnd() < 0.3 });
for (let i = devices.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [devices[i], devices[j]] = [devices[j], devices[i]]; }
for (let i = 0; i < devices.length; i += 2) { const r = `pairs/${id(32)}`; devices[i].room = r; if (devices[i + 1]) devices[i + 1].room = r; }
const groups = Array.from({ length: 7 }, () => `groups/${id(32)}`);
for (const d of devices) if (rnd() < 0.3) d.group = pick(groups);

const HOUR_W = [2, 1, .5, .3, .3, .4, .8, 2, 4, 5, 5, 5, 6, 5, 5, 5, 5, 5, 6, 8, 10, 11, 9, 5];   // Shanghai hours
const adapter = sqliteAdapter();
let now = Date.parse(`${FIRST}T00:00:00Z`) - TZ_OFFSET_MS;
const store = new StatsStore(adapter, { now: () => now });
const feedback = new FeedbackStore(adapter, { now: () => now, keyOf: (d) => store.keyOf(d) });
const collector = new StatsCollector({ now: () => now });

async function flush() { const b = collector.take(); if (b) await store.ingest(await sealBatch(b), now); }
async function flushSocket(state) { const b = socketBatch(state); if (b) await store.ingest(await sealBatch(b), now); }

const ENVSTATE = new Map();   // dev → socket state per room
const sock = (d, room) => {
  const k = `${d.dev} ${room}`;
  let s = ENVSTATE.get(k);
  if (!s) { const [root, rid] = room.split("/"); s = { root, id: rid, st: { c: d.client, cc: d.cc, h: {}, d: [] } }; ENVSTATE.set(k, s); }
  return s;
};

for (let day = FIRST; day <= DAY; day = addDays(day, 1)) {
  const dayStart = Date.parse(`${day}T00:00:00Z`) - TZ_OFFSET_MS;
  const growth = 1 + 0.03 * (Date.parse(day) - Date.parse(FIRST)) / 86_400_000;
  const active = devices.filter(() => rnd() < 0.62 * growth);
  const online = new Map(active.map((d) => {
    const hours = new Set();
    const n = 3 + Math.floor(rnd() * 9);
    while (hours.size < n) { let u = rnd() * HOUR_W.reduce((a, b) => a + b); let h = 0; while ((u -= HOUR_W[h]) > 0) h++; hours.add(h); }
    return [d, hours];
  }));
  for (let h = 0; h < 24; h++) {
    for (const [d, hours] of online) {
      if (!hours.has(h)) continue;
      const t = () => dayStart + h * 3_600_000 + Math.floor(rnd() * 3_600_000);
      const rest = (room, kind, n, status = "2xx", extra = {}) => {
        for (let i = 0; i < n; i++) {
          now = t();
          collector.add({ section: room.split("/")[0], client: d.client, kind, status, country: d.cc, room, device: kind.endsWith(".w.presence") && status === "2xx" ? d.dev : null, at: now, ...extra });
        }
      };
      const frames = async (room, kind, n, status = "2xx") => {
        const s = sock(d, room);
        for (let i = 0; i < n; i++) {
          now = t();
          if (tallyFrame(s, { kind, status, device: kind === "ws.w.presence" ? d.dev : null }, now)) await flushSocket(s);
        }
      };
      for (const room of [d.room, d.group].filter(Boolean)) {
        const g = room.startsWith("groups/");
        const msgs = poisson(g ? 2.5 : 1.6);
        if (d.style === "socket" || (d.style === "web" && !d.proxy)) {
          if (rnd() < 0.18) { rest(room, "ws.open", 1); await frames(room, g ? "ws.sub.presence" : "ws.sub.messages", 2); }
          await frames(room, "ws.w.presence", g ? 80 : 65);
          await frames(room, "ws.w.messages", msgs);
          await frames(room, "ws.w.read", Math.min(msgs, 2));
          if (g && rnd() < 0.4) await frames(room, "ws.w.room", 10 + Math.floor(rnd() * 40));
          if (rnd() < 0.1) await frames(room, "ws.w.tools", 1);
          if (rnd() < 0.05) await frames(room, "ws.w.presence", 1, "429");
          if (rnd() < 0.3) await frames(room, "ws.r.presence", 1);
        } else if (d.style === "oldwin") {
          rest(room, "rest.w.presence", 300);
          rest(room, "rest.w.presence", 25, "429writes", { device: null });
          rest(room, "rest.w.presence", 190, "429memo", { device: null });
          rest(room, "rest.r.presence", 60);
          rest(room, "rest.r.messages", 60);
          rest(room, "preflight", 12, "2xx", { section: "-", room: null });
          rest(room, "rest.w.messages", msgs);
        } else {   // old Mac, or a browser behind a proxy that blocks WebSocket
          rest(room, "rest.w.presence", 65);
          rest(room, "sse.messages", rnd() < 0.5 ? 1 : 0);
          rest(room, "sse.presence", rnd() < 0.5 ? 1 : 0);
          rest(room, "rest.w.messages", msgs);
          rest(room, "rest.w.read", Math.min(msgs, 2));
          if (d.style === "web") rest(room, "preflight", 6, "2xx", { section: "-", room: null });
          if (rnd() < 0.02) rest(room, "rest.w.presence", 1, "5xx");
        }
      }
    }
    // scanners and health checks
    for (let i = 0; i < 12; i++) { now = dayStart + h * 3_600_000 + Math.floor(rnd() * 3_600_000); collector.add({ section: "-", client: "other", kind: rnd() < 0.7 ? "invalid" : "health", status: rnd() < 0.7 ? "4xx" : "2xx", country: pick(["US", "NL", "DE", "CN"]), at: now }); }
    now = dayStart + (h + 1) * 3_600_000 - 1;
    await flush();
  }
  for (const s of ENVSTATE.values()) await flushSocket(s);   // sockets closed at night
  if (day === DAY) {
    const fb = [
      [Date.parse(`${DAY}T13:12:00Z`) - TZ_OFFSET_MS + 9 * 3_600_000, { category: "bug", text: "Windows 版拖动桌宠的时候偶尔会卡一下，重启就好了。", contact: null, app: { platform: "windows", version: "0.28.1" } }],
      [Date.parse(`${DAY}T20:41:00Z`) - TZ_OFFSET_MS, { category: "idea", text: "希望群里能看到大家今天喝了几杯水～\n可以做成排行榜吗", contact: "微信 lulu_fan（示例）", app: { platform: "mac", version: "0.28.1" } }],
      [Date.parse(`${DAY}T22:05:00Z`) - TZ_OFFSET_MS, { category: "praise", text: "噜妹的草莓蛋糕裙太可爱了！", contact: null, app: { platform: "web", version: "0.28.1" } }],
    ];
    for (const [ts, body] of fb) { now = ts; await feedback.submit(JSON.stringify({ v: 1, lang: "zh", ...body }), { sender: id(32), country: "CN", now }); }
  }
}

// the report runs the next morning (10:00 Shanghai): days older than yesterday have lost their hashes already
now = Date.parse(`${addDays(DAY, 1)}T02:00:00Z`);
store.purge(now);
const dayData = store.query(new URLSearchParams(`day=${DAY}`), now).body;
const daysData = store.query(new URLSearchParams(`days=8&until=${DAY}`), now).body;
const items = feedback.list(new URLSearchParams("since=0")).body.items;
const { markdown, summary } = buildReport({ day: DAY, dayData, daysData, feedback: items, macVersions: mv });
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `<!-- 示例：relay/scripts/make-stats-sample.mjs 用编造的本地流量生成，不是真实数据 -->\n${markdown}`);
const rows = adapter.all("SELECT (SELECT COUNT(*) FROM stats_hours) AS hours, (SELECT COUNT(*) FROM stats_seen) AS seen, (SELECT COUNT(*) FROM stats_days) AS days")[0];
for (const s of summary) console.log(s);
console.log(`rows: stats_hours ${rows.hours}, stats_seen ${rows.seen}, stats_days ${rows.days}`);
console.log(`wrote ${OUT}`);
