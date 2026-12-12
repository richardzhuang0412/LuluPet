#!/usr/bin/env node
// 噜噜中转日报：读中转的汇总统计（GET /_relay/stats，docs/upgrade-compat.md §38）和新收到的「意见反馈」，写一份中文
// Markdown 到 design/reports/daily/<日期>.md（design/ 不公开），并在终端打印几行摘要。
//
//   node scripts/relay_daily_report.mjs                       昨天（北京时间）
//   node scripts/relay_daily_report.mjs --day 2026-12-10
//   选项：--url https://relay.richzlulupet.com   --token-file ~/LuluPet-keys/relay-stats-token
//         --out-dir design/reports/daily   --out FILE   --stdout（整份报告也打到终端）
//         --from-json FILE（离线：{"day":…, "days":…, "feedback":[…]}，不连网、不动反馈游标）
//         --no-feedback（不取反馈、不动游标）
//
// 令牌只从文件读（权限应为 600，scripts/relay_stats_setup.sh 生成），从不打印、不放进网址。
// 反馈游标：<out-dir>/.feedback-cursor.json（只记最后报告到的时间和那一刻的 id），每条反馈只报告一次。
// 统计按北京时间的天和小时分桶（中转那边就是这样存的），这里不用再拼 UTC。

import { readFileSync, writeFileSync, mkdirSync, statSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_URL = "https://relay.richzlulupet.com";
const DEFAULT_TOKEN = join(homedir(), "LuluPet-keys", "relay-stats-token");
const TZ_OFFSET_MS = 8 * 3_600_000;
/** 「旧版」：这个版本及以前（0.25.x 不认 Retry-After、presence 写得勤，docs/upgrade-compat.md §27–§29）。 */
export const OLD_VERSION = [0, 25, 99];

// ---- 数据整理 ----

const shanghaiDay = (ms) => new Date(ms + TZ_OFFSET_MS).toISOString().slice(0, 10);
export const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const parseKey = (k) => { const [section, client, kind, status] = k.split("|"); return { section, client, kind, status }; };
const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
const bump = (o, k, n) => { o[k] = (o[k] ?? 0) + n; };
const ver = (s) => (/(\d+)\.(\d+)\.(\d+)/.exec(s) ?? []).slice(1).map(Number);
const cmpVer = (a, b) => { for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0); return 0; };

/**
 * Mac 的 User-Agent 里只有 build 号（= 那次构建时 `git rev-list --count HEAD`，scripts/build_app.sh）。从本仓库的
 * 发版提交（「vX.Y.Z: changelog, version …」）算出每个版本的起始 build：build N = 起始 build ≤ N 的最新版本。
 */
