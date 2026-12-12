// The Linux build of the desktop client (same Electron code as Windows: windows/main.js + windows/linux.js), without
// Linux: windows/linux.js unit-tested directly, and main.js loaded under a stand-in for `electron` with
// process.platform = "linux" (node --test runs every file in its own process, so this doesn't leak). Checks the XWayland
// default, the data dir, XDG autostart (~/.config/autostart/lulupet.desktop), the idle / fullscreen probes, the
// platform the renderer sees, and that both packaging scripts ship every module main.js requires.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import Module from "node:module";
import vm from "node:vm";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const WIN = join(ROOT, "windows");
const require = createRequire(import.meta.url);
const L = require(join(WIN, "linux.js"));

// ---- windows/linux.js ----

test("ozone: XWayland by default; LULUPET_OZONE=wayland|auto or an explicit --ozone-platform wins", () => {
  assert.equal(L.ozonePlatform({ argv: ["/opt/LuluPet/lulupet"], env: {} }), "x11");
  assert.equal(L.ozonePlatform({ argv: [], env: { LULUPET_OZONE: "wayland" } }), "wayland");
  assert.equal(L.ozonePlatform({ argv: [], env: { LULUPET_OZONE: "auto" } }), null);
  assert.equal(L.ozonePlatform({ argv: ["x", "--ozone-platform=wayland"], env: {} }), null);
  assert.equal(L.ozonePlatform({ argv: ["x", "--ozone-platform", "wayland"], env: {} }), null);
  assert.equal(L.ozonePlatform({ argv: ["x", "--ozone-platform-hint=auto"], env: {} }), "x11");
});

test("window shape (click-through on Wayland): padded, clipped to the window, never empty", () => {
  const r = L.shapeRects({ regions: [{ left: 50, top: 100, right: 150, bottom: 240 }], visuals: [{ left: 60, top: 70, right: 90, bottom: 90 }],
    tools: null, width: 220, height: 250, pad: 12 });
  assert.deepEqual(r, [{ x: 38, y: 88, width: 124, height: 162 }, { x: 48, y: 58, width: 54, height: 44 }]);
  assert.deepEqual(L.shapeRects({ regions: [], width: 220, height: 250 }), [{ x: 0, y: 0, width: 1, height: 1 }], "empty = 1×1, not the whole window");
  assert.deepEqual(L.shapeRects({ regions: [{ left: 500, top: 0, right: 600, bottom: 10 }, { left: NaN, top: 0, right: 1, bottom: 1 }], width: 220, height: 250 }),
    [{ x: 0, y: 0, width: 1, height: 1 }], "outside / bad rects dropped");
  const withTools = L.shapeRects({ regions: [{ left: 10, top: 10, right: 20, bottom: 20 }], tools: { left: 180, top: 0, right: 220, bottom: 30 }, width: 220, height: 250, pad: 0 });
  assert.deepEqual(withTools[1], { x: 180, y: 0, width: 40, height: 30 });
});

test("autostart file: ~/.config/autostart/lulupet.desktop, one per profile, XDG_CONFIG_HOME respected", () => {
  assert.equal(L.autostartPath({ env: {}, home: "/home/lulu" }), "/home/lulu/.config/autostart/lulupet.desktop");
  assert.equal(L.autostartPath({ env: { XDG_CONFIG_HOME: "/x/cfg" }, home: "/home/lulu" }), "/x/cfg/autostart/lulupet.desktop");
  assert.equal(L.autostartPath({ env: { XDG_CONFIG_HOME: "relative" }, home: "/home/lulu" }), "/home/lulu/.config/autostart/lulupet.desktop");
  assert.equal(L.autostartPath({ env: {}, home: "/home/lulu", profile: "tmp a/b" }), "/home/lulu/.config/autostart/lulupet-tmp_a_b.desktop");
});

