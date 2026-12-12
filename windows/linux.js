// Linux 版（同一套 Electron 代码，main.js 按 process.platform 分支）需要的几件事，单独放在这里好测试
// （web/tests/linux-desktop.test.mjs）：
//
// 1. 窗口后端：GNOME / KDE 默认是 Wayland，Wayland 不让程序自己摆窗口位置（拖桌宠、放回右下角都靠它）、没有「置顶」，
//    鼠标点穿要知道鼠标在哪也做不到。所以默认走 XWayland（--ozone-platform=x11）：桌宠窗口照样透明、置顶、能拖、能点穿。
//    LULUPET_OZONE=wayland（或命令行 --ozone-platform=wayland）换成原生 Wayland：透明照样有，但窗口由 GNOME 摆在屏幕中间，
//    程序挪不动它（拖不动、放不回右下角），也不能置顶（虚拟机实测）。
//    点穿：Windows 上主进程每 33 ms 问一次鼠标在哪（screen.getCursorScreenPoint），不在宠物上就让整个窗口不收鼠标。
//    Wayland 会话里 XWayland 只知道鼠标在 X11 窗口上时的位置（Ubuntu 虚拟机实测：鼠标挪到宠物上，问到的还是上一次点
//    设置窗口时的位置，宠物点不到）。所以 Linux 上改用窗口形状（setShape）：窗口只有宠物、气泡、按钮、特效那几块是
//    「实心」的，其余地方本来就不属于这个窗口，点下去直接到下面的程序；不用知道鼠标在哪。形状外的像素不画，所以形状要
//    把看得见的东西都包进去（shapeRects）。纯 X11 会话一样可用。
// 2. 开机自启：XDG autostart，~/.config/autostart/lulupet.desktop（每个 --profile 一个文件）。
// 3. 在不在电脑前（空闲秒数）：XWayland 没有 X11 的屏保扩展（xprintidle：「screen saver extension not supported」），
//    Electron 的 powerMonitor / 网页的 IdleDetector 都算不出空闲。GNOME 上问 Mutter 的 IdleMonitor（D-Bus，gdbus 命令，
//    Ubuntu 自带，Wayland 程序里的输入也算）；KDE 等没有 Mutter 的合成器用 Wayland 协议 ext-idle-notify-v1（主进程自己
//    连 Wayland socket，createWaylandIdleMonitor）；都没有再用 powerMonitor（纯 X11 会话里准）。网页的 IdleDetector 在
//    renderer/linux-idle.js 里换成用这个数的版本。
// 4. 全屏：问 X11（xprop，当前窗口有没有 _NET_WM_STATE_FULLSCREEN）。只认得 X11 / XWayland 的程序（大多数游戏是），
//    原生 Wayland 程序（比如 Wayland 下的 Firefox 全屏视频）看不到 → 当成不是全屏（照常弹客厅）。
// 5. 全局快捷键：Wayland 会话里不注册（main.js HOTKEYS 那里的说明），纯 X11 会话和 Windows 一样。
// 6. 任务栏：BrowserWindow 的 skipTaskbar 在 XWayland 上没起作用（KDE 任务栏里一直有一个桌宠），显示后自己发 EWMH 消息
//    （keepOffTaskbar）。
// 7. 重启自己（补 --ozone-platform、一键更新后）：先关掉继承来的文件描述符再启动（detachedCommand），不然旧 AppImage
//    的挂载卸不掉。
"use strict";

const path = require("path");

const DESKTOP_ID = "lulupet";   // = .desktop 文件名（electron-builder linux.executableName）、Electron 的 desktopName / WM_CLASS

/**
 * 选窗口后端：返回要加的 --ozone-platform 值，或者 null（命令行自己指定了 / LULUPET_OZONE=auto 交给 Electron）。
 * 不指定的话 Electron 45 在 Wayland 会话（XDG_SESSION_TYPE=wayland，从应用列表打开时就是）里选原生 Wayland。
 */
function ozonePlatform({ argv = [], env = {} } = {}) {
  if (argv.some((a) => /^--ozone-platform(=|$)/.test(a))) return null;
  const want = String(env.LULUPET_OZONE || "").toLowerCase();
  if (want === "auto") return null;
  if (want === "wayland") return "wayland";
  return "x11";
}

/** 是不是 Wayland 会话（XWayland 里跑的程序也算：环境变量是会话给的）。 */
const isWaylandSession = (env = {}) => String(env.XDG_SESSION_TYPE || "").toLowerCase() === "wayland" || !!env.WAYLAND_DISPLAY;

