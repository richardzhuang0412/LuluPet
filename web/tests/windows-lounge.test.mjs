// The Windows 客厅 window (windows/main.js createLoungeWindow, windows/renderer/lounge.*), without Windows: main.js
// loaded under a stand-in for the `electron` module. Checks the owner's decision (framed, NOT transparent, own
// background), the hardening (sandbox, contextIsolation, no node, no preload, no webview, window.open denied,
// CSP without any server), the IPC from the main renderer (only from the app's own pages), the tray / right-click
// item and its badge, and that the 客厅 page only talks over the BroadcastChannel bridge.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import Module from "node:module";

const HERE = dirname(fileURLToPath(import.meta.url));
const WIN = resolve(HERE, "../../windows");
const require = createRequire(import.meta.url);

const rec = { windows: [], ipcOn: new Map(), ipcHandle: new Map(), menus: [], clip: [], notes: [] };
class FakeNotification {
  static isSupported() { return true; }
  constructor(o) { this.opts = o; this.ev = {}; this.shown = false; rec.notes.push(this); }
  on(e, fn) { this.ev[e] = fn; }
  show() { this.shown = true; }
}
let userData;
class FakeWebContents {
  constructor() { this.handlers = {}; this.openHandler = null; }
  on(ev, fn) { this.handlers[ev] = fn; }
  setWindowOpenHandler(fn) { this.openHandler = fn; }
  send() {}
}
class FakeBrowserWindow {
  constructor(opts) {
    this.opts = opts; this.webContents = new FakeWebContents(); this.events = {}; this.calls = [];
    this.destroyed = false; this.minimized = false;
    rec.windows.push(this);
  }
  static fromWebContents() { return null; }
  on(ev, fn) { this.events[ev] = fn; } once(ev, fn) { this.events[ev] = fn; }
  loadURL(u) { this.url = u; }
  removeMenu() { this.calls.push("removeMenu"); }
  setMenuBarVisibility() {}
  setAlwaysOnTop(...a) { this.calls.push(["setAlwaysOnTop", ...a]); }
  isDestroyed() { return this.destroyed; } isMinimized() { return this.minimized; } restore() { this.calls.push("restore"); }
  show() { this.calls.push("show"); } showInactive() { this.calls.push("showInactive"); } focus() { this.calls.push("focus"); }
  getBounds() { return { x: 10, y: 20, width: 540, height: 400 }; }
  setIgnoreMouseEvents() {}
}

before(() => {
  userData = mkdtempSync(join(tmpdir(), "lulupet-win-lounge-"));
  const electron = {
    app: {
      isPackaged: false, setName() {}, setPath() {}, getPath: () => userData, requestSingleInstanceLock: () => true,
      on() {}, whenReady: () => new Promise(() => {}), quit() {}, exit() {}, getVersion: () => "0.0.0", setAppUserModelId() {},
      setLoginItemSettings() {}, getLoginItemSettings: () => ({}),
    },
    BrowserWindow: FakeBrowserWindow,
    Tray: class { setContextMenu() {} setToolTip() {} on() {} },
    Menu: { buildFromTemplate: (t) => { rec.menus.push(t); return { popup: (o) => o?.callback?.() }; }, setApplicationMenu() {} },
    nativeImage: { createFromPath: () => ({ resize: () => ({}) }) },
    globalShortcut: { register() {}, unregisterAll() {} },
    ipcMain: { on: (n, fn) => rec.ipcOn.set(n, fn), handle: (n, fn) => rec.ipcHandle.set(n, fn) },
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }), getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }), getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
    shell: { openExternal() {}, readShortcutLink() {}, writeShortcutLink() {} },
    powerMonitor: { getSystemIdleTime: () => 0 },
    dialog: { showErrorBox() {} },
    session: { defaultSession: {} },
    clipboard: { writeText: (t) => rec.clip.push(t) },
    Notification: FakeNotification,
  };
  const orig = Module._load;
  Module._load = function (request, ...rest) { return request === "electron" ? electron : orig.call(this, request, ...rest); };
  try { require(join(WIN, "main.js")); } finally { Module._load = orig; }
});
after(() => { if (userData) rmSync(userData, { recursive: true, force: true }); });

