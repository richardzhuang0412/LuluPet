// Windows 原生右键菜单桥接（完全兼容 web/js/ui/menu.js 导出接口）
// 在透明桌宠窗口中：直接调用 Electron 原生 Menu.popup()，弹出不受 220x250 窗口裁切的原生多级右键菜单；
// 在独立面板窗口或极简模式下：保持网页版内置弹出菜单行为。

import { h } from "./dom.js";

let current = null;
let lastItemFactory = null;

// 暴露给系统托盘，支持从托盘一键触发「去找 TA」「偷看 TA」等动作
window.__luluDesktopMenuHooks = {
  triggerByLabel(prefix) {
    if (!lastItemFactory) return false;
    const list = lastItemFactory().filter(Boolean);
    for (const it of list) {
      if (typeof it.label === "string" && it.label.startsWith(prefix) && !it.disabled && it.onClick) {
        it.onClick();
        return true;
      }
    }
    return false;
  },
};

export function closeMenu() {
  if (!current) return;
  const { el, doc, onKey, onDown, restore } = current;
  current = null;
  doc.removeEventListener("keydown", onKey, true);
  doc.removeEventListener("pointerdown", onDown, true);
  el.classList.add("out");
  setTimeout(() => el.remove(), 120);
  restore?.focus?.({ preventScroll: true });
}

export const menuOpen = () => !!current;

function serializeItems(items, callbacks, prefix = "m") {
  const out = [];
  let idx = 0;
  for (const it of items || []) {
    if (!it) continue;
    // 跳过仅适用于网页标签页弹窗的「收回到网页」「打开桌宠小窗」「置顶小窗 📌」项
    if (
      typeof it.label === "string" &&
      (it.label.includes("收回到网页") || it.label.includes("打开桌宠小窗") || it.label.includes("置顶小窗"))
    ) {
      continue;
    }
    const id = `${prefix}_${idx++}`;
    if (it.separator) {
      out.push({ type: "separator" });
    } else if (it.header) {
      out.push({ label: `— ${it.header} —`, disabled: true });
    } else if (it.note) {
      out.push({ label: it.note, disabled: true });
    } else if (it.submenu) {
      const sub = serializeItems(it.submenu, callbacks, id);
      if (sub.length) {
        out.push({
          label: it.hint ? `${it.label} (${it.hint})` : it.label,
          disabled: !!it.disabled,
          submenu: sub,
        });
      }
    } else {
      callbacks.set(id, it);
      out.push({
        id,
        label: it.hint ? `${it.label} (${it.hint})` : it.label,
        disabled: !!it.disabled,
        checked: it.checked != null ? !!it.checked : null,
        radio: !!it.radio,
      });
    }
  }
  return out;
}