// ---- 窗口形状（点穿）----

/**
 * 桌宠窗口的形状：渲染进程报的可点区域（regions：宠物、气泡、缩放角…）、看得见的特效（visuals：爱心、zzz、影子…）和
 * 悬停时右上角的 💬 / 🍊（tools），都是窗口内的 {left, top, right, bottom}（DIP）。每块外扩 pad（宠物走路、特效飘动时
 * 200 ms 一次的上报跟得上），裁到窗口里。一块都没有时给 1×1（空数组在 Electron 里是「恢复成整个矩形」）。
 */
function shapeRects({ regions = [], visuals = [], tools = null, width, height, pad = 12 }) {
  const out = [];
  for (const r of [...regions, ...visuals, ...(tools ? [tools] : [])]) {
    if (!r || ![r.left, r.top, r.right, r.bottom].every(Number.isFinite)) continue;
    const x = Math.max(0, Math.floor(r.left - pad));
    const y = Math.max(0, Math.floor(r.top - pad));
    const x2 = Math.min(width, Math.ceil(r.right + pad));
    const y2 = Math.min(height, Math.ceil(r.bottom + pad));
    if (x2 > x && y2 > y) out.push({ x, y, width: x2 - x, height: y2 - y });
  }
  return out.length ? out : [{ x: 0, y: 0, width: 1, height: 1 }];
}

// ---- 任务栏 ----

// 把一个 X11 窗口标成「不进任务栏 / 分页器」：给根窗口发 _NET_WM_STATE 客户端消息（EWMH，和 wmctrl -b add,skip_taskbar
// 一样）。用 python3 + ctypes 调 libX11（XWayland 程序都有 libX11，桌面发行版都带 python3）；没有就什么都不做。
const X11_SKIP_TASKBAR_PY = [
  "import ctypes, ctypes.util, sys",
  "x = ctypes.CDLL(ctypes.util.find_library('X11') or 'libX11.so.6')",
  "x.XOpenDisplay.restype = ctypes.c_void_p",
  "x.XInternAtom.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]; x.XInternAtom.restype = ctypes.c_ulong",
  "x.XDefaultRootWindow.argtypes = [ctypes.c_void_p]; x.XDefaultRootWindow.restype = ctypes.c_ulong",
  "x.XSendEvent.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int, ctypes.c_long, ctypes.c_void_p]",
  "x.XFlush.argtypes = [ctypes.c_void_p]; x.XCloseDisplay.argtypes = [ctypes.c_void_p]",
  "class E(ctypes.Structure): _fields_ = [('type', ctypes.c_int), ('serial', ctypes.c_ulong), ('send_event', ctypes.c_int),"
    + " ('display', ctypes.c_void_p), ('window', ctypes.c_ulong), ('message_type', ctypes.c_ulong), ('format', ctypes.c_int),"
    + " ('l', ctypes.c_long * 5), ('pad', ctypes.c_long * 12)]",
  "d = x.XOpenDisplay(None)",
  "d or sys.exit(1)",
  "a = lambda n: x.XInternAtom(d, n, 0)",
  "e = E(33, 0, 1, d, int(sys.argv[1], 0), a(b'_NET_WM_STATE'), 32)",
  "e.l[0] = 1; e.l[1] = a(b'_NET_WM_STATE_SKIP_TASKBAR'); e.l[2] = a(b'_NET_WM_STATE_SKIP_PAGER'); e.l[3] = 1",
  "x.XSendEvent(d, x.XDefaultRootWindow(d), 0, (1 << 20) | (1 << 19), ctypes.byref(e))",
  "x.XFlush(d); x.XCloseDisplay(d)",
].join("\n");

/** BrowserWindow.getNativeWindowHandle()（X11 上是 XID，4 或 8 字节小端）→ "0x…"；不认得 → null。 */
function x11WindowId(handle) {
  if (!handle || typeof handle.length !== "number" || handle.length < 4) return null;
  const id = handle.length >= 8 ? Number(handle.readBigUInt64LE(0)) : handle.readUInt32LE(0);
  return id > 0 ? `0x${id.toString(16)}` : null;
}