const fromApp = { senderFrame: { url: "" }, sender: {} };
const foreign = { senderFrame: { url: "https://evil.example/" }, sender: {} };

test("desktop:openLounge from the app opens ONE framed, opaque, hardened window on the 客厅 page", () => {
  const open = rec.ipcOn.get("desktop:openLounge");
  assert.ok(open, "IPC handler registered");
  open(foreign, {});
  assert.equal(rec.windows.length, 0, "pages of other origins cannot open it");
  open(fromApp, {});
  assert.equal(rec.windows.length, 1);
  const w = rec.windows[0];
  const o = w.opts;
  assert.equal(o.frame, true, "带边框");
  assert.equal(o.transparent, false, "不要透明背景");
  assert.match(o.backgroundColor, /^#[0-9a-f]{6}$/i, "its own (opaque) background");
  assert.equal(o.title, "噜噜客厅");
  assert.equal(o.skipTaskbar, false);
  assert.deepEqual([o.webPreferences.sandbox, o.webPreferences.contextIsolation, o.webPreferences.nodeIntegration, o.webPreferences.webviewTag], [true, true, false, false]);
  assert.equal(o.webPreferences.preload, undefined, "the 客厅 page needs no desktop bridge");
  assert.match(w.url, /^http:\/\/127\.0\.0\.1:\d+\/desktop-bridge\/lounge\.html$/);
  assert.ok(w.calls.includes("removeMenu"));
  assert.deepEqual(w.webContents.openHandler({ url: "https://example.com/" }), { action: "deny" });
  assert.deepEqual(w.webContents.openHandler({ url: "javascript:alert(1)" }), { action: "deny" });
  // auto-open on 集合 (focus:false) while it is already open: shown without taking the focus, no second window
  w.events["ready-to-show"]?.();
  open(fromApp, { focus: false });
  assert.equal(rec.windows.length, 1);
  assert.equal(w.calls.at(-1), "showInactive");
  open(fromApp, {});
  assert.deepEqual(w.calls.slice(-2), ["show", "focus"]);
  // closing remembers the bounds; a new open after "closed" makes a new window there
  w.events.close?.();
  w.destroyed = true;
  w.events.closed?.();
  open(fromApp, {});
  assert.equal(rec.windows.length, 2);
  assert.equal(rec.windows[1].opts.x, 10);
  assert.equal(rec.windows[1].opts.y, 20);
});

test("tray / right-click item 「打开客厅」 with the unread badge (only from the app's pages)", async () => {
  const popup = rec.ipcHandle.get("desktop:popupMenu");
  const groupItem = async () => { await popup({ sender: {} }, [{ label: "💬 传话" }], null); return rec.menus.at(-1).find((i) => typeof i.label === "string" && /^(🏠 打开客厅|👥 群…)/.test(i.label)); };
  // not in a group (yet): 「群…」 (create / join in the settings), as the Mac; only the app's pages can say otherwise
  assert.equal((await groupItem()).label, "👥 群…（建群 / 加入）");
  const inGroup = rec.ipcOn.get("desktop:setInGroup");
  inGroup(foreign, true);
  assert.equal((await groupItem()).label, "👥 群…（建群 / 加入）");
  inGroup(fromApp, true);
  const badge = rec.ipcOn.get("desktop:setLoungeBadge");
  badge(foreign, 9);
  badge(fromApp, 3);
  await popup({ sender: {} }, [{ label: "💬 传话" }], null);
  const items = rec.menus.at(-1);
  const item = items.find((i) => typeof i.label === "string" && i.label.startsWith("🏠 打开客厅"));
  assert.equal(item.label, "🏠 打开客厅（3 条新消息）");
  const before = rec.windows.length;
  rec.windows.at(-1).destroyed = true;
  rec.windows.at(-1).events.closed?.();
  item.click();
  assert.equal(rec.windows.length, before + 1, "the menu item opens the 客厅");
  // leaving the group: the open 客厅 window closes, the badge goes, the item is 「群…」 again
  const w = rec.windows.at(-1);
  let closed = false;
  w.close = () => { closed = true; };
  inGroup(fromApp, false);
  assert.ok(closed, "the 客厅 window closes");
  assert.equal((await groupItem()).label, "👥 群…（建群 / 加入）");
  w.destroyed = true; w.events.closed?.();
  inGroup(fromApp, true);
  assert.equal((await groupItem()).label, "🏠 打开客厅", "no stale badge");
});

test("preload exposes openLounge / setLoungeBadge / setInGroup as plain IPC sends", () => {
  const src = readFileSync(join(WIN, "preload.js"), "utf8");
  assert.match(src, /setInGroup\(on\) \{\s*ipcRenderer\.send\("desktop:setInGroup", !!on\)/);
  assert.match(src, /openLounge\(opts = \{\}\) \{\s*ipcRenderer\.send\("desktop:openLounge"/);
  assert.match(src, /setLoungeBadge\(n\) \{\s*ipcRenderer\.send\("desktop:setLoungeBadge"/);
});

test("the 客厅 page: strict CSP with no server in connect-src; it only uses the BroadcastChannel bridge", () => {
  const html = readFileSync(join(WIN, "renderer/lounge.html"), "utf8");
  const csp = /Content-Security-Policy" content="([^"]+)"/.exec(html)[1];
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'(;|$)/);
  assert.match(csp, /connect-src 'self';/);
  assert.ok(!/unsafe-inline|unsafe-eval|https?:\/\//.test(csp));
  assert.ok(!/<script(?![^>]*\bsrc=)/.test(html), "no inline scripts");
  const js = readFileSync(join(WIN, "renderer/lounge.js"), "utf8");
  assert.match(js, /broadcastEndpoint\("view"\)/);
  assert.ok(!/fetch\(|EventSource|group-channel|group-db|firebase/.test(js), "never talks to a server itself");
});

test("fullscreen probe (a 集合 only lights the tray behind a fullscreen app): states, cache, timeout, never off Windows", async () => {
  const { createFullscreenProbe, isFullscreenState } = require(join(WIN, "fullscreen.js"));
  assert.deepEqual(["0", "1", "2", "3", "4", "5", "junk", ""].map(isFullscreenState), [false, false, true, true, true, false, false, false]);
  let calls = 0, t = 0, reply = { err: null, out: "3\r\n" };
  const execFile = (cmd, args, opts, cb) => {
    calls++;
    assert.equal(cmd, "powershell.exe");
    // long enough for PowerShell + Add-Type under x64 emulation on ARM64 (2.0–3.6 s measured; 3 s timed out), still bounded
    assert.ok(opts.windowsHide && opts.timeout >= 5000 && opts.timeout <= 8000, "hidden, bounded timeout");
    assert.match(args.at(-1), /SHQueryUserNotificationState/);
    setImmediate(() => cb(reply.err, reply.out));
  };
  const probe = createFullscreenProbe({ execFile, platform: "win32", now: () => t });
  assert.equal(await probe(), true);
  assert.equal(await probe(), true);
  assert.equal(calls, 1, "cached for 10 s");
  t += 11_000;
  reply = { err: new Error("timeout"), out: "" };
  assert.equal(await probe(), false, "an error counts as not fullscreen (the room still opens)");
  assert.equal(await createFullscreenProbe({ execFile, platform: "darwin" })(), false);
  assert.equal(calls, 2);
  assert.ok(rec.ipcHandle.has("desktop:isFullscreen"));
  const src = readFileSync(join(WIN, "preload.js"), "utf8");
  assert.match(src, /isFullscreen\(\) \{\s*return ipcRenderer\.invoke\("desktop:isFullscreen"\)/);
  assert.match(readFileSync(resolve(HERE, "../../scripts/windows_installers.sh"), "utf8"), /windows\/fullscreen\.js/, "shipped in the installer");
});

test("Windows launchers keep their CRLF bytes (.gitattributes -text); the new files are LF", () => {
  for (const f of ["setup.bat", "本地双宠体验.bat"]) {
    const b = readFileSync(join(WIN, f), "latin1");
    if (!b.includes("\n")) continue;
    assert.equal((b.match(/\r\n/g) ?? []).length, (b.match(/\n/g) ?? []).length, `${f} is CRLF`);
  }
  for (const f of ["main.js", "preload.js", "renderer/lounge.js", "renderer/lounge.html"]) {
    assert.ok(!readFileSync(join(WIN, f), "utf8").includes("\r\n"), `${f} stays LF`);
  }
});

test("复制邀请 / 复制配对码: the main process writes the clipboard (the pages have no clipboard permission; Windows VM run 2)", async () => {
  const copy = rec.ipcHandle.get("desktop:copyText");
  assert.ok(copy, "IPC handler registered");
  assert.equal(await copy(foreign, "x"), false, "pages of other origins cannot write it");
  assert.equal(await copy(fromApp, ""), false);
  assert.equal(await copy(fromApp, 42), false);
  assert.equal(await copy(fromApp, "a".repeat(4001)), false, "bounded");
  assert.deepEqual(rec.clip, []);
  assert.equal(await copy(fromApp, "G1-ABCDEF 邀请"), true);
  assert.deepEqual(rec.clip, ["G1-ABCDEF 邀请"]);
  assert.match(readFileSync(join(WIN, "preload.js"), "utf8"), /copyText\(text\) \{\s*return ipcRenderer\.invoke\("desktop:copyText", String\(text \?\? ""\)\)/);
  assert.match(readFileSync(join(WIN, "renderer", "desktop-early.js"), "utf8"), /luluDesktop\?\.copyText\?\.\(val\)/, "setup page 「复制配对码」 too");
});

test("notification clicks: one fixed toast activator CLSID, set before ready and written on the Start-menu shortcut (Windows VM v0.24.1)", () => {
  // Electron picks a random CLSID per run when none is set; Windows kept routing clicks to an older one (the 客厅 did not
  // open, an old electron.exe started instead). Fixed, and the same for every version / arch.
  const src = readFileSync(join(WIN, "main.js"), "utf8");
  assert.match(src, /const TOAST_ACTIVATOR_CLSID = "\{[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}\}";/, "a fixed, upper-case, braced CLSID");
  const setAt = src.indexOf("app.setToastActivatorCLSID(TOAST_ACTIVATOR_CLSID)");
  assert.ok(setAt > 0 && setAt < src.indexOf("app.whenReady()"), "set at load time, before app ready");
  const fn = src.slice(src.indexOf("function ensureNotificationShortcut()"), src.indexOf("// ---- 应用生命周期 ----"));
  assert.match(fn, /toastActivatorClsid: TOAST_ACTIVATOR_CLSID,/, "the shortcut carries the same CLSID");
  assert.match(fn, /String\(have\.toastActivatorClsid \|\| ""\)\.toUpperCase\(\) === want\.toastActivatorClsid/, "an old shortcut with another CLSID is rewritten");
});

test("group notification (@我 / 集合 while the 客厅 window is closed): shown by the main process, silent; a click opens the 客厅 window (Windows VM v0.24.1)", () => {
  const notifyGroup = rec.ipcOn.get("desktop:notifyGroup");
  assert.ok(notifyGroup, "IPC handler registered");
  notifyGroup(foreign, { title: "x", body: "y" });
  notifyGroup(fromApp, { title: "", body: "no title" });
  notifyGroup(fromApp, { title: 42 });
  assert.equal(rec.notes.length, 0, "only from the app's pages, only with a title");
  notifyGroup(fromApp, { title: "🏠 小王 @了你", body: "今晚来吗" + "啊".repeat(400) });
  assert.equal(rec.notes.length, 1);
  const n = rec.notes[0];
  assert.equal(n.shown, true);
  assert.equal(n.opts.title, "🏠 小王 @了你");
  assert.equal(n.opts.silent, true);
  assert.ok(n.opts.body.length <= 200, "bounded");
  const before = rec.windows.length;
  for (const w of rec.windows) { w.destroyed = true; w.events.closed?.(); }
  n.ev.click();
  assert.equal(rec.windows.length, before + 1, "the click opened the 客厅 window");
  assert.match(rec.windows.at(-1).url, /\/desktop-bridge\/lounge\.html$/);
  assert.match(readFileSync(join(WIN, "preload.js"), "utf8"), /notifyGroup\(note = \{\}\) \{\s*ipcRenderer\.send\("desktop:notifyGroup"/);
  const gf = readFileSync(join(HERE, "../js/ui/lounge/group-feature.js"), "utf8");
  assert.match(gf, /if \(desktop\.notifyGroup\) desktop\.notifyGroup\(note\);\s*else notify\.notify\("group", note\)/, "the page hands it to the main process");
});
