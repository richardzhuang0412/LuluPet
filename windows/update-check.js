// 新版本提醒（只提醒，不自动下载安装）：问 GitHub 最新的 release 是哪个版本，比当前新就在托盘菜单里显示
// 「有新版本 vX.Y.Z · 去下载」，并弹一次系统通知（每个新版本只弹一次）。点了打开 GitHub 的 release 页面，
// 由用户自己下载新的安装包（安装包会覆盖旧版本，配对和聊天记录都保留）。
//
// 为什么不自动更新：安装包没有代码签名，静默下载并运行一个没签名的 exe，等于信任这次网络请求拿到的任何东西。
// Mac 版的自动更新靠 Ed25519 签名；Windows 版有了签名方案（证书或同样的 Ed25519 校验）之后再做。
//
// 只在安装版里检查（开发态 `npm start` 不查）；`--update-check-url=<http(s) URL>` 可以换成一个测试用的地址
// （返回 {"tag_name": "v9.9.9"}），这时开发态也查。打开的永远是下面固定的 GitHub 页面，不用返回内容里的链接。
const { app, net, Notification } = require("electron");

const REPO = "richardzhuang0412/LuluConnect";
const LATEST_API = `https://api.github.com/repos/${REPO}/releases/latest`;
const RELEASE_PAGE = `https://github.com/${REPO}/releases/latest`;
const FIRST_DELAY = 20_000;
const EVERY = 6 * 3600_000;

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

async function fetchLatest(url) {
  const res = await net.fetch(url, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": process.platform === "linux" ? "LuluPet-Linux" : "LuluPet-Windows" },
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const tag = (await res.json())?.tag_name;
  return parseVersion(tag) ? String(tag).replace(/^v/, "") : null;
}

// opts: { currentVersion, overrideUrl, onUpdate(version), wasNotified(version), markNotified(version), openPage() }
function startUpdateCheck(opts) {
  const url = opts.overrideUrl && /^https?:\/\//i.test(opts.overrideUrl) ? opts.overrideUrl : null;
  if (!app.isPackaged && !url) return;
  let found = null;
  const check = async () => {
    try {
      const latest = await fetchLatest(url || LATEST_API);
      if (!latest || !isNewer(latest, opts.currentVersion) || latest === found) return;
      found = latest;
      console.log(`[update] 有新版本 v${latest}（当前 v${opts.currentVersion}）`);
      opts.onUpdate(latest);
      if (!opts.wasNotified(latest) && Notification.isSupported()) {
        opts.markNotified(latest);
        const n = new Notification({ title: "噜噜桌宠有新版本", body: `v${latest} 已发布，点这里去下载新的安装包。` });
        n.on("click", () => opts.openPage());
        n.show();
      }
    } catch (err) {
      console.warn("[update] 检查新版本失败:", err && err.message ? err.message : err);
    }
  };
  setTimeout(check, FIRST_DELAY);
  setInterval(check, EVERY);
}

module.exports = { startUpdateCheck, isNewer, RELEASE_PAGE };
