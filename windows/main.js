// LuluPet Windows / Linux 透明原生桌宠主进程（同一份代码；Linux 的分支和细节在 linux.js，见 linux/README.md）
// 负责：内嵌本地静态服务（零侵入复用官方 web/ 与 Resources/Sounds/）、透明无边框置顶窗、
// 透明区域鼠标穿透、原生右键菜单、系统托盘 🍊、全局快捷键与开机自启。

const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  nativeImage,
  globalShortcut,
  ipcMain,
  screen,
  shell,
  powerMonitor,
  dialog,
  net,
  session,
  clipboard,
  Notification,
} = require("electron");
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const updateCheck = require("./update-check");
const { createFullscreenProbe } = require("./fullscreen");
const { createNotifier } = require("./notify");
const linux = require("./linux");
const IS_LINUX = process.platform === "linux";
const { execFile } = require("child_process");
// 全屏：Windows 问 shell32（fullscreen.js），Linux 问 X11（linux.js，xprop）
const isFullscreenNow = IS_LINUX ? linux.createX11FullscreenProbe({ execFile }) : createFullscreenProbe({ execFile });

// Linux：默认走 XWayland（linux.js ozonePlatform 的注释）。窗口后端在这个文件运行之前就选好了：app.commandLine.appendSwitch
// 在这里只改到子进程（Ubuntu 虚拟机实测：从应用列表打开时主进程是 Wayland、GPU 进程是 X11，窗口建了却画不出来）。
// 安装包的 .desktop 和开机自启项都带着 --ozone-platform=x11；从终端敲 lulupet 这种没带的，带上它重新启动一次自己。
if (IS_LINUX) {
  const ozone = linux.ozonePlatform({ argv: process.argv, env: process.env });
  if (ozone) {
    const [exe, ...rest] = linux.relaunchCommand({ argv: process.argv, execPath: process.execPath, env: process.env, ozone });
    const [cmd, args] = linux.detachedCommand(exe, rest);   // 不把 app.asar 等文件描述符带给新进程（AppImage 挂载会卸不掉）
    require("child_process").spawn(cmd, args, { detached: true, stdio: "ignore" }).unref();
    process.exit(0);
  }
}

// ---- 命令行参数解析（同时支持 --key=value 与 --key value，兼容 Electron/Chromium 参数规范） ----
function parseArgs(argv) {
  const out = { profile: "default", demoDb: null, demoCode: null, demoSeat: null, demoMode: null, posOffsetX: 0, debug: false };
  const readVal = (idx, eqVal) => (eqVal !== undefined ? eqVal : argv[idx + 1]);
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    const eq = raw.indexOf("=");
    const key = eq >= 0 ? raw.slice(0, eq) : raw;
    const eqVal = eq >= 0 ? raw.slice(eq + 1) : undefined;
    const consumeNext = () => { if (eqVal === undefined) i++; };

    if (key === "--profile") { out.profile = readVal(i, eqVal) || "default"; consumeNext(); }
    else if (key === "--demo-db") { out.demoDb = readVal(i, eqVal) || null; consumeNext(); }
    else if (key === "--demo-code") { out.demoCode = readVal(i, eqVal) || null; consumeNext(); }
    else if (key === "--demo-seat") { out.demoSeat = readVal(i, eqVal) || null; consumeNext(); }
    else if (key === "--demo-mode") { out.demoMode = readVal(i, eqVal) || null; consumeNext(); }
    else if (key === "--offset-x") { out.posOffsetX = Number(readVal(i, eqVal)) || 0; consumeNext(); }
    else if (key === "--lulu-debug") { out.debug = true; }
    // 一键更新的测试源（update-check.js 开头的说明）：只认 https / 本机 http；测试公钥只配本机源
    else if (key === "--update-feed" || key === "--update-check-url") { out.updateFeed = readVal(i, eqVal) || null; consumeNext(); }
    else if (key === "--update-test-key") { out.updateTestKey = readVal(i, eqVal) || null; consumeNext(); }
  }
  return out;
}

const cli = parseArgs(process.argv.slice(1));
const ASSET_ROOT = app.isPackaged ? process.resourcesPath : path.resolve(__dirname, "..");
const ROOT_DIR = ASSET_ROOT;
const WEB_DIR = path.join(ASSET_ROOT, "web");
const SOUNDS_DIR = path.join(ASSET_ROOT, "Resources", "Sounds");
const RENDERER_DIR = path.join(__dirname, "renderer");
// 按 URL 换掉的 web 模块：{ "/js/…/原文件.js": "renderer 里的替身" }
const OVERRIDES = JSON.parse(fs.readFileSync(path.join(__dirname, "overrides.json"), "utf8"));
const ICON_PATH = path.join(WEB_DIR, "icons", "icon-192.png");
const TRAY_ICON_PATH = path.join(WEB_DIR, "icons", "favicon-32.png");

// 原生对话框（网页的 confirm / alert）的标题用 app 名：不设就是 package.json 的 "lulupet-windows"。
// userData 下面明确用 setPath 指定，不跟着名字走，所以改名不会搬走数据。
app.setName("噜噜桌宠");

// 按 profile 隔离 userData，保证双宠本地测试时 localStorage / IndexedDB 互不干扰。
// Windows：%APPDATA%\LuluPet-Windows；Linux：~/.config/lulupet（XDG_CONFIG_HOME）。
const DATA_DIR = IS_LINUX ? "lulupet" : "LuluPet-Windows";
if (cli.profile && cli.profile !== "default") {
  const safe = cli.profile.replace(/[^a-zA-Z0-9_-]/g, "_");
  app.setPath("userData", path.join(app.getPath("appData"), `${DATA_DIR}-${safe}`));
} else {
  app.setPath("userData", path.join(app.getPath("appData"), DATA_DIR));
}
// Linux：窗口和通知认 lulupet.desktop（安装包里的那个，图标、名字「噜噜桌宠」从它来）
if (IS_LINUX && typeof app.setDesktopName === "function") app.setDesktopName(`${linux.DESKTOP_ID}.desktop`);

// 为不同 profile 分配稳定的本地端口，确保重启后 localStorage 与聊天记录完整保留
function portForProfile(profile) {
  if (!profile || profile === "default") return 18760;
  if (profile === "lulu") return 18761;
  if (profile === "lumei") return 18762;
  const hash = crypto.createHash("md5").update(profile).digest();
  return 18763 + (hash.readUInt16BE(0) % 130);
}

// 单实例锁：同一 profile 只允许运行一个实例，再次启动时唤出已有桌宠
const gotLock = app.requestSingleInstanceLock({ profile: cli.profile });
if (!gotLock) {
  app.quit();
  process.exit(0);
}

// ---- 桌面端偏好持久化 ----
const PREFS_FILE = path.join(app.getPath("userData"), "desktop-prefs.json");
const DEFAULT_PREFS = {
  alwaysOnTop: true,
  nativeSounds: true,
  autoLaunch: false,
};