export function macVersionsFromGit(root = ROOT) {
  try {
    const log = execFileSync("git", ["-C", root, "log", "--first-parent", "--format=%H%x09%s", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const first = new Map();
    for (const line of log.trim().split("\n")) {
      const [h, s] = line.split("\t");
      const m = /^v(\d+\.\d+\.\d+): changelog, version/.exec(s ?? "");
      if (m) first.set(m[1], h);   // log is newest first: the last one seen is the version bump itself
    }
    return [...first].map(([v, h]) => ({
      version: v, build: Number(execFileSync("git", ["-C", root, "rev-list", "--count", h], { encoding: "utf8" }).trim()),
    })).sort((a, b) => a.build - b.build);
  } catch {
    return [];
  }
}

/**
 * "mac b1234" → "mac 0.28.1"。发版构建有时比发版提交晚一两个提交（release.sh 在它自己的提交之前构建，发版过程中的修复
 * 也算进去，比如 b472 = v0.28.0 之后的 Linux 打包修复），所以取「起始 build ≤ N 的最新版本」。比所有已知发版都小的
 * build 不是我们发的：b1 = 没有 git 的源码包（scripts/build_app.sh 的兜底），几十 = 公开仓库的克隆（一版一个提交）
 * → 「mac 源码构建 bN」（版本未知）。v0.29.1 起 Mac 自己报版本（X-LuluPet-Client），中转直接记「mac 0.29.1」。
 */
export function displayClient(client, macVersions = []) {
  const m = /^mac b(\d+)$/.exec(client);
  if (!m) return client;
  let v = null;
  for (const e of macVersions) if (e.build <= Number(m[1])) v = e.version;
  return v ? `mac ${v}` : macVersions.length ? `mac 源码构建 b${m[1]}` : client;
}
const isOld = (label) => /^(mac|windows|linux) \d/.test(label) && cmpVer(ver(label), OLD_VERSION) <= 0;
/** 不是噜噜的 App / 网页：bot、script …、unknown …、electron(-mac)，以及 v0.29.1 之前的中转记的 other。 */
export const isNonApp = (label) => !/^(mac|windows|linux|web|ios app|android app)\b/.test(label);
const versionOf = (label) => /\b(\d+\.\d+\.\d+)\b/.exec(label)?.[1] ?? null;
const supportsSocket = (label) => /^(web|ios app|android app)/.test(label) || (/^(mac|windows|linux) \d/.test(label) && cmpVer(ver(label), [0, 27, 0]) >= 0);
const platformOf = (label) => { const p = label.split(" ")[0]; return { mac: "Mac", windows: "Windows", linux: "Linux", ios: "iPhone / iPad", android: "安卓", web: "网页版" }[p] ?? "其他"; };

/** 行为分类（内容是加密的：串门、表情、爱心、提醒都在「消息」里，看不出是哪种）。 */
export function category(kind) {
  if (/\.w\.messages$/.test(kind)) return "消息（发 / 删；串门、表情、提醒都在里面）";
  if (/\.w\.presence$/.test(kind)) return "在线心跳";
  if (/\.w\.room$/.test(kind)) return "客厅位置（群）";
  if (/\.w\.read$/.test(kind)) return "已读游标";
  if (/\.w\.tools$/.test(kind)) return "小工具同步";
  if (/\.w\.(devices|push)$/.test(kind)) return "设备 / 推送登记";
  if (/\.w\.(meta|members)$/.test(kind)) return "群资料 / 成员";
  if (/\.w\.wipe$/.test(kind)) return "删除房间数据";
  if (/\.r\./.test(kind)) return "读取";
  if (/^sse\./.test(kind) || /\.sub\./.test(kind)) return "订阅（SSE / 长连接）";
  if (kind === "ws.open") return "建立长连接";
  if (/^ws\./.test(kind)) return "长连接其他帧（ping / 退订 / 坏帧）";
  if (kind === "preflight") return "CORS 预检";
  if (kind === "health") return "健康检查";
  return "无效请求（扫描器等）";
}
const transport = (kind) => (kind.startsWith("ws.") ? "ws" : kind.startsWith("rest.") || kind.startsWith("sse.") ? "old" : "misc");

/** 一天的计数（{x: {"sec|client|kind|status": n}}）→ 各维度的合计。 */
export function digest(x, macVersions = []) {
  const d = { total: 0, byClient: {}, byPlatform: {}, byCategory: {}, byStatus: {}, bySection: {}, byTransport: {}, clientTransport: {}, clientStatus: {}, kinds: {}, clientKinds: {}, push: {} };
  for (const [k, n] of Object.entries(x ?? {})) {
    const { section, client, kind, status } = parseKey(k);
    // v0.30 (§40): pushes the relay sent ("push.<service>" by status, "push.coalesced"): not client requests
    if (kind.startsWith("push.")) { bump(d.push, `${kind}|${status}`, n); continue; }
    const label = displayClient(client, macVersions);
    d.total += n;
    bump(d.byClient, label, n);
    bump(d.byPlatform, platformOf(label), n);
    bump(d.byCategory, category(kind), n);
    bump(d.byStatus, status, n);
    bump(d.bySection, section, n);
    bump(d.byTransport, transport(kind), n);
    bump(d.clientTransport, `${label}|${transport(kind)}`, n);
    if (status !== "2xx") bump(d.clientStatus, `${label}|${status}`, n);
    bump(d.kinds, kind, n);
    bump((d.clientKinds[label] ??= {}), kind, n);
  }
  // 计费估算（Workers Paid）：Worker 请求 = 除了长连接帧以外的一切；DO 请求 = 进了 Durable Object 的 HTTP / 升级（不含
  // Worker 自己挡掉的 429memo 和无效请求、预检、健康检查）+ 帧 / 20
  let worker = 0, doReq = 0;
  for (const [k, n] of Object.entries(x ?? {})) {
    const { kind, status } = parseKey(k);
    if (kind.startsWith("push.")) continue;
    const frame = kind.startsWith("ws.") && kind !== "ws.open";
    if (!frame) worker += n;
    if (frame) doReq += n / 20;
    else if ((kind.startsWith("rest.") || kind.startsWith("sse.") || kind === "ws.open") && status !== "429memo") doReq += n;
  }
  d.billing = { worker, do: Math.round(doReq) };
  return d;
}
const devicesByLabel = (distinct, macVersions) => {
  const out = {};
  for (const [c, n] of Object.entries(distinct?.devicesByClient ?? {})) bump(out, displayClient(c, macVersions), n);
  return out;
};

// ---- 格式 ----

const fmt = (n) => (n === null || n === undefined || Number.isNaN(n) ? "–" : Math.round(n).toLocaleString("en-US"));
const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(1)}%` : "–");
function delta(cur, prev) {
  if (prev === null || prev === undefined) return "–";
  const d = cur - prev;
  const sign = d > 0 ? "+" : d < 0 ? "−" : "±";
  return `${sign}${fmt(Math.abs(d))}${prev ? `（${sign}${Math.abs((100 * d) / prev).toFixed(1)}%）` : ""}`;
}
const sorted = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]);

// ---- 报告 ----

/**
 * @param {object} p
 * @param {string} p.day                 报告的那天（北京时间）
 * @param {object} p.dayData             GET /_relay/stats?day=<day>
 * @param {object} p.daysData            GET /_relay/stats?days=8&until=<day>（那天 + 前 7 天）
 * @param {object[]} [p.feedback]        新收到的反馈（GET /_relay/feedback）
 * @param {object[]} [p.macVersions]
 * @returns {{markdown: string, summary: string[]}}
 */
export function buildReport({ day, dayData, daysData, feedback = [], macVersions = [] }) {
  const daysList = daysData?.days ?? [];
  const byDay = new Map(daysList.map((d) => [d.day, d]));
  const today = byDay.get(day) ?? { x: {}, distinct: dayData?.distinct ?? {} };
  const prev = byDay.get(addDays(day, -1)) ?? null;
  const week = daysList.filter((d) => d.day < day && d.day >= addDays(day, -7) && d.hours > 0);
  const D = digest(today.x, macVersions);
  const P = prev && prev.hours > 0 ? digest(prev.x, macVersions) : null;
  const W = week.map((d) => ({ d, g: digest(d.x, macVersions) }));
  const avg = (f) => (W.length ? W.reduce((a, w) => a + f(w.d, w.g), 0) / W.length : null);
  const dist = today.distinct ?? {};
  const rooms = (x) => (x?.rooms?.pairs ?? 0) + (x?.rooms?.groups ?? 0);
  const messages = (g) => g.byCategory["消息（发 / 删；串门、表情、提醒都在里面）"] ?? 0;
  const errors = (g) => (g.total ? sum(Object.fromEntries(Object.entries(g.byStatus).filter(([s]) => s !== "2xx" && s !== "3xx"))) : 0);
  const throttled = (g) => sum(Object.fromEntries(Object.entries(g.byStatus).filter(([s]) => s.startsWith("429"))));

  const L = [];
  L.push(`# 噜噜中转日报 · ${day}（北京时间）`, "");
  L.push(`> 只有汇总数字：中转不存内容（本来就是端到端加密的）、不存 IP、不存房间 / 设备 id。设备和房间按「当天随机盐的 HMAC」去重，盐两天后删掉，所以**跨天认不出同一台设备**——「比昨天多」只是数量差，不是新用户数。`);
  if (!dist.final && dist.devices !== undefined) L.push(`> 去重数字来自当天还没删的哈希（${day} 的盐 ${addDays(day, 2)} 删）。`);
  L.push("");

  L.push("## 概览", "", "| 指标 | 当天 | 比前一天 | 前 7 天平均 |", "|---|---:|---:|---:|");
  const row = (name, cur, prevV, avgV) => L.push(`| ${name} | ${fmt(cur)} | ${delta(cur, prevV)} | ${fmt(avgV)} |`);
  row("日活设备", dist.devices ?? 0, prev ? prev.distinct?.devices ?? 0 : null, avg((d) => d.distinct?.devices ?? 0));
  row("活跃房间（配对 + 群）", rooms(dist), prev ? rooms(prev.distinct) : null, avg((d) => rooms(d.distinct)));
  row("　其中配对", dist.rooms?.pairs ?? 0, prev ? prev.distinct?.rooms?.pairs ?? 0 : null, avg((d) => d.distinct?.rooms?.pairs ?? 0));
  row("　其中群", dist.rooms?.groups ?? 0, prev ? prev.distinct?.rooms?.groups ?? 0 : null, avg((d) => d.distinct?.rooms?.groups ?? 0));
  row("请求 + 长连接帧", D.total, P?.total ?? null, avg((_, g) => g.total));
  row("消息写入", messages(D), P ? messages(P) : null, avg((_, g) => messages(g)));
  row("出错（4xx / 429 / 5xx）", errors(D), P ? errors(P) : null, avg((_, g) => errors(g)));
  row("估算 Worker 请求", D.billing.worker, P?.billing.worker ?? null, avg((_, g) => g.billing.worker));
  row("估算 Durable Object 请求", D.billing.do, P?.billing.do ?? null, avg((_, g) => g.billing.do));
  L.push("", `每台活跃设备每天约 ${fmt(D.total / Math.max(1, dist.devices ?? 0))} 次请求 / 帧（Workers Paid 每月含 1000 万 Worker 请求、100 万 DO 请求）。`, "");
  // v0.30 (§40): Web Push sent by the rooms' objects (each one = an outbound fetch, not a Worker / DO request)
  const pushes = Object.entries(D.push ?? {});
  if (pushes.length) {
    const sent = sum(Object.fromEntries(pushes.filter(([k]) => !k.startsWith("push.coalesced"))));
    const ok = sum(Object.fromEntries(pushes.filter(([k]) => k.endsWith("|2xx"))));
    L.push(`网页推送：发出 ${fmt(sent)} 条（成功 ${pct(ok, sent)}），${pushes.sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, n]) => `${k} ${fmt(n)}`).join("，")}。`, "");
  }

  // 平台与版本
  const devs = devicesByLabel(dist, macVersions);
  const devPlat = {};
  for (const [l, n] of Object.entries(devs)) bump(devPlat, platformOf(l), n);
  L.push("## 平台与版本", "", "| 平台 | 设备 | 请求占比 |", "|---|---:|---:|");
  const plats = new Set([...Object.keys(D.byPlatform), ...Object.keys(devPlat)]);
  for (const p of [...plats].sort((a, b) => (D.byPlatform[b] ?? 0) - (D.byPlatform[a] ?? 0))) L.push(`| ${p} | ${fmt(devPlat[p] ?? 0)} | ${pct(D.byPlatform[p] ?? 0, D.total)} |`);
  L.push("", "| 客户端（版本） | 设备 | 请求 | 占比 | 每台设备 | 走长连接 |", "|---|---:|---:|---:|---:|---:|");
  const labels = new Set([...Object.keys(D.byClient), ...Object.keys(devs)]);
  for (const l of [...labels].sort((a, b) => (D.byClient[b] ?? 0) - (D.byClient[a] ?? 0))) {
    const n = D.byClient[l] ?? 0;
    const ws = D.clientTransport[`${l}|ws`] ?? 0;
    const flag = isOld(l) ? " ⚠️旧版" : "";
    L.push(`| ${l}${flag} | ${fmt(devs[l] ?? 0)} | ${fmt(n)} | ${pct(n, D.total)} | ${devs[l] ? fmt(n / devs[l]) : "–"} | ${pct(ws, n)} |`);
  }
  const oldReq = sum(Object.fromEntries(Object.entries(D.byClient).filter(([l]) => isOld(l))));
  const oldDev = sum(Object.fromEntries(Object.entries(devs).filter(([l]) => isOld(l))));
  L.push("", `旧版（≤ 0.25）：${fmt(oldDev)} 台设备（${pct(oldDev, dist.devices ?? 0)}），占请求 ${pct(oldReq, D.total)}。` +
    (macVersions.length ? "" : " （没找到 git 发版记录，Mac 只显示 build 号。）"), "");

  // 按版本（各平台合在一起）
  const byVer = {};
  for (const l of labels) {
    if (isNonApp(l)) continue;
    const v = versionOf(l) ?? "版本未知";
    const e = (byVer[v] ??= { req: 0, dev: 0, plats: new Set(), old: false });
    e.req += D.byClient[l] ?? 0;
    e.dev += devs[l] ?? 0;
    e.plats.add(platformOf(l));
    e.old ||= isOld(l);
  }
  L.push("### 按版本", "", "| 版本 | 平台 | 设备 | 请求 | 占比 | 每台设备 |", "|---|---|---:|---:|---:|---:|");
  for (const v of Object.keys(byVer).sort((a, b) => (a === "版本未知") - (b === "版本未知") || cmpVer(ver(b), ver(a)))) {
    const e = byVer[v];
    L.push(`| ${v}${e.old ? " ⚠️旧版" : ""} | ${[...e.plats].join("、")} | ${fmt(e.dev)} | ${fmt(e.req)} | ${pct(e.req, D.total)} | ${e.dev ? fmt(e.req / e.dev) : "–"} |`);
  }
  L.push("", "「版本未知」= 还没报版本的网页 / 安卓 / iOS（v0.29.1 起长连接会带上版本）和 Mac 源码构建。", "");

  // 旧版占比趋势
  const trend = [...daysList].filter((d) => d.hours > 0 && d.day <= day).sort((a, b) => (a.day < b.day ? -1 : 1)).map((d) => {
    const g = d.day === day ? D : digest(d.x, macVersions);
    const dv = devicesByLabel(d.distinct, macVersions);
    const oReq = sum(Object.fromEntries(Object.entries(g.byClient).filter(([l]) => isOld(l))));
    const oDev = sum(Object.fromEntries(Object.entries(dv).filter(([l]) => isOld(l))));
    return { day: d.day, req: g.total ? oReq / g.total : 0, dev: (d.distinct?.devices ?? 0) ? oDev / d.distinct.devices : 0 };
  });
  if (trend.length) {
    const bar = (f) => "▁▂▃▄▅▆▇█"[Math.min(7, Math.floor(f * 8))];
    L.push(`旧版占比趋势（请求）：${trend.map((t) => bar(t.req)).join("")}  ${trend.map((t) => `${t.day.slice(5)} ${pct(t.req, 1)}`).join(" · ")}`);
    L.push(`旧版占比趋势（设备）：${trend.map((t) => bar(t.dev)).join("")}  ${trend.map((t) => `${t.day.slice(5)} ${pct(t.dev, 1)}`).join(" · ")}`, "");
  }

  // 不是 App 的请求（v0.29.1 之前都叫 other）
  const nonApp = [...labels].filter(isNonApp).sort((a, b) => (D.byClient[b] ?? 0) - (D.byClient[a] ?? 0));
  if (nonApp.length) {
    L.push("### 不是噜噜 App 的请求（以前的 other）", "", "| 来源 | 设备 | 请求 | 占比 | 主要在做什么 |", "|---|---:|---:|---:|---|");
    const what = { bot: "爬虫 / 扫描器", "unknown empty": "没有 User-Agent", "unknown cfnetwork": "别的 Apple 程序", "unknown socket": "统计开启前就连着的长连接", unknown: "认不出", other: "旧中转没细分", "electron-mac": "Mac 上跑的 Windows 版", electron: "认不出系统的 Electron" };
    for (const l of nonApp) {
      const top = sorted(D.clientKinds[l] ?? {}).slice(0, 3).map(([k, n]) => `${k} ${pct(n, D.byClient[l])}`).join("、");
      L.push(`| ${l}${what[l] ? `（${what[l]}）` : l.startsWith("script") ? "（脚本 / 命令行）" : ""} | ${fmt(devs[l] ?? 0)} | ${fmt(D.byClient[l] ?? 0)} | ${pct(D.byClient[l] ?? 0, D.total)} | ${top || "–"} |`);
    }
    L.push("", "有设备数的来源一定写过在线心跳（带 device），多半是没认出来的 App 版本，值得看一眼。");
    // v0.29.0 的中转：一条 socket 的帧用的是 Durable Object 那边看到的 User-Agent；`other` 里几乎全是 ws.* 帧、却没有
    // ws.open（升级在 Worker 那边按 UA 认出来了）→ 是 DO 那边没拿到 UA，不是陌生客户端（v0.29.1 起 Worker 把标签传过去）。
    for (const l of nonApp.filter((l) => l === "other" || l === "unknown socket")) {
      const k = D.clientKinds[l] ?? {};
      const frames = sum(Object.fromEntries(Object.entries(k).filter(([kind]) => kind.startsWith("ws.") && kind !== "ws.open")));
      if (frames / Math.max(1, D.byClient[l] ?? 0) > 0.5 && !k["ws.open"]) {
        L.push(`「${l}」${pct(frames, D.byClient[l])} 是长连接的帧、没有一次 ws.open：是已经认出来的客户端的 socket（统计开启前连上的，或者 Durable Object 那边没拿到 User-Agent），不是陌生程序。`);
      }
    }
    L.push("");
  }

  // 小工具同步（眼药水设置 / 当天打卡）走 REST 的读
  const toolsReads = Object.fromEntries(Object.entries(D.clientKinds).map(([l, k]) => [l, k["rest.r.tools"] ?? 0]).filter(([, n]) => n > 0));
  const activeHours = Math.max(1, today.hours ?? Object.keys(dayData?.hours ?? {}).length);
  if (Object.keys(toolsReads).length) {
    L.push("### 小工具读取（REST GET …/tools/…）", "", `共 ${fmt(sum(toolsReads))} 次（${pct(sum(toolsReads), D.total)}），按 ${activeHours} 个有数据的小时算：`, "",
      "| 客户端 | 次数 | 每台设备每小时 |", "|---|---:|---:|");
    for (const [l, n] of sorted(toolsReads).slice(0, 8)) L.push(`| ${l}${isOld(l) ? " ⚠️旧版" : ""} | ${fmt(n)} | ${devs[l] ? (n / devs[l] / activeHours).toFixed(1) : "–"} |`);
    L.push("", "约定：设置每 30 分钟读一次（≤ 0.25 每 10 分钟），提醒气泡开着时每分钟读一次当天打卡；Mac ≤ 0.29.0 每 10 分钟走 REST，v0.29.1 起走长连接（不再出现在这里）。", "");
  }

  // 行为
  L.push("## 行为分布", "", "| 做什么 | 次数 | 占比 | 每台设备 | 比前一天 |", "|---|---:|---:|---:|---:|");
  for (const [c, n] of sorted(D.byCategory)) L.push(`| ${c} | ${fmt(n)} | ${pct(n, D.total)} | ${fmt(n / Math.max(1, dist.devices ?? 0))} | ${delta(n, P ? P.byCategory[c] ?? 0 : null)} |`);
  L.push("", `配对 ${pct(D.bySection.pairs ?? 0, D.total)}、群 ${pct(D.bySection.groups ?? 0, D.total)}（其余是预检、健康检查、无效请求）。`, "");

  // 长连接
  const ws = D.byTransport.ws ?? 0, old = D.byTransport.old ?? 0;
  L.push("## 长连接 vs 老方式", "", `- 长连接（WebSocket，v0.27 起）：${fmt(ws)}（${pct(ws, ws + old)}）`,
    `- 老方式（REST 轮询 / 写 + SSE）：${fmt(old)}（${pct(old, ws + old)}）`);
  let capableOld = 0, capable = 0;
  for (const [k, n] of Object.entries(D.clientTransport)) {
    const [l, t] = k.split("|");
    if (!supportsSocket(l) || t === "misc") continue;
    capable += n;
    if (t === "old") capableOld += n;
  }
  L.push(`- 支持长连接的客户端里仍走老方式的：${pct(capableOld, capable)}（被代理拦了 WebSocket、回退中，或网页版的老页面）`, "");

  // 高峰
  const hourly = Array.from({ length: 24 }, (_, h) => sum(dayData?.hours?.[h]?.x ?? {}));
  const max = Math.max(1, ...hourly);
  const top = hourly.map((n, h) => [h, n]).sort((a, b) => b[1] - a[1]).slice(0, 3).filter(([, n]) => n > 0);
  L.push("## 高峰时段（北京时间）", "", top.length ? `最忙：${top.map(([h, n]) => `${String(h).padStart(2, "0")}:00（${pct(n, D.total)}）`).join("、")}` : "（没有数据）", "", "```");
  for (let h = 0; h < 24; h++) L.push(`${String(h).padStart(2, "0")}  ${"█".repeat(Math.round((30 * hourly[h]) / max)).padEnd(30)} ${fmt(hourly[h])}`);
  L.push("```", "");

  // 错误与限速
  const st = D.byStatus;
  L.push("## 错误与限速", "", "| 状态 | 次数 | 占比 | 说明 |", "|---|---:|---:|---|");
  const expl = {
    "2xx": "成功", "3xx": "跳转", "4xx": "规则拒绝 / 不存在 / 412 抢位", "429": "某条消息桶、群位置桶、流数满",
    "429room": "房间请求桶空了", "429writes": "房间写入桶空了", "429memo": "Worker 自己重复的 429（没进 DO）", "5xx": "中转出错 / 超额",
  };
  for (const [s, n] of sorted(st)) L.push(`| ${s} | ${fmt(n)} | ${pct(n, D.total)} | ${expl[s] ?? ""} |`);
  const worst = sorted(Object.fromEntries(Object.entries(D.clientStatus).filter(([k]) => k.split("|")[1].startsWith("429"))))
    .reduce((acc, [k, n]) => { bump(acc, k.split("|")[0], n); return acc; }, {});
  const w3 = sorted(worst).slice(0, 3);
  if (w3.length) L.push("", `429 最多的客户端：${w3.map(([l, n]) => `${l} ${fmt(n)}（${pct(n, throttled(D))}）`).join("、")}`);
  L.push("");

  // 国家 / 地区
  const cc = {};
  for (const h of Object.values(dayData?.hours ?? {})) for (const [k, n] of Object.entries(h.cc ?? {})) bump(cc, k, n);
  if (Object.keys(cc).length) {
    const all = sum(cc);
    const t5 = sorted(cc).slice(0, 5);
    L.push("## 国家 / 地区（按请求，Cloudflare 判断）", "", t5.map(([k, n]) => `${k} ${pct(n, all)}`).join(" · ") + (sorted(cc).length > 5 ? " · 其他 " + pct(all - sum(Object.fromEntries(t5)), all) : ""), "");
  }

  // 建议
  const tips = suggestions({ D, P, dist, devs, oldReq, oldDev, capableOld, capable, macVersions, activeHours });
  L.push("## 优化建议（按数据自动给出）", "");
  tips.forEach((t, i) => L.push(`${i + 1}. ${t}`));
  L.push("");

  // 反馈
  L.push("## 新收到的反馈", "");
  if (!feedback.length) L.push("（没有新的反馈）");
  const CAT = { bug: "🐞 问题", idea: "💡 建议", praise: "❤️ 表扬", other: "💬 其他" };
  for (const f of feedback) {
    const when = new Date(f.ts + TZ_OFFSET_MS).toISOString().slice(5, 16).replace("T", " ");
    L.push(`- **${CAT[f.category] ?? f.category}** · ${f.platform} ${f.version} · ${when}${f.country ? ` · ${f.country}` : ""}${f.contact ? ` · 联系方式：${f.contact}` : ""} · \`${f.id}\``);
    for (const line of String(f.text).split("\n")) L.push(`  > ${line}`);
  }
  L.push("", `---`, `生成：scripts/relay_daily_report.mjs · 数据：/_relay/stats（北京时间 ${day}）`);

  const summary = [
    `噜噜中转 ${day}：日活设备 ${fmt(dist.devices ?? 0)}（${delta(dist.devices ?? 0, prev ? prev.distinct?.devices ?? 0 : null)}），活跃房间 ${fmt(rooms(dist))}（配对 ${fmt(dist.rooms?.pairs ?? 0)} / 群 ${fmt(dist.rooms?.groups ?? 0)}）`,
    `请求 + 帧 ${fmt(D.total)}，长连接 ${pct(ws, ws + old)}，429 ${pct(throttled(D), D.total)}，5xx ${pct(st["5xx"] ?? 0, D.total)}；估算 Worker ${fmt(D.billing.worker)} / DO ${fmt(D.billing.do)}`,
    `旧版（≤ 0.25）占请求 ${pct(oldReq, D.total)}；新反馈 ${feedback.length} 条`,
    ...(tips.length ? [`建议：${tips[0].replace(/\*\*/g, "").slice(0, 120)}`] : []),
  ];
  return { markdown: L.join("\n") + "\n", summary };
}

