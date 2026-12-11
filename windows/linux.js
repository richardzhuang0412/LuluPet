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
//    Ubuntu 自带，Wayland 程序里的输入也算），问不到再用 powerMonitor（纯 X11 会话里准）。网页的 IdleDetector 在
//    renderer/linux-idle.js 里换成用这个数的版本。
// 4. 全屏：问 X11（xprop，当前窗口有没有 _NET_WM_STATE_FULLSCREEN）。只认得 X11 / XWayland 的程序（大多数游戏是），
//    原生 Wayland 程序（比如 Wayland 下的 Firefox 全屏视频）看不到 → 当成不是全屏（照常弹客厅）。
// 5. 全局快捷键：Wayland 会话里不注册（main.js HOTKEYS 那里的说明），纯 X11 会话和 Windows 一样。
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

/**
 * 返回 () => Promise<秒>。先问 Mutter（GNOME，Wayland 和 X11 都准）；问不到（不是 GNOME、没有 gdbus）以后都用 fallback()
 * （Electron 的 powerMonitor.getSystemIdleTime，X11 下准）。
 */
function createIdleProbe({ execFile, fallback, now = () => Date.now(), cacheMs = 3000 }) {
  let mutter = typeof execFile === "function";
  let cache = { at: -Infinity, ms: 0 };
  let pending = null;   // 两个 IdleDetector（activity.js、devices.js）+ 群同时问：只跑一次 gdbus
  return function idleSeconds() {
    if (!mutter) return Promise.resolve(fallback());
    if (now() - cache.at < cacheMs) return Promise.resolve(Math.floor((cache.ms + now() - cache.at) / 1000));
    if (pending) return pending;
    pending = new Promise((resolve) => {
      const done = (v) => { pending = null; resolve(v); };
      try {
        execFile("gdbus", IDLE_ARGS, { timeout: 2000 }, (err, stdout) => {
          const ms = err ? null : parseIdleMs(stdout);
          if (ms == null) { mutter = false; done(fallback()); return; }
          cache = { at: now(), ms };
          done(Math.floor(ms / 1000));
        });
      } catch {
        mutter = false;
        done(fallback());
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
  DESKTOP_ID, ozonePlatform, isWaylandSession, shapeRects,
  quoteExecArg, autostartPath, launchCommand, relaunchCommand, ozoneArg, autostartEntry, setAutostart,
  parseIdleMs, createIdleProbe, IDLE_ARGS,
  parseActiveWindow, isFullscreenWmState, createX11FullscreenProbe,
};