/**
 * 桌宠窗口不进任务栏。BrowserWindow 的 skipTaskbar 在 XWayland 上没起作用（Fedora 45 KDE 虚拟机实测：_NET_WM_STATE 里
 * 只有 ABOVE，任务栏里一直有一个桌宠；之后再调 setSkipTaskbar 也一样），可是同样的 EWMH 消息由别的程序发，KWin 马上照办。
 * 所以每次显示后（窗口要先被窗口管理器接管：200 ms、1.5 s 各一次）用 python3 发一次（X11_SKIP_TASKBAR_PY）。
 * 原生 Wayland（没有 XID）什么都不做。execFile / setTimer 可以换成假的（测试）。
 */
function keepOffTaskbar(win, { execFile, setTimer = setTimeout, log = () => {} } = {}) {
  const again = () => {
    try {
      if (win.isDestroyed() || !win.isVisible()) return;
      const id = x11WindowId(win.getNativeWindowHandle());
      if (!id || typeof execFile !== "function") return;
      execFile("python3", ["-c", X11_SKIP_TASKBAR_PY, id], { timeout: 5000 }, (err) => { if (err) log(`[taskbar] ${err.code || err.message}`); });
    } catch (err) { log(`[taskbar] ${err && err.message}`); }
  };
  const soon = () => { for (const ms of [200, 1500]) setTimer(again, ms); };
  win.on("show", soon);
  win.on("always-on-top-changed", soon);
  soon();
  return again;
}

// ---- XDG autostart ----

/** Desktop Entry 规范的 Exec 参数引用：有空格或特殊字符就加双引号，里面的 " ` $ \ 转义；% 写成 %%。 */
function quoteExecArg(arg) {
  const s = String(arg).replace(/%/g, "%%");
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(s)) return s;
  return `"${s.replace(/(["`$\\])/g, "\\$1")}"`;
}

const safeProfile = (p) => String(p).replace(/[^a-zA-Z0-9_-]/g, "_");

/** ~/.config/autostart/<id>.desktop（XDG_CONFIG_HOME 优先）。默认配置是 lulupet.desktop，别的 profile 各一个。 */
function autostartPath({ env = process.env, home, profile = "default" } = {}) {
  const base = env.XDG_CONFIG_HOME && path.isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : path.join(home || env.HOME || "", ".config");
  const name = profile && profile !== "default" ? `${DESKTOP_ID}-${safeProfile(profile)}` : DESKTOP_ID;
  return path.join(base, "autostart", `${name}.desktop`);
}

/** 这个程序文件：AppImage 里运行的是挂载出来的临时路径（退出就没了），要用 $APPIMAGE（AppImage 文件本身）。 */
const programFile = (execPath, env) => (env.APPIMAGE && path.isAbsolute(env.APPIMAGE) ? env.APPIMAGE : execPath);

/** 这次启动带的 --ozone-platform=…（开机自启要原样带上；没带就是默认的 x11）。 */
function ozoneArg(argv = []) {
  for (let i = 0; i < argv.length; i++) {
    const m = /^--ozone-platform(?:=(.*))?$/.exec(argv[i]);
    if (m) return `--ozone-platform=${m[1] !== undefined ? m[1] : argv[i + 1] || "x11"}`;
  }
  return "--ozone-platform=x11";
}

/** 开机自启时运行什么（和 .desktop 的 Exec 一样带上窗口后端，不用再重启一次）。 */
function launchCommand({ execPath, isPackaged, appDir, env = process.env, profile = "default", argv = [] }) {
  const args = isPackaged ? [] : [appDir];
  args.push(ozoneArg(argv));
  if (profile && profile !== "default") args.push(`--profile=${profile}`);
  return [programFile(execPath, env), ...args];
}

// 交给 bash 先关掉 0 / 1 / 2 以外所有继承来的文件描述符，再 exec 真正的命令。为什么：Electron 主进程打开的
// app.asar、icudtl.dat、v8 快照等没有 close-on-exec，Node 的 spawn 原样传给子进程。AppImage 里这些文件在旧进程的
// FUSE 挂载点（/tmp/.mount_LuluPe…）下，新进程拿着它们，旧的 AppImage 运行时就永远卸不掉挂载、一直挂在后台，直到注销
// （Fedora KDE 虚拟机实测：每次不带 --ozone-platform 双击 AppImage、每次一键更新都多留一个）。dash（Ubuntu 的 /bin/sh）
// 只认一位数的描述符，所以要 bash；没有 bash 就照旧直接启动。
const CLOSE_FDS_SH = 'for f in /proc/$$/fd/*; do n=${f##*/}; case $n in 0|1|2) ;; *) eval "exec $n>&-" ;; esac; done; ';