test("autostart command: the AppImage file itself (not its mount), the app dir from source, the window backend, --profile", () => {
  assert.deepEqual(L.launchCommand({ execPath: "/opt/LuluPet/lulupet", isPackaged: true, env: {} }), ["/opt/LuluPet/lulupet", "--ozone-platform=x11"]);
  assert.deepEqual(L.launchCommand({ execPath: "/tmp/.mount_LuluXy/lulupet", isPackaged: true, env: { APPIMAGE: "/home/lulu/下载/LuluPet-Linux-arm64.AppImage" } }),
    ["/home/lulu/下载/LuluPet-Linux-arm64.AppImage", "--ozone-platform=x11"]);
  assert.deepEqual(L.launchCommand({ execPath: "/r/node_modules/electron/dist/electron", isPackaged: false, appDir: "/r/windows", env: {}, profile: "tmp-1" }),
    ["/r/node_modules/electron/dist/electron", "/r/windows", "--ozone-platform=x11", "--profile=tmp-1"]);
  assert.deepEqual(L.launchCommand({ execPath: "/opt/LuluPet/lulupet", isPackaged: true, env: {}, argv: ["/opt/LuluPet/lulupet", "--ozone-platform", "wayland"] }),
    ["/opt/LuluPet/lulupet", "--ozone-platform=wayland"], "keeps the backend this run was started with");
});

test("relaunch (started without --ozone-platform, e.g. `lulupet` in a terminal): same args + the switch; AppImage file itself", () => {
  assert.deepEqual(L.relaunchCommand({ argv: ["/opt/LuluPet/lulupet", "--profile=x"], execPath: "/opt/LuluPet/lulupet", env: {}, ozone: "x11" }),
    ["/opt/LuluPet/lulupet", "--profile=x", "--ozone-platform=x11"]);
  assert.deepEqual(L.relaunchCommand({ argv: ["/tmp/.mount_x/lulupet"], execPath: "/tmp/.mount_x/lulupet", env: { APPIMAGE: "/home/a/L.AppImage" }, ozone: "x11" }),
    ["/home/a/L.AppImage", "--ozone-platform=x11"]);
  assert.equal(L.ozonePlatform({ argv: ["/opt/LuluPet/lulupet", "--profile=x", "--ozone-platform=x11"], env: {} }), null, "no relaunch loop");
});

test("Exec quoting follows the Desktop Entry spec (spaces, quotes, $, backslash, %)", () => {
  assert.equal(L.quoteExecArg("/opt/LuluPet/lulupet"), "/opt/LuluPet/lulupet");
  assert.equal(L.quoteExecArg("--profile=tmp-1"), "--profile=tmp-1");
  assert.equal(L.quoteExecArg("/home/lulu/My Apps/LuluPet.AppImage"), '"/home/lulu/My Apps/LuluPet.AppImage"');
  assert.equal(L.quoteExecArg('/a/"b"$c`d\\e'), '"/a/\\"b\\"\\$c\\`d\\\\e"');
  assert.equal(L.quoteExecArg("/a/100%"), "/a/100%%");
  assert.equal(L.quoteExecArg("/home/lulu/下载/噜噜.AppImage"), '"/home/lulu/下载/噜噜.AppImage"');
});

test("autostart entry: name, Exec, TryExec (skipped after uninstall), icon, no terminal", () => {
  const e = L.autostartEntry({ command: ["/home/lulu/My Apps/LuluPet.AppImage", "--profile=x"], profile: "x" });
  assert.match(e, /^\[Desktop Entry\]\n/);
  assert.match(e, /\nType=Application\n/);
  assert.match(e, /\nName=噜噜桌宠 \[x\]\n/);
  assert.match(e, /\nExec="\/home\/lulu\/My Apps\/LuluPet.AppImage" --profile=x\n/);
  assert.match(e, /\nTryExec=\/home\/lulu\/My Apps\/LuluPet.AppImage\n/);
  assert.match(e, /\nIcon=lulupet\n/);
  assert.match(e, /\nTerminal=false\n/);
  assert.match(L.autostartEntry({ command: ["/opt/LuluPet/lulupet"] }), /\nName=噜噜桌宠\n/);
});

