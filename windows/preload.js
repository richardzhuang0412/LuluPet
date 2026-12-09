// 预加载脚本：通过 contextBridge 向渲染进程安全暴露 Windows 原生窗口、穿透、菜单、托盘与系统空闲能力
const { contextBridge, ipcRenderer } = require("electron");

const meta = ipcRenderer.sendSync("desktop:getMetaSync") || {};

contextBridge.exposeInMainWorld("luluDesktop", {
  isDesktop: true,
  profile: meta.profile || "default",
  demoConfig: meta.demoConfig || null,
  petHidden: !!meta.petHidden,   // 托盘把桌宠藏起来时页面重新加载：保持「看不见」
  version: meta.version || "0.21.3",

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
});
