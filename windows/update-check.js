// 新版本：检查 + 一键更新（Windows 安装版、Linux AppImage）。
//
// 检查：问 GitHub 最新的 release 是哪个版本（每 6 小时一次），比当前新就在托盘 / 右键菜单 / 设置里显示，并弹一次系统通知
// （每个新版本只弹一次）。
//
// 一键更新（用户点了「⬆️ 更新到 vX（一键）」并在确认框里点「现在更新」才做，从不自己装）：
//   1. 只从 GitHub 的 release 下载（https://github.com/<REPO>/releases/download/… 和它跳转去的 GitHub 下载服务器，
//      每一次跳转都检查地址，和 Mac 版 Updater.swift 一样的白名单），下载这台电脑对应的安装包和它的签名 *.sig。
//   2. 用编进程序的 Ed25519 公钥（update-key.js，和 Mac 版同一把）检查签名；对不上、没有签名、签名格式不对 → 不运行，
//      说明原因，留「去下载」。安装包没有代码签名证书，所以这一步是唯一能证明「这是作者发的」的东西。
//   3. Windows：把验过的安装包写进一个新的临时文件夹，静默运行（/S --updated --force-run /D=<现在的安装位置>），然后退出；
//      安装包装进同一个文件夹（自定义位置也一样），装完自己把程序重新打开（--force-run）。数据在 %APPDATA%\LuluPet-Windows，
//      不在安装文件夹里，不受影响；开机启动项指着同一个 LuluPet.exe，不变。
//      Linux AppImage：新文件写在旧文件旁边，验过后改名换掉旧的（同一个路径，开机自启 / 菜单项都不用改），等这个进程退出后
//      重新打开。.deb 要 sudo，只提示「去下载」。
//
// 测试用（packaged 版里也只认本机地址）：--update-feed=<URL>（旧名 --update-check-url）换掉 GitHub 的地址：https 任意，
// http 只认 127.0.0.1 / localhost / ::1；是本机地址时，安装包也可以从本机下载，并且可以用 --update-test-key=<base64 公钥>
// 换掉编进去的公钥（只能配本机的测试源，一个真的 GitHub 源永远用编进去的公钥）。打开的网页永远是下面固定的 GitHub 页面。
"use strict";

const crypto = require("crypto");
const path = require("path");
const UPDATE_KEY = require("./update-key");
const { CLOSE_FDS_SH } = require("./linux");

const REPO = "richardzhuang0412/LuluConnect";
const LATEST_API = `https://api.github.com/repos/${REPO}/releases/latest`;
const RELEASE_PAGE = `https://github.com/${REPO}/releases/latest`;
const FIRST_DELAY = 20_000;
const EVERY = 6 * 3600_000;
const MAX_INSTALLER = 400 * 1024 * 1024;
const MAX_SIG = 4096;
const STALL_MS = 60_000;
// GitHub 发 release 附件的地方：github.com 跳到 release-assets.githubusercontent.com（objects.… 是以前的，也还认）
const ASSET_HOSTS = new Set(["github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"]);

// ---------------------------------------------------------------- 纯规则（web/tests/windows-update.test.mjs）

function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v || "").trim());
  return m ? m.slice(1, 4).map(Number) : null;
}