function loadDesktopPrefs() {
  try {
    const raw = fs.readFileSync(PREFS_FILE, "utf8");
    return { ...DEFAULT_PREFS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

function saveDesktopPrefs(next) {
  try {
    fs.mkdirSync(path.dirname(PREFS_FILE), { recursive: true });
    fs.writeFileSync(PREFS_FILE, JSON.stringify(next, null, 2), "utf8");
  } catch (err) {
    console.error("[prefs] 保存失败:", err);
  }
}

let desktopPrefs = loadDesktopPrefs();
let updater = null;       // 新版本检查 + 一键更新（update-check.js）；托盘 / 右键菜单 / 设置里显示
let mainWin = null;
let panelWin = null;
let loungeWin = null;     // 噜噜客厅：带边框、不透明的普通窗口（createLoungeWindow）
let loungeBadge = 0;      // 客厅关着时进来的群消息条数（托盘 / 右键菜单上显示）
let inGroup = false;      // 主窗口的渲染进程报的：在不在群里（不在：菜单里是「群…」，不是「打开客厅」）
let tray = null;
let server = null;
let serverPort = portForProfile(cli.profile);
let currentMode = "pet";
let isPetHiddenByTray = false;
let lastTrayInfo = { tooltip: "噜噜桌宠", unread: 0, partnerLine: "" };

// ---- 主进程原生 DIP 坐标穿透检测（彻底绕开 Windows 高分屏 forward:true 坐标缩放 Bug） ----
let hitState = {
  regions: [],        // 宠物、气泡、缩放角等常驻命中区（相对于主窗口左上角的 DIP 矩形）
  toolsRect: null,    // 右上角 💬 / 🍊 悬浮按钮区（仅悬停激活期间命中）
  forceSolid: false,  // 拖拽中、菜单/弹窗打开时强制禁止穿透
  visuals: [],        // Linux：看得见的特效（爱心、zzz、影子…），窗口形状要把它们包进去（linux.js shapeRects）
};
// Linux：点穿靠窗口形状（linux.js 开头的说明），鼠标在不在窗口里看 webContents 的 input-event（Wayland 下问不到全局位置）
let pointerInside = false;
let lastShapeKey = "";
let lastIgnoreMouse = null;
let hoverToolsVisible = false;
let hoverHideDeadline = 0;
let cursorPollTimer = null;

function pointInRect(x, y, r) {
  return r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
}

function setHoverTools(on) {
  if (hoverToolsVisible === on) return;
  hoverToolsVisible = on;
  if (mainWin && !mainWin.isDestroyed()) {
    mainWin.webContents.send("desktop:action", { type: "hoverTools", visible: on });
  }
}

// Linux：桌宠模式下窗口只保留宠物 / 气泡 / 特效 / 悬停按钮那几块（setShape）；设置卡片、极简面板、拖动中、菜单开着时是整个矩形。
// 「整个矩形」要给一块盖住整个窗口的矩形：setShape([]) 在 Linux（X11）上是空形状，窗口整个看不见
// （Ubuntu 虚拟机实测：第一次打开的设置卡片 IsViewable，屏幕上却什么都没有）。比窗口大没关系，窗口外的部分不算。
const FULL_SHAPE = [{ x: 0, y: 0, width: 16384, height: 16384 }];
function applyShape() {
  if (!mainWin || mainWin.isDestroyed()) return;
  let rects = FULL_SHAPE;
  if (currentMode === "pet" && !hitState.forceSolid) {
    const b = mainWin.getBounds();
    rects = linux.shapeRects({
      regions: hitState.regions, visuals: hitState.visuals, tools: hoverToolsVisible ? hitState.toolsRect : null,
      width: b.width, height: b.height,
    });
  }
  const key = JSON.stringify(rects);
  if (key === lastShapeKey) return;
  lastShapeKey = key;
  mainWin.setShape(rects);
}

function applyMouseIgnore(ignore) {
  if (!mainWin || mainWin.isDestroyed()) return;
  if (IS_LINUX) { applyShape(); return; }
  const want = currentMode === "pet" && !hitState.forceSolid && !!ignore;
  if (want === lastIgnoreMouse) return;
  lastIgnoreMouse = want;
  if (cli.debug) console.log(`[hit:${cli.profile}] ignoreMouse=${want} cursor=${JSON.stringify(screen.getCursorScreenPoint())} bounds=${JSON.stringify(mainWin.getBounds())}`);
  // 不使用 forward: true，完全由主进程精确 DIP 坐标驱动，杜绝 Windows 125%/150% DPI 错位
  mainWin.setIgnoreMouseEvents(want);
}

function startCursorHitPoller() {
  if (cursorPollTimer) return;
  cursorPollTimer = setInterval(() => {
    if (!mainWin || mainWin.isDestroyed() || !mainWin.isVisible()) return;
    if (currentMode !== "pet") {
      applyMouseIgnore(false);
      return;
    }
    if (hitState.forceSolid) {
      applyMouseIgnore(false);
      return;
    }

    if (IS_LINUX) {
      // 形状外的地方本来就点穿；这里只管右上角 💬 / 🍊 什么时候出现（鼠标在宠物上），坐标只在鼠标在窗口里时可信
      const now = Date.now();
      let hit = false;
      if (pointerInside) {
        const pt = screen.getCursorScreenPoint();
        const b = mainWin.getBounds();
        const rx = pt.x - b.x, ry = pt.y - b.y;
        hit = hitState.regions.some((r) => pointInRect(rx, ry, r)) || (hoverToolsVisible && pointInRect(rx, ry, hitState.toolsRect));
      }
      if (hit) { hoverHideDeadline = now + 1800; setHoverTools(true); }
      else if (hoverToolsVisible && now > hoverHideDeadline) setHoverTools(false);
      applyShape();
      return;
    }

    const pt = screen.getCursorScreenPoint();
    const b = mainWin.getBounds();
    const rx = pt.x - b.x;
    const ry = pt.y - b.y;
    const inWin = rx >= 0 && rx <= b.width && ry >= 0 && ry <= b.height;

    if (!inWin) {
      applyMouseIgnore(true);
      if (hoverToolsVisible && Date.now() > hoverHideDeadline) {
        setHoverTools(false);
      }
      return;
    }

    const hitMain = hitState.regions.some((r) => pointInRect(rx, ry, r));
    const hitTools = hoverToolsVisible && pointInRect(rx, ry, hitState.toolsRect);
    const now = Date.now();

    if (hitMain || hitTools) {
      hoverHideDeadline = now + 1800;
      setHoverTools(true);
      applyMouseIgnore(false);
    } else {
      // 鼠标位于宠物和右上角 💬 按钮之间的过渡空白区时，透明穿透同时保留按钮 1.8 秒以便顺手移过去点
      applyMouseIgnore(true);
      if (hoverToolsVisible && now > hoverHideDeadline) {
        setHoverTools(false);
      }
    }
  }, 33);
}

// ---- MIME 类型表 ----
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".m4a": "audio/mp4",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
};

// 安全拼接路径，防止路径穿越：解码失败、含 NUL、或不在 baseDir 之下（按 baseDir + 分隔符比较）一律拒绝
function safeJoin(baseDir, relPath) {
  let cleaned;
  try {
    cleaned = decodeURIComponent(relPath.split("?")[0]);
  } catch {
    return null;
  }
  if (cleaned.includes("\0")) return null;
  cleaned = cleaned.replace(/^[\/\\]+/, "");
  const base = path.resolve(baseDir);
  const full = path.resolve(base, cleaned);
  if (!full.startsWith(base + path.sep)) return null;
  return full;
}

// 静态文件发送（支持音频 Range 请求）
function sendFile(req, res, filePath) {
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404);
      res.end("Not Found");
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME[ext] || "application/octet-stream";
    const range = req.headers.range;
    if (range && (ext === ".m4a" || ext === ".mp3" || ext === ".wav")) {
      const m = /bytes=(\d*)-(\d*)/.exec(range);
      if (m) {
        const start = m[1] ? parseInt(m[1], 10) : 0;
        const end = m[2] ? Math.min(parseInt(m[2], 10), stat.size - 1) : stat.size - 1;
        if (!(start <= end && start < stat.size)) {
          res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
          res.end();
          return;
        }
        res.writeHead(206, {
          "Content-Type": contentType,
          "Content-Range": `bytes ${start}-${end}/${stat.size}`,
          "Accept-Ranges": "bytes",
          "Content-Length": end - start + 1,
          "Cache-Control": "no-cache",
        });
        fs.createReadStream(filePath, { start, end }).pipe(res);
        return;
      }
    }
    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": stat.size,
      "Accept-Ranges": "bytes",
      "Cache-Control": ext === ".webp" || ext === ".png" || ext === ".m4a" ? "public, max-age=3600" : "no-cache",
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

// 启动本地 HTTP 服务：零侵入复用官方 web/，并通过轻量注入层启用透明桌面、原版音效与原生右键菜单
function startStaticServer() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      // 只服务本应用自己：Host 必须正好是 127.0.0.1:<端口>（挡住 DNS rebinding 和别的网页借道），只允许 GET / HEAD
      if (req.headers.host !== `127.0.0.1:${serverPort}`) { res.writeHead(421); res.end(); return; }
      if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405, { Allow: "GET, HEAD" }); res.end(); return; }
      const urlPath = (req.url || "/").split("?")[0];

      // 1. 桌面端桥接静态资源
      if (urlPath.startsWith("/desktop-bridge/")) {
        const fp = safeJoin(RENDERER_DIR, urlPath.slice("/desktop-bridge/".length));
        if (!fp) { res.writeHead(403); res.end(); return; }
        return sendFile(req, res, fp);
      }

      // 2. 原版 macOS 音效与语音资源（来自 Resources/Sounds/）
      if (urlPath.startsWith("/desktop-sounds/")) {
        const fp = safeJoin(SOUNDS_DIR, urlPath.slice("/desktop-sounds/".length));
        if (!fp) { res.writeHead(403); res.end(); return; }
        return sendFile(req, res, fp);
      }

      // 3. 桌面端覆写模块（overrides.json：原版语音引擎、原生右键菜单、Windows 身份规则）。
      //    web/tests/windows-overrides.test.mjs 检查它们和 web/ 里的原文件导出一致。
      if (Object.prototype.hasOwnProperty.call(OVERRIDES, urlPath)) {
        return sendFile(req, res, path.join(RENDERER_DIR, OVERRIDES[urlPath]));
      }

      // 4. 禁用 Service Worker 缓存，防止桌面端更新桥接脚本后命中旧缓存
      if (urlPath === "/sw.js") {
        res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store" });
        res.end("self.addEventListener('install', () => self.skipWaiting()); self.addEventListener('activate', () => self.clients.claim());");
        return;
      }

      // 5. 首页 HTML：动态注入桌面端样式与早期桥接脚本
      if (urlPath === "/" || urlPath === "/index.html") {
        fs.readFile(path.join(WEB_DIR, "index.html"), "utf8", (err, html) => {
          if (err) { res.writeHead(500); res.end("index.html read error"); return; }
          const patched = html
            .replace(
              "img-src 'self' blob: data:;",
              "img-src 'self' blob: data:; media-src 'self' blob: data:;"
            )
            .replace(
              '<script type="module" src="js/app.js"></script>',
              '<link rel="stylesheet" href="/desktop-bridge/desktop.css">\n  <script src="/desktop-bridge/desktop-early.js"></script>\n  ' +
                (IS_LINUX ? '<script src="/desktop-bridge/linux-idle.js"></script>\n  ' : "") +   // Linux：空闲检测（renderer/linux-idle.js）
                '<script type="module" src="js/app.js"></script>'
            );
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
          res.end(patched);
        });
        return;
      }

      // 6. 其余静态文件直接映射至官方 web/ 目录
      const fp = safeJoin(WEB_DIR, urlPath);
      if (!fp) { res.writeHead(403); res.end(); return; }
      return sendFile(req, res, fp);
    });

    // 端口固定（网页的 localStorage——配对码、数据库地址、聊天记录——按 http://127.0.0.1:<端口> 存），
    // 被占用时不换随机端口（换了就像换了一台新电脑，配对信息全丢），直接报错退出。
    srv.on("error", (err) => reject(err));

    srv.listen(serverPort, "127.0.0.1", () => {
      server = srv;
      resolve(serverPort);
    });
  });
}

