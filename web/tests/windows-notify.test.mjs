// Windows notifications (v0.24.2): every notification the page raises is shown by the Electron main process
// (windows/notify.js via IPC desktop:notify), because a page / service-worker notification never hears its click in
// Electron on Windows (VM v0.24.1). Checks the IPC schema (allow-listed fields, caps, action ids, only from the app's own
// pages), tag replacement, the click / button routing back to the page, and the page side (web/js/ui/notify.js) taking
// the desktop path with the same buttons and handing clicks to the same handler a service-worker click reaches.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import Module from "node:module";

const HERE = dirname(fileURLToPath(import.meta.url));
const WIN = resolve(HERE, "../../windows");
const require = createRequire(import.meta.url);
const { sanitizeNote, createNotifier } = require(join(WIN, "notify.js"));

const made = [];
class FakeNotification {
  static isSupported() { return true; }
  constructor(o) { this.opts = o; this.ev = {}; this.shown = false; this.closed = false; made.push(this); }
  on(e, fn) { this.ev[e] = fn; }
  show() { this.shown = true; }
  close() { this.closed = true; this.ev.close?.(); }
}

test("schema: only allow-listed fields, capped, action ids from the allow-list, at most 2", () => {
  assert.equal(sanitizeNote(null), null);
  assert.equal(sanitizeNote({ body: "no title" }), null);
  assert.equal(sanitizeNote({ title: 42 }), null);
  assert.equal(sanitizeNote({ title: "   " }), null);
  const n = sanitizeNote({
    title: "t".repeat(200), body: "b".repeat(1000), silent: "yes", sticky: 1, tag: "msg-abc", route: "r".repeat(999),
    icon: "C:\\evil.png", toastXml: "<toast/>", onclick: "x",
    actions: [{ id: "done", title: "喝了 ✓ 喝了 ✓ 喝了 ✓ 喝了 ✓ 喝了" }, { id: "rm -rf", title: "x" }, { id: "later", title: "等会儿" }, { id: "now", title: "马上" }],
  });
  assert.deepEqual(Object.keys(n).sort(), ["actions", "body", "route", "show", "silent", "sticky", "tag", "title"]);
  assert.equal(n.title.length, 80);
  assert.equal(n.body.length, 200);
  assert.equal(n.route.length, 300);
  assert.equal(n.silent, false, "only a real true");
  assert.equal(n.sticky, false);
  assert.equal(n.show, true, "default: a click brings the window up");
  assert.deepEqual(n.actions.map((a) => a.id), ["done"], "unknown id dropped; only the first two entries are looked at");
  assert.ok(n.actions[0].title.length <= 16);
  assert.equal(sanitizeNote({ title: "x", tag: "has space" }).tag, null);
  assert.equal(sanitizeNote({ title: "x", tag: "x".repeat(81) }).tag, null);
  assert.equal(sanitizeNote({ title: "x", show: false }).show, false);
  assert.deepEqual(sanitizeNote({ title: "x", actions: [{ id: "done", title: "a" }, { id: "done", title: "b" }] }).actions, [{ id: "done", title: "a" }]);
});

