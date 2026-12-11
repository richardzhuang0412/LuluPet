// Linux 版：「在不在电脑前」（只在 Linux 上由 main.js 加进 index.html，在 desktop-early.js 之后、app.js 之前）。
// 网页用 IdleDetector（web/js/ui/activity.js、net/devices.js）。Chromium 在 Linux 上靠 X11 的屏保扩展算空闲，可 Wayland
// 会话里的 XWayland 没有这个扩展（Ubuntu 26.04 虚拟机实测：xprintidle「screen saver extension not supported」），
// 人在不在都一样。换成主进程问来的空闲秒数（windows/linux.js：GNOME 的 Mutter IdleMonitor，别的桌面退回 powerMonitor）。
// 接口和标准的一样：start({threshold, signal})、userState / screenState、change 事件、静态 requestPermission()。
// web/tests/linux-desktop.test.mjs 测它。
(function installLinuxIdleDetector(win) {
  const api = win.luluDesktop;
  if (!api || api.platform !== "linux" || typeof api.getSystemIdleSeconds !== "function") return;
  const POLL_MS = 15000;

  class LinuxIdleDetector extends EventTarget {
    constructor() {
      super();
      this.userState = null;
      this.screenState = null;
      this.onchange = null;
      this._timer = null;
    }
    // 主进程只给本应用的页面这个权限（main.js hardenSession），和 Chromium 自己的回答一样
    static async requestPermission() { return "granted"; }
    async start({ threshold = 60000, signal } = {}) {
      if (!(threshold >= 60000)) throw new TypeError("Minimum threshold is 1 minute.");
      if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");
      const poll = async () => {
        let s = 0;
        try { s = Number(await api.getSystemIdleSeconds()) || 0; } catch { s = 0; }
        const user = s * 1000 >= threshold ? "idle" : "active";
        if (user === this.userState && this.screenState === "unlocked") return;
        this.userState = user;
        this.screenState = "unlocked";   // 锁屏时空闲秒数照样在涨，按「不在」算就够了
        const ev = new Event("change");
        this.dispatchEvent(ev);
        if (typeof this.onchange === "function") this.onchange(ev);
      };
      await poll();
      this._timer = setInterval(poll, POLL_MS);
      if (signal) signal.addEventListener("abort", () => clearInterval(this._timer), { once: true });
    }
  }
  win.IdleDetector = LinuxIdleDetector;
})(window);