// 解析 window.open 的 features 字符串
function parseFeatures(raw = "") {
  const out = {};
  for (const part of String(raw).split(",")) {
    const [k, v] = part.split("=").map((s) => s.trim());
    if (k && v != null) {
      const n = Number(v);
      out[k] = Number.isFinite(n) ? Math.round(n) : v;
    }
  }
  return out;
}

// 将矩形边界限制在当前显示器工作区内
function clampToWorkArea(bounds) {
  const display = screen.getDisplayMatching({
    x: bounds.x ?? 0,
    y: bounds.y ?? 0,
    width: Math.max(1, bounds.width ?? 220),
    height: Math.max(1, bounds.height ?? 250),
  });
  const wa = display.workArea;
  const width = Math.max(120, Math.min(Math.round(bounds.width), wa.width));
  const height = Math.max(120, Math.min(Math.round(bounds.height), wa.height));
  const x = Math.max(wa.x, Math.min(Math.round(bounds.x), wa.x + wa.width - width));
  const y = Math.max(wa.y, Math.min(Math.round(bounds.y), wa.y + wa.height - height));
  return { x, y, width, height };
}

// 应用置顶层级
function applyAlwaysOnTop() {
  const on = !!desktopPrefs.alwaysOnTop;
  if (mainWin && !mainWin.isDestroyed()) {
    if (currentMode === "pet") {
      mainWin.setAlwaysOnTop(on, on ? "screen-saver" : "normal");
    } else {
      mainWin.setAlwaysOnTop(false);
    }
  }
  if (panelWin && !panelWin.isDestroyed()) {
    panelWin.setAlwaysOnTop(on, on ? "floating" : "normal");
  }
  if (loungeWin && !loungeWin.isDestroyed()) {
    loungeWin.setAlwaysOnTop(on, on ? "floating" : "normal");
  }
}

// 应用开机自启设置（静默启动当前应用；兼容开发态与打包后独立 exe）
// Linux：XDG autostart（~/.config/autostart/lulupet.desktop），linux.js。
function applyAutoLaunch(enabled) {
  if (IS_LINUX) {
    linux.setAutostart(enabled, {
      file: linux.autostartPath({ profile: cli.profile, home: app.getPath("home") }),
      command: linux.launchCommand({ execPath: process.execPath, isPackaged: app.isPackaged, appDir: path.resolve(__dirname), profile: cli.profile, argv: process.argv }),
      profile: cli.profile,
    });
    return;
  }
  try {
    if (process.platform === "win32") {
      const args = app.isPackaged ? [] : [path.resolve(__dirname)];
      if (cli.profile && cli.profile !== "default") args.push(`--profile=${cli.profile}`);
      // 注册表 Run 里的名字：默认是 AppUserModelID，所以显式给出，每个 profile 一条（不再互相覆盖）。
      const name = cli.profile && cli.profile !== "default"
        ? `${APP_USER_MODEL_ID}.${cli.profile.replace(/[^a-zA-Z0-9_-]/g, "_")}`
        : APP_USER_MODEL_ID;
      app.setLoginItemSettings({ openAtLogin: !!enabled, path: process.execPath, args, name });
      // 旧版本没设 AppUserModelID，写的是 Electron 的默认名 "electron.app.Electron"（所有 profile 共用一条）；
      // 不清掉的话，在这里关了自启也照样开机启动。只删指向本程序 electron.exe 的那条。
      const LEGACY = "electron.app.Electron";
      const items = app.getLoginItemSettings({ path: process.execPath }).launchItems || [];
      if (items.some((it) => it.name === LEGACY)) {
        app.setLoginItemSettings({ openAtLogin: false, path: process.execPath, name: LEGACY });
      }
    }
  } catch (err) {
    console.warn("[autoLaunch] 设置失败:", err);
  }
}

// ---- 安全边界：窗口里只跑本应用自己的页面 ----
const appOrigin = () => `http://127.0.0.1:${serverPort}`;
function isAppURL(url) {
  try { return new URL(url).origin === appOrigin(); } catch { return false; }
}
const isWebURL = (url) => typeof url === "string" && /^https?:\/\//i.test(url);
// 面板弹窗：petmode.js 的 window.open("", "lulu-panel", …)
const isPanelOpen = (url, frameName) =>
  frameName === "lulu-panel" && (url === "" || url === "about:blank" || isAppURL(url));
// IPC 只接受本应用页面（主窗口或它打开的面板）发来的
function fromApp(event) {
  const url = event && event.senderFrame ? event.senderFrame.url : "";
  return isAppURL(url) || url === "about:blank" || url === "";
}

// 通知；「在不在电脑前」（IdleDetector，只在本机算，喝水 / 站立 / 眼药水提醒用）。不给的话网页显示
// 「被拒绝了。地址栏左边的图标…」，可 Electron 没有地址栏，用户没地方改。
const ALLOWED_PERMISSIONS = new Set(["notifications", "idle-detection"]);

