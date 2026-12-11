// 💬 意见反馈 (v0.29): js/core/feedback.js — the exact relay contract, validation, platform / version, answers, the
// form's draft and error states — sent for real to a local stub (feedback-stub.mjs, never the live relay), plus the
// wiring: 设置 → 更多, the Windows / Linux tray action, the relay address.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as F from "../js/core/feedback.js";
import { RELAY_URL } from "../js/core/hosted.js";
import { startFeedbackStub, checkBody } from "./feedback-stub.mjs";

const read = (p) => readFileSync(fileURLToPath(new URL(`../../${p}`, import.meta.url)), "utf8");

/** The UI's store, in memory. */
function memStore(init = {}) {
  const m = new Map(Object.entries(init));
  return { get: (k, d = null) => (m.has(k) ? structuredClone(m.get(k)) : d), set: (k, v) => m.set(k, structuredClone(v)), remove: (k) => m.delete(k), map: m };
}

let stub;
before(async () => { stub = await startFeedbackStub(); });
after(async () => { await stub?.close(); });

test("payload: exactly the contract (keys, order, types); text / contact trimmed; empty contact → null", () => {
  const p = F.buildFeedbackPayload({ category: "idea", text: "  想要一个睡觉的动作\n", contact: "  小红书 噜噜粉 ", platform: "windows", version: "0.29.0" });
  assert.equal(JSON.stringify(p), '{"v":1,"category":"idea","text":"想要一个睡觉的动作","contact":"小红书 噜噜粉","app":{"platform":"windows","version":"0.29.0"},"lang":"zh"}');
  assert.equal(checkBody(p), null);
  const q = F.buildFeedbackPayload({ category: "bug", text: "x", contact: "   ", platform: "web", version: null });
  assert.equal(q.contact, null);
  assert.deepEqual(q.app, { platform: "web", version: "0.0.0" }, "web before version.json: still x.y.z");
  assert.equal(F.buildFeedbackPayload({ category: "praise", text: "x", platform: "nope", version: "v1.2.3-beta" }).app.platform, "web");
  assert.equal(F.buildFeedbackPayload({ category: "praise", text: "x", platform: "android", version: "v1.2.3-beta" }).app.version, "1.2.3");
  assert.throws(() => F.buildFeedbackPayload({ category: "bug", text: "  ", platform: "web", version: "1.0.0" }));
  // Nothing else goes along: no ids, pair code, device, logs.
  assert.deepEqual(Object.keys(p), ["v", "category", "text", "contact", "app", "lang"]);
});

test("validation: category, 1–2000 chars (trimmed), contact ≤ 100", () => {
  const ok = { category: "bug", text: "a", contact: "" };
  assert.equal(F.validateFeedback(ok), null);
  assert.equal(F.validateFeedback({ ...ok, text: "" }), "empty");
  assert.equal(F.validateFeedback({ ...ok, text: " \n\t " }), "empty");
  assert.equal(F.validateFeedback({ ...ok, text: "字".repeat(2000) }), null);
  assert.equal(F.validateFeedback({ ...ok, text: "字".repeat(2001) }), "tooLong");
  assert.equal(F.validateFeedback({ ...ok, text: "  " + "a".repeat(2000) + "  " }), null, "surrounding spaces don't count");
  assert.equal(F.validateFeedback({ ...ok, contact: "c".repeat(100) }), null);
  assert.equal(F.validateFeedback({ ...ok, contact: "c".repeat(101) }), "contactTooLong");
  assert.equal(F.validateFeedback({ ...ok, category: "rant" }), "error");
  assert.equal(F.MAX_TEXT, 2000);
  assert.equal(F.MAX_CONTACT, 100);
  assert.deepEqual(F.CATEGORIES.map((c) => c.value), ["bug", "idea", "praise", "other"]);
  assert.deepEqual(F.CATEGORIES.map((c) => c.label), ["🐞 有 bug", "💡 想要的功能", "🥰 夸夸", "💬 其他"]);
  assert.ok(F.CATEGORIES.every((c) => c.placeholder && c.placeholder.length < 80));
});