/** 脱离本进程启动 cmd args（main.js 重启自己、一键更新后打开新的 AppImage）：[程序, 参数]。 */
function detachedCommand(cmd, args = [], { bash = "/bin/bash", exists = require("fs").existsSync } = {}) {
  return exists(bash) ? [bash, ["-c", `${CLOSE_FDS_SH}exec "$@"`, DESKTOP_ID, cmd, ...args]] : [cmd, args];
}

/** 带上 --ozone-platform 重新启动自己：同样的参数（源码运行时第一个是应用目录），AppImage 用文件本身。 */
function relaunchCommand({ argv, execPath, env = process.env, ozone }) {
  return [programFile(execPath, env), ...argv.slice(1), `--ozone-platform=${ozone}`];
}

/** autostart 文件的内容。 */
function autostartEntry({ command, profile = "default" }) {
  const tag = profile && profile !== "default" ? ` [${profile}]` : "";
  return [
    "[Desktop Entry]",
    "Type=Application",
    `Name=噜噜桌宠${tag}`,
    "Comment=噜噜桌宠：开机自动启动",
    `Exec=${command.map(quoteExecArg).join(" ")}`,
    `TryExec=${command[0]}`,   // 卸载以后（apt remove / 删了 AppImage）登录时就跳过这一项，不会报错
    `Icon=${DESKTOP_ID}`,
    "Terminal=false",
    "X-GNOME-Autostart-enabled=true",
    "",
  ].join("\n");
}

/** 打开 / 关掉开机自启。fs 可以换成假的（测试）。返回 true = 成功。 */
function setAutostart(enabled, { fs = require("fs"), file, command, profile }) {
  try {
    if (enabled) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, autostartEntry({ command, profile }), "utf8");
    } else {
      try { fs.unlinkSync(file); } catch (err) { if (!err || err.code !== "ENOENT") throw err; }
    }
    return true;
  } catch (err) {
    console.warn("[autoLaunch] 设置失败:", err && err.message ? err.message : err);
    return false;
  }
}

// ---- 空闲秒数（GNOME：Mutter IdleMonitor）----

const IDLE_ARGS = ["call", "--session", "--dest", "org.gnome.Mutter.IdleMonitor", "--object-path", "/org/gnome/Mutter/IdleMonitor/Core",
  "--method", "org.gnome.Mutter.IdleMonitor.GetIdletime"];

/** gdbus 的输出「(uint64 12345,)」→ 毫秒；不认得 → null。 */
function parseIdleMs(stdout) {
  const m = /\(\s*(?:uint64\s+)?(\d+)\s*,?\s*\)/.exec(String(stdout || ""));
  return m ? Number(m[1]) : null;
}

// ---- 空闲秒数（KDE 等：Wayland 的 ext-idle-notify-v1）----
//
// KDE Plasma 的 Wayland 会话里没有 Mutter，org.freedesktop.ScreenSaver.GetSessionIdleTime 回「not supported on this
// platform」，XWayland 也没有屏保扩展（Fedora 45 KDE 虚拟机实测），能知道「多久没碰键盘鼠标」的只有 Wayland 协议
// ext-idle-notify-v1（KWin、Sway、Hyprland、COSMIC 都有；KIdleTime 也是用它）。主进程自己开一条 Wayland 连接（只是一个
// unix socket，没有窗口），向合成器要一个「N 秒没输入就告诉我」的通知：idled → 从那一刻（往前 N 秒）开始算空闲，
// resumed → 归零。Wayland 线协议很简单（小端 32 位字，字符串带长度和 \0、补齐 4 字节），这里只用到 7 条消息，不用装任何库。

const WL = { DISPLAY: 1, REGISTRY: 2, SYNC: 3, SEAT: 4, NOTIFIER: 5, NOTE: 6 };

/** 一条 Wayland 请求：对象 id、opcode、参数（数字 = uint32，字符串 = string）。 */
function wlMessage(id, opcode, args = []) {
  const parts = [];
  for (const a of args) {
    if (typeof a === "string") {
      const bytes = Buffer.from(`${a}\0`, "utf8");
      const padded = Buffer.alloc(4 + Math.ceil(bytes.length / 4) * 4);
      padded.writeUInt32LE(bytes.length, 0);
      bytes.copy(padded, 4);
      parts.push(padded);
    } else {
      const b = Buffer.alloc(4);
      b.writeUInt32LE(a >>> 0, 0);
      parts.push(b);
    }
  }
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32LE(id, 0);
  head.writeUInt32LE(((8 + body.length) << 16) | opcode, 4);
  return Buffer.concat([head, body]);
}