function hardenSession(ses) {
  // 只给上面这几种权限，而且只给本应用的页面
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const from = (details && details.requestingUrl) || (wc && wc.getURL()) || "";
    callback(ALLOWED_PERMISSIONS.has(permission) && isAppURL(from));
  });
  // requestingOrigin 带结尾的「/」（"http://127.0.0.1:18760/"），按 origin 比较；原来用 === appOrigin() 永远不相等，
  // Notification.permission 一直是 "denied"，系统通知从来弹不出来（Windows 虚拟机实测）。
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) =>
    ALLOWED_PERMISSIONS.has(permission) && isAppURL(requestingOrigin)
  );
}

// 每个 webContents（主窗口、面板）：不许跳到别的网站，不许嵌 <webview>，新窗口只放行面板
app.on("web-contents-created", (_event, contents) => {
  const guard = (e, url) => {
    if (isAppURL(url)) return;
    e.preventDefault();
    if (isWebURL(url)) shell.openExternal(url);
  };
  contents.on("will-navigate", guard);
  contents.on("will-redirect", guard);
  contents.on("will-attach-webview", (e) => e.preventDefault());
  // 默认：外部 http(s) 链接交给系统浏览器，其余一律不开（主窗口在 createMainWindow 里另设面板规则）
  contents.setWindowOpenHandler(({ url }) => {
    if (isWebURL(url) && !isAppURL(url)) shell.openExternal(url);
    return { action: "deny" };
  });
});

// 创建透明无边框桌宠主窗口
function createMainWindow() {
  const wa = screen.getPrimaryDisplay().workArea;
  const initW = 220;
  const initH = 250;
  const initX = Math.max(wa.x, wa.x + wa.width - initW - 28 + cli.posOffsetX);
  const initY = Math.max(wa.y, wa.y + wa.height - initH - 12);

  const win = new BrowserWindow({
    x: initX,
    y: initY,
    width: initW,
    height: initH,
    transparent: true,
    frame: false,
    hasShadow: false,
    resizable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: desktopPrefs.alwaysOnTop,
    backgroundColor: "#00000000",
    icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      backgroundThrottling: false,
    },
  });

  if (desktopPrefs.alwaysOnTop) {
    win.setAlwaysOnTop(true, "screen-saver");
  }
  // 默认允许接收事件，待渲染进程加载完成后立即启用逐像素透明穿透
  win.setIgnoreMouseEvents(false);
  if (IS_LINUX) {
    // skipTaskbar 在 XWayland 上没起作用，KDE 的任务栏 / GNOME 的程序坞里一直有一个桌宠：显示后自己发 EWMH 消息（linux.js 第 6 条）
    linux.keepOffTaskbar(win, { execFile, log: (m) => { if (cli.debug) console.log(m); } });
    win.webContents.on("input-event", (_e, input) => {
      const t = input && input.type;
      if (t === "mouseLeave") pointerInside = false;
      else if (t === "mouseMove" || t === "mouseEnter" || t === "mouseDown") pointerInside = true;
    });
  }

  // 处理 petmode.js 的 window.open("", "lulu-panel", ...)：弹出清爽的原生暖色面板窗口
  win.webContents.setWindowOpenHandler(({ url, frameName, features }) => {
    if (isPanelOpen(url, frameName)) {
      const f = parseFeatures(features);
      const wantW = Math.max(f.width || 390, 360);
      const wantH = Math.max(f.height || 620, 250);
      const b = clampToWorkArea({
        x: f.left ?? initX - 400,
        y: f.top ?? initY - 360,
        width: wantW,
        height: wantH,
      });
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          x: b.x,
          y: b.y,
          width: b.width,
          height: b.height,
          useContentSize: true,
          transparent: false,
          frame: true,
          autoHideMenuBar: true,
          alwaysOnTop: desktopPrefs.alwaysOnTop,
          resizable: true,
          minimizable: true,
          maximizable: false,
          skipTaskbar: false,
          backgroundColor: "#fbf3ea",
          title: "噜噜桌宠",
          icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
          webPreferences: {
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            webviewTag: false,
            backgroundThrottling: false,
          },
        },
      };
    }
    // 外部 http(s) 链接交由系统默认浏览器打开，其余一律不开
    if (isWebURL(url) && !isAppURL(url)) shell.openExternal(url);
    return { action: "deny" };
  });

  win.webContents.on("did-create-window", (child) => {
    panelWin = child;
    child.setMenuBarVisibility(false);
    child.removeMenu();
    if (desktopPrefs.alwaysOnTop) {
      child.setAlwaysOnTop(true, "screen-saver");
    }
    child.show();
    child.focus();
    child.on("closed", () => {
      if (panelWin === child) panelWin = null;
    });
  });

  win.on("closed", () => {
    mainWin = null;
  });

  const startUrl = `http://127.0.0.1:${serverPort}/?window=pet`;
  if (cli.debug) {
    win.webContents.on("console-message", (e) => {
      console.log(`[renderer:${cli.profile} L${e.level}] ${e.message} (${e.sourceId}:${e.lineNumber})`);
    });
    win.webContents.on("did-finish-load", () => {
      console.log(`[main:${cli.profile}] did-finish-load ${startUrl} bounds=${JSON.stringify(win.getBounds())}`);
    });
  }
  win.loadURL(startUrl);
  mainWin = win;
}

// ---- 噜噜客厅窗口 ----
// 群的公共空间。作者拍板：「不要做成透明背景…最好还是带个边框」→ 普通的带边框、不透明窗口，有自己的背景色。
// 页面是 renderer/lounge.html（同源 127.0.0.1:<端口>）：它不连中转，只通过 BroadcastChannel 和主窗口的渲染进程
// 说话（web/js/ui/lounge/port.js），所以全程只有主窗口一个进程在和服务器通信。没有 preload（这个页面用不到
// 任何桌面能力）；沙盒、contextIsolation、导航拦截、权限白名单和其他窗口一样（hardenSession、
// web-contents-created）。
const LOUNGE_PATH = "/desktop-bridge/lounge.html";
const LOUNGE_SIZE = { width: 540, height: 400, minWidth: 380, minHeight: 300 };

function loungeWindowOptions(wa, saved) {
  const b = saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)
    ? clampToWorkArea({ x: saved.x, y: saved.y, width: saved.width || LOUNGE_SIZE.width, height: saved.height || LOUNGE_SIZE.height })
    : { x: wa.x + wa.width - LOUNGE_SIZE.width - 24, y: wa.y + wa.height - LOUNGE_SIZE.height - 280, width: LOUNGE_SIZE.width, height: LOUNGE_SIZE.height };
  return {
    x: Math.max(wa.x, b.x),
    y: Math.max(wa.y, b.y),
    width: b.width,
    height: b.height,
    minWidth: LOUNGE_SIZE.minWidth,
    minHeight: LOUNGE_SIZE.minHeight,
    useContentSize: true,
    frame: true,
    transparent: false,
    hasShadow: true,
    backgroundColor: "#fbf4ea",
    title: "噜噜客厅",
    autoHideMenuBar: true,
    resizable: true,
    minimizable: true,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: false,
    show: false,
    alwaysOnTop: !!desktopPrefs.alwaysOnTop,
    icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
      backgroundThrottling: true,
    },
  };
}