test("notifier: buttons, sticky, tag replaces, a click / a button goes back with the route", () => {
  made.length = 0;
  const got = [];
  const nt = createNotifier({ Notification: FakeNotification, icon: "icon.png", onActivate: (x) => got.push(x) });
  assert.equal(nt.show({ title: "💧 喝水", body: "「等会儿」10 分钟后再提醒", tag: "own-water", sticky: true, route: "R1",
    actions: [{ id: "done", title: "喝了" }, { id: "later", title: "等会儿" }] }), true);
  const a = made[0];
  assert.equal(a.shown, true);
  assert.deepEqual(a.opts.actions, [{ type: "button", text: "喝了" }, { type: "button", text: "等会儿" }]);
  assert.equal(a.opts.timeoutType, "never");
  assert.equal(a.opts.icon, "icon.png");
  assert.equal(a.opts.silent, false);

  nt.show({ title: "💧 喝水 again", tag: "own-water", route: "R2", actions: [{ id: "done", title: "喝了" }, { id: "later", title: "等会儿" }] });
  assert.equal(a.closed, true, "same tag: the older one goes");
  const b = made[1];
  b.ev.action({}, 1);                                  // Electron (event, index)
  assert.deepEqual(got.at(-1), { action: "later", route: "R2", show: false }, "a button does not pull the window up");
  b.ev.click();
  assert.equal(got.length, 1, "one answer per notification");

  nt.show({ title: "TA 说：", route: "R3", actions: [{ id: "now", title: "马上" }, { id: "later", title: "等会儿" }] });
  made[2].ev.action({}, { actionIndex: 0 });           // Electron (event, details)
  assert.deepEqual(got.at(-1), { action: "now", route: "R3", show: false });

  nt.show({ title: "消息", route: "R4" });
  made[3].ev.action({}, 5);                            // no such button: ignored
  made[3].ev.click();
  assert.deepEqual(got.at(-1), { action: "open", route: "R4", show: true });

  nt.show({ title: "🏠 小王 @了你", route: "R5", show: false });
  made[4].ev.click();
  assert.deepEqual(got.at(-1), { action: "open", route: "R5", show: false }, "group: no pet, the page opens the 客厅");

  nt.show({ title: "x", tag: "eyedrops" });
  nt.close("eyedrops");
  assert.equal(made[5].closed, true, "closeFor(tag) from the page");
  for (let i = 0; i < 50; i++) nt.show({ title: "n" + i });
  assert.ok(nt.size() <= 30, "bounded");
});

// ---- main.js wiring under a stand-in electron ----
const rec = { ipcOn: new Map(), notes: [] };
let userData;
before(() => {
  userData = mkdtempSync(join(tmpdir(), "lulupet-win-notify-"));
  class N extends FakeNotification { constructor(o) { super(o); rec.notes.push(this); } }
  const electron = {
    app: {
      isPackaged: false, setName() {}, setPath() {}, getPath: () => userData, requestSingleInstanceLock: () => true,
      on() {}, whenReady: () => new Promise(() => {}), quit() {}, exit() {}, getVersion: () => "0.0.0", setAppUserModelId() {},
      setLoginItemSettings() {}, getLoginItemSettings: () => ({}),
    },
    BrowserWindow: class { static fromWebContents() { return null; } },
    Tray: class {}, Menu: { buildFromTemplate: () => ({}), setApplicationMenu() {} },
    nativeImage: { createFromPath: () => ({ resize: () => ({}) }) },
    globalShortcut: { register() {}, unregisterAll() {} },
    ipcMain: { on: (n, fn) => rec.ipcOn.set(n, fn), handle() {} },
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }) },
    shell: { openExternal() {} }, powerMonitor: {}, dialog: { showErrorBox() {} }, session: { defaultSession: {} },
    clipboard: { writeText() {} }, Notification: N,
  };
  const orig = Module._load;
  Module._load = function (request, ...rest) { return request === "electron" ? electron : orig.call(this, request, ...rest); };
  try { require(join(WIN, "main.js")); } finally { Module._load = orig; }
});
after(() => { if (userData) rmSync(userData, { recursive: true, force: true }); });

