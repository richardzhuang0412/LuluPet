// 噜噜桌宠 Android：在 web/js/app.js 之前运行（WebAssets.kt 把它插进 index.html）。
// 原生壳（android/app，Kotlin）通过 addJavascriptInterface 给每个 WebView 一个 `LuluAndroid` 对象；这里把它包成
// 网页版认识的 window.luluDesktop（和 Windows 的 preload.js 同一套接口：notify / onNotification / openExternal /
// copyText / popupMenu …），再按 WebView 的角色补上 Android 需要的东西：
//   · role "app"：App 里的完整网页版（手机布局）。悬浮窗开着时它停在「噜噜在屏幕上」页（网页版的 parked 页），
//     设置页顶上多一节「Android」（悬浮窗 / 通知权限 / 开机自动启动 / 电池优化 / 各家手机的后台设置）。
//   · role "pet"：悬浮窗里的那一只（?window=pet = 网页版的「桌宠小窗」，桌宠模式布局）。window.moveTo / resizeTo
//     挪的是悬浮窗本身；松手后贴到屏幕左右边；拖到底部的「收起」上就收起来（通知栏里能再放出来）。
// 不改网页版的任何文件；只读写 localStorage 里网页版自己的键（lulupet.minimal / backdrop / petScale）。

(function initLuluAndroid() {
  const native = window.LuluAndroid;
  if (!native) return;
  let info = {};
  try { info = JSON.parse(native.info()) || {}; } catch { info = {}; }
  const role = info.role === "pet" ? "pet" : "app";
  const root = document.documentElement;
  root.classList.add("and-" + role);

  // ---- 异步回调：原生做完后调用 __luluAndroid.resolve(id, value) ----
  let seq = 0;
  const waiting = new Map();
  const call = (fn) => new Promise((resolve) => {
    const id = String(++seq);
    waiting.set(id, resolve);
    try { fn(id); } catch (e) { waiting.delete(id); console.warn("[android]", e); resolve(null); }
  });
  const notificationHandlers = new Set();
  const listeners = new Map();   // 原生推来的事件：overlay / petHidden / openPanel …
  window.__luluAndroid = {
    resolve(id, value) { const r = waiting.get(String(id)); if (r) { waiting.delete(String(id)); r(value); } },
    notification(payload) { for (const h of notificationHandlers) { try { h(payload); } catch (e) { console.error("[android-notification]", e); } } },
    emit(type, detail) { for (const h of listeners.get(type) || []) { try { h(detail); } catch (e) { console.error("[android-" + type + "]", e); } } },
  };
  let section = null;   // 设置页的「Android」一节（renderSection）
  const on = (type, fn) => { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); };

  // ---- 网页版第一次打开的默认值（和 Windows 一样：不问「完整 / 极简」，悬浮窗里透明背景） ----
  try {
    if (!localStorage.getItem("lulupet.minimal")) localStorage.setItem("lulupet.minimal", JSON.stringify({ on: false, discreet: false, hideBody: false }));
    if (role === "pet") {
      localStorage.setItem("lulupet.backdrop", JSON.stringify({ kind: "solid", color: "transparent", fit: "cover" }));
      // 手机屏幕小：悬浮的噜噜默认「小」（设置 → 显示 里能改）
      if (localStorage.getItem("lulupet.petScale") === null) localStorage.setItem("lulupet.petScale", "0.75");
    }
    // 开发 / 测试：本地中转地址（只有 debug 版会给；hosted.js 只认 http://127.0.0.1 / localhost）
    if (info.devRelay && !localStorage.getItem("lulupet.devRelayURL")) localStorage.setItem("lulupet.devRelayURL", info.devRelay);
  } catch { /* storage blocked */ }

  // ---- window.luluDesktop：网页版的「桌面客户端」接口 ----
  window.luluDesktop = {
    isDesktop: true,
    platform: "android",
    groupDevicePrefix: "and-",   // 群里的设备 id：and-…（docs/upgrade-compat.md §36）；配对里照旧 web-…
    profile: "default",
    version: info.version || "",
    demoConfig: null,
    notify(note = {}) {
      native.notify(JSON.stringify({
        title: String(note.title ?? ""), body: String(note.body ?? ""), silent: note.silent === true, sticky: note.sticky === true,
        tag: typeof note.tag === "string" ? note.tag : "", route: String(note.route ?? ""),
        actions: Array.isArray(note.actions) ? note.actions.slice(0, 2).map((a) => ({ id: String(a?.id ?? ""), title: String(a?.title ?? "") })) : [],
      }));
    },
    closeNotification(tag) { native.closeNotification(String(tag ?? "")); },
    onNotification(cb) { notificationHandlers.add(cb); return () => notificationHandlers.delete(cb); },
    openExternal(url) { native.openExternal(String(url ?? "")); },
    openFirebaseGuide() { native.openExternal("https://app.richzlulupet.com/help#firebase"); },
    copyText(text) { return Promise.resolve(native.copyText(String(text ?? "")) === true); },
    popupMenu(items, pos) {
      return call((id) => native.popupMenu(JSON.stringify(items || []), Math.round(pos?.x ?? -1), Math.round(pos?.y ?? -1), id))
        .then((v) => (typeof v === "string" && v ? v : null));
    },
    setInGroup() {},
    setLoungeBadge() {},
  };

  // ---- 系统通知：网页版的 notify.js 先看 Notification.permission，这里接到 Android 的通知权限上 ----
  const permissionNow = () => { try { return native.notificationPermission(); } catch { return "default"; } };
  function AndroidNotification() { throw new TypeError("通知由 App 弹（luluDesktop.notify）"); }
  Object.defineProperty(AndroidNotification, "permission", { get: permissionNow });
  AndroidNotification.requestPermission = () => call((id) => native.requestNotificationPermission(id)).then((v) => (typeof v === "string" ? v : permissionNow()));
  try { Object.defineProperty(window, "Notification", { configurable: true, writable: true, value: AndroidNotification }); } catch { window.Notification = AndroidNotification; }

  // ---- 页面「看不见」：悬浮的噜噜收起来时（像 Windows 托盘的「隐藏桌宠」），网页版就改弹系统通知 ----
  let hiddenByNative = !!info.petHidden;
  let forceVisible = false;   // App 里的面板在前面：悬浮窗暂时躲开，但人就在面板里，照旧算「看得见」
  try {
    const realHidden = Object.getOwnPropertyDescriptor(Document.prototype, "hidden");
    const realState = Object.getOwnPropertyDescriptor(Document.prototype, "visibilityState");
    Object.defineProperty(Document.prototype, "hidden", { configurable: true, enumerable: true, get() { return !forceVisible && (hiddenByNative || realHidden.get.call(this)); } });
    Object.defineProperty(Document.prototype, "visibilityState", { configurable: true, enumerable: true, get() { return forceVisible ? "visible" : hiddenByNative ? "hidden" : realState.get.call(this); } });
  } catch (e) { console.warn("[android] visibility", e); }
  on("forceVisible", (v) => {
    if (forceVisible === !!v) return;
    forceVisible = !!v;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  on("petHidden", (hidden) => {
    if (hiddenByNative === !!hidden) return;
    hiddenByNative = !!hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  });

  if (role === "pet") initPet();
  else initApp();
  // 设置页的「Android」一节：App 里，和悬浮窗打开的面板里（面板元素整块搬进面板窗口，监听跟着元素走）
  const whenReady = (fn) => (document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", fn, { once: true }) : fn());
  whenReady(() => watchSettings());
  on("overlay", () => renderSection());

  // =====================================================================================================================
  // 悬浮窗里的那一只
  function initPet() {
    // 网页版判断「手机」用的是这条媒体查询；悬浮窗只有宠物那么宽，但它要用桌宠模式布局（petwindow-math.js layoutFor）
    const PHONE_QUERY = "(pointer: coarse) and (max-width: 479px)";
    const realMatch = window.matchMedia.bind(window);
    window.matchMedia = (q) => {
      if (String(q).replace(/\s+/g, " ").trim() !== PHONE_QUERY) return realMatch(q);
      const m = realMatch("not all");
      return m;   // matches: false
    };

    // 悬浮窗的位置 / 大小（CSS px，= dp）：原生告诉我们屏幕和当前位置，之后由这里记账
    const scr = info.screen || { width: screen.width, height: screen.height, top: 0, bottom: 0 };
    const avail = { left: 0, top: scr.top || 0, width: scr.width, height: scr.height - (scr.top || 0) - (scr.bottom || 0) };
    const pos = { x: info.bounds?.x ?? 0, y: info.bounds?.y ?? 0, w: info.bounds?.w ?? innerWidth, h: info.bounds?.h ?? innerHeight };
    const def = (obj, name, get) => { try { Object.defineProperty(obj, name, { configurable: true, get }); } catch { /* ignore */ } };
    def(window, "screenX", () => pos.x); def(window, "screenLeft", () => pos.x);
    def(window, "screenY", () => pos.y); def(window, "screenTop", () => pos.y);
    def(window, "outerWidth", () => pos.w); def(window, "outerHeight", () => pos.h);
    const S = Object.getPrototypeOf(screen);
    def(S, "availLeft", () => avail.left); def(S, "availTop", () => avail.top);
    def(S, "availWidth", () => avail.width); def(S, "availHeight", () => avail.height);
    def(S, "width", () => scr.width); def(S, "height", () => scr.height);
    // 拖宠物 = 挪窗口：网页版用 e.screenX 的差算位移，WebView 里的 screenX 不带窗口位置，这里补上
    def(MouseEvent.prototype, "screenX", function () { return this.clientX + pos.x; });
    def(MouseEvent.prototype, "screenY", function () { return this.clientY + pos.y; });

    const clampX = (x, w) => Math.max(avail.left - Math.round(w * 0.25), Math.min(x, avail.left + avail.width - Math.round(w * 0.75)));
    const clampY = (y, h) => Math.max(avail.top, Math.min(y, avail.top + avail.height - h));
    let pending = null;
    function flush() {
      const b = pending; pending = null;
      if (!b) return;
      if (b.w != null) pos.w = b.w;
      if (b.h != null) pos.h = b.h;
      if (b.x != null) pos.x = clampX(b.x, pos.w);
      if (b.y != null) pos.y = clampY(b.y, pos.h);
      native.setBounds(pos.x, pos.y, pos.w, pos.h);
      if (dragging) dragMoved();
    }
    const queue = (patch) => { const first = !pending; pending = { ...(pending || {}), ...patch }; if (first) queueMicrotask(flush); };
    window.resizeTo = (w, h) => { if (Number.isFinite(w) && Number.isFinite(h)) queue({ w: Math.round(w), h: Math.round(h) }); };
    window.moveTo = (x, y) => { if (Number.isFinite(x) && Number.isFinite(y)) queue({ x: Math.round(x), y: Math.round(y) }); };

    // ---- 拖动：松手贴边；拖到底部「收起」上就收起来 ----
    let down = null, dragging = false, zoneHot = false;
    const ZONE_R = 70;   // 「收起」圆圈的半径（dp）
    const zoneCenter = () => ({ x: avail.left + avail.width / 2, y: avail.top + avail.height - 70 });
    const petCenter = () => ({ x: pos.x + pos.w / 2, y: pos.y + pos.h * 0.72 });
    function dragMoved() {
      const c = petCenter(), z = zoneCenter();
      const hot = Math.hypot(c.x - z.x, c.y - z.y) < ZONE_R + pos.w * 0.25;
      if (hot !== zoneHot || !dragging.shown) { zoneHot = hot; dragging.shown = true; native.dragZone(true, hot); }
    }
    window.addEventListener("pointerdown", (e) => {
      if (e.isPrimary) down = { x: pos.x, y: pos.y, at: Date.now() };
    }, true);
    const origMoveTo = window.moveTo;
    window.moveTo = (x, y) => {
      if (down && !dragging && (Math.abs(x - down.x) > 3 || Math.abs(y - down.y) > 3)) dragging = { shown: false };
      origMoveTo(x, y);
    };
    function endDrag() {
      const was = dragging, from = down;
      down = null; dragging = false;
      if (!was) return;
      native.dragZone(false, false);
      if (zoneHot && from) {
        zoneHot = false;
        // 收起：窗口回到拖之前的位置（放出来时还在那里），通知栏里「放出来」
        pos.x = from.x; pos.y = from.y;
        native.setBounds(pos.x, pos.y, pos.w, pos.h);
        saveSpot();
        native.collapse();
        return;
      }
      zoneHot = false;
      snap();
    }
    window.addEventListener("pointerup", () => setTimeout(endDrag, 0), true);
    window.addEventListener("pointercancel", () => setTimeout(endDrag, 0), true);

    /** 贴到最近的左 / 右边（宠物站在窗口中间，窗口可以出屏一点点），120 ms 滑过去。 */
    function snap() {
      const left = avail.left - Math.round(pos.w * 0.18);
      const right = avail.left + avail.width - pos.w + Math.round(pos.w * 0.18);
      const to = pos.x + pos.w / 2 < avail.left + avail.width / 2 ? left : right;
      const from = pos.x, steps = 6;
      let i = 0;
      const step = () => {
        i++;
        pos.x = Math.round(from + (to - from) * (i / steps));
        native.setBounds(pos.x, pos.y, pos.w, pos.h);
        if (i < steps) setTimeout(step, 20);
        else saveSpot();
      };
      step();
    }
    const saveSpot = () => { try { localStorage.setItem("lulupet.petWindow", JSON.stringify({ x: pos.x, y: pos.y })); } catch { /* ignore */ } };

    // 双击：WebView 里手指连点两下不一定有 dblclick，这里自己认（350 ms 内、同一个地方）
    let lastTap = null;
    window.addEventListener("pointerup", (e) => {
      if (e.pointerType !== "touch" || dragging) return;
      const sprite = e.target?.closest?.('.lw-actor[data-kind="me"] .lw-sprite, .lw-actor[data-kind="me"] .lw-canvas');
      const now = Date.now();
      if (sprite && lastTap && now - lastTap.at < 350 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) {
        lastTap = null;
        sprite.closest(".lw-actor")?.querySelector(".lw-sprite")?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
        return;
      }
      lastTap = sprite ? { at: now, x: e.clientX, y: e.clientY } : null;
    }, true);
    // 原生的 dblclick（如果 WebView 自己也发了）不要再算一次
    let lastDbl = 0;
    window.addEventListener("dblclick", (e) => {
      const now = Date.now();
      if (now - lastDbl < 500) { e.stopImmediatePropagation(); return; }
      lastDbl = now;
    }, true);

    // 长按 = 菜单（网页版右键宠物的 🍊 菜单）。WebView 自己的长按不可靠（有时不发、拖动时又冒出来），这里自己认：
    // 按住 550 ms 没怎么动就发一个 contextmenu；松手的那一下不再当成「点一下」。系统发的 contextmenu 一律不要。
    let lp = null, lpFired = false;
    window.addEventListener("pointerdown", (e) => {
      lpFired = false;
      if (e.pointerType !== "touch" || !e.isPrimary) return;
      const sprite = e.target?.closest?.('.lw-actor[data-kind="me"] .lw-sprite');
      if (!sprite) return;
      const x = e.clientX, y = e.clientY;
      lp = { x, y, t: setTimeout(() => {
        lp = null;
        if (dragging) return;
        lpFired = true;
        sprite.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x, clientY: y }));
      }, 550) };
    }, true);
    window.addEventListener("pointermove", (e) => {
      if (lp && Math.hypot(e.clientX - lp.x, e.clientY - lp.y) > 10) { clearTimeout(lp.t); lp = null; }
    }, true);
    const lpUp = (e) => {
      if (lp) { clearTimeout(lp.t); lp = null; }
      if (lpFired) { lpFired = false; lastTap = null; e.stopImmediatePropagation(); }
    };
    window.addEventListener("pointerup", lpUp, true);
    window.addEventListener("pointercancel", lpUp, true);
    window.addEventListener("contextmenu", (e) => { if (e.isTrusted) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);

    // ---- 只挡宠物：悬浮窗收紧到「宠物 + 正在显示的气泡」那一块，透明的地方不吃别的 App 的点击 ----
    // （窗口里的网页还是整页大小，原生把它往回挪，看起来一动不动；和 Windows 的逐像素穿透是同一份选择器。）
    const HIT = [".lw-actor:not(.lw-gone) .lw-canvas", ".lw-bubble.show", ".lw-think", ".lw-handle", ".lw-sign", ".lw-pill",
      ".lw-toast", ".world-strip:not([hidden])", ".toast", ".notice:not([hidden])"];
    const FULL = ".menu, .sheet, .panel-inline";   // 网页自己的菜单 / 弹窗 / 面板：整页都要能点
    let lastBox = "";
    function syncHitBox() {
      if (down) return;   // 按着的时候不改（拖动中）
      let box = null;
      if (!document.querySelector(FULL)) {
        let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
        for (const el of document.querySelectorAll(HIT.join(","))) {
          const q = el.getBoundingClientRect();
          if (q.width <= 0 || q.height <= 0) continue;
          l = Math.min(l, q.left); t = Math.min(t, q.top); r = Math.max(r, q.right); b = Math.max(b, q.bottom);
        }
        if (r > l && b > t) {
          const pad = 24;   // 气泡的阴影也要在窗口里，不然边上会看到一条切开的阴影
          box = [Math.max(0, Math.floor(l - pad)), Math.max(0, Math.floor(t - pad)), Math.min(innerWidth, Math.ceil(r + pad)), Math.min(innerHeight, Math.ceil(b + pad))];
        }
      }
      const key = box ? box.join(",") : "full";
      if (key === lastBox) return;
      lastBox = key;
      if (box) native.setHitBox(box[0], box[1], box[2], box[3]);
      else native.setHitBox(-1, -1, -1, -1);
    }
    setInterval(syncHitBox, 250);
    window.addEventListener("resize", () => { lastBox = ""; syncHitBox(); });

    // 原生要打开面板（打开 App、点通知）：和 Windows 托盘一样，模拟双击自己的宠物
    on("openPanel", (tab) => {
      const sprite = document.querySelector('.lw-actor[data-kind="me"] .lw-sprite');
      if (!sprite) return;
      lastDbl = 0;
      sprite.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      // 面板元素整块搬进了面板窗口：从元素本身找标签（不管它现在在哪个 document 里）
      if (tab && tab !== "compose") setTimeout(() => {
        (panelEl || document).querySelector(`[role="tab"][data-tab="${tab}"]`)?.click();
      }, 150);
    });
    on("snap", () => snap());
    let panelEl = null;
    const grabPanel = () => { panelEl = document.querySelector(".panel"); };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", grabPanel, { once: true });
    else grabPanel();
  }

  // =====================================================================================================================
  // App 里的完整网页版
  function initApp() {
    // 悬浮的噜噜一打开（网页版的「桌宠小窗」，web/js/ui/petpopup.js 的 pet-open），这里就让位（重新加载 → parked 页）。
    // 网页版自己只在电脑上的标签页里这么做（手机上没有小窗），所以 Android 在这里补上。
    try {
      const bc = new BroadcastChannel("lulupet-petwindow");
      bc.onmessage = (e) => { if (e.data?.type === "pet-open" && !document.body.classList.contains("is-parked")) location.reload(); };
    } catch { /* no BroadcastChannel */ }

    const ready = () => {
      // 有了配对 / 一个人用的设置，原生才会问要不要开悬浮窗
      try { native.setConfigured(!!localStorage.getItem("lulupet.config")); } catch { /* ignore */ }
      tweakParked();
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", ready, { once: true });
    else ready();
  }

  function tweakParked() {
    const card = document.querySelector("#parked .parked-card");
    if (!card) return;
    const title = card.querySelector("h1"), hint = card.querySelector("p.muted");
    if (title) title.textContent = "噜噜正浮在屏幕上";
    if (hint) hint.textContent = "双击噜噜打开面板 · 长按是菜单 · 拖着它挪地方 · 拖到底部「收起」就藏起来";
    const back = document.getElementById("parked-back");
    if (back) {
      back.textContent = "收回到 App 里";
      // 网页版的「收回来」是请小窗自己关掉；Android 直接让原生关掉悬浮窗（这里的页面随后自己接上）
      back.addEventListener("click", (e) => { e.stopImmediatePropagation(); native.setOverlay(false); }, true);
    }
    const hint2 = document.getElementById("parked-hint");
    if (hint2) hint2.textContent = "收回以后，噜噜在 App 里，App 在后台时靠通知提醒你。";
    if (!card.querySelector(".and-row")) {
      const row = document.createElement("div");
      row.className = "and-row";
      const open = document.createElement("button");
      open.type = "button";
      open.className = "btn big";
      open.textContent = "打开面板";
      open.onclick = () => native.openPanel("compose");
      row.append(open);
      card.append(row);
    }
  }

  // ---- 设置页顶上的「Android」一节（设置页常常整页重画，所以盯着它，被冲掉就再放回去） ----
  function renderSection() {
    if (!section) return;
    let st = {};
    try { st = JSON.parse(native.status()) || {}; } catch { st = {}; }
    const line = (t) => { const p = document.createElement("div"); p.className = "set-note and-line"; p.textContent = t; return p; };
    const btn = (t, fn, primary) => { const b = document.createElement("button"); b.type = "button"; b.className = primary ? "pill-btn filled" : "pill-btn"; b.textContent = t; b.onclick = fn; return b; };
    const title = document.createElement("h3"); title.className = "set-title"; title.textContent = "📱 Android";
    const row = document.createElement("div"); row.className = "set-actions and-row";
    const overlayLine = !st.overlayPermission ? "悬浮窗：还没有「显示在其他应用上层」权限。打开后噜噜可以浮在别的 App 上面。"
      : st.overlayOn ? "悬浮窗：开着 ✓（噜噜浮在屏幕上；拖到底部「收起」可以先藏起来）" : "悬浮窗：关着（噜噜只在 App 里）";
    if (st.overlayOn) row.append(btn("收回到 App 里", () => native.setOverlay(false)));
    else row.append(btn("让噜噜浮在其他应用上", () => native.setOverlay(true), true));
    const notifLine = st.notifications ? "通知：已允许 ✓（TA 的消息、叫 TA 喝水会弹通知，可以直接点「马上 / 等会儿」）"
      : "通知：没有允许。允许后，App 在后台时 TA 的消息也会提醒你。";
    if (!st.notifications) row.append(btn("允许通知", () => native.requestNotificationPermission("0")));
    row.append(btn("系统里的 App 设置", () => native.openAppSettings()));

    // 一直在线：开机自动启动（像 Windows 托盘的「开机自动启动」）、电池白名单、各家手机自己的后台设置
    const auto = document.createElement("label"); auto.className = "set-row check-row and-autostart";
    const autoLabel = document.createElement("span"); autoLabel.className = "set-label"; autoLabel.textContent = "开机自动启动（重启手机后噜噜自己回来，不用先打开 App）";
    const autoSwitch = document.createElement("input");
    Object.assign(autoSwitch, { type: "checkbox", className: "switch", checked: !!st.autostart });
    autoSwitch.setAttribute("role", "switch"); autoSwitch.setAttribute("aria-label", "开机自动启动");
    autoSwitch.addEventListener("change", () => native.setAutostart(autoSwitch.checked));
    auto.append(autoLabel, autoSwitch);
    const battery = document.createElement("div"); battery.className = "set-actions and-row";
    const batteryLine = st.batteryExempt ? "电池优化：已关闭 ✓（系统不会为了省电掐断噜噜）"
      : "电池优化：开着。手机可能为了省电在后台掐断噜噜，TA 的消息会收不到。";
    if (!st.batteryExempt) battery.append(btn("让噜噜不受电池优化", () => native.requestBatteryExemption(), true));
    const parts = [title];
    if (st.updateLatest) {
      // 新版本提醒（UpdateCheck.kt，和 Windows 托盘的一样）：浏览器下载新的 APK，覆盖安装
      const up = document.createElement("div"); up.className = "set-actions and-row and-update";
      up.append(btn(`有新版本 v${st.updateLatest} · 去下载`, () => native.openUpdate(), true));
      parts.push(up, line("下载完点开 APK 安装，覆盖旧版本；配对和聊天记录都在。"));
    }
    parts.push(line(overlayLine), line(notifLine),
      line("后台：「噜噜在线中」的常驻通知让连接一直在；想完全退出，点那条通知上的「退出」。"), row, auto, line(batteryLine));
    if (st.oemSteps) {
      battery.append(btn(`打开${st.oemBrand}的后台设置`, () => native.openOemSettings()));
      parts.push(line(`${st.oemSteps}`));
    }
    if (battery.childElementCount) parts.push(battery);
    section.replaceChildren(...parts);
  }
  function watchSettings() {
    const pane = document.getElementById("tab-settings");
    if (!pane) return;
    // 悬浮窗的面板里：「极简模式」（电脑上班用，没有宠物）和「小窗」（桌宠小窗的背景；悬浮窗永远透明）用不上
    const HIDE_IN_PET = ["极简模式", "小窗"];
    const tidy = () => {
      if (role !== "pet") return;
      for (const t of pane.querySelectorAll(".set-section > .set-title")) {
        if (HIDE_IN_PET.includes(t.textContent.trim())) t.parentElement.style.display = "none";
      }
    };
    const put = () => {
      tidy();
      if (!pane.firstElementChild || (section && section.parentNode === pane && pane.firstElementChild === section)) return;
      if (!section) { section = document.createElement("section"); section.className = "set-section and-section"; }
      renderSection();
      pane.prepend(section);
    };
    new MutationObserver(put).observe(pane, { childList: true });
    put();
  }
})();