/** 打开客厅窗口；已经开着就拿到前面来。focus=false（集合时自动打开）：只显示，不抢键盘焦点。 */
function createLoungeWindow({ focus = true } = {}) {
  if (loungeWin && !loungeWin.isDestroyed()) {
    if (loungeWin.isMinimized()) loungeWin.restore();
    if (focus) { loungeWin.show(); loungeWin.focus(); } else loungeWin.showInactive();
    return loungeWin;
  }
  const win = new BrowserWindow(loungeWindowOptions(screen.getPrimaryDisplay().workArea, desktopPrefs.loungeBounds));
  win.removeMenu();
  if (desktopPrefs.alwaysOnTop) win.setAlwaysOnTop(true, "floating");
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isWebURL(url) && !isAppURL(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.once("ready-to-show", () => { if (focus) win.show(); else win.showInactive(); });
  const remember = () => {
    if (win.isDestroyed() || win.isMinimized()) return;
    desktopPrefs.loungeBounds = win.getBounds();
    saveDesktopPrefs(desktopPrefs);
  };
  win.on("close", remember);
  win.on("closed", () => { if (loungeWin === win) loungeWin = null; });
  win.loadURL(appOrigin() + LOUNGE_PATH);
  loungeWin = win;
  loungeBadge = 0;
  rebuildTrayMenu();
  return win;
}

const loungeLabel = () => (loungeBadge > 0 ? `🏠 打开客厅（${loungeBadge > 99 ? "99+" : loungeBadge} 条新消息）` : "🏠 打开客厅");

/** 托盘 / 右键菜单里群的那一项：在群里 =「🏠 打开客厅」；不在群里 =「👥 群…」，打开设置（建群 / 加入），和 Mac 的「群…」一样。 */
function loungeMenuItem(before = () => {}) {
  if (inGroup) return { label: loungeLabel(), click: () => { before(); createLoungeWindow(); } };
  return {
    label: "👥 群…（建群 / 加入）",
    click: () => {
      before();
      if (isPetHiddenByTray) togglePetVisible();
      sendToRenderer("openPanel", { tab: "settings" });
    },
  };
}

/** 托盘「💬 意见反馈…」：面板开在设置页，盖上意见反馈（渲染进程 window.__luluOpenFeedback）。`send` 只给测试换。 */
function feedbackMenuItem(send = sendToRenderer) {
  return {
    label: "💬 意见反馈…",
    click: () => {
      if (isPetHiddenByTray) togglePetVisible();
      send("openPanel", { tab: "settings", sheet: "feedback" });
    },
  };
}

/** 托盘「👗 造型衣橱…」（v0.30）：面板开在设置页，盖上造型衣橱（渲染进程 window.__luluOpenWardrobe）。`send` 只给测试换。 */
function wardrobeMenuItem(send = sendToRenderer) {
  return {
    label: "👗 造型衣橱…",
    click: () => {
      if (isPetHiddenByTray) togglePetVisible();
      send("openPanel", { tab: "settings", sheet: "wardrobe" });
    },
  };
}

// 向渲染进程发送动作指令
function sendToRenderer(type, extra = {}) {
  if (!mainWin || mainWin.isDestroyed()) return;
  mainWin.webContents.send("desktop:action", { type, ...extra });
}

// 显示/隐藏主窗口
function togglePetVisible() {
  if (!mainWin || mainWin.isDestroyed()) return;
  if (mainWin.isVisible()) {
    isPetHiddenByTray = true;
    mainWin.hide();
  } else {
    isPetHiddenByTray = false;
    mainWin.showInactive();
    applyAlwaysOnTop();
  }
  sendToRenderer("petVisibility", { hidden: isPetHiddenByTray });
  rebuildTrayMenu();
}

// Windows 系统托盘菜单 🍊 的内容。一个人用（没有配对，渲染进程报 solo）时不放传话 / 去找 TA / 偷看 TA，
// 「打开完整面板」照样有（面板自己只显示客厅 / 小工具 / 设置）。
function trayTemplate() {
  const profileTag = cli.profile && cli.profile !== "default" ? ` [${cli.profile}]` : "";
  const solo = lastTrayInfo.solo === true;
  const statusLabel = lastTrayInfo.partnerLine && !solo
    ? `${lastTrayInfo.partnerLine}`
    : `噜噜桌宠${profileTag}`;

  return [
    { label: statusLabel, enabled: false },
    { type: "separator" },
    {
      label: (isPetHiddenByTray ? "显示桌宠" : "隐藏桌宠") + hotkeyHint("L"),
      click: () => togglePetVisible(),
    },
    ...(solo ? [] : [{
      label: "💬 打开传话" + hotkeyHint("M"),
      click: () => {
        if (isPetHiddenByTray) togglePetVisible();
        sendToRenderer("openCompose");
      },
    }]),
    {
      label: "📋 打开完整面板",
      click: () => {
        if (isPetHiddenByTray) togglePetVisible();
        sendToRenderer("openPanel", { tab: "compose" });
      },
    },
    ...(solo ? [] : [{
      label: "🏃 去找 TA 串门",
      click: () => sendToRenderer("visit"),
    }]),
    loungeMenuItem(),
    ...(solo ? [] : [{
      label: "👀 偷看 TA",
      click: () => sendToRenderer("peek"),
    }]),
    wardrobeMenuItem(),
    { type: "separator" },
    {
      label: "📌 始终置顶",
      type: "checkbox",
      checked: !!desktopPrefs.alwaysOnTop,
      click: (item) => {
        desktopPrefs.alwaysOnTop = item.checked;
        saveDesktopPrefs(desktopPrefs);
        applyAlwaysOnTop();
        rebuildTrayMenu();
      },
    },
    {
      label: "🔊 原版可爱语音音效",
      type: "checkbox",
      checked: !!desktopPrefs.nativeSounds,
      click: (item) => {
        desktopPrefs.nativeSounds = item.checked;
        saveDesktopPrefs(desktopPrefs);
        sendToRenderer("prefsChanged", { prefs: desktopPrefs });
        rebuildTrayMenu();
      },
    },
    {
      label: "🚀 开机自动启动",
      type: "checkbox",
      checked: !!desktopPrefs.autoLaunch,
      click: (item) => {
        desktopPrefs.autoLaunch = item.checked;
        saveDesktopPrefs(desktopPrefs);
        applyAutoLaunch(desktopPrefs.autoLaunch);
        rebuildTrayMenu();
      },
    },
    { type: "separator" },
    {
      label: "📍 放回屏幕右下角",
      click: () => sendToRenderer("placeCorner"),
    },
    {
      label: "⚙️ 设置与连接…",
      click: () => sendToRenderer("openPanel", { tab: "settings" }),
    },
    feedbackMenuItem(),
    ...(solo ? [] : [{
      label: "📖 双人 Firebase 配置教程",
      click: () => openFirebaseGuide(),
    }]),
    ...(updater ? updater.menuItems() : []),
    { type: "separator" },
    {
      label: "退出噜噜桌宠" + hotkeyHint("Q"),
      click: () => app.quit(),
    },
  ];
}

// 构建并刷新 Windows 系统托盘菜单 🍊
function rebuildTrayMenu() {
  if (!tray) return;
  const profileTag = cli.profile && cli.profile !== "default" ? ` [${cli.profile}]` : "";
  tray.setContextMenu(Menu.buildFromTemplate(trayTemplate()));
  const tip = lastTrayInfo.unread
    ? `(${lastTrayInfo.unread}) 噜噜桌宠${profileTag}`
    : `噜噜桌宠${profileTag}`;
  const lines = [tip, lastTrayInfo.partnerLine, loungeBadge > 0 ? `🏠 客厅里有 ${loungeBadge} 条新消息` : ""].filter(Boolean);
  tray.setToolTip(lines.join("\n"));
}

function createTray() {
  const iconFile = fs.existsSync(TRAY_ICON_PATH) ? TRAY_ICON_PATH : ICON_PATH;
  // Linux 的托盘（AppIndicator）自己按面板高度缩放，给 32 px 的原图更清楚
  const raw = nativeImage.createFromPath(iconFile);
  const img = IS_LINUX ? raw : raw.resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.on("click", () => {
    if (!mainWin || mainWin.isDestroyed()) return;
    if (!mainWin.isVisible()) togglePetVisible();
    else mainWin.focus();
  });
  tray.on("double-click", () => {
    if (isPetHiddenByTray) togglePetVisible();
    sendToRenderer("openCompose");
  });
  rebuildTrayMenu();
}

// 双人 Firebase 配置教程：网页版帮助页的「自建数据库」一节（web/js/ui/help.js 的 HELP_URL，图文步骤 + 规则），
// 在系统浏览器里打开（不再打开本地 .md / GitHub）。固定地址，经过同一个 isWebURL 检查。
const FIREBASE_GUIDE_URL = "https://app.richzlulupet.com/help#firebase";
function openFirebaseGuide() {
  if (isWebURL(FIREBASE_GUIDE_URL)) shell.openExternal(FIREBASE_GUIDE_URL);
}

// 全局快捷键：Windows 和纯 X11 的 Linux 有；Wayland 会话（Ubuntu / Fedora 的默认）不注册：那里要走 GNOME 的「全局快捷键」
// 门户，第一次打开会先弹一个英文的「Add Keyboard Shortcuts」确认框，而且 Ubuntu 26.04 虚拟机实测每次启动只响应第一次按键
// （之后 Ctrl+Alt+L / M 都没反应）。与其半好不好，不如不注册，菜单上也不写快捷键；托盘 🍊 和右键宠物都能做同样的事。
const HOTKEYS = !IS_LINUX || !linux.isWaylandSession(process.env);
const hotkeyHint = (key) => (HOTKEYS ? ` (Ctrl+Alt+${key})` : "");

// 注册全局快捷键（与 macOS 版保持一致的键位习惯）
function registerShortcuts() {
  if (!HOTKEYS) return;
  // 仅主默认实例注册全局热键，避免本地双宠测试实例互相抢占热键
  if (cli.profile && cli.profile !== "default") return;
  try {
    globalShortcut.register("CommandOrControl+Alt+L", () => togglePetVisible());
    globalShortcut.register("CommandOrControl+Alt+M", () => {
      if (isPetHiddenByTray) togglePetVisible();
      sendToRenderer("openCompose");
    });
    globalShortcut.register("CommandOrControl+Alt+Q", () => app.quit());
  } catch (err) {
    console.warn("[shortcuts] 注册失败:", err);
  }
}

// ---- 演示配对（--demo-db / --demo-code / --demo-seat，「本地双宠体验.bat」用） ----
// 和 web/js/core/config.js、paircode.js、e2e.js（parseHostedCode）、hosted.js（validRelayURL）同样的规则。不合格的参数不写进去：
// 网页会认为「还没设置」，而且每次重新加载都被同一份坏配置盖掉，用户在「连接」页填的东西就永远存不下来（Windows 虚拟机实测）。
// --demo-code 以 R1 开头 = 噜噜中转配对：--demo-db 是中转地址（本地 relay/node/server.mjs --mode hosted，或别的 https 源），
// 网页里写成托管配置 + 开发用中转地址（desktop-early.js）；否则是自己的 Firebase，24 位配对码。
const PAIR_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const PAIR_CODE_RE = new RegExp(`^[${PAIR_ALPHABET}]{24}$`);
const DB_URL_RE = /^(https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.firebaseio\.com|https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.firebasedatabase\.app|http:\/\/(?:127\.0\.0\.1|localhost):\d{1,5})$/;
const RELAY_URL_RE = /^(http:\/\/(?:127\.0\.0\.1|localhost):\d{1,5}|https:\/\/[a-z0-9.-]+(?::\d{1,5})?)$/;

function demoConfigFromArgs() {
  if (!(cli.demoDb && cli.demoCode && cli.demoSeat)) return { config: null, problems: [] };
  const databaseURL = String(cli.demoDb).trim().replace(/\/+$/, "").toLowerCase();
  const raw = String(cli.demoCode).toUpperCase().replace(/\s+/g, "");
  const hosted = raw.replace(/-/g, "").startsWith("R1");
  const pairCode = hosted ? raw.replace(/-/g, "") : raw;
  const problems = [];
  if (hosted) {
    if (!RELAY_URL_RE.test(databaseURL)) problems.push(`--demo-db 不是可用的中转地址（http://127.0.0.1:<端口> 或 https://…）：${cli.demoDb}`);
    if (!PAIR_CODE_RE.test(pairCode.slice(2))) problems.push(`--demo-code 不是噜噜中转配对码（R1- 开头，后面 24 位字母和数字，不含 0 / O / 1 / I）：${cli.demoCode}`);
  } else {
    if (!DB_URL_RE.test(databaseURL)) problems.push(`--demo-db 不是可用的数据库地址：${cli.demoDb}`);
    if (!PAIR_CODE_RE.test(pairCode)) problems.push(`--demo-code 不是 24 位配对码（只能用字母和数字，不含 0 / O / 1 / I）：${cli.demoCode}`);
  }
  if (cli.demoSeat !== "lulu" && cli.demoSeat !== "lumei") problems.push(`--demo-seat 只能是 lulu 或 lumei：${cli.demoSeat}`);
  if (problems.length) return { config: null, problems };
  return {
    config: { databaseURL, pairCode, seat: cli.demoSeat, mode: cli.demoMode || "couple", posOffsetX: cli.posOffsetX || 0 },
    problems,
  };
}

const demo = demoConfigFromArgs();
// 只交给本次启动的第一次页面加载：网页保存设置后会 location.reload()，那之后要用用户自己存的，不能再被启动参数盖回去。
let pendingDemoConfig = demo.config;

// ---- IPC 处理 ----
function appVersion() {
  try { return fs.readFileSync(path.join(ROOT_DIR, "VERSION"), "utf8").trim() || "0.21.3"; } catch { return "0.21.3"; }
}

ipcMain.on("desktop:getMetaSync", (event) => {
  const version = appVersion();
  const demoConfig = pendingDemoConfig;
  pendingDemoConfig = null;
  event.returnValue = { profile: cli.profile, version, demoConfig, petHidden: isPetHiddenByTray, platform: IS_LINUX ? "linux" : "windows" };
});

ipcMain.on("desktop:getPrefsSync", (event) => {
  event.returnValue = { ...desktopPrefs };
});

// 渲染进程只能改这几个布尔开关
const PREF_KEYS = Object.keys(DEFAULT_PREFS);
ipcMain.handle("desktop:setPrefs", (event, patch = {}) => {
  if (!fromApp(event)) return { ...desktopPrefs };
  const clean = {};
  if (patch && typeof patch === "object") {
    for (const k of PREF_KEYS) if (typeof patch[k] === "boolean") clean[k] = patch[k];
  }
  patch = clean;
  desktopPrefs = { ...desktopPrefs, ...patch };
  saveDesktopPrefs(desktopPrefs);
  applyAlwaysOnTop();
  if ("autoLaunch" in patch) applyAutoLaunch(desktopPrefs.autoLaunch);
  rebuildTrayMenu();
  sendToRenderer("prefsChanged", { prefs: desktopPrefs });
  return { ...desktopPrefs };
});

ipcMain.on("desktop:updateHitRegions", (_event, payload = {}) => {
  hitState = {
    regions: Array.isArray(payload.regions) ? payload.regions : [],
    toolsRect: payload.toolsRect || null,
    forceSolid: !!payload.forceSolid,
    visuals: Array.isArray(payload.visuals) ? payload.visuals : [],
  };
  if (hitState.forceSolid) applyMouseIgnore(false);
});

ipcMain.on("desktop:setIgnoreMouseEvents", (_event, ignore) => {
  applyMouseIgnore(!!ignore);
});

ipcMain.on("desktop:setWindowMode", (_event, mode) => {
  if (!mainWin || mainWin.isDestroyed()) return;
  currentMode = mode || "pet";
  if (IS_LINUX) applyShape();   // 设置卡片 / 极简面板马上恢复成整个矩形，不等下一轮
  const wa = screen.getPrimaryDisplay().workArea;
  if (mode === "setup") {
    mainWin.setIgnoreMouseEvents(false);
    mainWin.setSkipTaskbar(false);
    mainWin.setAlwaysOnTop(false);
    const w = 460;
    const h = Math.min(700, wa.height - 40);
    const x = Math.round(wa.x + (wa.width - w) / 2);
    const y = Math.round(wa.y + (wa.height - h) / 2);
    mainWin.setBounds({ x, y, width: w, height: h });
    mainWin.show();
    mainWin.focus();
  } else if (mode === "minimal") {
    mainWin.setIgnoreMouseEvents(false);
    mainWin.setSkipTaskbar(false);
    mainWin.setAlwaysOnTop(false);
    const w = 420;
    const h = Math.min(620, wa.height - 60);
    const x = Math.round(wa.x + wa.width - w - 24);
    const y = Math.round(wa.y + wa.height - h - 24);
    mainWin.setBounds({ x, y, width: w, height: h });
    mainWin.show();
  } else {
    // 桌宠透明模式
    mainWin.setSkipTaskbar(true);
    applyAlwaysOnTop();
  }
});

ipcMain.on("desktop:setBounds", (_event, bounds) => {
  if (!mainWin || mainWin.isDestroyed() || !bounds) return;
  const cur = mainWin.getBounds();
  const next = {
    x: Number.isFinite(bounds.x) ? Math.round(bounds.x) : cur.x,
    y: Number.isFinite(bounds.y) ? Math.round(bounds.y) : cur.y,
    width: Number.isFinite(bounds.width) && bounds.width > 40 ? Math.round(bounds.width) : cur.width,
    height: Number.isFinite(bounds.height) && bounds.height > 40 ? Math.round(bounds.height) : cur.height,
  };
  mainWin.setBounds(next);
});

ipcMain.on("desktop:getBoundsSync", (event) => {
  if (!mainWin || mainWin.isDestroyed()) {
    event.returnValue = { x: 0, y: 0, width: 220, height: 250 };
    return;
  }
  event.returnValue = mainWin.getBounds();
});

ipcMain.on("desktop:getWorkAreaSync", (event) => {
  const d =
    mainWin && !mainWin.isDestroyed()
      ? screen.getDisplayMatching(mainWin.getBounds())
      : screen.getPrimaryDisplay();
  const wa = d.workArea;
  event.returnValue = { left: wa.x, top: wa.y, width: wa.width, height: wa.height };
});

// 原生右键菜单：把渲染进程传入的菜单项转换成 Electron Menu 并弹出
// 注意：Windows 原生菜单关闭回调(callback)会早于菜单项 click 触发，因此必须在 click 里立即 resolve，
// callback 仅在延迟宽限后若未命中任何点击时才 resolve(null)，彻底避免右键菜单点击失效！
ipcMain.handle("desktop:popupMenu", (event, serializedItems, pos) => {
  return new Promise((resolve) => {
    const win = BrowserWindow.fromWebContents(event.sender) || mainWin;
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const convert = (items) =>
      (items || []).map((it) => {
        if (it.type === "separator") return { type: "separator" };
        if (it.submenu) {
          return {
            label: it.label,
            enabled: !it.disabled,
            submenu: convert(it.submenu),
          };
        }
        const entry = {
          label: it.label,
          enabled: !it.disabled,
          click: () => {
            finish(it.id);
          },
        };
        if (it.checked != null) {
          entry.type = it.radio ? "radio" : "checkbox";
          entry.checked = !!it.checked;
        }
        return entry;
      });

    // 在宠物右键菜单末尾追加 Windows 原生开关项
    const fullItems = [
      ...convert(serializedItems),
      { type: "separator" },
      loungeMenuItem(() => finish(null)),
      ...(updater ? updater.menuItems().map((it) => (it.click ? { ...it, click: () => { finish(null); it.click(); } } : it)) : []),
      {
        label: "📌 始终置顶",
        type: "checkbox",
        checked: !!desktopPrefs.alwaysOnTop,
        click: () => {
          desktopPrefs.alwaysOnTop = !desktopPrefs.alwaysOnTop;
          saveDesktopPrefs(desktopPrefs);
          applyAlwaysOnTop();
          rebuildTrayMenu();
          finish(null);
        },
      },
      {
        label: "🔊 原版可爱语音音效",
        type: "checkbox",
        checked: !!desktopPrefs.nativeSounds,
        click: () => {
          desktopPrefs.nativeSounds = !desktopPrefs.nativeSounds;
          saveDesktopPrefs(desktopPrefs);
          sendToRenderer("prefsChanged", { prefs: desktopPrefs });
          rebuildTrayMenu();
          finish(null);
        },
      },
      {
        label: "🚀 开机自动启动",
        type: "checkbox",
        checked: !!desktopPrefs.autoLaunch,
        click: () => {
          desktopPrefs.autoLaunch = !desktopPrefs.autoLaunch;
          saveDesktopPrefs(desktopPrefs);
          applyAutoLaunch(desktopPrefs.autoLaunch);
          rebuildTrayMenu();
          finish(null);
        },
      },
      {
        label: "退出噜噜桌宠",
        click: () => {
          finish(null);
          app.quit();
        },
      },
    ];

    const menu = Menu.buildFromTemplate(fullItems);
    const popupOpts = {
      window: win,
      callback: () => {
        // Windows 上菜单关闭后会再派发 WM_COMMAND 到 click，留 220ms 宽限期让 click 优先完成
        setTimeout(() => finish(null), 220);
      },
    };
    if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
      popupOpts.x = Math.round(pos.x);
      popupOpts.y = Math.round(pos.y);
    }
    menu.popup(popupOpts);
  });
});