/** 规则式建议（按影响排序，最多 4 条）。 */
export function suggestions({ D, dist, devs, oldReq, oldDev, capableOld, capable, activeHours = 24 }) {
  const out = [];
  const total = Math.max(1, D.total);
  const perDev = (labels) => {
    let n = 0, d = 0;
    for (const l of labels) { n += D.byClient[l] ?? 0; d += devs[l] ?? 0; }
    return d ? n / d : null;
  };
  if (oldReq / total > 0.05) {
    const oldLabels = Object.keys(D.byClient).filter(isOld);
    const newLabels = Object.keys(D.byClient).filter((l) => !isOld(l) && /^(mac|windows|linux) \d/.test(l));
    const worst = sorted(Object.fromEntries(oldLabels.map((l) => [l, D.byClient[l]])))[0];
    const a = perDev(oldLabels), b = perDev(newLabels);
    out.push({
      score: oldReq / total,
      text: `**旧版占请求 ${pct(oldReq, total)}**，但只有 ${fmt(oldDev)} 台设备（${pct(oldDev, dist.devices ?? 0)}）；最多的是 ${worst[0]}（${pct(worst[1], total)}）。` +
        (a && b ? `旧版每台设备每天 ${fmt(a)} 次，新版 ${fmt(b)} 次（${(a / b).toFixed(1)} 倍）。` : "") +
        "建议：在群公告 / 网页版横幅里提醒这些用户升级；或者让中转对旧版的高频写入回更长的 Retry-After。",
    });
  }
  const t429 = sum(Object.fromEntries(Object.entries(D.byStatus).filter(([s]) => s.startsWith("429"))));
  if (t429 / total > 0.02) {
    const memo = D.byStatus["429memo"] ?? 0;
    const by = {};
    for (const [k, n] of Object.entries(D.clientStatus)) if (k.split("|")[1].startsWith("429")) bump(by, k.split("|")[0], n);
    const [who, n] = sorted(by)[0];
    out.push({
      score: t429 / total,
      text: `**限速 429 占 ${pct(t429, total)}**（其中 ${pct(memo, t429)} 由 Worker 直接挡掉，没进 DO）；${pct(n, t429)} 来自 ${who}。` +
        (isOld(who) ? "这是不认 Retry-After 的旧版在重试：升级提醒最有效。" : "看看这个版本是不是有循环在不停重试（退避有没有生效）。"),
    });
  }
  if (capable > 0 && capableOld / capable > 0.3) {
    out.push({ score: (capableOld / capable) * 0.3, text: `**支持长连接的客户端有 ${pct(capableOld, capable)} 还在走 REST / SSE**：每次写都是 1 个 Worker 请求 + 1 个 DO 请求（长连接只要 1/20）。看看是不是公司代理拦了 WebSocket、或者回退以后这次运行再也不试（docs/upgrade-compat.md §30「自动退回」）。` });
  }
  const presence = Object.entries(D.byCategory).find(([c]) => c === "在线心跳")?.[1] ?? 0;
  const pres = presence / Math.max(1, dist.devices ?? 0);
  if (dist.devices && pres > 1600) {
    out.push({ score: Math.min(0.5, pres / 16000), text: `**在线心跳每台设备每天 ${fmt(pres)} 次**：55 秒一次、整天在线也只有 1,571 次，说明有客户端写得比约定勤（2026-12-10 的 Windows 10 秒一次就是这样）。按客户端看「每台设备」那一列找出是谁。` });
  }
  const tools = Object.fromEntries(Object.entries(D.clientKinds ?? {}).map(([l, k]) => [l, k["rest.r.tools"] ?? 0]).filter(([, n]) => n > 0));
  const toolsN = sum(tools);
  if (toolsN / total > 0.03) {
    const top = sorted(tools).slice(0, 3).map(([l, n]) => `${l}${devs[l] ? `（每台设备每小时 ${(n / devs[l] / Math.max(1, activeHours)).toFixed(1)} 次）` : ""}`).join("、");
    const oldShare = sum(Object.fromEntries(Object.entries(tools).filter(([l]) => isOld(l)))) / toolsN;
    out.push({
      score: toolsN / total,
      text: `**小工具读取（REST GET …/tools/…）占 ${pct(toolsN, total)}**，最多的是 ${top}；其中旧版占 ${pct(oldShare, 1)}。` +
        "≤ 0.25 的网页 / Windows 每 10 分钟读一次眼药水设置、提醒气泡开着时每分钟读一次当天打卡；Mac ≤ 0.29.0 每 10 分钟走 REST（v0.29.1 起走长连接）。" +
        "能做的：提醒升级；如果新版本也很高，查是不是提醒气泡一直开着没人点（每分钟一次）。",
    });
  }
  const pre = D.byCategory["CORS 预检"] ?? 0;
  if (pre / Math.max(1, D.billing.worker) > 0.05) {
    const who = {};
    for (const [l, k] of Object.entries(D.clientKinds ?? {})) if (k.preflight) who[l] = k.preflight;
    const oldPre = sum(Object.fromEntries(Object.entries(who).filter(([l]) => isOld(l))));
    const [top, topN] = sorted(who)[0] ?? ["–", 0];
    out.push({ score: pre / D.billing.worker / 2, text: `**CORS 预检占 Worker 请求 ${pct(pre, D.billing.worker)}**：每个预检都是一个 Worker 请求；最多的是 ${top}（${pct(topN, pre)}），旧版合计 ${pct(oldPre, pre)}。` +
      (oldPre / pre > 0.8 ? "≤ 0.25 的写请求带 no-store，Chromium 每次都先预检（v0.26 起没有了，中转的 Access-Control-Max-Age 是 86400）：只能靠升级。" : "看看这个版本是不是有请求带了自定义头 / 非简单的 Content-Type，或者 no-store 让预检缓存失效。") });
  }
  const s5 = D.byStatus["5xx"] ?? 0;
  if (s5 / total > 0.005) out.push({ score: 0.2 + s5 / total, text: `**5xx 占 ${pct(s5, total)}**：中转出错或超了 Cloudflare 的额度。去 Cloudflare 后台看 lulupet-relay 的 Errors 和 Durable Objects 用量。` });
  const inv = D.byCategory["无效请求（扫描器等）"] ?? 0;
  if (inv / total > 0.05) out.push({ score: inv / total / 2, text: `**无效请求占 ${pct(inv, total)}**（扫描器、错的路径）：可以在 Cloudflare 加一条 WAF 规则，只放行 /pairs/、/groups/、/_relay/ 开头的路径。` });
  if (!out.length) {
    const [c, n] = sorted(D.byCategory)[0] ?? ["–", 0];
    out.push({ score: 0, text: `今天没有明显异常。量最大的是「${c}」（${pct(n, total)}），想再省就从它下手。` });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 4).map((t) => t.text);
}