/** 事件参数里的一个字符串（offset 处）→ { value, next }。 */
function wlString(buf, offset) {
  const len = buf.readUInt32LE(offset);
  const value = len ? buf.toString("utf8", offset + 4, offset + 4 + len - 1) : "";
  return { value, next: offset + 4 + Math.ceil(len / 4) * 4 };
}

/** Wayland socket 的路径：WAYLAND_DISPLAY（绝对路径或 $XDG_RUNTIME_DIR 下的名字，默认 wayland-0）；算不出 → null。 */
function waylandSocketPath(env = {}) {
  const name = env.WAYLAND_DISPLAY || "wayland-0";
  if (path.isAbsolute(name)) return name;
  return env.XDG_RUNTIME_DIR && path.isAbsolute(env.XDG_RUNTIME_DIR) ? path.join(env.XDG_RUNTIME_DIR, name) : null;
}

/**
 * 连上合成器，要一个 timeoutMs 没输入就 idled 的通知。返回 { seconds(): 秒 | null（还没连好 / 合成器没有这个协议 /
 * 断了）, state(), close() }。connect(path) → 双工 socket（net.createConnection），测试里换成假的。
 */
function createWaylandIdleMonitor({ connect, env = {}, timeoutMs = 10_000, now = () => Date.now(), log = () => {} }) {
  let state = "connecting";
  let idleAt = null;   // idled 收到的时刻；null = 正在用
  let sock = null;
  const fail = (why) => {
    if (state === "failed") return;
    state = "failed";
    log(`[idle] Wayland ext-idle-notify 不可用：${why}`);
    try { sock && sock.destroy(); } catch {}
  };
  const file = waylandSocketPath(env);
  if (!file || typeof connect !== "function") { state = "failed"; return { seconds: () => null, state: () => state, close() {} }; }
  const globals = {};
  let buf = Buffer.alloc(0);
  const send = (...m) => { try { sock.write(Buffer.concat(m)); } catch (e) { fail(e.message); } };
  function onEvent(id, op, body) {
    if (id === WL.DISPLAY && op === 0) {   // wl_display.error
      fail(`error ${body.length >= 8 ? body.readUInt32LE(4) : "?"} ${body.length > 8 ? wlString(body, 8).value : ""}`);
    } else if (id === WL.REGISTRY && op === 0) {   // wl_registry.global(name, interface, version)
      const name = body.readUInt32LE(0);
      const { value: iface, next } = wlString(body, 4);
      const version = body.readUInt32LE(next);
      if ((iface === "wl_seat" || iface === "ext_idle_notifier_v1") && !globals[iface]) globals[iface] = { name, version };
    } else if (id === WL.SYNC && op === 0) {   // wl_callback.done：所有 global 都列完了
      const seat = globals.wl_seat, notifier = globals.ext_idle_notifier_v1;
      if (!seat || !notifier) { fail(notifier ? "no wl_seat" : "合成器没有 ext_idle_notifier_v1"); return; }
      const v = Math.min(notifier.version, 2);
      send(
        wlMessage(WL.REGISTRY, 0, [seat.name, "wl_seat", 1, WL.SEAT]),
        wlMessage(WL.REGISTRY, 0, [notifier.name, "ext_idle_notifier_v1", v, WL.NOTIFIER]),
        // v2：get_input_idle_notification（只看键盘鼠标，不管「别息屏」的请求，和 Mutter 的 IdleMonitor 一样）
        wlMessage(WL.NOTIFIER, v >= 2 ? 2 : 1, [WL.NOTE, timeoutMs, WL.SEAT]),
      );
      state = "ready";
      log(`[idle] Wayland ext-idle-notify v${v}`);
    } else if (id === WL.NOTE) {
      if (op === 0) idleAt = now();          // idled
      else if (op === 1) idleAt = null;      // resumed
    }
  }
  try {
    sock = connect(file);
  } catch (e) {
    fail(e.message);
    return { seconds: () => null, state: () => state, close() {} };
  }
  sock.on("error", (e) => fail(e && (e.code || e.message)));
  sock.on("close", () => fail("closed"));
  sock.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 8) {
      const size = buf.readUInt32LE(4) >>> 16;
      if (size < 8) { fail("bad message"); return; }
      if (buf.length < size) break;
      const id = buf.readUInt32LE(0), op = buf.readUInt32LE(4) & 0xffff;
      const body = buf.subarray(8, size);
      buf = buf.subarray(size);
      try { onEvent(id, op, body); } catch (e) { fail(e.message); return; }
    }
  });
  send(wlMessage(WL.DISPLAY, 1, [WL.REGISTRY]), wlMessage(WL.DISPLAY, 0, [WL.SYNC]));   // get_registry, sync
  return {
    seconds: () => (state !== "ready" ? null : idleAt == null ? 0 : Math.floor((now() - idleAt + timeoutMs) / 1000)),
    state: () => state,
    close: () => { state = "failed"; try { sock.destroy(); } catch {} },
  };
}