test("setAutostart writes and removes the file (removing a missing one is fine)", () => {
  const dir = mkdtempSync(join(tmpdir(), "lulupet-autostart-"));
  try {
    const file = join(dir, "autostart", "lulupet.desktop");
    assert.equal(L.setAutostart(true, { file, command: ["/opt/LuluPet/lulupet"] }), true);
    assert.match(readFileSync(file, "utf8"), /Exec=\/opt\/LuluPet\/lulupet\n/);
    assert.equal(L.setAutostart(false, { file }), true);
    assert.equal(existsSync(file), false);
    assert.equal(L.setAutostart(false, { file }), true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("idle: GNOME's Mutter IdleMonitor first, powerMonitor when it isn't there (and from then on)", async () => {
  assert.equal(L.parseIdleMs("(uint64 12345,)\n"), 12345);
  assert.equal(L.parseIdleMs("(12345,)"), 12345);
  assert.equal(L.parseIdleMs("Error: GDBus.Error:org.freedesktop.DBus.Error.ServiceUnknown"), null);
  const calls = [];
  const ok = L.createIdleProbe({ execFile: (cmd, args, _o, cb) => { calls.push([cmd, ...args]); cb(null, "(uint64 65500,)\n"); }, fallback: () => 7 });
  assert.equal(await ok(), 65);
  assert.equal(calls[0][0], "gdbus");
  assert.ok(calls[0].includes("org.gnome.Mutter.IdleMonitor.GetIdletime"));
  let n = 0;
  const gone = L.createIdleProbe({ execFile: (_c, _a, _o, cb) => { n++; cb(new Error("ENOENT")); }, fallback: () => 7 });
  assert.equal(await gone(), 7);
  assert.equal(await gone(), 7);
  assert.equal(n, 1, "no second gdbus try once it failed");
  assert.equal(await L.createIdleProbe({ execFile: null, fallback: () => 3 })(), 3);
  // several callers at once (two IdleDetectors + the group) → one gdbus; then a 3 s cache that keeps counting
  let runs = 0, t = 1000, cb = null;
  const p = L.createIdleProbe({ execFile: (_c, _a, _o, done) => { runs++; cb = done; }, fallback: () => 0, now: () => t });
  const a = p(), b = p();
  cb(null, "(uint64 10000,)");
  assert.deepEqual([await a, await b], [10, 10]);
  t = 3500; assert.equal(await p(), 12);
  assert.equal(runs, 1);
  t = 4500; p(); assert.equal(runs, 2, "asks again after the cache");
});

// A stand-in for the compositor's end of the Wayland socket: records what the client writes, lets the test push events.
function fakeWayland() {
  const handlers = {};
  const sock = { written: [], destroyed: false, on: (ev, fn) => { handlers[ev] = fn; return sock; }, write: (b) => { sock.written.push(Buffer.from(b)); }, destroy: () => { sock.destroyed = true; } };
  const parse = () => {
    const all = Buffer.concat(sock.written), out = [];
    for (let o = 0; o < all.length;) { const size = all.readUInt32LE(o + 4) >>> 16; out.push({ id: all.readUInt32LE(o), op: all.readUInt32LE(o + 4) & 0xffff, body: all.subarray(o + 8, o + size) }); o += size; }
    return out;
  };
  return { sock, parse, push: (...msgs) => handlers.data(Buffer.concat(msgs)), emit: (ev, arg) => handlers[ev] && handlers[ev](arg) };
}

test("Wayland wire format: header (id, size<<16 | opcode), uint32 args, strings with length, NUL and padding", () => {
  const m = L.wlMessage(2, 0, [7, "wl_seat", 1, 4]);
  assert.equal(m.readUInt32LE(0), 2);
  assert.equal(m.readUInt32LE(4), (m.length << 16) | 0);
  assert.equal(m.length, 8 + 4 + (4 + 8) + 4 + 4, "'wl_seat' + NUL = 8 bytes, already aligned");
  assert.equal(m.readUInt32LE(12), 8);
  assert.equal(m.toString("utf8", 16, 23), "wl_seat");
  const odd = L.wlMessage(1, 0, ["ab"]);
  assert.equal(odd.length, 8 + 4 + 4, "'ab' + NUL padded to 4");
  assert.deepEqual(L.wlString(odd.subarray(8), 0), { value: "ab", next: 8 });
  assert.equal(L.waylandSocketPath({ WAYLAND_DISPLAY: "wayland-1", XDG_RUNTIME_DIR: "/run/user/1000" }), "/run/user/1000/wayland-1");
  assert.equal(L.waylandSocketPath({ XDG_RUNTIME_DIR: "/run/user/1000" }), "/run/user/1000/wayland-0");
  assert.equal(L.waylandSocketPath({ WAYLAND_DISPLAY: "/tmp/w" }), "/tmp/w");
  assert.equal(L.waylandSocketPath({ WAYLAND_DISPLAY: "wayland-1" }), null);
});

test("idle on KDE (no Mutter): ext-idle-notify-v1 over the Wayland socket — idled counts from N s before, resumed resets", () => {
  const w = fakeWayland();
  let t = 100_000, opened = null;
  const mon = L.createWaylandIdleMonitor({ connect: (file) => { opened = file; return w.sock; }, env: { WAYLAND_DISPLAY: "wayland-1", XDG_RUNTIME_DIR: "/run/user/1000" }, timeoutMs: 10_000, now: () => t });
  assert.equal(opened, "/run/user/1000/wayland-1");
  assert.deepEqual(w.parse().map((m) => [m.id, m.op, m.body.readUInt32LE(0)]), [[1, 1, 2], [1, 0, 3]], "get_registry(2), sync(3)");
  assert.equal(mon.seconds(), null, "not ready yet");
  w.push(L.wlMessage(2, 0, [1, "wl_compositor", 6]), L.wlMessage(2, 0, [9, "wl_seat", 9]), L.wlMessage(2, 0, [12, "ext_idle_notifier_v1", 2]),
    L.wlMessage(3, 0, [77]));   // wl_callback.done
  const req = w.parse().slice(2);
  assert.deepEqual([req[0].id, req[0].op, req[0].body.readUInt32LE(0), L.wlString(req[0].body, 4).value], [2, 0, 9, "wl_seat"]);
  assert.deepEqual([req[1].id, req[1].op, req[1].body.readUInt32LE(0), L.wlString(req[1].body, 4).value], [2, 0, 12, "ext_idle_notifier_v1"]);
  assert.equal(req[1].body.readUInt32LE(req[1].body.length - 4), 5, "notifier = object 5");
  assert.deepEqual([req[2].id, req[2].op, req[2].body.readUInt32LE(0), req[2].body.readUInt32LE(4), req[2].body.readUInt32LE(8)], [5, 2, 6, 10_000, 4],
    "v2: get_input_idle_notification(6, 10 s, seat 4)");
  assert.equal(mon.state(), "ready");
  assert.equal(mon.seconds(), 0);
  w.push(L.wlMessage(6, 0)); t += 50_000;   // idled, 50 s later
  assert.equal(mon.seconds(), 60, "10 s before idled + 50 s");
  w.push(L.wlMessage(6, 1));                // resumed
  assert.equal(mon.seconds(), 0);
  const idled = L.wlMessage(6, 0);          // a message split over two reads
  w.push(idled.subarray(0, 5)); assert.equal(mon.seconds(), 0);
  w.push(idled.subarray(5)); assert.equal(mon.seconds(), 10);
  w.emit("close"); assert.equal(mon.seconds(), null, "socket gone → unknown");
});

test("idle via Wayland: v1 notifier → get_idle_notification; no notifier / protocol error / no socket → null", () => {
  const w = fakeWayland();
  const v1 = L.createWaylandIdleMonitor({ connect: () => w.sock, env: { XDG_RUNTIME_DIR: "/r" } });
  w.push(L.wlMessage(2, 0, [3, "ext_idle_notifier_v1", 1]), L.wlMessage(2, 0, [4, "wl_seat", 5]), L.wlMessage(3, 0, [1]));
  assert.equal(w.parse().at(-1).op, 1, "v1: get_idle_notification");
  assert.equal(v1.seconds(), 0);
  const w2 = fakeWayland();
  const none = L.createWaylandIdleMonitor({ connect: () => w2.sock, env: { XDG_RUNTIME_DIR: "/r" } });
  w2.push(L.wlMessage(2, 0, [4, "wl_seat", 5]), L.wlMessage(3, 0, [1]));
  assert.equal(none.state(), "failed"); assert.equal(none.seconds(), null); assert.ok(w2.sock.destroyed);
  const w3 = fakeWayland();
  const err = L.createWaylandIdleMonitor({ connect: () => w3.sock, env: { XDG_RUNTIME_DIR: "/r" } });
  w3.push(L.wlMessage(1, 0, [5, 1, "invalid object"]));
  assert.equal(err.seconds(), null);
  assert.equal(L.createWaylandIdleMonitor({ connect: () => { throw new Error("ENOENT"); }, env: { XDG_RUNTIME_DIR: "/r" } }).seconds(), null);
  assert.equal(L.createWaylandIdleMonitor({ connect: () => w.sock, env: {} }).seconds(), null, "no XDG_RUNTIME_DIR");
});

test("idle probe order: Mutter, then the Wayland monitor (connected on first use), then powerMonitor", async () => {
  let made = 0, secs = null;
  const probe = L.createIdleProbe({ execFile: (_c, _a, _o, cb) => cb(new Error("ServiceUnknown")), fallback: () => 7, wayland: () => { made++; return { seconds: () => secs }; } });
  assert.equal(await probe(), 7, "monitor not ready yet → powerMonitor");
  secs = 33;
  assert.equal(await probe(), 33);
  assert.equal(made, 1, "one Wayland connection");
  assert.equal(await L.createIdleProbe({ execFile: (_c, _a, _o, cb) => cb(new Error("x")), fallback: () => 5, wayland: () => null })(), 5);
  let asked = 0;
  const gnome = L.createIdleProbe({ execFile: (_c, _a, _o, cb) => cb(null, "(uint64 4000,)"), fallback: () => 0, wayland: () => { asked++; return null; } });
  assert.equal(await gnome(), 4);
  assert.equal(asked, 0, "GNOME never opens a Wayland connection");
});

test("taskbar: XID from the native handle; after each show the window is marked skip-taskbar by an EWMH message (python3)", () => {
  const h4 = Buffer.alloc(4); h4.writeUInt32LE(0x1600003);
  const h8 = Buffer.alloc(8); h8.writeBigUInt64LE(0x2a00005n);
  assert.equal(L.x11WindowId(h4), "0x1600003");
  assert.equal(L.x11WindowId(h8), "0x2a00005");
  assert.equal(L.x11WindowId(Buffer.alloc(8)), null);
  assert.equal(L.x11WindowId(null), null);
  const on = {}, timers = [], runs = [];
  let visible = true;
  const win = { on: (ev, fn) => { on[ev] = fn; }, isDestroyed: () => false, isVisible: () => visible, getNativeWindowHandle: () => h4 };
  L.keepOffTaskbar(win, { execFile: (cmd, args, _o, cb) => { runs.push([cmd, ...args]); if (cb) cb(null); }, setTimer: (fn, ms) => timers.push({ fn, ms }) });
  assert.deepEqual(timers.map((x) => x.ms), [200, 1500], "after the window manager has taken the window");
  timers.forEach((x) => x.fn());
  assert.equal(runs.length, 2);
  assert.deepEqual([runs[0][0], runs[0][1], runs[0][3]], ["python3", "-c", "0x1600003"]);
  assert.match(runs[0][2], /_NET_WM_STATE_SKIP_TASKBAR/);
  assert.match(runs[0][2], /XSendEvent/);
  assert.ok(on.show && on["always-on-top-changed"], "again after show / always-on-top changes");
  visible = false; on.show(); timers.slice(2).forEach((x) => x.fn());
  assert.equal(runs.length, 2, "hidden window: nothing to do");
  assert.doesNotThrow(() => L.keepOffTaskbar({ on() {}, isDestroyed: () => false, isVisible: () => true, getNativeWindowHandle: () => h4 }, { execFile: null, setTimer: (fn) => fn() }));
});

test("relaunch / update launcher: bash closes inherited fds first (else the old AppImage mount stays busy); no bash → plain", () => {
  const [cmd, args] = L.detachedCommand("/home/a/L.AppImage", ["--ozone-platform=x11"], { exists: (f) => f === "/bin/bash" });
  assert.equal(cmd, "/bin/bash");
  assert.equal(args[0], "-c");
  assert.ok(args[1].includes("/proc/$$/fd/*"));
  assert.ok(args[1].endsWith('exec "$@"'));
  assert.deepEqual(args.slice(2), ["lulupet", "/home/a/L.AppImage", "--ozone-platform=x11"]);
  assert.deepEqual(L.detachedCommand("/x", ["a"], { exists: () => false }), ["/x", ["a"]]);
  const U = require(join(WIN, "update-check.js"));
  const [c2, a2] = U.linuxRelaunchCommand({ pid: 42, appImage: "/home/a b/L.AppImage", args: ["--profile=x"], bash: "/bin/bash" });
  assert.equal(c2, "/bin/bash");
  assert.ok(a2[1].startsWith(L.CLOSE_FDS_SH));
  assert.deepEqual(a2.slice(2), ["sh", "42", "/home/a b/L.AppImage", "--profile=x"]);
  assert.equal(U.linuxRelaunchCommand({ pid: 1, appImage: "/a" })[0], "/bin/sh");
});

test("fullscreen (X11 / XWayland via xprop): active window's _NET_WM_STATE; no xprop / no window → false", async () => {
  assert.equal(L.parseActiveWindow("_NET_ACTIVE_WINDOW(WINDOW): window id # 0x2a00004\n"), "0x2a00004");
  assert.equal(L.parseActiveWindow("_NET_ACTIVE_WINDOW(WINDOW): window id # 0x0\n"), null);
  assert.equal(L.parseActiveWindow(""), null);
  assert.equal(L.isFullscreenWmState("_NET_WM_STATE(ATOM) = _NET_WM_STATE_FULLSCREEN, _NET_WM_STATE_FOCUSED"), true);
  assert.equal(L.isFullscreenWmState("_NET_WM_STATE(ATOM) = _NET_WM_STATE_FOCUSED"), false);
  let t = 0;
  const seen = [];
  const fake = (out) => (cmd, args, _o, cb) => { seen.push([cmd, ...args].join(" ")); cb(null, out[args[0]]); };
  const probe = L.createX11FullscreenProbe({ execFile: fake({ "-root": "window id # 0x1e00003", "-id": "_NET_WM_STATE(ATOM) = _NET_WM_STATE_FULLSCREEN" }), now: () => t });
  assert.equal(await probe(), true);
  assert.deepEqual(seen, ["xprop -root _NET_ACTIVE_WINDOW", "xprop -id 0x1e00003 _NET_WM_STATE"]);
  t = 5000; assert.equal(await probe(), true); assert.equal(seen.length, 2, "cached for 10 s");
  const none = L.createX11FullscreenProbe({ execFile: (_c, _a, _o, cb) => cb(new Error("ENOENT")) });
  assert.equal(await none(), false);
});

// ---- windows/main.js on "linux" ----

const rec = { switches: [], desktopName: null, paths: {}, ipcOn: new Map(), ipcHandle: new Map(), loginItems: 0 };
let home, main;

before(() => {
  home = mkdtempSync(join(tmpdir(), "lulupet-linux-home-"));
  process.env.XDG_CONFIG_HOME = join(home, ".config");
  delete process.env.APPIMAGE;
  delete process.env.LULUPET_OZONE;
  process.argv.push("--ozone-platform=x11");   // as the .desktop entry starts it (without it main.js relaunches itself)
  Object.defineProperty(process, "platform", { value: "linux" });
  process.resourcesPath = ROOT;   // installed layout: web/, VERSION next to app.asar
  class FakeBrowserWindow {
    constructor(opts) { this.opts = opts; this.webContents = { on() {}, setWindowOpenHandler() {}, send() {} }; }
    static fromWebContents() { return null; }
    on() {} once() {} loadURL() {} removeMenu() {} setMenuBarVisibility() {} setAlwaysOnTop() {} isDestroyed() { return false; }
  }
  const electron = {
    app: {
      isPackaged: true, setName() {}, getPath: (k) => (k === "home" ? home : join(home, ".config")),
      setPath: (k, v) => { rec.paths[k] = v; }, setDesktopName: (n) => { rec.desktopName = n; },
      commandLine: { appendSwitch: (...a) => rec.switches.push(a) },
      requestSingleInstanceLock: () => true, on() {}, whenReady: () => new Promise(() => {}), quit() {}, exit() {},
      getVersion: () => "0.0.0", setAppUserModelId() {},
      setLoginItemSettings: () => { rec.loginItems++; }, getLoginItemSettings: () => ({}),
    },
    BrowserWindow: FakeBrowserWindow,
    Tray: class { setContextMenu() {} setToolTip() {} on() {} },
    Menu: { buildFromTemplate: (t) => ({ t }), setApplicationMenu() {} },
    nativeImage: { createFromPath: () => ({ resize: () => ({}) }) },
    globalShortcut: { register() {}, unregisterAll() {} },
    ipcMain: { on: (n, fn) => rec.ipcOn.set(n, fn), handle: (n, fn) => rec.ipcHandle.set(n, fn) },
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }), getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }), getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
    shell: { openExternal() {}, readShortcutLink() {}, writeShortcutLink() { throw new Error("no .lnk on Linux"); } },
    powerMonitor: { getSystemIdleTime: () => 42 },
    dialog: { showErrorBox() {} },
    session: { defaultSession: {} },
    clipboard: { writeText() {} },
  };
  const orig = Module._load;
  Module._load = function (request, ...rest) { return request === "electron" ? electron : orig.call(this, request, ...rest); };
  try { main = require(join(WIN, "main.js")); } finally { Module._load = orig; }
});
after(() => { if (home) rmSync(home, { recursive: true, force: true }); });

