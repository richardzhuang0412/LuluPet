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
      const cfg = {
        databaseURL: api.demoConfig.databaseURL,
        pairCode: api.demoConfig.pairCode,
        seat: api.demoConfig.seat,
      };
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

  // ---- 2. 逐像素透明鼠标穿透引擎 ----
  let currentWinMode = "pet";
  let lastIgnore = null;
  let pointerPressed = false;
  let hoverClearTimer = 0;

  // 始终捕获鼠标事件的 UI 选择器（气泡、按钮、菜单、弹窗、缩放角、状态提示等）
  const SOLID_UI_SELECTOR = [
    ".lw-bubble.show",
    ".lw-think.peek",
    ".lw-handle",
    ".world-tools",
    ".world-strip:not([hidden])",
    ".lw-sign",
    ".lw-pill",
    ".titlebar .conn:not(:empty)",
    ".titlebar .update:not([hidden])",
    ".menu",
    ".sheet",
    ".toast",
    ".lw-toast",
    ".notice:not([hidden])",
  ].join(",");

  function setClickThrough(ignore) {
    const want = currentWinMode === "pet" && !pointerPressed && !!ignore;
    if (want === lastIgnore) return;
    lastIgnore = want;
    api.setIgnoreMouseEvents(want, { forward: true });
  }

  // 采样 canvas 指定坐标周边 5x5 像素的透明度，确保边缘描边也能顺手点中
  function isCanvasOpaqueAt(canvas, clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return false;
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const cx = Math.floor((clientX - rect.left) * scaleX);
    const cy = Math.floor((clientY - rect.top) * scaleY);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return true;
    try {
      const r = 4;
      const sx = Math.max(0, cx - r);
      const sy = Math.max(0, cy - r);
      const sw = Math.min(canvas.width - sx, r * 2 + 1);
      const sh = Math.min(canvas.height - sy, r * 2 + 1);
      if (sw <= 0 || sh <= 0) return false;
      const data = ctx.getImageData(sx, sy, sw, sh).data;
      for (let i = 3; i < data.length; i += 4) {
        if (data[i] > 14) return true;
      }
      return false;
    } catch {
      return true;
    }
  }

  function hitTestDesktop(clientX, clientY) {
    if (currentWinMode !== "pet" || pointerPressed) return true;
    if (document.querySelector(".menu, .sheet, .panel-inline")) return true;

    // 当右上角 💬/🍊 悬停按钮可见时，适当扩大其命中区，方便鼠标顺手移过去点击
    if (document.body.classList.contains("win-pet-hover")) {
      const tools = document.querySelector(".world-tools");
      if (tools) {
        const r = tools.getBoundingClientRect();
        if (r.width > 0 && clientX >= r.left - 10 && clientX <= r.right + 10 && clientY >= r.top - 10 && clientY <= r.bottom + 10) {
          return true;
        }
      }
    }

    const els = document.elementsFromPoint(clientX, clientY);
    for (const el of els) {
      if (el.matches && el.matches(SOLID_UI_SELECTOR)) return true;
      if (el.closest && el.closest(SOLID_UI_SELECTOR)) return true;
      if (el.classList && el.classList.contains("lw-canvas")) {
        if (isCanvasOpaqueAt(el, clientX, clientY)) return true;
      }
    }
    return false;
  }

  function updatePetHoverUI(hit) {
    if (currentWinMode !== "pet") return;
    if (hit) {
      clearTimeout(hoverClearTimer);
      document.body.classList.add("win-pet-hover");
    } else {
      clearTimeout(hoverClearTimer);
      hoverClearTimer = setTimeout(() => {
        document.body.classList.remove("win-pet-hover");
      }, 1400);
    }
  }

  window.addEventListener(
    "mousemove",
    (e) => {
      if (currentWinMode !== "pet") {
        setClickThrough(false);
        return;
      }
      const hit = hitTestDesktop(e.clientX, e.clientY);
      setClickThrough(!hit);
      updatePetHoverUI(hit);
    },
    { passive: true }
  );

  window.addEventListener(
    "pointerdown",
    () => {
      pointerPressed = true;
      setClickThrough(false);
    },
    true
  );

  const releasePointer = () => {
    pointerPressed = false;
  };
  window.addEventListener("pointerup", releasePointer, true);
  window.addEventListener("pointercancel", releasePointer, true);
  window.addEventListener("blur", () => {
    pointerPressed = false;
    document.body.classList.remove("win-pet-hover");
    if (currentWinMode === "pet") setClickThrough(true);
  });

  // ---- 3. 窗口模式自动切换 & 自定义设置卡片标题栏 ----
  function ensureCardTitlebar() {
    if (document.getElementById("win-card-bar")) return;
    const bar = document.createElement("div");
    bar.id = "win-card-bar";
    bar.className = "win-card-bar";
    bar.innerHTML =
      '<div class="win-card-title"><span>🍊</span><span>噜噜桌宠 · Windows 透明桌面版</span></div>' +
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
        setClickThrough(true);
      } else {
        ensureCardTitlebar();
        setClickThrough(false);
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
        intro.textContent = "支持 Windows ↔ Windows、Windows ↔ Mac 及 iPhone 跨设备互通。两个人填同一个 Firebase 数据库地址和配对码，各自选不同座位即可。";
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
            await navigator.clipboard.writeText(val);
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
    }

    // 修正座位提示语
    const seatQ = root.querySelector?.(".seat-q");
    if (seatQ && seatQ.textContent.includes("Mac")) {
      seatQ.textContent = "你坐哪一边？（噜噜 / 噜妹）";
      const hint = seatQ.nextElementSibling;
      if (hint && hint.classList.contains("muted")) {
        hint.textContent = "两个人选不同的座位即可（情侣模式一人噜噜、一人噜妹）。如已有 Mac 在用，请选同一边。";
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
        const noteEl = sec.querySelector(".set-note");
        if (noteEl) {
          noteEl.textContent = "可在下方直接设置你的城市（显示双方天气、下雨撑伞造型）与关系模式，保存后自动同步给 TA。";
        }

        const id = loadWinIdentity();
        const box = doc.createElement("div");
        box.className = "win-profile-box";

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
        box.append(modeRow, cityRow, results);
        sec.append(box);
      }
    }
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
    if (payload.type === "openCompose") {
      const btn = document.getElementById("compose-btn");
      if (btn && !btn.hidden) btn.click();
      else document.querySelector('.lw-actor[data-kind="me"] .lw-sprite')?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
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
      window.__luluDesktopMenuHooks?.triggerByLabel?.("去找TA");
    } else if (payload.type === "peek") {
      window.__luluDesktopMenuHooks?.triggerByLabel?.("偷看 TA");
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