function isNewer(latest, current) {
  const a = parseVersion(latest), b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

const isLoopbackHost = (h) => ["127.0.0.1", "localhost", "::1", "[::1]"].includes(String(h || "").toLowerCase());

/** --update-feed：https 任意；http 只认本机。别的（http 到别的机器、file:、乱写）→ null。 */
function sanitizeFeedOverride(s) {
  if (typeof s !== "string" || !s.trim()) return null;
  let u;
  try { u = new URL(s.trim()); } catch { return null; }
  if (!u.hostname) return null;
  if (u.protocol === "https:") return u.href;
  return u.protocol === "http:" && isLoopbackHost(u.hostname) ? u.href : null;
}

/**
 * 能不能从这个地址下载安装包 / 签名：https + GitHub 的下载服务器（github.com 上只认本仓库的 /releases/download/）；
 * allowLoopback（本机测试源）时还认 http(s)://127.0.0.1 等。
 */
function isTrustedAssetURL(url, { allowLoopback = false } = {}) {
  let u;
  try { u = new URL(String(url)); } catch { return false; }
  const host = u.hostname.toLowerCase();
  if (u.username || u.password) return false;
  if (u.protocol === "https:" && ASSET_HOSTS.has(host) && (!u.port || u.port === "443")) {
    return host !== "github.com" || u.pathname.startsWith(`/${REPO}/releases/download/`);
  }
  return allowLoopback && (u.protocol === "http:" || u.protocol === "https:") && isLoopbackHost(host);
}

/** GitHub 的 releases/latest JSON → { version, tag, assets: {名字: 地址} }；草稿、预发布、版本号不对 → null。不认的地址直接丢掉。 */
function parseRelease(obj, { allowLoopback = false } = {}) {
  if (!obj || typeof obj !== "object") return null;
  if (obj.draft === true || obj.prerelease === true) return null;
  if (!parseVersion(obj.tag_name)) return null;
  const assets = {};
  for (const a of Array.isArray(obj.assets) ? obj.assets : []) {
    if (a && typeof a.name === "string" && typeof a.browser_download_url === "string"
        && isTrustedAssetURL(a.browser_download_url, { allowLoopback })) assets[a.name] = a.browser_download_url;
  }
  return { version: String(obj.tag_name).trim().replace(/^v/, ""), tag: String(obj.tag_name), assets };
}

/**
 * 这台电脑装哪个 Windows 安装包。processArch = 这个程序自己（process.arch），nativeArch = 系统真正的 CPU（注册表
 * PROCESSOR_ARCHITECTURE，例如 "ARM64" / "AMD64"；读不到给 null）。ARM 电脑上用 x64 模拟跑的旧版本换成 arm64（原生，
 * 发布页也是这么教 ARM 用户的）；只有确实知道是 ARM 时才选 arm64——选错 arm64 在 x64 电脑上打不开，选错 x64 在 ARM 上
 * 只是模拟运行。32 位 / 别的 → null（没有安装包，只能「去下载」）。
 */
function pickWindowsArch({ processArch, nativeArch = null } = {}) {
  if (processArch === "arm64") return "arm64";
  if (processArch !== "x64") return null;
  return String(nativeArch || "").trim().toUpperCase() === "ARM64" ? "arm64" : "x64";
}

/** 要下载的文件名：Windows 安装包 / Linux AppImage，和它的签名。 */
function assetNames(platform, arch) {
  if (arch !== "x64" && arch !== "arm64") return null;
  if (platform === "win32") return { file: `LuluPet-Windows-Setup-${arch}.exe`, sig: `LuluPet-Windows-Setup-${arch}.exe.sig` };
  if (platform === "linux") return { file: `LuluPet-Linux-${arch}.AppImage`, sig: `LuluPet-Linux-${arch}.AppImage.sig` };
  return null;
}

// Ed25519 公钥的 DER（SPKI）前缀 + 32 字节原始公钥
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

/**
 * 安装包的签名（base64 的 64 字节 Ed25519 签名，scripts/update_signing_key.sh sign 打的，和 Mac 的 LuluPet.zip.sig 一样）
 * 对不对：ok | noKey（公钥不可用）| missing（没签名）| malformed（签名格式不对）| mismatch（对不上：被改过 / 不是这把钥匙）。
 * 只有 ok 才能运行。
 */
function verifySignature(data, sigText, publicKeyBase64 = UPDATE_KEY.publicKeyBase64) {
  let key;
  try {
    const raw = Buffer.from(String(publicKeyBase64 || "").trim(), "base64");
    if (raw.length !== 32) return "noKey";
    key = crypto.createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: "der", type: "spki" });
  } catch { return "noKey"; }
  const text = sigText == null ? "" : String(sigText).trim();
  if (!text) return "missing";
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return "malformed";
  const sig = Buffer.from(text, "base64");
  if (sig.length !== 64) return "malformed";
  try { return crypto.verify(null, data, key, sig) ? "ok" : "mismatch"; } catch { return "mismatch"; }
}