test("main.js on Linux: started with the backend switch (no relaunch), ~/.config/lulupet, lulupet.desktop, renderer sees platform linux", () => {
  assert.deepEqual(rec.switches, []);
  assert.equal(rec.paths.userData, join(home, ".config", "lulupet"));
  assert.equal(rec.desktopName, "lulupet.desktop");
  const ev = {};
  rec.ipcOn.get("desktop:getMetaSync")(ev);
  assert.equal(ev.returnValue.platform, "linux");
});

test("main.js on Linux: 开机自动启动 writes / removes the XDG autostart entry, never the Windows registry", () => {
  const file = join(home, ".config", "autostart", "lulupet.desktop");
  main.applyAutoLaunch(true);
  const text = readFileSync(file, "utf8");
  assert.match(text, new RegExp(`\\nExec=${process.execPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} --ozone-platform=x11\\n`));
  main.applyAutoLaunch(false);
  assert.equal(existsSync(file), false);
  assert.equal(rec.loginItems, 0);
});

test("main.js on Linux: idle seconds fall back to powerMonitor without GNOME (no gdbus here)", async () => {
  const s = await rec.ipcHandle.get("desktop:getSystemIdleSeconds")();
  assert.equal(typeof s, "number");
  assert.ok(s === 42 || s >= 0);
});

