// 👗 造型衣橱 (v0.30): every outfit of my character as a card with a picture of its idle pose — tap to wear it (the
// same outfits.choose() as 🍊 →「选择造型」, so TA / the group see it too), 固定这套, 自动换装（每 30 分钟）, 随机换一套,
// and per card 「⋯」 (or right-click / long-press) →「不想自动换到它」 (the Mac's `outfitRotationExclude`, js/ui/outfits.js).
// Opened from 🍊 →「造型衣橱…」, 设置 →「我」, and the Windows / Linux tray (window.__luluOpenWardrobe).
// The pictures are one sheet per character (manifest `outfitThumbs`, tools/build_web_assets.py) and are only requested
// when a wardrobe / 「看看样子」 grid is shown — never on the first screen. A mouse hovering a card plays that outfit's
// idle from its sprite sheet (that one sheet, then).
// The rules (sections, badges, seasons) are js/core/wardrobe.js.

import { h, setChildren, nameOf } from "./dom.js";
import { openSheet } from "./sheets.js";
import { openMenu } from "./menu.js";
import { TZ } from "./deps.js";
import { getManifest, url, image, outfitIds, outfitLabel } from "./assets.js";
import { wardrobeModel, badges, cardName, thumbStyle, spriteDraw, AUTO_MINUTES } from "../core/wardrobe.js";

const THUMB_PX = 80;        // card picture width (CSS px); the sheet cells are 120 × 160
const MINI_PX = 56;         // 「看看样子」 grid
const LONG_PRESS_MS = 500;  // a finger held on a card opens its 「⋯」 menu

/** manifest.outfitThumbs[character] or null (an older manifest: the cards just show their names). */
function sheetOf(character) {
  const t = getManifest()?.outfitThumbs?.[character];
  return t && typeof t.file === "string" ? t : null;
}

/** A still picture of `outfit` (span with the character's thumbnail sheet as background; CSSOM only → CSP-safe). */
export function outfitThumb(character, outfit, px = THUMB_PX) {
  const el = h("span.wd-thumb", { "aria-hidden": "true" });
  const t = sheetOf(character);
  const i = getManifest()?.characters?.[character]?.outfits?.[outfit]?.thumb;
  const st = t && Number.isInteger(i) ? thumbStyle(t, i, px) : null;
  el.style.width = px + "px";
  el.style.height = (st ? st.height : Math.round(px * 4 / 3)) + "px";
  if (st) {
    el.style.backgroundImage = `url("${url(t.file)}")`;
    el.style.backgroundSize = `${st.size[0]}px ${st.size[1]}px`;
    el.style.backgroundPosition = `${st.pos[0]}px ${st.pos[1]}px`;
  } else el.classList.add("none");
  return el;
}

// ---- hover: the idle, from its sprite sheet, only for the card under the mouse ----------------------------------

const reduceMotion = () => !!globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

function hoverPlay(card, thumb, character, outfit) {
  let stop = null;
  card.addEventListener("pointerenter", (e) => {
    if (e.pointerType !== "mouse" || reduceMotion() || stop) return;
    const m = getManifest();
    const of = m?.characters?.[character]?.outfits?.[outfit];
    const clip = of && m.clips?.[of.actions?.idle];
    if (!clip || !Array.isArray(of.thumbCrop)) return;
    let alive = true, timer = null, canvas = null;
    stop = () => { alive = false; clearTimeout(timer); canvas?.remove(); stop = null; };
    image(clip.file).then((img) => {
      if (!alive) return;
      const w = parseFloat(thumb.style.width), hgt = parseFloat(thumb.style.height);
      const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
      canvas = thumb.ownerDocument.createElement("canvas");
      canvas.className = "wd-anim";
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(hgt * dpr);
      const ctx = canvas.getContext("2d");
      thumb.append(canvas);
      let f = 0;
      const step = () => {
        if (!alive) return;
        const d = spriteDraw(clip, of.thumbCrop, canvas.width, clip.seq[f]);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, d.sx, d.sy, d.sw, d.sh, d.dx, d.dy, d.dw, d.dh);
        const ms = Math.max(30, (clip.delays[f] || 0.1) * 1000);
        f = (f + 1) % clip.frames;
        timer = setTimeout(step, ms);
      };
      step();
    }).catch(() => {});
  });
  card.addEventListener("pointerleave", () => stop?.());
}

// ---- arrow keys move between cards (a grid of buttons; Tab still walks them in order) ---------------------------

