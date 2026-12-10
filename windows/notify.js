// Windows 系统通知：网页（web/js/ui/notify.js）通过 IPC「desktop:notify」交给主进程弹，主进程把点击 / 按钮再交回网页。
// 为什么：网页 Service Worker 弹的通知（registration.showNotification）在 Electron 里点了不会回到页面（notificationclick
// 不触发；Windows 虚拟机 v0.24.1 实测），只有主进程的 Electron Notification 收得到点击和按钮（Electron 45 起 Windows 上
// 也支持 actions + "action" 事件）。
//
// 网页能给的只有下面这些，别的字段一律丢掉：
//   title   必填，≤ 80 字
//   body    ≤ 200 字
//   silent  true = 不响（TA 的消息、群）；false = 系统提示音（我自己的提醒）
//   sticky  true = 一直留在屏幕上直到点掉（喝水 / 站立 / 眼药水 / TA 叫我）——网页上的 requireInteraction
//   tag     同一个 tag 的新通知替换旧的；closeNotification(tag) 关掉它（≤ 80 个可见 ASCII 字符）
//   actions 最多 2 个按钮 { id, title }，id 只能是 ACTION_IDS 里的
//   route   不透明的字符串（≤ 300），点了原样交回网页，网页自己知道是哪条消息 / 哪个提醒
//   show    点通知正文时把主窗口叫出来（托盘藏起来的桌宠 / 极简面板）；群的通知是 false（打开的是客厅窗口）
const ACTION_IDS = new Set(["done", "later", "now"]);
const MAX_KEEP = 30;   // 留着引用：被回收的 Notification 点了就没反应；同时也是 Windows 通知中心里能点的那些

const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
const TAG_RE = /^[\x21-\x7e]{1,80}$/;

/** 网页给的通知 → 干净的一份；不合格（没有标题、不是对象）→ null。 */
function sanitizeNote(note) {
  if (!note || typeof note !== "object") return null;
  const title = str(note.title, 80).trim();
  if (!title) return null;
  const actions = [];
  if (Array.isArray(note.actions)) {
    for (const a of note.actions.slice(0, 2)) {
      const id = a && typeof a.id === "string" ? a.id : "";
      const t = str(a && a.title, 16).trim();
      if (ACTION_IDS.has(id) && t && !actions.some((x) => x.id === id)) actions.push({ id, title: t });
    }
  }
  return {
    title,
    body: str(note.body, 200),
    silent: note.silent === true,
    sticky: note.sticky === true,
    tag: typeof note.tag === "string" && TAG_RE.test(note.tag) ? note.tag : null,
    actions,
    route: str(note.route, 300),
    show: note.show !== false,
  };
}

/**
 * Notification: Electron 的类；icon: 图标路径；
 * onActivate({ action, route, show }): 点了正文（action "open"）或按钮（action = 按钮 id）。
 */
function createNotifier({ Notification, icon, onActivate }) {
  const live = new Set();          // { n, tag }
  const supported = () => !!Notification && (typeof Notification.isSupported !== "function" || Notification.isSupported());

  function drop(entry) { live.delete(entry); }
  function closeTag(tag) {
    if (!tag) return;
    for (const e of [...live]) {
      if (e.tag !== tag) continue;
      drop(e);
      try { e.n.close(); } catch {}
    }
  }

  function show(raw) {
    const note = sanitizeNote(raw);
    if (!note || !supported()) return false;
    closeTag(note.tag);   // 同一个 tag 只留最新的（网页上的 tag + renotify）
    const opts = { title: note.title, body: note.body, silent: note.silent, icon };
    if (note.actions.length) opts.actions = note.actions.map((a) => ({ type: "button", text: a.title }));
    if (note.sticky) opts.timeoutType = "never";
    const n = new Notification(opts);
    const entry = { n, tag: note.tag };
    let done = false;
    const fire = (action) => {
      if (done) return;
      done = true;
      drop(entry);
      onActivate({ action, route: note.route, show: action === "open" && note.show });
    };
    n.on("click", () => fire("open"));
    // Electron 45：(event, index) 或 (event, { actionIndex })——两种都接
    n.on("action", (event, a) => {
      const i = typeof a === "number" ? a : a && typeof a.actionIndex === "number" ? a.actionIndex
        : event && typeof event.actionIndex === "number" ? event.actionIndex : -1;
      const act = note.actions[i];
      if (act) fire(act.id);
    });
    // "close"（划掉 / 超时收进通知中心）不当成回答，引用也留着：通知中心里的那条以后还能点。
    // （浏览器里划掉「喝水」算喝了，那是 Service Worker 的 notificationclose；Windows 上分不清划掉和超时，不猜）
    n.on("failed", () => drop(entry));
    live.add(entry);
    while (live.size > MAX_KEEP) drop(live.values().next().value);
    n.show();
    return true;
  }

  return { show, close: closeTag, size: () => live.size };
}

module.exports = { sanitizeNote, createNotifier, ACTION_IDS };