test("platform from the bridge; version; what the privacy line says", () => {
  assert.equal(F.feedbackPlatform(null), "web");
  assert.equal(F.feedbackPlatform({ isDesktop: false, platform: "linux" }), "web");
  assert.equal(F.feedbackPlatform({ isDesktop: true, platform: "windows" }), "windows");
  assert.equal(F.feedbackPlatform({ isDesktop: true }), "windows", "older Windows bridge without platform");
  for (const p of ["linux", "android", "ios"]) assert.equal(F.feedbackPlatform({ isDesktop: true, platform: p }), p);
  assert.equal(F.feedbackVersion("0.28.1"), "0.28.1");
  assert.equal(F.feedbackVersion(""), "0.0.0");
  assert.equal(F.sentAlongLine("windows", "0.29.0"), "会一起发送：平台和版本（Windows 0.29.0）。不会发送聊天记录、配对码或其他任何内容。");
  assert.equal(F.sentAlongLine("web", "0.29.0"), "会一起发送：平台和版本（网页版 0.29.0）。不会发送聊天记录、配对码或其他任何内容。");
});

test("answers: 201 → sent, 429 → tooMany, 413 → tooLarge, others → error; messages in plain words", () => {
  assert.equal(F.classifyStatus(201), "sent");
  assert.equal(F.classifyStatus(429), "tooMany");
  assert.equal(F.classifyStatus(413), "tooLarge");
  for (const s of [400, 404, 500, 503]) assert.equal(F.classifyStatus(s), "error");
  assert.equal(F.MESSAGES.sent, "谢谢！已经收到啦");
  assert.equal(F.MESSAGES.offline, "没连上网，稍后再试");
  assert.equal(F.MESSAGES.tooMany, "发得有点多啦，过一会儿再试");
  assert.equal(F.feedbackURL(RELAY_URL), "https://relay.richzlulupet.com/_relay/feedback");
  assert.equal(F.feedbackURL("http://127.0.0.1:8787/"), "http://127.0.0.1:8787/_relay/feedback");
});

test("send to the local stub: 201 stored as sent; 429 / 500 / 400; offline and a closed port → offline", async () => {
  const payload = F.buildFeedbackPayload({ category: "bug", text: "点了去找 TA 卡住了", contact: null, platform: "linux", version: "0.29.0" });
  stub.setMode("ok");
  assert.equal(await F.sendFeedback(payload, { base: stub.url, fetchFn: fetch }), "sent");
  assert.deepEqual(stub.received.at(-1), payload);
  stub.setMode("429");
  assert.equal(await F.sendFeedback(payload, { base: stub.url, fetchFn: fetch }), "tooMany");
  stub.setMode("500");
  assert.equal(await F.sendFeedback(payload, { base: stub.url, fetchFn: fetch }), "error");
  stub.setMode("ok");
  assert.equal(await F.sendFeedback({ ...payload, extra: 1 }, { base: stub.url, fetchFn: fetch }), "error", "the stub is strict: 400");
  let called = false;
  assert.equal(await F.sendFeedback(payload, { base: stub.url, fetchFn: () => { called = true; }, online: false }), "offline");
  assert.equal(called, false, "offline: not even tried");
  assert.equal(await F.sendFeedback(payload, { base: "http://127.0.0.1:9", fetchFn: fetch, timeoutMs: 3000 }), "offline");
  // what goes on the wire: POST, JSON, no cookies
  let seen;
  await F.sendFeedback(payload, { base: "https://relay.example", fetchFn: async (url, init) => { seen = { url, init }; return { status: 201 }; } });
  assert.equal(seen.url, "https://relay.example/_relay/feedback");
  assert.equal(seen.init.method, "POST");
  assert.equal(seen.init.headers["Content-Type"], "application/json");
  assert.equal(seen.init.credentials, "omit");
  assert.deepEqual(JSON.parse(seen.init.body), payload);
});

