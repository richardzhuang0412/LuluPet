// v0.26 relay busy: why the server can't be reached (core/link.js = the Mac's RelayLink), its wording, the gate's count
// of network errors in a row, the status line / badge / lounge note, the 「没发出去」 helper (once per page).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  classifyLink, linkLine, linkBadge, loungeLinkNote, unsentHelp, OnceGate, LINK_TEXT, UNSENT_TEXT, BUSY_AFTER_FAILURES,
} from "../js/core/link.js";
import { RetryGate } from "../js/core/retry.js";
globalThis.location ??= new URL("http://127.0.0.1/");
const { connectionLine, partnerBadge, partnerHeadline, linkFor } = await import("../js/ui/status.js");

test("classifyLink: offline only without network; busy only for the hosted relay", () => {
  assert.equal(classifyLink({ online: false, hosted: true, kind: "throttled" }), "offline");
  assert.equal(classifyLink({ online: true, hosted: true, kind: "throttled" }), "busy");
  for (const status of [429, 500, 502, 503]) assert.equal(classifyLink({ hosted: true, kind: "http", status }), "busy", String(status));
  assert.equal(classifyLink({ hosted: true, kind: "http", status: 404 }), "unreachable");
  assert.equal(classifyLink({ hosted: true, kind: "network", failures: 1 }), "unreachable");
  assert.equal(classifyLink({ hosted: true, kind: "network", failures: BUSY_AFTER_FAILURES }), "busy", "a real 1027 page has no CORS");
  assert.equal(BUSY_AFTER_FAILURES, 3);
  assert.equal(classifyLink({ hosted: false, kind: "throttled", status: 429, failures: 9 }), "unreachable", "own Firebase is never 「太挤了」");
  assert.equal(classifyLink({ hosted: false, online: false }), "offline");
});

test("wording: 网络断开 only when offline", () => {
  assert.equal(linkLine("offline", true), "未连接：网络断开，正在重试");
  assert.equal(linkLine("busy", true), "噜噜中转现在太挤了，正在等它空出来");
  assert.equal(linkLine("unreachable", true), "连不上噜噜中转，正在重试");
  assert.equal(linkLine("unreachable", false), "连不上数据库，正在重试");
  assert.equal(linkLine("busy", false), "连不上数据库，正在重试");
  for (const t of ["busy", "unreachable"]) for (const h of [true, false]) assert.doesNotMatch(linkLine(t, h), /网络断开/);
  assert.deepEqual(linkBadge("busy", true), { dot: "⚠️", text: "连不上中转" });
  assert.deepEqual(linkBadge("unreachable", false), { dot: "⚠️", text: "连不上数据库" });
  assert.deepEqual(linkBadge("offline", true), { dot: "⚠️", text: "网络断开" });
  assert.equal(loungeLinkNote("offline"), "断网了，重连中");
  assert.equal(loungeLinkNote("busy"), "中转太挤了，等它空出来");
  assert.equal(loungeLinkNote("unreachable"), "连不上服务器，重连中");
});

test("status.js: the connection line follows the trouble; TA's badge is not a stale 🟢 在线 while we can't reach the server", () => {
  assert.equal(connectionLine("offline", null, { trouble: "busy", hosted: true }).text, LINK_TEXT.busy);
  assert.equal(connectionLine("offline", null, { trouble: "unreachable", hosted: false }).text, LINK_TEXT.unreachableOwn);
  assert.equal(connectionLine("offline", null, { trouble: "offline", hosted: true }).text, LINK_TEXT.offline);
  assert.equal(connectionLine("offline").text, LINK_TEXT.offline, "old callers");
  const p = { lastSeen: Date.now() };
  assert.deepEqual(partnerBadge(p, true), { dot: "🟢", text: "在线" });
  assert.deepEqual(partnerBadge(p, true, Date.now(), { trouble: "busy", hosted: true }), { dot: "⚠️", text: "连不上中转" });
  assert.equal(partnerHeadline(p, true, { trouble: "busy", hosted: true }), "连不上中转");
  assert.equal(partnerHeadline(p, true), "对方在线");
});