test("tray on Linux: same menu as Windows (solo hides the pair-only items)", () => {
  rec.ipcOn.get("desktop:updateTray")({}, { partnerLine: "", unread: 0, solo: true });
  const labels = main.trayTemplate().filter((i) => i.type !== "separator").map((i) => i.label);
  assert.ok(labels.includes("🚀 开机自动启动"));
  assert.ok(!labels.includes("👀 偷看 TA"));
  assert.ok(labels.includes("💬 意见反馈…"), "意见反馈 on Linux too");
});

// ---- packaging ----

test("packaging: both installer scripts ship every module main.js / preload.js require", () => {
  const req = new Set();
  for (const f of ["main.js", "preload.js", "update-check.js", "linux.js", "notify.js", "fullscreen.js"]) {
    for (const m of readFileSync(join(WIN, f), "utf8").matchAll(/require\("\.\/([^"]+)"\)/g)) req.add(m[1].endsWith(".js") ? m[1] : `${m[1]}.js`);
  }
  assert.ok(req.has("linux.js"));
  for (const s of ["scripts/windows_installers.sh", "scripts/linux_installers.sh"]) {
    const text = readFileSync(join(ROOT, s), "utf8");
    const line = text.split("\n").find((l) => /^\s*cp windows\/main\.js /.test(l));
    assert.ok(line, `${s}: copy line`);
    for (const m of req) assert.ok(line.includes(`windows/${m}`), `${s} ships ${m}`);
  }
});

test("packaging: electron-builder Linux targets (AppImage + deb + rpm), names = linux.js DESKTOP_ID, x64/arm64 asset names", () => {
  const yml = readFileSync(join(WIN, "packaging", "electron-builder.yml"), "utf8");
  const linuxBlock = /\nlinux:\n((?:  .*\n|\s*\n)+)/.exec(yml)?.[1] ?? "";
  assert.match(linuxBlock, /target: \[AppImage, deb, rpm\]/);
  assert.match(yml, /\nrpm:\n  packageName: lulupet\b[^\n]*\n  afterRemove: rpm-after-remove\.tpl\b[^\n]*\n  artifactName: LuluPet-Linux-\$\{arch\}\.rpm\n/);
  // rpm runs the old %postun after the new %post on an upgrade: the script must leave /usr/bin/lulupet alone then
  const postun = readFileSync(join(WIN, "packaging", "rpm-after-remove.tpl"), "utf8");
  const guard = postun.indexOf('if [ "$1" -ge 1 ]');
  assert.ok(guard > 0 && guard < postun.indexOf("update-alternatives --remove"), "upgrade guard before any removal");
  assert.match(postun, /update-alternatives --remove '\$\{executable\}' '\/opt\/\$\{sanitizedProductName\}\/\$\{executable\}'/);
  assert.match(postun, /find '\/opt\/\$\{sanitizedProductName\}' -depth -type d -empty -delete/, "uninstall removes the empty folders rpm doesn't own");
  assert.ok(guard < postun.indexOf("find '/opt/"), "never on an upgrade");
  assert.deepEqual([...postun.matchAll(/\$\{([a-zA-Z]+)\}/g)].map((m) => m[1]).filter((k) => !["executable", "sanitizedProductName"].includes(k)), [],
    "only macros electron-builder defines (others throw at build time)");
  assert.match(linuxBlock, /executableArgs: \["--ozone-platform=x11"\]/);
  assert.match(linuxBlock, new RegExp(`executableName: ${L.DESKTOP_ID}\\b`));
  assert.match(linuxBlock, new RegExp(`StartupWMClass: ${L.DESKTOP_ID}\\b`));
  assert.match(linuxBlock, /Name: 噜噜桌宠/);
  const sh = readFileSync(join(ROOT, "scripts", "linux_installers.sh"), "utf8");
  assert.match(sh, /"desktopName": "lulupet\.desktop"/);
  assert.match(sh, /-c\.productName=LuluPet/);
  assert.match(sh, /ARCHES=\(x64 arm64\)/);
  assert.match(sh, /KINDS=\(deb rpm AppImage\)/);
  assert.match(sh, /arm64\/rpm\) n=aarch64/, "electron-builder names the rpm the distro way");
  const rel = readFileSync(join(ROOT, "scripts", "release.sh"), "utf8");
  assert.match(rel, /linux_installers\.sh verify/);
});