const SIG_REASON = {
  noKey: "这个版本里没有能用的签名公钥，没法确认安装包是作者发的",
  missing: "这个版本的安装包没有签名，没法确认是作者发的",
  malformed: "安装包的签名格式不对",
  mismatch: "安装包的签名对不上（可能下载坏了，或者被人改过）",
};

class UpdateError extends Error {
  constructor(reason, code = "other") { super(reason); this.reason = reason; this.code = code; }
}

/**
 * 下载一个文件（Electron 的 net.request：走系统代理）。每一次跳转都检查地址（isTrustedAssetURL），不在白名单里就停；
 * 超过 maxBytes、60 秒没有新数据、HTTP 不是 200 → 失败。onProgress(收到, 总共或 null)。→ Buffer
 */
function download({ net, url, allowLoopback = false, maxBytes = MAX_INSTALLER, onProgress = () => {}, userAgent = "LuluPet", stallMs = STALL_MS }) {
  return new Promise((resolve, reject) => {
    if (!isTrustedAssetURL(url, { allowLoopback })) { reject(new UpdateError("下载地址不在 GitHub 上，为了安全没有下载", "url")); return; }
    let done = false, redirects = 0, timer = null;
    const finish = (err, val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err) { try { req.abort(); } catch {} reject(err); } else resolve(val);
    };
    const poke = () => { clearTimeout(timer); timer = setTimeout(() => finish(new UpdateError("下载太久没有进展（网络断了？）", "net")), stallMs); };
    const req = net.request({ url, redirect: "manual", cache: "no-store" });
    try { req.setHeader("User-Agent", userAgent); } catch {}
    req.on("redirect", (_status, _method, redirectUrl) => {
      redirects++;
      if (redirects > 5 || !isTrustedAssetURL(redirectUrl, { allowLoopback })) {
        finish(new UpdateError("下载被转到了 GitHub 以外的地址，为了安全没有下载", "url"));
        return;
      }
      poke();
      req.followRedirect();
    });
    req.on("response", (res) => {
      if (res.statusCode !== 200) { finish(new UpdateError(`下载失败（HTTP ${res.statusCode}）`, "net")); return; }
      const lenHeader = res.headers && (res.headers["content-length"] || res.headers["Content-Length"]);
      const total = Number(Array.isArray(lenHeader) ? lenHeader[0] : lenHeader) || null;
      if (total && total > maxBytes) { finish(new UpdateError("安装包大得不正常，没有下载", "size")); return; }
      const chunks = [];
      let got = 0;
      res.on("data", (c) => {
        if (done) return;
        got += c.length;
        if (got > maxBytes) { finish(new UpdateError("安装包大得不正常，没有下载", "size")); return; }
        chunks.push(c);
        poke();
        onProgress(got, total);
      });
      res.on("end", () => {
        if (total && got !== total) { finish(new UpdateError("下载不完整", "net")); return; }
        finish(null, Buffer.concat(chunks));
      });
      res.on("error", (e) => finish(new UpdateError(`下载失败：${(e && e.message) || e}`, "net")));
    });
    req.on("error", (e) => finish(new UpdateError(`下载失败：${(e && e.message) || e}`, "net")));
    poke();
    req.end();
  });
}

/** Windows 静默安装的命令行：/D= 必须是最后一个、不能加引号（NSIS 的规矩；路径里有空格也照写）。 */
function windowsInstallerArgs(installDir) {
  return ["/S", "--updated", "--force-run", `/D=${installDir}`];
}