test("main.js: desktop:notify / desktop:closeNotification only from the app's own pages; the old notifyGroup is gone", () => {
  const show = rec.ipcOn.get("desktop:notify");
  const close = rec.ipcOn.get("desktop:closeNotification");
  assert.ok(show && close, "IPC handlers registered");
  assert.equal(rec.ipcOn.get("desktop:notifyGroup"), undefined);
  show({ senderFrame: { url: "https://evil.example/" } }, { title: "x" });
  assert.equal(rec.notes.length, 0, "a foreign page is ignored");
  show({ senderFrame: { url: "" } }, { title: "噜噜说：", body: "喝水啦", tag: "msg-1", actions: [{ id: "now", title: "马上" }] });
  assert.equal(rec.notes.length, 1);
  assert.equal(rec.notes[0].shown, true);
  assert.match(rec.notes[0].opts.icon, /icon-192\.png$/);
  close({ senderFrame: { url: "https://evil.example/" } }, "msg-1");
  assert.equal(rec.notes[0].closed, false);
  close({ senderFrame: { url: "" } }, "msg-1");
  assert.equal(rec.notes[0].closed, true);
  rec.notes[0].ev.click?.();   // no main window in this stand-in: must not throw
  const src = readFileSync(join(WIN, "main.js"), "utf8");
  const wiring = src.slice(src.indexOf("const notifier = createNotifier"), src.indexOf('ipcMain.on("desktop:notify"'));
  assert.match(wiring, /if \(isPetHiddenByTray\) togglePetVisible\(\);/, "a click brings a tray-hidden pet back");
  assert.match(wiring, /webContents\.send\("desktop:notification", \{ action, route \}\)/);
  assert.match(readFileSync(resolve(HERE, "../../scripts/windows_installers.sh"), "utf8"), /windows\/notify\.js/, "packaged");
  const pre = readFileSync(join(WIN, "preload.js"), "utf8");
  assert.match(pre, /ipcRenderer\.send\("desktop:notify",/);
  assert.match(pre, /ipcRenderer\.on\("desktop:notification", handler\)/);
  assert.doesNotMatch(readFileSync(join(WIN, "renderer", "desktop-early.js"), "utf8"), /prototype\.showNotification/, "no page-made notifications left");
});

// ---- the page side ----
test("web notify.js: with the Windows bridge every kind goes to the main process with the web's buttons; clicks reach the same handler", async () => {
  const saved = { window: globalThis.window, Notification: globalThis.Notification };
  const sent = [], closed = [];
  let listener = null;
  globalThis.window = { Notification: {}, luluDesktop: { isDesktop: true, notify: (n) => sent.push(n), closeNotification: (t) => closed.push(t), onNotification: (cb) => { listener = cb; } } };
  globalThis.Notification = { permission: "granted" };
  const swDesc = Object.getOwnPropertyDescriptor(globalThis.navigator, "serviceWorker");
  Object.defineProperty(globalThis.navigator, "serviceWorker", { configurable: true, value: { getRegistration: async () => { throw new Error("service worker must not be used"); }, addEventListener() {} } });
  try {
    const notify = await import("../js/ui/notify.js?desktop");
    assert.equal(await notify.notify("own-remind", { title: "该喝水啦", body: "「等会儿」10 分钟后再提醒", remind: "water", comply: "喝了" }), true);
    assert.equal(await notify.notify("eyedrops", { title: "👁️💧 眼药水", body: "该滴了", slot: "2026-12-09T12:00" }), true);
    assert.equal(await notify.notify("partner-remind", { title: "噜噜说：", body: "喝水啦", key: "m1", remind: "water" }), true);
    assert.equal(await notify.notify("message", { title: "噜噜说：", body: "在吗", key: "m2" }), true);
    assert.equal(await notify.notify("pomodoro", { title: "🍅 番茄钟", body: "专注完成！" }), true);
    assert.equal(await notify.notify("group", { title: "🏠 小王 @了你", body: "来", key: "grp-1" }), true);
    const [own, eye, pr, msg, pomo, grp] = sent;
    assert.deepEqual(own.actions, [{ id: "done", title: "喝了" }, { id: "later", title: "等会儿" }]);
    assert.equal(own.tag, "own-water"); assert.equal(own.silent, false); assert.equal(own.sticky, true); assert.equal(own.show, true);
    assert.deepEqual(eye.actions.map((a) => a.id), ["done", "later"]); assert.equal(eye.tag, "eyedrops");
    assert.deepEqual(pr.actions, [{ id: "now", title: "马上" }, { id: "later", title: "等会儿" }]); assert.equal(pr.silent, true); assert.equal(pr.tag, "msg-m1");
    assert.deepEqual(msg.actions, []); assert.equal(msg.sticky, false); assert.equal(msg.silent, true);
    assert.equal(pomo.sticky, false); assert.equal(pomo.silent, false);
    assert.equal(grp.show, false, "a group click opens the 客厅, not the pet"); assert.equal(grp.silent, true);
    assert.deepEqual(JSON.parse(own.route), { kind: "own-remind", key: null, remind: "water", slot: null });

    const got = [];
    notify.onAction((x) => got.push(x));
    listener({ action: "done", route: own.route });
    listener({ action: "now", route: pr.route });
    listener({ action: "open", route: grp.route });
    listener({ action: "done", route: "not json" });
    listener({ action: "done", route: JSON.stringify({ kind: "evil" }) });
    assert.deepEqual(got.map((g) => [g.action, g.data.kind, g.data.key ?? g.data.remind]),
      [["done", "own-remind", "water"], ["now", "partner-remind", "m1"], ["open", "group", "grp-1"]]);
    assert.equal(got[0].type, "lulupet-notification", "the same shape the service worker posts");

    await notify.closeFor("msg-m1");
    assert.deepEqual(closed, ["msg-m1"]);
  } finally {
    if (swDesc) Object.defineProperty(globalThis.navigator, "serviceWorker", swDesc); else delete globalThis.navigator.serviceWorker;
    globalThis.window = saved.window; globalThis.Notification = saved.Notification;
  }
});

test("web notify.js: no bridge → the service worker path as before (browser unchanged)", async () => {
  const saved = { window: globalThis.window, Notification: globalThis.Notification };
  const shown = [];
  globalThis.window = { Notification: {} };
  globalThis.Notification = { permission: "granted" };
  const swDesc = Object.getOwnPropertyDescriptor(globalThis.navigator, "serviceWorker");
  Object.defineProperty(globalThis.navigator, "serviceWorker", { configurable: true, value: { getRegistration: async () => ({ showNotification: async (t, o) => shown.push({ t, o }) }), addEventListener() {} } });
  try {
    const notify = await import("../js/ui/notify.js?browser");
    await notify.notify("own-remind", { title: "该喝水啦", body: "b", remind: "water", comply: "喝了" });
    assert.equal(shown.length, 1);
    const o = shown[0].o;
    assert.deepEqual(o.actions, [{ action: "done", title: "喝了" }, { action: "later", title: "等会儿" }]);
    assert.equal(o.tag, "own-water"); assert.equal(o.renotify, true); assert.equal(o.requireInteraction, true);
    assert.deepEqual(o.data, { kind: "own-remind", key: null, remind: "water", slot: null });
  } finally {
    if (swDesc) Object.defineProperty(globalThis.navigator, "serviceWorker", swDesc); else delete globalThis.navigator.serviceWorker;
    globalThis.window = saved.window; globalThis.Notification = saved.Notification;
  }
});

test("renderer: a click on TA's message opens 传话 on Windows only; the group click opens the 客厅 through notify.js", () => {
  const app = readFileSync(resolve(HERE, "../js/app.js"), "utf8");
  assert.match(app, /if \(action === "open"\) \{\s*if \(desktopBridge && data\.kind === "message" && can\.compose\) showPanel\("compose", \{ compact: true \}\);\s*return;/);
  const mini = readFileSync(resolve(HERE, "../js/ui/minimal/run.js"), "utf8");
  assert.match(mini, /if \(window\.luluDesktop\?\.isDesktop && data\.kind === "message"\) compose\.focus\(\);/);
  const gf = readFileSync(resolve(HERE, "../js/ui/lounge/group-feature.js"), "utf8");
  assert.match(gf, /notify\.onAction\?\.\(\(\{ data \}\) => \{ if \(data\?\.kind === "group"\) openRoom\(\{\}\); \}\);/);
  assert.match(gf, /notify\.notify\("group", note\)/);
  assert.doesNotMatch(gf, /notifyGroup\(note\)/);
});