// 群：主窗口的渲染进程（唯一连服务器的那个）要求打开客厅（「开黑集合」时自动打开 = focus:false）/ 报未读数
ipcMain.on("desktop:openLounge", (event, opts = {}) => {
  if (!fromApp(event)) return;
  createLoungeWindow({ focus: !(opts && opts.focus === false) });
});
// 系统通知（windows/notify.js）：网页的通知全部由主进程弹。网页 Service Worker 弹的通知（registration.showNotification）
// 在 Electron 里点了不会回到页面（notificationclick 不触发；Windows 虚拟机 v0.24.1 实测）。点正文 / 按钮交回主窗口的网页
// （web/js/ui/notify.js 收到后和浏览器里点通知走同一个处理）；note.show 的点正文先把主窗口叫出来。
const notifier = createNotifier({
  Notification,
  icon: ICON_PATH,
  onActivate({ action, route, show }) {
    if (!mainWin || mainWin.isDestroyed()) return;
    if (show) {
      if (isPetHiddenByTray) togglePetVisible();
      if (currentMode !== "pet") {
        if (mainWin.isMinimized()) mainWin.restore();
        mainWin.show();
        mainWin.focus();
      }
    }
    mainWin.webContents.send("desktop:notification", { action, route });
  },
});
ipcMain.on("desktop:notify", (event, note) => {
  if (fromApp(event)) notifier.show(note);
});
ipcMain.on("desktop:closeNotification", (event, tag) => {
  if (fromApp(event) && typeof tag === "string") notifier.close(tag);
});
ipcMain.on("desktop:setInGroup", (event, on) => {
  if (!fromApp(event)) return;
  const v = on === true;
  if (v === inGroup) return;
  inGroup = v;
  if (!inGroup) {
    loungeBadge = 0;
    if (loungeWin && !loungeWin.isDestroyed()) loungeWin.close();   // 退群 / 删群以后客厅窗口没东西可看
  }
  rebuildTrayMenu();
});
ipcMain.on("desktop:setLoungeBadge", (event, n) => {
  if (!fromApp(event)) return;
  const v = Math.max(0, Math.min(999, Math.trunc(Number(n) || 0)));
  if (v === loungeBadge) return;
  loungeBadge = v;
  rebuildTrayMenu();
});