/**
 * Linux：等旧进程退出再打开新的 AppImage（单实例锁要先放掉）。sh -c SCRIPT sh PID APPIMAGE ARGS…
 * 有 bash 时先关掉继承来的文件描述符（linux.js CLOSE_FDS_SH：不然旧 AppImage 的挂载卸不掉，旧运行时一直挂在后台）。
 */
function linuxRelaunchCommand({ pid, appImage, args = [], bash = null }) {
  const script = 'p=$1; shift; i=0; while kill -0 "$p" 2>/dev/null && [ $i -lt 200 ]; do sleep 0.3; i=$((i+1)); done; exec "$@"';
  return bash ? [bash, ["-c", CLOSE_FDS_SH + script, "sh", String(pid), appImage, ...args]]
    : ["/bin/sh", ["-c", script, "sh", String(pid), appImage, ...args]];
}

/** 重新打开时带的参数：--profile 之类保留，所有 --update-* 测试参数去掉（测试源不能活过这次）。 */
function relaunchArgs(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i]);
    if (/^--update-[a-z-]+$/.test(a)) {                          // --update-feed URL（值在下一个）
      if (i + 1 < argv.length && !String(argv[i + 1]).startsWith("-")) i++;
      continue;
    }
    if (/^--update-[a-z-]+=/.test(a)) continue;
    out.push(a);
  }
  return out;
}

// ---------------------------------------------------------------- 文字（托盘 / 设置 / 对话框）

const COPY = {
  oneClick: (v) => `⬆️ 更新到 v${v}（一键）`,
  manual: (v) => `⬆️ 有新版本 v${v} · 去下载`,
  manualFallback: (v) => `　去 GitHub 下载 v${v} 的安装包`,
  downloading: (v, pct) => `⬇️ 正在下载 v${v}…${pct == null ? "" : ` ${pct}%`}`,
  verifying: "🔐 正在检查安装包的签名…",
  installing: (v) => `⏳ 正在安装 v${v}，马上重新打开…`,
  confirmMessage: (v) => `现在更新到 v${v}？`,
  confirmDetail: "大约 1–2 分钟，会自动重新打开。聊天记录、配对、设置和开机启动都会保留。",
  notifyTitle: "噜噜桌宠有新版本",
  notifyOneClick: (v) => `v${v} 已发布。点这里，或者托盘 🍊 里的「更新到 v${v}（一键）」。`,
  notifyManual: (v) => `v${v} 已发布，点这里去下载新的安装包。`,
  downloadingNote: (v) => `正在下载 v${v}，下好以后会自动安装并重新打开。`,
  failedMessage: "这次没能自动更新",
  failedDetail: (reason) => `${reason}。\n\n没有安装任何东西，现在用的版本照常能用。也可以去 GitHub 下载新的安装包手动安装。`,
};

// ---------------------------------------------------------------- 流程

/**
 * deps（main.js 给 Electron 的，测试给假的）：
 *   net, dialog, Notification, openPage(), quit(), spawn, fs, os(tmpdir), execFile
 *   platform, processArch, execPath, env, pid, argv（重新打开用，不含 exe）, isPackaged, currentVersion
 *   feedOverride（--update-feed 原文）, testKey（--update-test-key）, wasNotified(v), markNotified(v), onChange(), log
 */