// ---- 命令行 ----

function args(argv) {
  const o = { url: process.env.LULU_RELAY_URL || DEFAULT_URL, tokenFile: DEFAULT_TOKEN, outDir: join(ROOT, "design", "reports", "daily"), feedback: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => { if (i + 1 >= argv.length) throw new Error(`${a} 后面缺值`); return argv[++i]; };
    if (a === "--day") o.day = next();
    else if (a === "--url") o.url = next();
    else if (a === "--token-file") o.tokenFile = next();
    else if (a === "--out-dir") o.outDir = resolve(next());
    else if (a === "--out") o.out = resolve(next());
    else if (a === "--from-json") o.fromJson = resolve(next());
    else if (a === "--stdout") o.stdout = true;
    else if (a === "--no-feedback") o.feedback = false;
    else if (a === "-h" || a === "--help") { console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 16).join("\n")); process.exit(0); }
    else throw new Error(`不认识的参数：${a}`);
  }
  o.day ??= addDays(shanghaiDay(Date.now()), -1);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(o.day)) throw new Error("--day 要写成 YYYY-MM-DD");
  return o;
}

function readToken(file) {
  if (!existsSync(file)) throw new Error(`没有令牌文件 ${file}：先运行 scripts/relay_stats_setup.sh`);
  const mode = statSync(file).mode & 0o777;
  if (mode & 0o077) console.error(`注意：${file} 的权限是 ${mode.toString(8)}，应该是 600（chmod 600 "${file}"）`);
  const token = readFileSync(file, "utf8").trim();
  if (!token) throw new Error(`${file} 是空的`);
  return token;
}

