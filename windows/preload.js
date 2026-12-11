// 预加载脚本：通过 contextBridge 向渲染进程安全暴露 Windows 原生窗口、穿透、菜单、托盘与系统空闲能力
const { contextBridge, ipcRenderer } = require("electron");

const meta = ipcRenderer.sendSync("desktop:getMetaSync") || {};

contextBridge.exposeInMainWorld("luluDesktop", {
  isDesktop: true,
  profile: meta.profile || "default",
  demoConfig: meta.demoConfig || null,
  petHidden: !!meta.petHidden,   // 托盘把桌宠藏起来时页面重新加载：保持「看不见」
  version: meta.version || "0.21.3",
  platform: meta.platform === "linux" ? "linux" : "windows",   // 同一份代码打的 Windows / Linux 版（只影响显示的字）

  // 上报窗口内可交互元素的 DIP 区域给主进程（由主进程用原生 screen.getCursorScreenPoint 做零 DPI 偏差穿透判定）
  updateHitRegions(payload) {
    ipcRenderer.send("desktop:updateHitRegions", payload);
  },

  // 鼠标事件穿透（保留兼容接口）
  setIgnoreMouseEvents(ignore, options = { forward: false }) {
    ipcRenderer.send("desktop:setIgnoreMouseEvents", !!ignore, options);
  },

  // 切换主窗口显示模式：'pet'（全透明桌宠）| 'setup'（首次连接卡片）| 'minimal'（上班极简面板）
  setWindowMode(mode) {
    ipcRenderer.send("desktop:setWindowMode", mode);
  },

  // 同步/异步控制主窗口位置与大小（供 petmode.js 的拖拽、缩放、串门扩宽调用）
  setBounds(bounds) {
    ipcRenderer.send("desktop:setBounds", bounds);
  },
  getBoundsSync() {
    return ipcRenderer.sendSync("desktop:getBoundsSync");
  },
  getWorkAreaSync() {
    return ipcRenderer.sendSync("desktop:getWorkAreaSync");
  },

  // 弹出 Windows 原生右键菜单（不受 220x250 桌宠小窗裁切）
  popupMenu(items, pos) {
    return ipcRenderer.invoke("desktop:popupMenu", items, pos);
  },

  // 同步系统托盘提示信息与未读状态
  updateTray(info) {
    ipcRenderer.send("desktop:updateTray", info);
  },

  // 监听来自系统托盘与全局快捷键的指令
  onAction(callback) {
    const handler = (_event, payload) => {
      try { callback(payload); } catch (err) { console.error("[desktop-action]", err); }
    };
    ipcRenderer.on("desktop:action", handler);
    return () => ipcRenderer.removeListener("desktop:action", handler);
  },

  // 窗口控制（首次设置卡片或极简模式的最小化/隐藏/关闭/退出）
  windowControl(action) {
    ipcRenderer.send("desktop:windowControl", action);
  },

  // 读取/修改 Windows 桌面端偏好（始终置顶、原版可爱语音、开机自启）
  getPrefsSync() {
    return ipcRenderer.sendSync("desktop:getPrefsSync");
  },
  setPrefs(patch) {
    return ipcRenderer.invoke("desktop:setPrefs", patch);
  },

  // 查询系统空闲秒数（供喝水/站立提醒精确统计在电脑前的时间）
  getSystemIdleSeconds() {
    return ipcRenderer.invoke("desktop:getSystemIdleSeconds");
  },

  // 打开外部链接或本地 Firebase 配置指南
  openExternal(url) {
    ipcRenderer.send("desktop:openExternal", url);
  },
  openFirebaseGuide() {
    ipcRenderer.send("desktop:openFirebaseGuide");
  },

  // 噜噜客厅（群）：打开带边框的客厅窗口（focus:false = 集合时自动弹出，不抢焦点）；托盘上的未读数
  openLounge(opts = {}) {
    ipcRenderer.send("desktop:openLounge", { focus: !(opts && opts.focus === false) });
  },
  setLoungeBadge(n) {
    ipcRenderer.send("desktop:setLoungeBadge", Number(n) || 0);
  },
  // 系统通知（web/js/ui/notify.js）：主进程弹（windows/notify.js 校验字段），点正文 / 按钮交回这里
  notify(note = {}) {
    ipcRenderer.send("desktop:notify", note && typeof note === "object" ? {
      title: String(note.title ?? ""), body: String(note.body ?? ""), silent: note.silent === true, sticky: note.sticky === true,
      tag: typeof note.tag === "string" ? note.tag : null, route: String(note.route ?? ""), show: note.show !== false,
      actions: Array.isArray(note.actions) ? note.actions.slice(0, 2).map((a) => ({ id: String(a?.id ?? ""), title: String(a?.title ?? "") })) : [],
    } : {});
  },
  closeNotification(tag) {
    ipcRenderer.send("desktop:closeNotification", String(tag ?? ""));
  },
  onNotification(callback) {
    const handler = (_event, payload) => {
      try { callback({ action: String(payload?.action ?? "open"), route: String(payload?.route ?? "") }); } catch (err) { console.error("[desktop-notification]", err); }
    };
    ipcRenderer.on("desktop:notification", handler);
    return () => ipcRenderer.removeListener("desktop:notification", handler);
  },
  // 在不在群里：托盘 / 右键菜单在群里显示「打开客厅」，不在群里显示「群…」（去设置里建群 / 加入），和 Mac 一样
  setInGroup(on) {
    ipcRenderer.send("desktop:setInGroup", !!on);
  },
  // 前面是不是全屏程序（游戏 / 全屏视频 / 演示）：集合时客厅就不弹，只亮托盘
  isFullscreen() {
    return ipcRenderer.invoke("desktop:isFullscreen");
  },
  // 新版本（设置页最下面）：{ version, oneClick, busy, label } 或 null；installUpdate 先弹确认框再一键更新（update-check.js）
  getUpdateStateSync() {
    return ipcRenderer.sendSync("desktop:getUpdateStateSync");
  },
  installUpdate() {
    ipcRenderer.send("desktop:installUpdate");
  },
  // 复制到系统剪贴板（主进程写；网页的 navigator.clipboard 在桌面版里没有权限）→ true / false
  copyText(text) {
    return ipcRenderer.invoke("desktop:copyText", String(text ?? ""));
  },
});
