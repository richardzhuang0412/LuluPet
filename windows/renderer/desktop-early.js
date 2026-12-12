// 早期桌面桥接脚本（在官方 web/js/app.js 之前执行）
// 职责：
// 1. 接管 window.moveTo / window.resizeTo，通过 Electron IPC 原子更新无边框透明窗位置与大小
// 2. 实现逐像素透明鼠标穿透（仅宠物不透明像素、气泡、按钮、缩放角捕获鼠标，其余透明区域直接穿透到桌面）
// 3. 监听窗口模式变化（首次设置卡片 / 透明桌宠 / 极简面板）并动态切换 Electron 窗口形态
// 4. 为 Windows 双人使用增强配对码生成按钮、Firebase 教程入口及独立城市/模式设置（无需依赖 Mac）
// 5. 桥接系统托盘与全局快捷键事件

(function initLuluWindowsDesktop() {
  const api = window.luluDesktop;
  if (!api || !api.isDesktop) return;

  const PAIR_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

  // 生成官方规范的 24 位无歧义配对码（与 Sources/LuluCore/PairCode.swift 完全一致）
  function generatePairCode() {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    let out = "";
    for (let i = 0; i < 24; i++) out += PAIR_ALPHABET[bytes[i] % PAIR_ALPHABET.length];
    return out;
  }

  // 默认跳过浏览器首次运行的「完整宠物 / 极简模式」弹窗，直接进入透明桌宠模式
  try {
    if (!localStorage.getItem("lulupet.minimal")) {
      localStorage.setItem("lulupet.minimal", JSON.stringify({ on: false, discreet: false, hideBody: false }));
    }
    // 禁用旧版壁纸背景设置，防止出现不透明底色
    localStorage.setItem("lulupet.backdrop", JSON.stringify({ kind: "solid", color: "transparent", fit: "cover" }));
    // 根据是否启用极简模式动态同步 URL 参数，避免 app.js 在极简模式下误将 ?window=pet 当成浏览器旧小窗关闭
    const miniObj = JSON.parse(localStorage.getItem("lulupet.minimal") || "{}");
    const sp = new URLSearchParams(location.search);
    if (miniObj && miniObj.on === true && sp.get("window") === "pet") {
      history.replaceState(null, "", "/");
    } else if ((!miniObj || !miniObj.on) && sp.get("window") !== "pet") {
      history.replaceState(null, "", "/?window=pet");
    }
  } catch {}

  // 若通过「本地双宠体验.bat」启动，自动写入演示配对配置并设置默认起始偏移
  if (api.demoConfig && api.demoConfig.databaseURL && api.demoConfig.pairCode && api.demoConfig.seat) {
    try {
      // --demo-code=R1-… → 噜噜中转配对：--demo-db 是本地中转（relay/node/server.mjs --mode hosted），写进开发用的
      // lulupet.devRelayURL（只认 http://127.0.0.1 / localhost），配置里不存地址。
      const hosted = /^R1/i.test(String(api.demoConfig.pairCode).replace(/[\s-]/g, ""));
      const cfg = hosted
        ? { server: "hosted", pairCode: api.demoConfig.pairCode, seat: api.demoConfig.seat }
        : { databaseURL: api.demoConfig.databaseURL, pairCode: api.demoConfig.pairCode, seat: api.demoConfig.seat };
      if (hosted) localStorage.setItem("lulupet.devRelayURL", api.demoConfig.databaseURL);
      localStorage.setItem("lulupet.config", JSON.stringify(cfg));
      localStorage.setItem("lulupet.minimal", JSON.stringify({ on: false, discreet: false, hideBody: false }));
      if (!localStorage.getItem("lulupet.winIdentity")) {
        localStorage.setItem(
          "lulupet.winIdentity",
          JSON.stringify({
            character: api.demoConfig.seat,
            mode: api.demoConfig.mode || "couple",
            place:
              api.demoConfig.seat === "lulu"
                ? { name: "上海", admin: "上海市", country: "中国", latitude: 31.23, longitude: 121.47, timezone: "Asia/Shanghai" }
                : { name: "北京", admin: "北京市", country: "中国", latitude: 39.9, longitude: 116.4, timezone: "Asia/Shanghai" },
          })
        );
      }
      // 首次演示时按偏移摆好两只宠物的位置，避免完全重叠
      if (!localStorage.getItem("lulupet.petWindow") && api.demoConfig.posOffsetX) {
        const wa = api.getWorkAreaSync();
        const x = Math.max(wa.left + 12, Math.min(wa.left + wa.width - 220 - 28 + api.demoConfig.posOffsetX, wa.left + wa.width - 220));
        const y = Math.max(wa.top + 12, wa.top + wa.height - 250 - 12);
        localStorage.setItem("lulupet.petWindow", JSON.stringify({ x, y }));
      }
    } catch (e) {
      console.warn("[desktop] 写入演示配置失败:", e);
    }
  }

  // ---- 托盘「隐藏桌宠」= 网页里的「页面看不见」 ----
  // 窗口开了 backgroundThrottling: false，Chromium 就一直报告页面可见，即使窗口被 hide()。网页靠 document.hidden
  // 判断宠物在不在屏幕上（桌宠藏起来时才弹系统通知、刷新天气等），所以把托盘隐藏的状态接到这里。
  let petHiddenByTray = !!api.petHidden;
  try {
    const realHidden = Object.getOwnPropertyDescriptor(Document.prototype, "hidden");
    const realState = Object.getOwnPropertyDescriptor(Document.prototype, "visibilityState");
    Object.defineProperty(Document.prototype, "hidden", {
      configurable: true, enumerable: true,
      get() { return petHiddenByTray || realHidden.get.call(this); },
    });
    Object.defineProperty(Document.prototype, "visibilityState", {
      configurable: true, enumerable: true,
      get() { return petHiddenByTray ? "hidden" : realState.get.call(this); },
    });
  } catch (e) {
    console.warn("[desktop] 无法接管页面可见性:", e);
  }
  function setPetHiddenByTray(hidden) {
    if (petHiddenByTray === !!hidden) return;
    petHiddenByTray = !!hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  }

  // ---- 系统通知 ----
  // 全部由主进程弹（web/js/ui/notify.js → luluDesktop.notify → windows/notify.js）：网页自己弹的通知（Service Worker 的
  // showNotification 或 new Notification）在 Electron / Windows 上点了不会回到页面，按钮也没有。

  // ---- 1. 原子批处理 window.resizeTo + window.moveTo ----
  let pendingBounds = null;
  let flushScheduled = false;

  function scheduleBoundsFlush() {
    if (flushScheduled) return;
    flushScheduled = true;
    queueMicrotask(() => {
      flushScheduled = false;
      if (!pendingBounds) return;
      const b = pendingBounds;
      pendingBounds = null;
      api.setBounds(b);
    });
  }

  window.resizeTo = function desktopResizeTo(width, height) {
    if (!Number.isFinite(width) || !Number.isFinite(height)) return;
    pendingBounds = pendingBounds || {};
    pendingBounds.width = Math.round(width);
    pendingBounds.height = Math.round(height);
    scheduleBoundsFlush();
  };

  window.moveTo = function desktopMoveTo(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    pendingBounds = pendingBounds || {};
    pendingBounds.x = Math.round(x);
    pendingBounds.y = Math.round(y);
    scheduleBoundsFlush();
  };

  // ---- 2. 主进程原生 DIP 坐标穿透区域同步（零高分屏 DPI 偏移） ----
  // null：每次页面加载都要把当前形态告诉主进程一次。主进程的模式跨页面重载保留——首次设置保存后页面重载，
  // 若这里默认 "pet"，就不会再通知主进程，它停在 "setup"：桌宠不穿透、不置顶、出现在任务栏（直到重启）。
  let currentWinMode = null;
  let pointerPressed = false;
  let lastHitPayloadJson = "";

  // 始终捕获鼠标事件的 UI 选择器（宠物画布、气泡、缩放角、状态条、提示框等）
  const HIT_REGION_SELECTORS = [
    ".lw-actor:not(.lw-gone) .lw-canvas",
    ".lw-bubble.show",
    ".lw-think.peek",
    ".lw-handle",
    ".world-strip:not([hidden])",
    ".lw-sign",
    ".lw-pill",
    ".titlebar .conn:not(:empty)",
    ".titlebar .update:not([hidden])",
    ".toast",
    ".lw-toast",
    ".notice:not([hidden])",
  ];

  // Linux 窗口形状要包进去的「只看得见、不用点」的东西（都在宠物旁边）
  const VISUAL_SELECTORS = ".lw-fx *, .lw-zzz, .lw-shadow, .lw-think, .lw-sign, .lw-loading-note";

  function toRectObj(r, pad = 0) {
    if (!r || r.width <= 0 || r.height <= 0) return null;
    return {
      left: Math.round(r.left - pad),
      top: Math.round(r.top - pad),
      right: Math.round(r.right + pad),
      bottom: Math.round(r.bottom + pad),
    };
  }

  function syncHitRegions(force = false) {
    if (currentWinMode !== "pet") {
      const payload = { regions: [], toolsRect: null, forceSolid: true };
      const j = JSON.stringify(payload);
      if (force || j !== lastHitPayloadJson) {
        lastHitPayloadJson = j;
        api.updateHitRegions(payload);
      }
      return;
    }

    const forceSolid = pointerPressed || !!document.querySelector(".menu, .sheet, .panel-inline");
    const regions = [];
    for (const sel of HIT_REGION_SELECTORS) {
      const nodes = document.querySelectorAll(sel);
      for (const el of nodes) {
        const pad = el.classList.contains("lw-handle") ? 10 : el.classList.contains("lw-canvas") ? 2 : 4;
        const rect = toRectObj(el.getBoundingClientRect(), pad);
        if (rect) regions.push(rect);
      }
    }

    const toolsEl = document.querySelector(".world-tools");
    const toolsRect = toolsEl ? toRectObj(toolsEl.getBoundingClientRect(), 10) : null;

    const payload = { regions, toolsRect, forceSolid };
    // Linux：窗口形状只画形状里面的像素（windows/linux.js），所以特效（爱心、zzz、屁、影子…）也要报上去
    if (api.platform === "linux") {
      const visuals = [];
      for (const el of document.querySelectorAll(VISUAL_SELECTORS)) {
        const rect = toRectObj(el.getBoundingClientRect(), 6);
        if (rect) visuals.push(rect);
      }
      payload.visuals = visuals;
    }
    const j = JSON.stringify(payload);
    if (force || j !== lastHitPayloadJson) {
      lastHitPayloadJson = j;
      api.updateHitRegions(payload);
    }
  }

  window.addEventListener(
    "pointerdown",
    () => {
      pointerPressed = true;
      syncHitRegions(true);
    },
    true
  );

  const releasePointer = () => {
    if (!pointerPressed) return;
    pointerPressed = false;
    syncHitRegions(true);
  };
  window.addEventListener("pointerup", releasePointer, true);
  window.addEventListener("pointercancel", releasePointer, true);
  window.addEventListener("blur", releasePointer);
  window.addEventListener("resize", () => syncHitRegions(false));
  setInterval(() => syncHitRegions(false), 200);

  // ---- 3. 窗口模式自动切换 & 自定义设置卡片标题栏 ----
  function ensureCardTitlebar() {
    if (document.getElementById("win-card-bar")) return;
    const bar = document.createElement("div");
    bar.id = "win-card-bar";
    bar.className = "win-card-bar";
    bar.innerHTML =
      `<div class="win-card-title"><span>🍊</span><span>噜噜桌宠 · ${api.platform === "linux" ? "Linux" : "Windows"} 透明桌面版</span></div>` +
      '<div class="win-card-actions">' +
      '<button type="button" class="win-card-btn" data-act="minimize" title="最小化">─</button>' +
      '<button type="button" class="win-card-btn close" data-act="close" title="关闭">✕</button>' +
      "</div>";
    bar.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-act]");
      if (!btn) return;
      api.windowControl(btn.dataset.act);
    });
    document.body.prepend(bar);
  }

  function syncWindowMode() {
    const body = document.body;
    if (!body) return;
    const isSetup = body.classList.contains("first-run") || body.classList.contains("choosing");
    const miniEl = document.getElementById("minimal-view");
    const isMinimal = !!(miniEl && !miniEl.hidden && body.classList.contains("minimal"));
    body.classList.toggle("win-minimal", isMinimal);

    const nextMode = isSetup ? "setup" : isMinimal ? "minimal" : "pet";
    if (nextMode !== currentWinMode) {
      currentWinMode = nextMode;
      api.setWindowMode(nextMode);
      if (nextMode === "pet") {
        syncHitRegions(true);
      } else {
        ensureCardTitlebar();
        syncHitRegions(true);
      }
    } else if (nextMode === "setup" || nextMode === "minimal") {
      ensureCardTitlebar();
    }
  }

  // ---- 4. 增强「连接设置」表单（配对码一键生成、复制、教程入口） ----
  function enhanceSetupForm(root) {
    if (!root) return;
    const setups = root.querySelectorAll ? root.querySelectorAll(".setup") : [];
    for (const box of setups) {
      if (box.dataset.winEnhanced === "1") continue;
      box.dataset.winEnhanced = "1";

      // 替换 Mac 相关提示文案为 Windows/跨平台通用提示
      const intro = box.querySelector("p.muted");
      if (intro && intro.textContent.includes("Mac")) {
        intro.textContent = "支持 Windows、Linux、Mac 和网页版 / iPhone 互通。两个人填同一个 Firebase 数据库地址和配对码，各自选不同座位即可。";
      }

      // 在配对码输入框下方添加「生成 24 位配对码」「复制配对码」按钮
      const codeInput = box.querySelector("#code");
      if (codeInput && codeInput.parentElement) {
        const tools = document.createElement("div");
        tools.className = "win-code-tools";

        const genBtn = document.createElement("button");
        genBtn.type = "button";
        genBtn.className = "pill-btn";
        genBtn.textContent = "🎲 生成 24 位配对码";
        genBtn.onclick = () => {
          codeInput.value = generatePairCode();
          codeInput.dispatchEvent(new Event("input", { bubbles: true }));
          codeInput.focus();
          codeInput.select();
        };

        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "pill-btn";
        copyBtn.textContent = "📋 复制配对码";
        copyBtn.onclick = async () => {
          const val = codeInput.value.trim();
          if (!val) return;
          try {
            // 桌面版的网页没有剪贴板权限：走主进程（preload copyText）
            if (!(await window.luluDesktop?.copyText?.(val))) throw new Error("copy refused");
            copyBtn.textContent = "已复制 ✓";
            setTimeout(() => { copyBtn.textContent = "📋 复制配对码"; }, 1800);
          } catch {}
        };

        tools.append(genBtn, copyBtn);
        codeInput.insertAdjacentElement("afterend", tools);
      }

      // 顶部插入 Firebase 免费配置教程引导条
      const guide = document.createElement("div");
      guide.className = "win-guide-bar";
      guide.innerHTML = '<span>还没有 Firebase 数据库？免费 5 分钟建好，数据完全在你们自己手里</span>';
      const guideBtn = document.createElement("button");
      guideBtn.type = "button";
      guideBtn.className = "pill-btn filled";
      guideBtn.textContent = "📖 看教程";
      guideBtn.onclick = () => api.openFirebaseGuide();
      guide.append(guideBtn);
      const h2 = box.querySelector("h2");
      if (h2) h2.insertAdjacentElement("afterend", guide);
      else box.prepend(guide);
      // 只在选了「高级：自己的 Firebase」时显示（噜噜中转不用建数据库；没有服务器选项的旧表单照旧显示）
      const syncGuide = () => {
        const picked = box.querySelector('input[name="server"]:checked');
        guide.style.display = picked && picked.value !== "firebase" ? "none" : "";
      };
      box.addEventListener("change", syncGuide);
      syncGuide();
    }

    // 修正座位提示语
    // 自己的 Firebase：问题和说明都提 Mac；噜噜中转：问题已经是「我坐哪一边？」，说明还是「家里有 Mac 的话…」。两种都换成同一句。
    const seatQ = root.querySelector?.(".seat-q");
    if (seatQ) {
      if (seatQ.textContent.includes("Mac")) seatQ.textContent = "你坐哪一边？（噜噜 / 噜妹）";
      const hint = seatQ.nextElementSibling;
      const line = "两个人选不同的座位即可（情侣模式一人噜噜、一人噜妹）。如已有 Mac 在用，请选同一边。";
      // 换过的句子也带「Mac」：只在不一样时写，免得 MutationObserver 一直触发自己
      if (hint && hint.classList.contains("muted") && hint.textContent.includes("Mac") && hint.textContent !== line) {
        hint.textContent = line;
      }
    }
  }

  // ---- 5. 为 Windows 用户在设置面板「我」板块补充「角色 / 模式 / 天气城市」配置 ----
  function loadWinIdentity() {
    try { return JSON.parse(localStorage.getItem("lulupet.winIdentity") || "null") || {}; } catch { return {}; }
  }
  function saveWinIdentity(next) {
    localStorage.setItem("lulupet.winIdentity", JSON.stringify(next));
  }
  // 这个座位上有没有 Mac（desktop-seat.js 发现后记在 lulupet.winSeatMac，键的写法和 seatKey() 一致）。
  // 有 Mac 时角色 / 模式 / 城市跟着 Mac，Windows 这里不给改。
  // 一个人用（没有配对，web/js/core/solo.js）：lulupet.config = {server: "solo", character}
  function isSoloConfig() {
    try { return JSON.parse(localStorage.getItem("lulupet.config") || "null")?.server === "solo"; } catch { return false; }
  }
  function seatHasMac() {
    try {
      const cfg = JSON.parse(localStorage.getItem("lulupet.config") || "null");
      const seen = JSON.parse(localStorage.getItem("lulupet.winSeatMac") || "null");
      if (!cfg || !cfg.pairCode || !cfg.seat || !seen) return false;
      return seen.key === `${cfg.seat}@${cfg.pairCode}@${cfg.databaseURL ?? ""}`;
    } catch { return false; }
  }

  function enhanceSettingsDocument(doc) {
    if (!doc) return;
    enhanceSetupForm(doc);
    const sections = doc.querySelectorAll(".set-section");
    for (const sec of sections) {
      const title = sec.querySelector(".set-title");
      if (!title) continue;

      // 隐藏浏览器壁纸伪装板块（Windows 已是原生逐像素透明）
      if (title.textContent === "窗口" || title.textContent === "小窗") {
        sec.style.display = "none";
        continue;
      }

      // 增强「我」板块：允许在 Windows 上直接设置城市、模式（情侣/朋友）与角色
      if (title.textContent === "我" && sec.dataset.winProfileAdded !== "1") {
        sec.dataset.winProfileAdded = "1";
        // 一个人用：「我」由网页自己管（角色直接写进 config，没有 TA，也就没有关系模式 / 给 TA 看的城市）
        if (isSoloConfig()) continue;
        const noteEl = sec.querySelector(".set-note");
        if (seatHasMac()) {
          if (noteEl) noteEl.textContent = "这个座位上有 Mac：角色、关系模式和城市跟着 Mac 走，要改请在 Mac 上改。";
          continue;
        }
        if (noteEl) {
          noteEl.textContent = "这个座位上没有 Mac，可以在下面设置角色、关系模式和城市（显示双方天气、下雨撑伞），保存后自动同步给 TA。";
        }

        const id = loadWinIdentity();
        const box = doc.createElement("div");
        box.className = "win-profile-box";

        // 角色（噜噜 / 噜妹）
        const charRow = doc.createElement("div");
        charRow.className = "set-row";
        charRow.innerHTML = '<span class="set-label">角色</span>';
        const charSeg = doc.createElement("div");
        charSeg.className = "segmented";
        let curChar = id.character;
        if (curChar !== "lulu" && curChar !== "lumei") {
          try { curChar = JSON.parse(localStorage.getItem("lulupet.config") || "null")?.seat; } catch {}
        }
        for (const opt of [{ v: "lulu", l: "噜噜" }, { v: "lumei", l: "噜妹" }]) {
          const b = doc.createElement("button");
          b.type = "button";
          b.className = "seg";
          b.setAttribute("aria-checked", String(curChar === opt.v));
          b.textContent = opt.l;
          b.onclick = () => {
            const cur = loadWinIdentity();
            saveWinIdentity({ ...cur, character: opt.v });
            location.reload();
          };
          charSeg.append(b);
        }
        charRow.append(charSeg);

        // 模式选择（情侣 / 朋友）
        const modeRow = doc.createElement("div");
        modeRow.className = "set-row";
        modeRow.innerHTML = '<span class="set-label">关系模式</span>';
        const modeSeg = doc.createElement("div");
        modeSeg.className = "segmented";
        const curMode = id.mode || "couple";
        for (const opt of [{ v: "couple", l: "情侣" }, { v: "friend", l: "朋友" }]) {
          const b = doc.createElement("button");
          b.type = "button";
          b.className = "seg";
          b.setAttribute("aria-checked", String(curMode === opt.v));
          b.textContent = opt.l;
          b.onclick = () => {
            const cur = loadWinIdentity();
            saveWinIdentity({ ...cur, mode: opt.v });
            location.reload();
          };
          modeSeg.append(b);
        }
        modeRow.append(modeSeg);

        // 城市搜索（Open-Meteo Geocoding）
        const cityRow = doc.createElement("div");
        cityRow.className = "win-city-row";
        const cityInput = doc.createElement("input");
        cityInput.type = "text";
        cityInput.placeholder = id.place?.name ? `当前：${id.place.name}（输入城市名搜索更改）` : "输入城市名（如：北京 / 上海 / 东京）";
        const searchBtn = doc.createElement("button");
        searchBtn.type = "button";
        searchBtn.className = "pill-btn filled";
        searchBtn.textContent = "搜索城市";
        const results = doc.createElement("div");
        results.className = "win-city-results";

        const doSearch = async () => {
          const q = cityInput.value.trim();
          if (!q) return;
          searchBtn.disabled = true;
          results.innerHTML = '<div class="set-note">正在搜索城市…</div>';
          try {
            const res = await fetch(
              `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=5&language=zh&format=json`
            );
            const data = await res.json();
            const list = data?.results || [];
            results.innerHTML = "";
            if (!list.length) {
              results.innerHTML = '<div class="set-note">没找到这个城市，试试换个写法或拼音</div>';
              return;
            }
            for (const item of list) {
              const btn = doc.createElement("button");
              btn.type = "button";
              btn.className = "win-city-item";
              const label = [item.name, item.admin1, item.country].filter(Boolean).join(" · ");
              btn.textContent = `📍 ${label}`;
              btn.onclick = () => {
                const cur = loadWinIdentity();
                saveWinIdentity({
                  ...cur,
                  place: {
                    name: item.name,
                    admin: item.admin1 || undefined,
                    country: item.country || undefined,
                    latitude: Math.round(item.latitude * 100) / 100,
                    longitude: Math.round(item.longitude * 100) / 100,
                    timezone: item.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai",
                  },
                });
                location.reload();
              };
              results.append(btn);
            }
          } catch {
            results.innerHTML = '<div class="set-note bad">搜索失败，请检查网络连接</div>';
          } finally {
            searchBtn.disabled = false;
          }
        };

        searchBtn.onclick = doSearch;
        cityInput.addEventListener("keydown", (e) => {
          if (e.key === "Enter") { e.preventDefault(); doSearch(); }
        });

        cityRow.append(cityInput, searchBtn);
        box.append(charRow, modeRow, cityRow, results);
        sec.append(box);
      }
    }
  }

  // 为传话弹窗提供即时操作反馈（避免等待远端在线检测或对方离线/冷却期间看起来「点完没反应」）
  function showPanelToast(doc, text, ms = 2400) {
    try {
      const host = doc.getElementById("toasts");
      if (!host) return;
      host.querySelector(".toast.win-send-toast")?.remove();
      const t = doc.createElement("div");
      t.className = "toast win-send-toast";
      t.textContent = text;
      host.append(t);
      setTimeout(() => {
        t.classList.add("out");
        setTimeout(() => t.remove(), 350);
      }, ms);
    } catch {}
  }

  function isPartnerCurrentlyOnline() {
    const line = document.getElementById("ta-line")?.textContent || "";
    return line.includes("在线") || line.includes("专注") || line.includes("勿扰");
  }

  function isPartnerNeverPaired() {
    const line = document.getElementById("ta-line")?.textContent || "";
    return line.includes("还没上线过") || line.includes("等 TA");
  }

  function attachComposeFeedback(doc) {
    if (!doc || doc.body?.dataset.winFeedbackBound === "1") return;
    if (doc.body) doc.body.dataset.winFeedbackBound = "1";

    doc.addEventListener(
      "click",
      (e) => {
        const stickerBtn = e.target?.closest?.(".compose .sticker");
        if (stickerBtn) {
          const label = stickerBtn.querySelector(".sticker-label")?.textContent?.trim() || "表情";
          const online = isPartnerCurrentlyOnline();
          const never = isPartnerNeverPaired();
          showPanelToast(
            doc,
            online
              ? `正在送出表情「${label}」✓`
              : never
                ? `「${label}」已存好（TA 配对后就能收到）✓`
                : `「${label}」已留言（TA 离线，上线后自动补收）✓`,
            2600
          );
          return;
        }

        const sendBtn = e.target?.closest?.(".compose button.send");
        if (sendBtn && !sendBtn.disabled) {
          const online = isPartnerCurrentlyOnline();
          const never = isPartnerNeverPaired();
          showPanelToast(
            doc,
            online
              ? "消息已交给宠物送去啦 ✓"
              : never
                ? "消息已存好（TA 配对后就能收到）✓"
                : "消息已留言（TA 离线，上线后自动补收）✓",
            2600
          );
          return;
        }

        const actBtn = e.target?.closest?.(".compose button.mini-act");
        if (actBtn) {
          const text = actBtn.textContent?.trim() || "";
          if (text.includes("偷看")) return;
          const online = isPartnerCurrentlyOnline();
          if (!online) {
            showPanelToast(doc, "TA 当前离线（文字和表情可留言，爱心/提醒/串门需等 TA 在线）", 3200);
          } else {
            showPanelToast(doc, `已发出「${text}」✓`, 2200);
          }
        }
      },
      true
    );

    doc.addEventListener(
      "keydown",
      (e) => {
        if (
          e.key === "Enter" &&
          !e.shiftKey &&
          !e.isComposing &&
          e.keyCode !== 229 &&
          e.target?.classList?.contains("compose-text") &&
          e.target.value.trim()
        ) {
          const online = isPartnerCurrentlyOnline();
          const never = isPartnerNeverPaired();
          showPanelToast(
            doc,
            online
              ? "消息已交给宠物送去啦 ✓"
              : never
                ? "消息已存好（TA 配对后就能收到）✓"
                : "消息已留言（TA 离线，上线后自动补收）✓",
            2600
          );
        }
      },
      true
    );
  }

  // 劫持 window.open，以便在面板弹窗打开后也能对其中的「设置」与「连接」表单自动应用 Windows 增强
  const origOpen = window.open.bind(window);
  window.open = function desktopWindowOpen(url, name, features) {
    const child = origOpen(url, name, features);
    if (child && name === "lulu-panel") {
      try { window.__luluPanelDoc = child.document; } catch {}
      child.addEventListener("pagehide", () => { window.__luluPanelDoc = null; }, { once: true });
      setTimeout(() => {
        try {
          if (!child.closed && child.document) {
            window.__luluPanelDoc = child.document;
            // 向面板弹窗注入配套样式
            const link = child.document.createElement("link");
            link.rel = "stylesheet";
            link.href = new URL("/desktop-bridge/desktop.css", location.href).href;
            child.document.head.append(link);
            // 绑定传话即时反馈提示
            attachComposeFeedback(child.document);
            // 监听弹窗内 DOM 变化，切到设置页时自动挂载城市与模式选择器
            const mo = new child.MutationObserver(() => enhanceSettingsDocument(child.document));
            mo.observe(child.document.body, { childList: true, subtree: true });
            enhanceSettingsDocument(child.document);
          }
        } catch {}
      }, 60);
    }
    return child;
  };

  // ---- 6. 同步托盘状态 & 响应托盘/全局热键指令 ----
  function startObservers() {
    syncWindowMode();
    enhanceSetupForm(document);

    const bodyObs = new MutationObserver(() => {
      syncWindowMode();
      enhanceSetupForm(document);
      syncHitRegions(false);
    });
    bodyObs.observe(document.body, { attributes: true, attributeFilter: ["class"], childList: true, subtree: true });

    // 定期同步标题栏 TA 状态与未读数到 Windows 系统托盘
    setInterval(() => {
      const taText = document.getElementById("ta-line")?.textContent?.trim() || "";
      const title = document.title || "";
      const m = /^\((\d+)\)/.exec(title);
      api.updateTray({
        partnerLine: taText,
        unread: m ? Number(m[1]) : 0,
        solo: isSoloConfig(),   // 一个人用：托盘里不放传话 / 去找 TA / 偷看 TA
      });
    }, 4000);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startObservers, { once: true });
  } else {
    startObservers();
  }

  // 托盘与全局热键动作路由
  api.onAction((payload) => {
    if (!payload) return;
    if (payload.type === "petVisibility") {
      setPetHiddenByTray(payload.hidden);
      return;
    }
    if (payload.type === "hoverTools") {
      document.body.classList.toggle("win-pet-hover", !!payload.visible);
      return;
    }
    if (payload.type === "openCompose") {
      const btn = document.getElementById("compose-btn");
      if (btn && !btn.hidden) btn.click();
      else document.querySelector('.lw-actor[data-kind="me"] .lw-sprite')?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    } else if (payload.type === "openPanel" && payload.sheet === "feedback" && typeof window.__luluOpenFeedback === "function") {
      // 托盘「💬 意见反馈…」：面板开在设置页，上面盖着意见反馈（web/js/ui/feedback.js）
      window.__luluOpenFeedback();
    } else if (payload.type === "openPanel" && payload.sheet === "wardrobe" && typeof window.__luluOpenWardrobe === "function") {
      // 托盘「👗 造型衣橱…」（v0.30）：面板开在设置页，上面盖着造型衣橱（web/js/ui/wardrobe.js）
      window.__luluOpenWardrobe();
    } else if (payload.type === "openPanel") {
      // 模拟双击宠物打开面板，并切换到指定标签页
      document.querySelector('.lw-actor[data-kind="me"] .lw-sprite')?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      if (payload.tab && payload.tab !== "compose") {
        setTimeout(() => {
          const tabBtn =
            document.querySelector(`[role="tab"][data-tab="${payload.tab}"]`) ||
            window.__luluPanelDoc?.querySelector(`[role="tab"][data-tab="${payload.tab}"]`);
          tabBtn?.click();
        }, 120);
      }
    } else if (payload.type === "visit") {
      if (!window.__luluDesktopMenuHooks?.triggerByLabel?.("去找TA")) window.__luluAct?.("visit");
    } else if (payload.type === "peek") {
      if (!window.__luluDesktopMenuHooks?.triggerByLabel?.("偷看 TA")) window.__luluAct?.("peek");   // no menu opened yet: the hook has no items
    } else if (payload.type === "placeCorner") {
      const wa = api.getWorkAreaSync();
      const b = api.getBoundsSync();
      const x = Math.round(wa.left + wa.width - b.width - 24);
      const y = Math.round(wa.top + wa.height - b.height - 8);
      api.setBounds({ x, y, width: b.width, height: b.height });
      try { localStorage.setItem("lulupet.petWindow", JSON.stringify({ x, y })); } catch {}
    } else if (payload.type === "prefsChanged") {
      window.dispatchEvent(new CustomEvent("lulu-desktop-prefs", { detail: payload.prefs }));
    }
  });
})();