function arrowKeys(root) {
  root.addEventListener("keydown", (e) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
    const cards = [...root.querySelectorAll("button.wd-card")];
    const i = cards.indexOf(e.target.closest?.("button.wd-card"));
    if (i < 0) return;
    const top = (b) => b.getBoundingClientRect().top;
    const grid = (b) => b.closest('[role="group"]');   // cards sit in a .wd-cell (with their 「⋯」) or straight in the grid
    const perRow = Math.max(1, cards.filter((b) => Math.abs(top(b) - top(cards[0])) < 4 && grid(b) === grid(cards[0])).length);
    const j = { ArrowLeft: i - 1, ArrowRight: i + 1, ArrowUp: i - perRow, ArrowDown: i + perRow, Home: 0, End: cards.length - 1 }[e.key];
    if (j >= 0 && j < cards.length) { e.preventDefault(); cards[j].focus(); }
  });
}

// ---- the sheet --------------------------------------------------------------------------------------------------

let openOne = null;   // {card, render}

/** Re-draws an open wardrobe (the outfit changed: tap, rotation, TA's Mac, pin). */
export function refreshWardrobe() {
  if (openOne && !openOne.card.isConnected) openOne = null;
  openOne?.render();
}

/**
 * A card's 「⋯」 menu: 「不想自动换到它」 (checked when on). Opened by the 「⋯」 button, right-click, or a long press.
 */
function cardMenu(c, outfits, render, opts) {
  openMenu([
    { header: c.label },
    { label: "不想自动换到它", checked: c.excluded,
      onClick: () => { if (outfits.setExcluded(c.id, !c.excluded)) render(); } },
    { note: "自动换装和「随机换一套」不会换到它；想穿时点一下照样能换上。" },
  ], opts);
}

/** Right-click / long-press on `card` → the menu (the click that ends a long press doesn't also wear the outfit). */
function menuGestures(card, open) {
  let timer = null, start = null;
  const cancel = () => { clearTimeout(timer); timer = null; };
  card.addEventListener("contextmenu", (e) => { e.preventDefault(); if (!card.dataset.longPressed) open({ x: e.clientX, y: e.clientY }); });
  card.addEventListener("pointerdown", (e) => {
    delete card.dataset.longPressed;
    if (e.pointerType !== "touch") return;
    start = [e.clientX, e.clientY];
    cancel();
    timer = setTimeout(() => { timer = null; card.dataset.longPressed = "1"; open({ x: start[0], y: start[1] }); }, LONG_PRESS_MS);
  });
  card.addEventListener("pointermove", (e) => { if (timer && Math.hypot(e.clientX - start[0], e.clientY - start[1]) > 10) cancel(); });
  for (const t of ["pointerup", "pointercancel", "pointerleave"]) card.addEventListener(t, cancel);
}

/**
 * outfits: the controller (js/ui/outfits.js). Opens the sheet over the page (or the panel's window).
 */