// ---- renderer/linux-idle.js (the IdleDetector the page gets on Linux) ----

function loadIdle(desktop) {
  const timers = [];
  const win = { luluDesktop: desktop };
  const ctx = vm.createContext({ window: win, EventTarget, Event, DOMException, setInterval: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearInterval: (id) => { timers[id - 1] = null; } });
  vm.runInContext(readFileSync(join(WIN, "renderer", "linux-idle.js"), "utf8"), ctx);
  return { win, timers };
}

test("linux-idle.js: an IdleDetector fed by the main process's idle seconds (XWayland has no X11 idle)", async () => {
  let idle = 5;
  const { win, timers } = loadIdle({ platform: "linux", getSystemIdleSeconds: async () => idle });
  assert.equal(win.IdleDetector.name, "LinuxIdleDetector");
  assert.equal(await win.IdleDetector.requestPermission(), "granted");
  const d = new win.IdleDetector();
  const seen = [];
  d.addEventListener("change", () => seen.push(`${d.userState}/${d.screenState}`));
  await assert.rejects(d.start({ threshold: 30_000 }), /1 minute/);
  await d.start({ threshold: 300_000 });
  assert.deepEqual(seen, ["active/unlocked"]);
  assert.equal(timers.at(-1).ms, 15_000);
  idle = 299; await timers.at(-1).fn(); assert.equal(seen.length, 1, "no event without a change");
  idle = 300; await timers.at(-1).fn(); assert.equal(seen.at(-1), "idle/unlocked");
  idle = 0; await timers.at(-1).fn(); assert.equal(seen.at(-1), "active/unlocked");
  const ac = new AbortController();
  const d2 = new win.IdleDetector();
  await d2.start({ threshold: 60_000, signal: ac.signal });
  const n = timers.filter(Boolean).length;
  ac.abort();
  assert.equal(timers.filter(Boolean).length, n - 1, "abort stops polling");
});

