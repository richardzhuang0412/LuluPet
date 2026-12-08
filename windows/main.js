// LuluPet Windows 透明原生桌宠主进程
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
  session,
} = require("electron");
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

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

// 按 profile 隔离 userData，保证双宠本地测试时 localStorage / IndexedDB 互不干扰
if (cli.profile && cli.profile !== "default") {
  const safe = cli.profile.replace(/[^a-zA-Z0-9_-]/g, "_");
  app.setPath("userData", path.join(app.getPath("appData"), `LuluPet-Windows-${safe}`));
} else {
  app.setPath("userData", path.join(app.getPath("appData"), "LuluPet-Windows"));
}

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
let mainWin = null;
let panelWin = null;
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
};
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

function applyMouseIgnore(ignore) {
  if (!mainWin || mainWin.isDestroyed()) return;
  const want = currentMode === "pet" && !hitState.forceSolid && !!ignore;
  if (want === lastIgnoreMouse) return;
  lastIgnoreMouse = want;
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
              '<link rel="stylesheet" href="/desktop-bridge/desktop.css">\n  <script src="/desktop-bridge/desktop-early.js"></script>\n  <script type="module" src="js/app.js"></script>'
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
}

// 应用开机自启设置（静默启动当前应用；兼容开发态与打包后独立 exe）
function applyAutoLaunch(enabled) {
  try {
    if (process.platform === "win32") {
      const args = app.isPackaged ? [] : [path.resolve(__dirname)];
      if (cli.profile && cli.profile !== "default") args.push(`--profile=${cli.profile}`);
      app.setLoginItemSettings({
        openAtLogin: !!enabled,
        path: process.execPath,
        args,
      });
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

function hardenSession(ses) {
  // 只给通知权限，而且只给本应用的页面
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const from = (details && details.requestingUrl) || (wc && wc.getURL()) || "";
    callback(permission === "notifications" && isAppURL(from));
  });
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) =>
    permission === "notifications" && requestingOrigin === appOrigin()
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
  rebuildTrayMenu();
}

// 构建并刷新 Windows 系统托盘菜单 🍊
function rebuildTrayMenu() {
  if (!tray) return;
  const profileTag = cli.profile && cli.profile !== "default" ? ` [${cli.profile}]` : "";
  const statusLabel = lastTrayInfo.partnerLine
    ? `${lastTrayInfo.partnerLine}`
    : `噜噜桌宠${profileTag}`;

  const template = [
    { label: statusLabel, enabled: false },
    { type: "separator" },
    {
      label: isPetHiddenByTray ? "显示桌宠 (Ctrl+Alt+L)" : "隐藏桌宠 (Ctrl+Alt+L)",
      click: () => togglePetVisible(),
    },
    {
      label: "💬 打开传话 (Ctrl+Alt+M)",
      click: () => {
        if (isPetHiddenByTray) togglePetVisible();
        sendToRenderer("openCompose");
      },
    },
    {
      label: "📋 打开完整面板",
      click: () => {
        if (isPetHiddenByTray) togglePetVisible();
        sendToRenderer("openPanel", { tab: "compose" });
      },
    },
    {
      label: "🏃 去找 TA 串门",
      click: () => sendToRenderer("visit"),
    },
    {
      label: "👀 偷看 TA",
      click: () => sendToRenderer("peek"),
    },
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
    {
      label: "📖 双人 Firebase 配置教程",
      click: () => openFirebaseGuide(),
    },
    { type: "separator" },
    {
      label: "退出噜噜桌宠 (Ctrl+Alt+Q)",
      click: () => app.quit(),
    },
  ];
  tray.setContextMenu(Menu.buildFromTemplate(template));
  const tip = lastTrayInfo.unread
    ? `(${lastTrayInfo.unread}) 噜噜桌宠${profileTag}`
    : `噜噜桌宠${profileTag}`;
  tray.setToolTip(lastTrayInfo.partnerLine ? `${tip}\n${lastTrayInfo.partnerLine}` : tip);
}

function createTray() {
  const iconFile = fs.existsSync(TRAY_ICON_PATH) ? TRAY_ICON_PATH : ICON_PATH;
  const img = nativeImage.createFromPath(iconFile).resize({ width: 16, height: 16 });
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

function openFirebaseGuide() {
  const candidates = [
    path.join(ASSET_ROOT, "README-Windows.md"),
    path.join(__dirname, "README.md"),
    path.join(ASSET_ROOT, "docs", "firebase-setup.md"),
  ];
  const target = candidates.find((p) => fs.existsSync(p));
  if (target) shell.openPath(target);
  else shell.openExternal("https://github.com/richardzhuang0412/LuluPet/blob/main/docs/firebase-setup.md");
}

// 注册全局快捷键（与 macOS 版保持一致的键位习惯）
function registerShortcuts() {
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

// ---- IPC 处理 ----
ipcMain.on("desktop:getMetaSync", (event) => {
  let version = "0.21.3";
  try { version = fs.readFileSync(path.join(ROOT_DIR, "VERSION"), "utf8").trim() || version; } catch {}
  event.returnValue = {
    profile: cli.profile,
    version,
    demoConfig:
      cli.demoDb && cli.demoCode && cli.demoSeat
        ? {
            databaseURL: cli.demoDb,
            pairCode: cli.demoCode,
            seat: cli.demoSeat,
            mode: cli.demoMode || "couple",
            posOffsetX: cli.posOffsetX || 0,
          }
        : null,
  };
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
  };
  if (hitState.forceSolid) applyMouseIgnore(false);
});

ipcMain.on("desktop:setIgnoreMouseEvents", (_event, ignore) => {
  applyMouseIgnore(!!ignore);
});

ipcMain.on("desktop:setWindowMode", (_event, mode) => {
  if (!mainWin || mainWin.isDestroyed()) return;
  currentMode = mode || "pet";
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

ipcMain.on("desktop:updateTray", (_event, info = {}) => {
  lastTrayInfo = { ...lastTrayInfo, ...info };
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

ipcMain.handle("desktop:getSystemIdleSeconds", () => {
  try { return powerMonitor.getSystemIdleTime(); } catch { return 0; }
});

ipcMain.on("desktop:openExternal", (event, url) => {
  if (fromApp(event) && isWebURL(url)) shell.openExternal(url);
});

ipcMain.on("desktop:openFirebaseGuide", () => openFirebaseGuide());

// ---- 应用生命周期 ----
app.on("second-instance", () => {
  if (mainWin && !mainWin.isDestroyed()) {
    isPetHiddenByTray = false;
    mainWin.show();
    mainWin.focus();
    applyAlwaysOnTop();
  }
});

app.whenReady().then(async () => {
  hardenSession(session.defaultSession);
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
  createMainWindow();
  createTray();
  registerShortcuts();
  startCursorHitPoller();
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