/**
 * 返回 () => Promise<秒>。先问 Mutter（GNOME，Wayland 和 X11 都准）；问不到（不是 GNOME、没有 gdbus）就换 Wayland 的
 * ext-idle-notify（wayland()：第一次用到时才连，KDE 等；返回 createWaylandIdleMonitor 的结果）；也没有就用 fallback()
 * （Electron 的 powerMonitor.getSystemIdleTime，纯 X11 会话里准）。
 */
function createIdleProbe({ execFile, fallback, wayland = null, now = () => Date.now(), cacheMs = 3000 }) {
  let mutter = typeof execFile === "function";
  let cache = { at: -Infinity, ms: 0 };
  let pending = null;   // 两个 IdleDetector（activity.js、devices.js）+ 群同时问：只跑一次 gdbus
  let wl;               // undefined = 还没连
  const other = () => {
    if (wl === undefined) wl = typeof wayland === "function" ? wayland() : null;
    const s = wl ? wl.seconds() : null;
    return s == null ? fallback() : s;
  };
  return function idleSeconds() {
    if (!mutter) return Promise.resolve(other());
    if (now() - cache.at < cacheMs) return Promise.resolve(Math.floor((cache.ms + now() - cache.at) / 1000));
    if (pending) return pending;
    pending = new Promise((resolve) => {
      const done = (v) => { pending = null; resolve(v); };
      try {
        execFile("gdbus", IDLE_ARGS, { timeout: 2000 }, (err, stdout) => {
          const ms = err ? null : parseIdleMs(stdout);
          if (ms == null) { mutter = false; done(other()); return; }
          cache = { at: now(), ms };
          done(Math.floor(ms / 1000));
        });
      } catch {
        mutter = false;
        done(other());
      }
    });
    return pending;
  };
}

// ---- 全屏（X11 / XWayland：xprop）----

/** `xprop -root _NET_ACTIVE_WINDOW` → 窗口 id（"0x…"）；没有 → null。 */
function parseActiveWindow(stdout) {
  const m = /window id # (0x[0-9a-f]+)/i.exec(String(stdout || ""));
  return m && !/^0x0+$/i.test(m[1]) ? m[1] : null;
}

/** `xprop -id <id> _NET_WM_STATE` 里有没有 _NET_WM_STATE_FULLSCREEN。 */
const isFullscreenWmState = (stdout) => /_NET_WM_STATE_FULLSCREEN/.test(String(stdout || ""));

/** 返回 () => Promise<boolean>：有没有 X11 / XWayland 的全屏窗口在前面。问不到（没有 xprop、原生 Wayland 程序在前面）→ false。 */
function createX11FullscreenProbe({ execFile, now = () => Date.now(), cacheMs = 10_000 }) {
  let cache = { at: -Infinity, value: false };
  const run = (args) => new Promise((resolve) => {
    try { execFile("xprop", args, { timeout: 2000 }, (err, stdout) => resolve(err ? "" : stdout)); } catch { resolve(""); }
  });
  return async function isFullscreen() {
    if (typeof execFile !== "function") return false;
    if (now() - cache.at < cacheMs) return cache.value;
    const id = parseActiveWindow(await run(["-root", "_NET_ACTIVE_WINDOW"]));
    const value = id ? isFullscreenWmState(await run(["-id", id, "_NET_WM_STATE"])) : false;
    cache = { at: now(), value };
    return value;
  };
}

module.exports = {
  DESKTOP_ID, ozonePlatform, isWaylandSession, shapeRects, keepOffTaskbar, x11WindowId, X11_SKIP_TASKBAR_PY,
  quoteExecArg, autostartPath, launchCommand, relaunchCommand, detachedCommand, CLOSE_FDS_SH, ozoneArg, autostartEntry, setAutostart,
  parseIdleMs, createIdleProbe, IDLE_ARGS, wlMessage, wlString, waylandSocketPath, createWaylandIdleMonitor,
  parseActiveWindow, isFullscreenWmState, createX11FullscreenProbe,
};