ipcMain.on("desktop:updateTray", (_event, info = {}) => {
  lastTrayInfo = { ...lastTrayInfo, ...info, solo: info?.solo === true };
  rebuildTrayMenu();
});

ipcMain.on("desktop:windowControl", (_event, action) => {
  if (!mainWin || mainWin.isDestroyed()) return;
  if (action === "minimize") mainWin.minimize();
  else if (action === "hide") togglePetVisible();
  else if (action === "close") {
    if (currentMode === "setup") app.quit();
    else togglePetVisible();
  } else if (action === "quit") app.quit();
});

const systemIdle = () => { try { return powerMonitor.getSystemIdleTime(); } catch { return 0; } };
// Linux：XWayland 下 powerMonitor 算不出空闲，先问 GNOME 的 Mutter，不是 GNOME（KDE 等）问合成器的 ext-idle-notify（linux.js）
const idleSeconds = IS_LINUX
  ? linux.createIdleProbe({
    execFile, fallback: systemIdle,
    wayland: () => (linux.isWaylandSession(process.env) ? linux.createWaylandIdleMonitor({
      connect: (file) => require("net").createConnection({ path: file }), env: process.env, log: (m) => console.log(m),
    }) : null),
  })
  : systemIdle;
ipcMain.handle("desktop:getSystemIdleSeconds", () => idleSeconds());