export function openWardrobe({ outfits }) {
  const character = outfits.character();
  // 新 = the newest `since` batch (manifest, from outfits.json), the Mac's rule
  const list = () => outfitIds(character).map((o) => ({ ...o, label: outfitLabel(character, o.id) || o.id,
    since: getManifest()?.characters?.[character]?.outfits?.[o.id]?.since ?? null }));

  const total = list().length;
  const sheet = openSheet({ icon: "👗", title: "造型衣橱", subtitle: `${nameOf(character)}的 ${total} 套造型 · 点一下就换上`, body: [] });
  sheet.el.classList.add("wd-sheet");
  const body = sheet.el.querySelector(".sheet-body");
  arrowKeys(body);
  const t = sheetOf(character);
  if (t) body.classList.add("wd-loading");
  if (t) image(t.file).then(() => body.classList.remove("wd-loading"), () => body.classList.remove("wd-loading"));

  function render() {
    const active = sheet.el.ownerDocument.activeElement;
    const focusedId = active?.dataset?.outfit ?? null;
    const focusedKind = active?.classList?.contains("wd-more") ? "button.wd-more" : "button.wd-card";
    const m = wardrobeModel({ outfits: list(), current: outfits.current(), pinned: outfits.pinnedId(), yielding: outfits.yielding(),
      excluded: outfits.excluded(), now: Date.now(), tz: TZ });
    const controls = h("div.wd-controls",
      h("div.wd-actions",
        h("button.pill-btn", { type: "button", disabled: !m.canRandomize, onclick: () => outfits.change() }, "🎲 随机换一套"),
        h("button.pill-btn" + (m.pinned ? ".filled" : ""), { type: "button", disabled: !m.canChoose, "aria-pressed": String(m.pinned),
          onclick: () => outfits.togglePin() }, m.pinned ? "📌 已固定（点一下取消）" : "📌 固定这套")),
      h("label.wd-auto",
        h("span", `自动换装（每 ${AUTO_MINUTES} 分钟）`),
        h("input.switch", { type: "checkbox", role: "switch", "aria-label": `自动换装（每 ${AUTO_MINUTES} 分钟）`, checked: m.auto,
          disabled: !m.canChoose, onchange: (e) => { if (e.target.checked === outfits.isPinned()) outfits.togglePin(); } })),
      h("div.set-note", !m.canChoose ? "家里的 Mac 在线，造型跟着 Mac（在 Mac 上换）。"
        : m.pinned ? "固定了：一直穿这套，不会自己换。" : "没固定：每 30 分钟自己换一套（节日期间常穿节日装）。"));
    const sections = m.sections.map((s) => h("section.wd-section", { "aria-label": s.title },
      h("h3.wd-section-title", s.title, h("span.wd-count", ` ${s.cards.length}`)),
      s.id === "seasonal" ? h("div.set-note", "节日限定的造型只在节日期间能换上；固定着的那套随时都能穿。") : null,
      h("div.wd-grid", { role: "group", "aria-label": s.title }, s.cards.map((c) => {
        const thumb = outfitThumb(character, c.id);
        const card = h("button.wd-card" + (c.current ? ".current" : ""), {
          type: "button", "aria-pressed": String(c.current), "aria-label": cardName(c), title: c.availability ?? c.label,
          disabled: !c.enabled && !c.current, dataset: { outfit: c.id },
          onclick: () => { if (card.dataset.longPressed) { delete card.dataset.longPressed; return; } if (!c.current && c.enabled) outfits.choose(c.id); },
        }, thumb,
        h("span.wd-label", c.label),
        h("span.wd-badges", badges(c).map((b) => h(`span.wd-badge.${b.kind}`, b.text))),
        c.seasonal ? h("span.wd-avail" + (c.inSeason ? ".on" : ""), c.availability) : null);
        hoverPlay(card, thumb, character, c.id);
        if (!c.canExclude) return card;   // 试玩: never picked automatically anyway
        // 「⋯」: read-only (greyed) while my Mac holds the seat, like the rest of the sheet
        const more = h("button.wd-more", { type: "button", "aria-label": `「${c.label}」的更多选项`, "aria-haspopup": "menu", title: "更多选项",
          disabled: !m.canChoose, dataset: { outfit: c.id }, onclick: () => cardMenu(c, outfits, render, { anchor: more, doc: sheet.el.ownerDocument }) }, "⋯");
        if (m.canChoose) menuGestures(card, (at) => cardMenu(c, outfits, render, { ...at, doc: sheet.el.ownerDocument }));
        return h("div.wd-cell", card, more);
      }))));
    sheet.set([controls, ...sections]);
    if (focusedId) body.querySelector(`${focusedKind}[data-outfit="${CSS.escape(focusedId)}"]`)?.focus({ preventScroll: true });
  }
  render();
  openOne = { card: sheet.el, render };
  return { el: sheet.el, render };
}

// ---- 「看看样子」: a compact grid under an outfit <select> (群资料, 一个人用 setup) --------------------------------

/**
 * A 「看看样子」 button and the grid it opens. ids(): [outfit ids] to show; character(); value(); onPick(id).
 * → {button, grid, update()} — call update() after the character / value changed.
 */
export function lookPicker({ character, ids, value, onPick }) {
  const grid = h("div.wd-mini", { role: "group", "aria-label": "造型", hidden: true });
  arrowKeys(grid);
  const button = h("button.pill-btn.small.wd-look", { type: "button", "aria-expanded": "false",
    onclick: () => { grid.hidden = !grid.hidden; button.setAttribute("aria-expanded", String(!grid.hidden)); if (!grid.hidden) update(); } }, "👀 看看样子");
  function update() {
    if (grid.hidden) return;   // nothing requested until it is opened
    const c = character(), v = value();
    setChildren(grid, ids().map((id) => h("button.wd-card.mini" + (id === v ? ".current" : ""), {
      type: "button", "aria-pressed": String(id === v), "aria-label": outfitLabel(c, id) || id, title: outfitLabel(c, id) || id, dataset: { outfit: id },
      onclick: () => { onPick(id); update(); },
    }, outfitThumb(c, id, MINI_PX), h("span.wd-label", outfitLabel(c, id) || id))));
  }
  return { button, grid, update };
}
