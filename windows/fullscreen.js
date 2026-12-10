// 全屏检测：只在收到「开黑集合」时问一次「现在是不是有全屏程序在前面」（游戏、全屏视频、演示），
// 是的话客厅窗口不弹出来，只在托盘上记一条新消息（和 Mac、勿扰 / 专注时一样）。
//
// 用的是 Windows 自己决定「要不要弹通知」的那个接口 SHQueryUserNotificationState（shell32）：
//   2 = QUNS_BUSY（有全屏程序）  3 = QUNS_RUNNING_D3D_FULL_SCREEN（全屏 D3D 游戏）  4 = QUNS_PRESENTATION_MODE（演示模式）
// Electron 没有现成的 API，就用 PowerShell 调一次（不常驻、不轮询）：6 秒超时，结果缓存 10 秒；出错就当不是全屏（照常弹出）。
// 超时不能太短：Add-Type 每次都要编译一小段 C#。Windows 虚拟机实测（ARM64 上跑 x64 安装包，模拟执行）一次要 2.0–3.6 秒，
// 原来的 3 秒会超时 → 当成不是全屏 → 客厅盖在全屏游戏上面；原生 arm64 是 0.6–0.75 秒。多等几秒只是客厅晚一点弹出。

const FULLSCREEN_STATES = new Set([2, 3, 4]);
const SCRIPT = [
  "$ErrorActionPreference='Stop';",
  "Add-Type -Namespace LuluPet -Name Quns -MemberDefinition '[DllImport(\"shell32.dll\")] public static extern int SHQueryUserNotificationState(out int state);';",
  "$s=0; [void][LuluPet.Quns]::SHQueryUserNotificationState([ref]$s); Write-Output $s",
].join(" ");

/** PowerShell 输出 → 是否全屏。 */
function isFullscreenState(stdout) {
  const n = parseInt(String(stdout ?? "").trim().split(/\s+/).pop(), 10);
  return FULLSCREEN_STATES.has(n);
}

/**
 * execFile: child_process.execFile（测试时换成假的）；platform: process.platform；now: () => ms。
 * 返回 () => Promise<boolean>。
 */
function createFullscreenProbe({ execFile, platform = process.platform, now = () => Date.now(), cacheMs = 10_000, timeoutMs = 6000 } = {}) {
  let cache = { at: -Infinity, value: false };
  let pending = null;
  return function isFullscreen() {
    if (platform !== "win32" || typeof execFile !== "function") return Promise.resolve(false);
    if (now() - cache.at < cacheMs) return Promise.resolve(cache.value);
    if (pending) return pending;
    pending = new Promise((resolve) => {
      try {
        execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", SCRIPT],
          { timeout: timeoutMs, windowsHide: true }, (err, stdout) => {
            const value = !err && isFullscreenState(stdout);
            cache = { at: now(), value };
            pending = null;
            resolve(value);
          });
      } catch {
        pending = null;
        resolve(false);
      }
    });
    return pending;
  };
}

module.exports = { createFullscreenProbe, isFullscreenState, FULLSCREEN_STATES, SCRIPT };
