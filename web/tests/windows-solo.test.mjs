// Windows tray 🍊 for 一个人用 (no pair): windows/main.js loaded under a stand-in for `electron`. The renderer reports
// `solo` with its tray updates (desktop-early.js); the tray then has no 传话 / 去找 TA / 偷看 TA, and TA's line never
// shows. 「👥 群…」 / 「🏠 打开客厅」 and everything else stay as in v0.24.0. Paired: the menu is unchanged.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import Module from "node:module";

const HERE = dirname(fileURLToPath(import.meta.url));
const WIN = resolve(HERE, "../../windows");
const require = createRequire(import.meta.url);
const ipcOn = new Map();
let userData, main;

before(() => {
  userData = mkdtempSync(join(tmpdir(), "lulupet-win-solo-"));
  class FakeBrowserWindow {
    constructor(opts) { this.opts = opts; this.webContents = { on() {}, setWindowOpenHandler() {}, send() {} }; }
    static fromWebContents() { return null; }
    on() {} once() {} loadURL() {} removeMenu() {} setMenuBarVisibility() {} setAlwaysOnTop() {} isDestroyed() { return false; }
  }
  const electron = {
    app: {
      isPackaged: false, setName() {}, setPath() {}, getPath: () => userData, requestSingleInstanceLock: () => true,
      on() {}, whenReady: () => new Promise(() => {}), quit() {}, exit() {}, getVersion: () => "0.0.0", setAppUserModelId() {},
      setLoginItemSettings() {}, getLoginItemSettings: () => ({}),
    },
    BrowserWindow: FakeBrowserWindow,
    Tray: class { setContextMenu() {} setToolTip() {} on() {} },
    Menu: { buildFromTemplate: (t) => ({ popup: (o) => o?.callback?.(), t }), setApplicationMenu() {} },
    nativeImage: { createFromPath: () => ({ resize: () => ({}) }) },
    globalShortcut: { register() {}, unregisterAll() {} },
    ipcMain: { on: (n, fn) => ipcOn.set(n, fn), handle() {} },
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }), getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }), getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
    shell: { openExternal() {}, readShortcutLink() {}, writeShortcutLink() {} },
    powerMonitor: { getSystemIdleTime: () => 0 },
    dialog: { showErrorBox() {} },
    session: { defaultSession: {} },
    clipboard: { writeText() {} },
  };
  const orig = Module._load;
  Module._load = function (request, ...rest) { return request === "electron" ? electron : orig.call(this, request, ...rest); };
  try { main = require(join(WIN, "main.js")); } finally { Module._load = orig; }
});
after(() => { if (userData) rmSync(userData, { recursive: true, force: true }); });

const labels = () => main.trayTemplate().filter((i) => i.type !== "separator").map((i) => i.label);
const PAIR_ONLY = ["💬 打开传话 (Ctrl+Alt+M)", "🏃 去找 TA 串门", "👀 偷看 TA", "📖 双人 Firebase 配置教程"];

test("paired: the tray is as before (TA's line on top, 传话 / 去找 TA / 偷看 TA / 群…)", () => {
  const tray = ipcOn.get("desktop:updateTray");
  tray({}, { partnerLine: "噜妹 · 🟢 在线", unread: 0 });
  const l = labels();
  assert.equal(l[0], "噜妹 · 🟢 在线");
  for (const x of PAIR_ONLY) assert.ok(l.includes(x), x);
  assert.ok(l.includes("👥 群…（建群 / 加入）"));
  assert.ok(l.includes("📋 打开完整面板"));
  assert.ok(l.includes("⚙️ 设置与连接…"));
  assert.ok(l.includes("退出噜噜桌宠 (Ctrl+Alt+Q)"));
});

test("solo: no 传话 / 去找 TA / 偷看 TA, no TA line; 群 / 客厅, panel, settings, quit stay", () => {
  const tray = ipcOn.get("desktop:updateTray");
  tray({}, { partnerLine: "", unread: 0, solo: true });
  let l = labels();
  for (const x of PAIR_ONLY) assert.ok(!l.includes(x), `hidden: ${x}`);
  assert.equal(l[0], "噜噜桌宠");
  for (const x of ["👥 群…（建群 / 加入）", "📋 打开完整面板", "📌 始终置顶", "⚙️ 设置与连接…", "退出噜噜桌宠 (Ctrl+Alt+Q)"]) assert.ok(l.includes(x), x);
  // in a group: 「🏠 打开客厅」 as in v0.24.0
  ipcOn.get("desktop:setInGroup")({ senderFrame: { url: "" }, sender: {} }, true);
  l = labels();
  assert.ok(l.includes("🏠 打开客厅"));
  assert.ok(!l.some((x) => PAIR_ONLY.includes(x)));
  // a stray line from a page can't bring TA back while solo; a later paired update (no solo flag) restores all
  tray({}, { partnerLine: "噜妹 · 🟢 在线", solo: true });
  assert.equal(labels()[0], "噜噜桌宠");
  tray({}, { partnerLine: "噜妹 · 🟢 在线" });
  l = labels();
  for (const x of PAIR_ONLY) assert.ok(l.includes(x), x);
  assert.equal(l[0], "噜妹 · 🟢 在线");
});

test("💬 意见反馈…: in the tray paired and solo; opens the panel at 设置 with the feedback sheet", () => {
  const tray = ipcOn.get("desktop:updateTray");
  for (const info of [{ partnerLine: "噜妹 · 🟢 在线", unread: 0 }, { partnerLine: "", unread: 0, solo: true }]) {
    tray({}, info);
    const l = labels();
    assert.ok(l.includes("💬 意见反馈…"), JSON.stringify(info));
    assert.equal(l.indexOf("💬 意见反馈…"), l.indexOf("⚙️ 设置与连接…") + 1, "right after 设置");
  }
  const sent = [];
  main.feedbackMenuItem((type, extra) => sent.push({ type, ...extra })).click();
  assert.deepEqual(sent, [{ type: "openPanel", tab: "settings", sheet: "feedback" }]);
  assert.doesNotThrow(() => main.trayTemplate().find((i) => i.label === "💬 意见反馈…").click(), "no window yet: nothing to send to");
});

test("👗 造型衣橱… (v0.30): in the tray paired and solo; opens the panel at 设置 with the wardrobe sheet", () => {
  const tray = ipcOn.get("desktop:updateTray");
  for (const info of [{ partnerLine: "噜妹 · 🟢 在线", unread: 0 }, { partnerLine: "", unread: 0, solo: true }]) {
    tray({}, info);
    assert.ok(labels().includes("👗 造型衣橱…"), JSON.stringify(info));
  }
  const sent = [];
  main.wardrobeMenuItem((type, extra) => sent.push({ type, ...extra })).click();
  assert.deepEqual(sent, [{ type: "openPanel", tab: "settings", sheet: "wardrobe" }]);
  assert.doesNotThrow(() => main.trayTemplate().find((i) => i.label === "👗 造型衣橱…").click(), "no window yet: nothing to send to");
});