function createUpdater(deps) {
  const log = deps.log || console;
  const feed = sanitizeFeedOverride(deps.feedOverride);
  if (deps.feedOverride && !feed) log.warn(`[update] 不认这个测试地址（https，或者 http 到本机才行）：${deps.feedOverride}`);
  const loopbackFeed = !!feed && isLoopbackHost(new URL(feed).hostname);
  const publicKey = loopbackFeed && deps.testKey ? String(deps.testKey) : UPDATE_KEY.publicKeyBase64;
  if (deps.testKey && !loopbackFeed) log.warn("[update] --update-test-key 只能配本机的测试源，忽略");
  const enabled = !!deps.isPackaged || !!feed;

  let release = null;      // parseRelease 的结果（比当前新的才留）
  let phase = "idle";      // idle | available | confirming | downloading | verifying | installing
  let pct = null;
  let notified = false;
  const notes = [];        // 弹过的通知：留着引用（被回收的 Notification 点了没反应），退出前关掉

  const changed = () => { try { deps.onChange && deps.onChange(); } catch (e) { log.warn("[update] onChange:", e); } };

  /** 这台电脑能不能一键更新（不能就只「去下载」）。 */
  function oneClickTarget() {
    const fs = deps.fs;
    if (deps.platform === "win32") {
      if (!deps.isPackaged) return null;
      const dir = path.win32.dirname(deps.execPath);
      // electron-builder 的 NSIS 安装版：安装文件夹里有卸载程序「Uninstall 噜噜桌宠.exe」（解压版 / 开发版没有）
      let names = [];
      try { names = fs.readdirSync(dir); } catch { return null; }
      if (!names.some((n) => /^Uninstall .*\.exe$/i.test(n))) return null;
      return { kind: "nsis", dir };
    }
    if (deps.platform === "linux") {
      const img = deps.env && deps.env.APPIMAGE;
      if (!img || !path.isAbsolute(img)) return null;
      try {
        if (!fs.statSync(img).isFile()) return null;
        fs.accessSync(path.dirname(img), fs.constants.W_OK);
      } catch { return null; }
      return { kind: "appimage", file: img };
    }
    return null;
  }

  async function check() {
    if (!enabled) return null;
    try {
      const res = await deps.net.fetch(feed || LATEST_API, {
        headers: { Accept: "application/vnd.github+json", "User-Agent": deps.platform === "linux" ? "LuluPet-Linux" : "LuluPet-Windows" },
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const r = parseRelease(await res.json(), { allowLoopback: loopbackFeed });
      if (!r || !isNewer(r.version, deps.currentVersion)) return null;
      if (phase !== "idle" && phase !== "available") return release;   // 正在更新：不换目标
      const fresh = !release || release.version !== r.version;
      release = r;
      if (phase === "idle") phase = "available";
      if (fresh) {
        log.log(`[update] 有新版本 v${r.version}（当前 v${deps.currentVersion}）`);
        changed();
        notifyOnce();
      }
      return r;
    } catch (err) {
      log.warn("[update] 检查新版本失败:", err && err.message ? err.message : err);
      return null;
    }
  }

  function notifyOnce() {
    const v = release.version;
    if (notified || (deps.wasNotified && deps.wasNotified(v))) return;
    const N = deps.Notification;
    if (!N || (N.isSupported && !N.isSupported())) return;
    notified = true;
    deps.markNotified && deps.markNotified(v);
    const one = !!oneClickTarget();
    const n = new N({ title: COPY.notifyTitle, body: one ? COPY.notifyOneClick(v) : COPY.notifyManual(v) });
    n.on("click", () => (one ? install() : deps.openPage()));
    notes.push(n);
    n.show();
  }

  function setPhase(p, extra = null) {
    phase = p;
    pct = extra;
    changed();
  }

  async function nativeArch() {
    if (deps.platform !== "win32" || deps.processArch !== "x64" || !deps.execFile) return null;
    return new Promise((resolve) => {
      deps.execFile("reg", ["query", "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment", "/v", "PROCESSOR_ARCHITECTURE"],
        { windowsHide: true, timeout: 5000 }, (err, out) => {
          const m = !err && /PROCESSOR_ARCHITECTURE\s+REG_\w+\s+(\S+)/i.exec(String(out || ""));
          resolve(m ? m[1] : null);
        });
    });
  }

  /** 用户点了「更新到 vX（一键）」。 */
  async function install() {
    if (!release || phase !== "available") return;
    const target = oneClickTarget();
    if (!target) { deps.openPage(); return; }
    const v = release.version;
    setPhase("confirming");
    const { response } = await deps.dialog.showMessageBox({
      type: "question", title: "噜噜桌宠更新", message: COPY.confirmMessage(v), detail: COPY.confirmDetail,
      buttons: ["现在更新", "以后"], defaultId: 0, cancelId: 1, noLink: true,
    });
    if (response !== 0) { setPhase("available"); return; }
    try {
      const arch = deps.platform === "win32"
        ? pickWindowsArch({ processArch: deps.processArch, nativeArch: await nativeArch() })
        : (deps.processArch === "x64" || deps.processArch === "arm64" ? deps.processArch : null);
      const names = assetNames(deps.platform, arch);
      if (!names || !release.assets[names.file]) throw new UpdateError("这个版本没有适合这台电脑的安装包", "asset");
      if (!release.assets[names.sig]) throw new UpdateError(SIG_REASON.missing, "sig");
      log.log(`[update] 下载 ${names.file}（${arch}）`);
      setPhase("downloading", 0);
      showNote(COPY.downloadingNote(v));
      const ua = deps.platform === "linux" ? "LuluPet-Linux" : "LuluPet-Windows";
      const sig = await download({ net: deps.net, url: release.assets[names.sig], allowLoopback: loopbackFeed, maxBytes: MAX_SIG, userAgent: ua });
      let last = -1;
      const data = await download({
        net: deps.net, url: release.assets[names.file], allowLoopback: loopbackFeed, userAgent: ua,
        onProgress: (got, total) => {
          const p = total ? Math.floor((got / total) * 100) : null;
          if (p !== last && (p == null || p - last >= 5 || p === 100)) { last = p; setPhase("downloading", p); }
        },
      });
      setPhase("verifying");
      const ok = verifySignature(data, sig.toString("utf8"), publicKey);
      if (ok !== "ok") {
        log.warn(`[update] 签名检查没通过（${ok}），不安装`);
        throw new UpdateError(SIG_REASON[ok], "sig");
      }
      log.log(`[update] 签名对上了（${data.length} 字节），开始安装 v${v}`);
      setPhase("installing");
      if (target.kind === "nsis") launchWindowsInstaller(target, names.file, data);
      else replaceAppImage(target, data);
    } catch (err) {
      const reason = err instanceof UpdateError ? err.reason : `出了点问题：${(err && err.message) || err}`;
      log.warn("[update] 一键更新没成功:", reason);
      setPhase("available");
      const { response } = await deps.dialog.showMessageBox({
        type: "warning", title: "噜噜桌宠更新", message: COPY.failedMessage, detail: COPY.failedDetail(reason),
        buttons: ["去下载", "关闭"], defaultId: 0, cancelId: 1, noLink: true,
      });
      if (response === 0) deps.openPage();
    }
  }

  function showNote(body) {
    const N = deps.Notification;
    if (!N || (N.isSupported && !N.isSupported())) return;
    try {
      const n = new N({ title: "噜噜桌宠更新", body, silent: true });
      notes.push(n);
      n.show();
    } catch {}
  }

  function closeNotes() {
    for (const n of notes.splice(0)) { try { n.close && n.close(); } catch {} }
  }

  /** 上次更新留下的临时安装包（安装包运行时删不掉自己）：启动一会儿后删掉。 */
  function cleanupLeftovers() {
    if (deps.platform !== "win32" || !deps.tmpdir) return 0;
    const fs = deps.fs;
    let n = 0;
    let names = [];
    try { names = fs.readdirSync(deps.tmpdir()); } catch { return 0; }
    for (const name of names) {
      if (!/^LuluPet-update-[A-Za-z0-9]{6}$/.test(name)) continue;
      try { fs.rmSync(path.join(deps.tmpdir(), name), { recursive: true, force: true }); n++; } catch {}
    }
    if (n) log.log(`[update] 删掉了上次更新留下的 ${n} 个临时文件夹`);
    return n;
  }

  function launchWindowsInstaller(target, name, data) {
    const fs = deps.fs;
    const dir = fs.mkdtempSync(path.join(deps.tmpdir(), "LuluPet-update-"));
    const file = path.join(dir, name);
    fs.writeFileSync(file, data);
    // windowsVerbatimArguments：/D=路径 不能被 Node 加上引号（NSIS 会把引号当成路径的一部分）；exe 自己的路径手动加引号。
    const child = deps.spawn(file, windowsInstallerArgs(target.dir), {
      detached: true, stdio: "ignore", windowsHide: false, windowsVerbatimArguments: true, argv0: `"${file}"`, cwd: dir,
    });
    child.on && child.on("error", (e) => log.warn("[update] 安装包没能启动:", e));
    child.unref && child.unref();
    log.log(`[update] 安装包已启动（${file} → ${target.dir}），退出`);
    closeNotes();
    setTimeout(() => deps.quit(), 500);
  }

  function replaceAppImage(target, data) {
    const fs = deps.fs;
    const tmp = `${target.file}.update-${process.pid}`;
    try {
      fs.writeFileSync(tmp, data, { mode: 0o755 });
      fs.chmodSync(tmp, 0o755);
      fs.renameSync(tmp, target.file);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch {}
      throw new UpdateError(`没法替换 ${path.basename(target.file)}（${(e && e.code) || e}）`, "fs");
    }
    const bash = typeof fs.existsSync === "function" && fs.existsSync("/bin/bash") ? "/bin/bash" : null;
    const [cmd, args] = linuxRelaunchCommand({ pid: deps.pid, appImage: target.file, args: relaunchArgs(deps.argv || []), bash });
    const child = deps.spawn(cmd, args, { detached: true, stdio: "ignore" });
    child.unref && child.unref();
    log.log(`[update] 已换成新的 AppImage（${target.file}），退出后重新打开`);
    closeNotes();
    setTimeout(() => deps.quit(), 300);
  }

  /** 托盘 / 右键菜单里的项（Electron MenuItem 模板）；没有新版本 → []。 */
  function menuItems() {
    if (!release || phase === "idle") return [];
    const v = release.version;
    if (phase === "downloading") return [{ label: COPY.downloading(v, pct), enabled: false }];
    if (phase === "verifying") return [{ label: COPY.verifying, enabled: false }];
    if (phase === "installing") return [{ label: COPY.installing(v), enabled: false }];
    if (phase === "confirming") return [{ label: COPY.oneClick(v), enabled: false }];
    if (!oneClickTarget()) return [{ label: COPY.manual(v), click: () => deps.openPage() }];
    return [
      { label: COPY.oneClick(v), click: () => { install(); } },
      { label: COPY.manualFallback(v), click: () => deps.openPage() },
    ];
  }

  /** 给设置页（preload getUpdateStateSync）：{ version, oneClick, busy, label } 或 null。 */
  function state() {
    if (!release || phase === "idle") return null;
    const busy = phase !== "available";
    const items = menuItems();
    return { version: release.version, oneClick: !!oneClickTarget(), busy, label: items[0] ? items[0].label : "" };
  }

  function start({ setTimeout: st = setTimeout, setInterval: si = setInterval } = {}) {
    st(() => { if (phase === "idle" || phase === "available") cleanupLeftovers(); }, FIRST_DELAY);
    if (!enabled) return;
    st(check, FIRST_DELAY);
    si(check, EVERY);
  }

  return { check, install, menuItems, state, start, oneClickTarget, cleanupLeftovers, get phase() { return phase; }, get release() { return release; } };
}

module.exports = {
  createUpdater, isNewer, parseVersion, sanitizeFeedOverride, isTrustedAssetURL, parseRelease, pickWindowsArch, assetNames,
  verifySignature, download, windowsInstallerArgs, linuxRelaunchCommand, relaunchArgs, COPY, RELEASE_PAGE, LATEST_API, REPO,
};