test("unsentHelp: the 自建数据库 helper only for the hosted relay; plain lines otherwise", () => {
  const busy = unsentHelp("busy", true);
  assert.equal(busy.text + UNSENT_TEXT.busyLink, "噜噜中转现在太挤了，这条没发出去。可以过一会儿点重发；想一直稳定，可以 10 分钟建一个自己的免费数据库 → 怎么建");
  assert.equal(busy.link, true);
  assert.equal(unsentHelp("unreachable", true).link, true);
  assert.deepEqual(unsentHelp("offline", true), { text: "网络断开了，这条没发出去。连上网后点重发", link: false });
  assert.deepEqual(unsentHelp("unreachable", false), { text: "连不上数据库，这条没发出去。过一会儿点重发", link: false });
  assert.equal(unsentHelp(null, true).link, false);
  assert.equal(UNSENT_TEXT.retry, "没发出去 · 重发");
});

test("OnceGate: the helper is shown once per page session", () => {
  const g = new OnceGate();
  assert.equal(g.take(), true);
  assert.equal(g.take(), false);
  assert.equal(g.take(), false);
});

test("RetryGate.trouble: network errors in a row while online → busy (hosted); any answer resets the count", () => {
  let now = 1_000_000;
  const g = new RetryGate({ now: () => now });
  assert.equal(g.trouble({ hosted: true }), "unreachable");
  g.onNetworkError(); g.onNetworkError();
  assert.equal(g.trouble({ hosted: true }), "unreachable");
  g.onNetworkError();
  assert.equal(g.trouble({ hosted: true }), "busy");
  assert.equal(g.trouble({ hosted: true, online: false }), "offline");
  assert.equal(g.trouble({ hosted: false }), "unreachable");
  g.onResponse(200);
  assert.equal(g.netFailures, 0);
  assert.equal(g.trouble({ hosted: true }), "unreachable");
  g.onResponse(429, { retryAfter: "60" });
  assert.equal(g.trouble({ hosted: true }), "busy", "held");
  now += 61_000;
  assert.equal(g.trouble({ hosted: true }), "busy", "a 429 within the last 5 min");
  g.onResponse(200);
  assert.equal(g.trouble({ hosted: true }), "unreachable", "the last answer was fine");
});

test("linkFor: TA's badge follows the pair's connection (offline / misconfigured → trouble, reads work → none)", () => {
  const a = linkFor("offline", "busy", true, null);
  assert.deepEqual(a, { trouble: "busy", hosted: true });
  assert.equal(linkFor("offline", "busy", true, a), a, "unchanged → same object (no redraw)");
  assert.equal(linkFor("connecting", null, true, a), a, "a reconnect attempt is no news");
  assert.deepEqual(linkFor("offline", undefined, false, null), { trouble: "unreachable", hosted: false });
  assert.deepEqual(linkFor("misconfigured", null, false, null), { trouble: "unreachable", hosted: false });
  assert.equal(linkFor("connected", null, true, a), null);
  assert.equal(linkFor("polling", null, true, a), null);
});

test("createHelperSlot: one helper per page session, shared by the pair and the 客厅; it leaves with its message", async () => {
  const { createHelperSlot } = await import("../js/core/link.js");
  const gate = new OnceGate();
  const pair = createHelperSlot(gate), lounge = createHelperSlot(gate);
  assert.equal(pair.note("a", "busy", true), true);
  assert.deepEqual(pair.forId("a"), { id: "a", trouble: "busy", hosted: true });
  assert.equal(pair.note("b", "busy", true), false, "the second failure: only 「没发出去 · 重发」");
  assert.equal(lounge.note("c", "busy", true), false, "the 客厅 shares the once");
  assert.equal(pair.forId("b"), null);
  pair.drop("a");
  assert.equal(pair.forId("a"), null);
  assert.equal(pair.note("d", "busy", true), false, "not again after a resend");
});

test("Windows settings: no Chrome hint, the desktop app's version (VM test v0.26)", async () => {
  const { keepAliveNote, versionLine } = await import("../js/ui/settings-tab.js");
  assert.match(keepAliveNote(null), /Chrome 设置/);
  assert.equal(keepAliveNote({ isDesktop: true }), null);
  assert.equal(versionLine("0.25.0", null), "网页版 v0.25.0");
  assert.equal(versionLine(null, null), "网页版");
  assert.equal(versionLine("0.25.0", { isDesktop: true, version: "0.26.0" }), "Windows 版 v0.26.0");
  assert.equal(versionLine("0.25.0", { isDesktop: true, version: "0.26.0", platform: "windows" }), "Windows 版 v0.26.0");
  assert.equal(versionLine("0.25.0", { isDesktop: true, version: "0.28.0", platform: "linux" }), "Linux 版 v0.28.0");
  assert.equal(versionLine(null, { isDesktop: true, platform: "linux" }), "Linux 版");
});