test("linux-idle.js: Windows (or no desktop bridge) keeps Chromium's own IdleDetector", () => {
  assert.equal(loadIdle({ platform: "windows", getSystemIdleSeconds: async () => 0 }).win.IdleDetector, undefined);
  assert.equal(loadIdle(undefined).win.IdleDetector, undefined);
});

test("main.js puts linux-idle.js into the page only on Linux, before app.js", () => {
  const m = readFileSync(join(WIN, "main.js"), "utf8");
  assert.match(m, /\(IS_LINUX \? '<script src="\/desktop-bridge\/linux-idle\.js"><\/script>\\n  ' : ""\) \+/);
  assert.ok(m.indexOf("linux-idle.js") < m.indexOf('src="js/app.js"', m.indexOf("linux-idle.js")));
});

test("Wayland sessions: no global shortcuts (GNOME's portal asks first and answered only once per run in the VM)", () => {
  assert.equal(L.isWaylandSession({ XDG_SESSION_TYPE: "wayland" }), true);
  assert.equal(L.isWaylandSession({ WAYLAND_DISPLAY: "wayland-0" }), true);
  assert.equal(L.isWaylandSession({ XDG_SESSION_TYPE: "x11", DISPLAY: ":0" }), false);
  assert.equal(L.isWaylandSession({}), false);
  const m = readFileSync(join(WIN, "main.js"), "utf8");
  assert.match(m, /const HOTKEYS = !IS_LINUX \|\| !linux\.isWaylandSession\(process\.env\);/);
  assert.match(m, /function registerShortcuts\(\) \{\n  if \(!HOTKEYS\) return;/);
});