test("form: draft kept on every edit (and restored), errors keep the text, success clears it, no double send", async () => {
  const storage = memStore();
  let answer = "offline";
  const sent = [];
  let release;
  const send = (p) => { sent.push(p); return answer === "hold" ? new Promise((r) => { release = r; }) : Promise.resolve(answer); };
  const form = F.createFeedbackForm({ storage, platform: "web", version: () => "0.29.0", send });
  assert.equal(form.state().category, "bug");
  assert.equal(form.state().canSend, false, "empty: 发送 off");
  assert.equal(await form.submit(), "empty");
  assert.equal(sent.length, 0);
  form.setCategory("idea");
  assert.equal(form.state().placeholder, F.CATEGORIES[1].placeholder, "placeholder follows the category");
  form.setText("想要噜噜会打哈欠");
  form.setContact("小红书：噜噜粉");
  assert.deepEqual(storage.get(F.DRAFT_KEY), { category: "idea", text: "想要噜噜会打哈欠", contact: "小红书：噜噜粉" });
  assert.equal(form.state().count, 8);
  assert.equal(form.state().sentAlong, "会一起发送：平台和版本（网页版 0.29.0）。不会发送聊天记录、配对码或其他任何内容。");

  // a new form (sheet closed and opened again, or the page reloaded) starts from the draft
  const again = F.createFeedbackForm({ storage, platform: "web", version: "0.29.0", send });
  assert.equal(again.state().text, "想要噜噜会打哈欠");
  assert.equal(again.state().category, "idea");

  for (const [a, msg] of [["offline", "没连上网，稍后再试"], ["tooMany", "发得有点多啦，过一会儿再试"], ["error", "没发出去，稍后再试"], ["weird", "没发出去，稍后再试"]]) {
    answer = a;
    await form.submit();
    assert.equal(form.state().message, msg, a);
    assert.equal(form.state().text, "想要噜噜会打哈欠", `${a}: text kept`);
    assert.ok(storage.get(F.DRAFT_KEY), `${a}: draft kept`);
  }
  // a send that throws is an error too, text kept
  const boom = F.createFeedbackForm({ storage, platform: "web", version: "0.29.0", send: () => { throw new Error("x"); } });
  assert.equal(await boom.submit(), "error");
  assert.equal(boom.state().text, "想要噜噜会打哈欠");
  // editing after an error clears the message
  form.setText("想要噜噜会打哈欠！");
  assert.equal(form.state().status, "idle");
  assert.equal(form.state().message, null);

  answer = "hold";
  const n = sent.length;
  const p1 = form.submit();
  assert.equal(form.state().status, "sending");
  assert.equal(form.state().message, "正在发送…");
  assert.equal(form.state().canSend, false);
  await form.submit();
  assert.equal(sent.length, n + 1, "a second press while sending does nothing");
  release("sent");
  assert.equal(await p1, "sent");
  assert.equal(form.state().message, "谢谢！已经收到啦");
  assert.equal(form.state().text, "");
  assert.equal(form.state().contact, "");
  assert.equal(storage.get(F.DRAFT_KEY), null, "draft gone after sending");
  assert.deepEqual(sent.at(-1), { v: 1, category: "idea", text: "想要噜噜会打哈欠！", contact: "小红书：噜噜粉", app: { platform: "web", version: "0.29.0" }, lang: "zh" });
  form.again();
  assert.equal(form.state().status, "idle");
  assert.equal(form.state().category, "idea", "category stays for the next one");
});

test("form: limits — text over 2000 is cut, a broken stored draft is ignored", () => {
  const storage = memStore({ [F.DRAFT_KEY]: { category: "nope", text: 5, contact: ["x"] } });
  const form = F.createFeedbackForm({ storage, platform: "mac", version: "1.0.0", send: async () => "sent" });
  assert.deepEqual([form.state().category, form.state().text, form.state().contact], ["bug", "", ""]);
  form.setText("a".repeat(2500));
  assert.equal(form.state().text.length, 2000);
  assert.equal(form.state().canSend, true);
  form.setContact("c".repeat(150));
  assert.equal(form.state().contact.length, 100);
  form.setCategory("rant");
  assert.equal(form.state().category, "bug");
});

test("wiring: 设置 → 更多 has 「💬 意见反馈」 next to 帮助; the tray opens it; it goes to the relay, not the pair's database", () => {
  const settings = read("web/js/ui/settings-tab.js");
  assert.match(settings, /helpButton\("帮助 \/ 常见问题"\),\n\s+feedbackButton\(appVersion\)\)/);
  const ui = read("web/js/ui/feedback.js");
  assert.match(ui, /"💬 意见反馈"/);
  assert.match(ui, /base: relayURL\(\)/);
  assert.doesNotMatch(ui, /databaseURL|pairCode|config/);
  const app = read("web/js/app.js");
  assert.match(app, /window\.__luluOpenFeedback = \(\) => \{ showPanel\("settings"\); openFeedback\(/);
  assert.match(app, /appVersion: \(\) => version,/);
  const early = read("windows/renderer/desktop-early.js");
  assert.match(early, /payload\.sheet === "feedback" && typeof window\.__luluOpenFeedback === "function"/);
  // nothing is sent without pressing 发送: the only call of submit() is the button
  assert.deepEqual([...ui.matchAll(/\.submit\(\)/g)].length, 1);
  assert.match(ui, /onclick: \(\) => form\.submit\(\)/);
});