export function openMenu(items, { x, y, anchor, doc = document, keepOpen = false } = {}) {
  const getItems = typeof items === "function" ? items : () => items;
  lastItemFactory = getItems;

  // 在 Windows 透明桌宠主窗口里优先使用原生弹出菜单，绝不裁切
  const api = window.luluDesktop;
  if (api?.isDesktop && doc === document && document.body.classList.contains("pet-mode")) {
    closeMenu();
    const callbacks = new Map();
    const serialized = serializeItems(getItems(), callbacks);
    const pos = anchor
      ? (() => {
          const r = anchor.getBoundingClientRect();
          return { x: Math.round(r.left), y: Math.round(r.bottom + 4) };
        })()
      : Number.isFinite(x) && Number.isFinite(y)
        ? { x: Math.round(x), y: Math.round(y) }
        : null;

    api.popupMenu(serialized, pos).then((pickedId) => {
      if (!pickedId) return;
      const item = callbacks.get(pickedId);
      if (item && !item.disabled) item.onClick?.();
    });
    return { close: () => {}, refresh: () => {} };
  }

  // 回退：标准网页弹出菜单（用于面板窗口或非桌面模式）
  closeMenu();
  const openSubs = new Set();
  const el = doc.createElement("div");
  el.className = "menu";
  el.setAttribute("role", "menu");
  el.setAttribute("aria-label", "噜噜菜单");
  const restore = doc.activeElement;

  function itemEl(it, path) {
    if (it.separator) return h("div.menu-sep", { role: "separator" });
    if (it.header) return h("div.menu-header", it.header);
    if (it.note) return h("div.menu-note", it.note);
    if (it.submenu) {
      const open = openSubs.has(path);
      const btn = h(
        "button.menu-item.has-sub",
        {
          type: "button",
          role: "menuitem",
          "aria-haspopup": "true",
          "aria-expanded": String(open),
          disabled: it.disabled,
          onclick: () => {
            if (open) openSubs.delete(path);
            else openSubs.add(path);
            render(btn.dataset.path);
          },
          dataset: { path },
        },
        h("span.menu-check", { "aria-hidden": "true" }),
        h("span.menu-label", it.label),
        it.hint ? h("span.menu-hint", it.hint) : null,
        h("span.menu-caret", { "aria-hidden": "true" }, "›")
      );
      return h(
        "div.menu-group",
        { class: open ? "open" : null },
        btn,
        open ? h("div.menu-sub", { role: "group" }, it.submenu.filter(Boolean).map((s, i) => itemEl(s, `${path}.${i}`))) : null
      );
    }
    const role = it.checked != null ? (it.radio ? "menuitemradio" : "menuitemcheckbox") : "menuitem";
    return h(
      "button.menu-item",
      {
        type: "button",
        role,
        "aria-checked": it.checked != null ? String(!!it.checked) : null,
        disabled: it.disabled,
        dataset: { path },
        title: it.title ?? null,
        onclick: () => {
          const stay = it.keepOpen ?? keepOpen;
          if (!stay) closeMenu();
          it.onClick?.();
          if (stay) render(path);
        },
      },
      h("span.menu-check", { "aria-hidden": "true" }, it.checked ? "✓" : ""),
      h("span.menu-label", it.label),
      it.hint ? h("span.menu-hint", it.hint) : null
    );
  }

  function render(focusPath) {
    el.replaceChildren(...getItems().filter(Boolean).map((it, i) => itemEl(it, String(i))));
    if (focusPath != null) el.querySelector(`[data-path="${focusPath}"]`)?.focus({ preventScroll: true });
    place();
  }

  function place() {
    const win = doc.defaultView;
    const W = win.innerWidth, H = win.innerHeight;
    const r = anchor?.getBoundingClientRect();
    const w = Math.min(280, W - 16);
    el.style.width = w + "px";
    el.style.maxHeight = H - 16 + "px";
    const ax = r ? r.right - w : x ?? 8;
    const ay = r ? r.bottom + 6 : y ?? 8;
    el.style.left = Math.max(8, Math.min(ax, W - w - 8)) + "px";
    const hgt = el.offsetHeight;
    el.style.top = Math.max(8, Math.min(ay, H - hgt - 8)) + "px";
  }

  const focusables = () => [...el.querySelectorAll("button.menu-item:not([disabled])")];
  function onKey(e) {
    const list = focusables();
    const i = list.indexOf(doc.activeElement);
    if (e.key === "Escape") { e.preventDefault(); closeMenu(); }
    else if (e.key === "ArrowDown") { e.preventDefault(); list[(i + 1) % list.length]?.focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); list[(i - 1 + list.length) % list.length]?.focus(); }
    else if (e.key === "ArrowRight" && doc.activeElement?.classList.contains("has-sub") && doc.activeElement.getAttribute("aria-expanded") === "false") {
      e.preventDefault();
      doc.activeElement.click();
    } else if (e.key === "ArrowLeft") {
      const group = doc.activeElement?.closest(".menu-group.open");
      if (group) { e.preventDefault(); group.querySelector(".has-sub").click(); }
    }
  }
  function onDown(e) { if (!el.contains(e.target) && !anchor?.contains(e.target)) closeMenu(); }

  doc.body.append(el);
  current = { el, doc, onKey, onDown, restore };
  doc.addEventListener("keydown", onKey, true);
  doc.addEventListener("pointerdown", onDown, true);
  render();
  focusables()[0]?.focus({ preventScroll: true });
  return { close: closeMenu, refresh: () => render() };
}