async function getJSON(base, path, token) {
  const res = await fetch(new URL(path, base), { headers: { authorization: `Bearer ${token}`, accept: "application/json" }, redirect: "error" });
  if (res.status === 404) throw new Error(`${path.split("?")[0]} 回 404：令牌不对，或中转还没开统计（STATS_TOKEN 没装 / 没部署）`);
  if (!res.ok) throw new Error(`${path.split("?")[0]} 回 ${res.status}`);
  return res.json();
}

/** 反馈：从游标之后取（每次最多 500 条，取完为止）。 */
async function newFeedback(base, token, cursor) {
  const items = [];
  let since = Math.max(0, (cursor.since ?? 0) - 1);
  for (let page = 0; page < 20; page++) {
    const r = await getJSON(base, `/_relay/feedback?since=${since}&limit=500`, token);
    const fresh = r.items.filter((f) => !(f.ts === cursor.since && (cursor.ids ?? []).includes(f.id)));
    items.push(...fresh.filter((f) => !items.some((g) => g.id === f.id)));
    if (r.items.length < 500) break;
    since = r.items[r.items.length - 1].ts - 1;
  }
  return items;
}

async function main() {
  const o = args(process.argv.slice(2));
  let dayData, daysData, feedback = [];
  const cursorFile = join(o.outDir, ".feedback-cursor.json");
  let cursor = null;
  if (o.fromJson) {
    const j = JSON.parse(readFileSync(o.fromJson, "utf8"));
    ({ day: dayData, days: daysData } = j);
    feedback = j.feedback ?? [];
  } else {
    const base = new URL(o.url);
    if (base.protocol !== "https:" && !["127.0.0.1", "localhost", "[::1]"].includes(base.hostname)) throw new Error("中转地址要用 https://");
    const token = readToken(o.tokenFile);
    dayData = await getJSON(base, `/_relay/stats?day=${o.day}`, token);
    daysData = await getJSON(base, `/_relay/stats?days=8&until=${o.day}`, token);
    if (o.feedback) {
      cursor = existsSync(cursorFile) ? JSON.parse(readFileSync(cursorFile, "utf8")) : { since: 0, ids: [] };
      feedback = await newFeedback(base, token, cursor);
    }
  }
  const { markdown, summary } = buildReport({ day: o.day, dayData, daysData, feedback, macVersions: macVersionsFromGit() });
  const out = o.out ?? join(o.outDir, `${o.day}.md`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, markdown);
  if (cursor && feedback.length) {
    const since = Math.max(...feedback.map((f) => f.ts));
    writeFileSync(cursorFile, JSON.stringify({ since, ids: feedback.filter((f) => f.ts === since).map((f) => f.id) }) + "\n");
  }
  if (o.stdout) console.log(markdown);
  for (const s of summary) console.log(s);
  console.log(`报告：${out}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(`relay_daily_report: ${e.message}`); process.exit(1); });
}