// 噜噜客厅：「开黑集合」来的时候问一次前面是不是全屏程序（fullscreen.js）；是的话客厅不弹，只在托盘上记新消息
ipcMain.handle("desktop:isFullscreen", (event) => (fromApp(event) ? isFullscreenNow() : false));

// 复制（复制邀请 / 复制配对码）：网页的 navigator.clipboard 在这里写不进去——权限白名单里没有剪贴板，面板弹窗
// （about:blank）也不算本应用的页面，主窗口那时又没有焦点（Windows 虚拟机实测：每次都「没复制上」）。走主进程。
const COPY_MAX = 4000;
ipcMain.handle("desktop:copyText", (event, text) => {
  if (!fromApp(event) || typeof text !== "string" || !text || text.length > COPY_MAX) return false;
  clipboard.writeText(text);
  return true;
});

ipcMain.on("desktop:openExternal", (event, url) => {
  if (fromApp(event) && isWebURL(url)) shell.openExternal(url);
});

ipcMain.on("desktop:openFirebaseGuide", () => openFirebaseGuide());
// 设置页最下面的版本那一行：有新版本时的按钮（update-check.js state / install；安装前还是会弹确认框）
ipcMain.on("desktop:getUpdateStateSync", (event) => {
  event.returnValue = fromApp(event) && updater ? updater.state() : null;
});
ipcMain.on("desktop:installUpdate", (event) => {
  if (fromApp(event) && updater) updater.install();
});

// ---- Windows 系统通知需要的「开始」菜单快捷方式 ----
// Windows 只给「开始」菜单里有快捷方式、且快捷方式带同一个 AppUserModelID 的桌面程序弹通知（toast）；
// 没有它，网页里的 new Notification() 报告「已显示」，屏幕上和通知中心里却什么都没有（Windows 11 虚拟机实测）。
// 快捷方式同时就是「开始」菜单里的「噜噜桌宠」入口（启动默认配置，和「启动噜噜桌宠.vbs」一样）。
const APP_USER_MODEL_ID = "LuluPet.Windows";
// 点通知：Windows 按快捷方式上的 ToastActivatorCLSID 找到程序再把点击交给它。Electron 不设这个 id 时每次启动随机生成一个
// （注册表 CLSID → exe，快捷方式也跟着改），Windows 记着的却常常是以前那次的 id：点通知没反应，或者去启动别的 exe
// （Windows 虚拟机实测：点了通知客厅不开，反而打开了以前开发版的 electron.exe）。固定一个，每个版本、x64 / arm64 都一样。
const TOAST_ACTIVATOR_CLSID = "{60DF0463-486A-4585-B722-DB6029619C20}";
if (process.platform === "win32" && typeof app.setToastActivatorCLSID === "function") app.setToastActivatorCLSID(TOAST_ACTIVATOR_CLSID);
function ensureNotificationShortcut() {
  if (process.platform !== "win32") return;
  app.setAppUserModelId(APP_USER_MODEL_ID);
  try {
    const lnk = path.join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs", "噜噜桌宠.lnk");
    const want = {
      target: process.execPath,
      args: app.isPackaged ? "" : `"${path.resolve(__dirname)}"`,
      cwd: app.isPackaged ? path.dirname(process.execPath) : path.resolve(__dirname),
      description: "噜噜桌宠",
      appUserModelId: APP_USER_MODEL_ID,
      toastActivatorClsid: TOAST_ACTIVATOR_CLSID,
    };
    let have = null;
    try { have = shell.readShortcutLink(lnk); } catch {}
    const same = have && have.target === want.target && (have.args || "") === want.args && have.appUserModelId === want.appUserModelId
      && String(have.toastActivatorClsid || "").toUpperCase() === want.toastActivatorClsid;
    if (!same && !shell.writeShortcutLink(lnk, "create", want)) console.warn("[notify] 无法创建开始菜单快捷方式:", lnk);
  } catch (err) {
    console.warn("[notify] 开始菜单快捷方式:", err);
  }
}

// ---- 应用生命周期 ----
app.on("second-instance", () => {
  if (mainWin && !mainWin.isDestroyed()) {
    isPetHiddenByTray = false;
    mainWin.show();
    mainWin.focus();
    applyAlwaysOnTop();
    sendToRenderer("petVisibility", { hidden: false });
    rebuildTrayMenu();
  }
});

app.whenReady().then(async () => {
  hardenSession(session.defaultSession);
  ensureNotificationShortcut();
  // 开机自启：设置里是开着的，就每次启动重新登记一次（卸载时保留了数据再重装、或换了安装位置后，
  // 注册表里那条已经没了 / 指向旧路径，托盘却还显示打勾）。只在打包版、只在开着时做。
  if (app.isPackaged && desktopPrefs.autoLaunch) applyAutoLaunch(true);
  try {
    await startStaticServer();
  } catch (err) {
    const busy = err && err.code === "EADDRINUSE";
    dialog.showErrorBox(
      "噜噜桌宠启动失败",
      busy
        ? `本机端口 ${serverPort} 被别的程序占用了。噜噜桌宠必须用这个固定端口（配对信息按它保存），请关掉占用它的程序后再打开。`
        : `本地服务启动失败：${err && err.message ? err.message : err}`
    );
    app.exit(1);
    return;
  }
  if (demo.problems.length) {
    console.error("[demo] 启动参数有误，忽略演示配对：\n" + demo.problems.join("\n"));
    dialog.showErrorBox("噜噜桌宠：演示配对参数有误", demo.problems.join("\n") + "\n\n这次不使用这些参数，请在「连接」页自己填写。");
  }
  // Linux：自启文件里写的是程序的路径（AppImage 挪了位置、deb 升级都可能变），每次启动按现在的重写一遍
  if (IS_LINUX && desktopPrefs.autoLaunch) applyAutoLaunch(true);
  createMainWindow();
  createTray();
  registerShortcuts();
  startCursorHitPoller();
  updater = updateCheck.createUpdater({
    net, dialog, Notification, fs, execFile, spawn: require("child_process").spawn, tmpdir: () => app.getPath("temp"),
    platform: process.platform, processArch: process.arch, execPath: process.execPath, env: process.env, pid: process.pid,
    argv: process.argv.slice(app.isPackaged ? 1 : 2), isPackaged: app.isPackaged, currentVersion: appVersion(),
    feedOverride: cli.updateFeed, testKey: cli.updateTestKey,
    wasNotified: (v) => desktopPrefs.updateNotified === v,
    markNotified: (v) => { desktopPrefs.updateNotified = v; saveDesktopPrefs(desktopPrefs); },
    openPage: () => shell.openExternal(updateCheck.RELEASE_PAGE),
    onChange: () => rebuildTrayMenu(),
    quit: () => app.quit(),
  });
  updater.start();
});

app.on("will-quit", () => {
  if (cursorPollTimer) { clearInterval(cursorPollTimer); cursorPollTimer = null; }
  globalShortcut.unregisterAll();
  if (server) {
    try { server.close(); } catch {}
  }
});

// 关闭面板弹窗时保持桌宠常驻托盘，不退出应用
app.on("window-all-closed", () => {
  app.quit();
});

// 测试用（web/tests/windows-solo.test.mjs、linux-desktop.test.mjs）：托盘菜单的内容、开机自启
module.exports = { trayTemplate, applyAutoLaunch, feedbackMenuItem, wardrobeMenuItem };
