// The 客厅 view (design/group-mode/mock.html's room card): a framed room with a warm floor, a door on the right, a
// door plate with the offline members, every online member's pet in their own character + outfit with a nickname pill
// in their colour, S / M / L, collapse to a capsule, the 集合 banner, an emote bar (tap my pet), the recipient row
// (大家 / one member), stickers and 👉, and the group record. Rendering only: everything arrives through `port`
// (port.js) and every user action goes back through it, so the same view runs in the panel tab, a Document PiP
// window and the Windows 客厅 window.

import { h, setChildren } from "../dom.js";
import { RoomModel, DOOR_X, comingSlots, bubbleLifts } from "../../core/room.js";
import { colorOf, FORMER_COLOR, TEXT_MAX } from "../../core/group.js";
import { SpritePlayer } from "../world/sprite.js";
import { createTimers } from "../world/timers.js";
import { clipFor, restClip, idleHeightOf, fidgetsOf, EMOTES } from "./clips.js";
import { loungeLinkNote } from "../../core/link.js";
import { unsentHelpEl } from "../unsent.js";

export const SIZES = Object.freeze({ S: { pet: 60, stage: 150 }, M: { pet: 88, stage: 210 }, L: { pet: 116, stage: 262 } });
const SIZE_KEY = "lulupet.loungeSize";
const FLOOR_TOP = 0.72;   // the floor line (share of the stage height), as in the mock
const ACT_MS = 2600;
const BUBBLE_MS = 4500;
const TAG_H = 18;         // the nickname pill under the sprite (.lg-tag: 11 px text + padding + 1 px margin)

/**
 * A pet's nickname pill: nick, 「（我）」 on mine, and during a 集合 a ✓ on everyone coming (the caller and each 来了),
 * as the Mac (GroupController.restyle). `gather` is the snapshot's active 集合 (`mine` = my own latest answer).
 */
export function tagText(m, gather, meSlot) {
  const replies = gather && meSlot && gather.mine ? { ...gather.replies, [meSlot]: gather.mine } : gather?.replies;
  const coming = gather ? comingSlots({ ...gather, replies }).includes(m.slot) : false;
  return m.nick + (m.me ? "（我）" : "") + (coming ? " ✓" : "");
}

const readSize = () => { try { const s = JSON.parse(localStorage.getItem(SIZE_KEY)); return SIZES[s] ? s : "M"; } catch { return "M"; } };
const writeSize = (s) => { try { localStorage.setItem(SIZE_KEY, JSON.stringify(s)); } catch { /* ignore */ } };

/**
 * doc: the document it lives in; port: {post, onMessage}; manifest + url(file) for sprites; stickers: {list(),
 * byId(id), thumb(sticker, px, doc)} (non-intimate list only); canPopout: show ⧉; standalone: the Windows window
 * (no collapse button: the window itself is the room).
 */
export function createLoungeView({ doc = document, port, manifest, url, stickers, canPopout = false, standalone = false, publicHelp = false, viewId = "v" + Math.random().toString(36).slice(2, 8) }) {
  const win = doc.defaultView;
  const timers = createTimers(win);
  const model = new RoomModel();
  const pets = new Map();        // slot → {el, canvas, tag, badge, bubble, player, clipKey, action, idleSince}
  const overlay = new Map();     // slot → {action, until} (emotes / waves: played over the sample's action)
  let snap = null;
  let size = readSize();
  let collapsed = false;
  let unread = 0;
  let to = "";
  let drag = null;
  let raf = 0;
  let destroyed = false;
  let emotesOpen = false, stickersOpen = false;
  let bubbleSeq = 0;

  // ---- skeleton ----
  const nameEl = h("b.lg-name", "🏠 客厅");
  const whoEl = h("span.lg-who");
  const gatherBtn = h("button.lg-btn.primary", { type: "button", onclick: () => port.post({ type: "gather" }) }, "🎮 开黑集合");
  const sizeBtns = Object.keys(SIZES).map((s) => h("button.lg-btn.ghost", { type: "button", dataset: { s }, "aria-pressed": String(s === size), onclick: () => setSize(s) }, s));
  const popBtn = canPopout ? h("button.lg-btn.ghost", { type: "button", title: "弹成置顶小窗", "aria-label": "弹成置顶小窗", onclick: () => port.post({ type: "popout" }) }, "⧉") : null;
  const collapseBtn = standalone ? null : h("button.lg-btn.ghost", { type: "button", title: "收起", "aria-label": "收起", onclick: () => setCollapsed(true) }, "—");
  const bar = h("div.lg-bar", nameEl, whoEl, h("span.lg-sp"), gatherBtn, h("span.lg-sizes", sizeBtns), popBtn, collapseBtn);
  const banner = h("div.lg-banner", { hidden: true });
  const plate = h("div.lg-plate");
  const stage = h("div.lg-stage", h("div.lg-door", { "aria-hidden": "true" }), plate);
  const emotes = h("div.lg-emotes", { hidden: true }, EMOTES.map((e) =>
    h("button", { type: "button", title: e.label, "aria-label": e.label, onclick: () => { port.post({ type: "emote", emote: e.emote }); toggleEmotes(false); } }, e.emoji)));
  const toSel = h("select.lg-to", { "aria-label": "发给", onchange: (e) => { to = e.target.value; } });
  const input = h("input.lg-say", { type: "text", maxlength: String(TEXT_MAX), placeholder: "说点什么…", enterkeyhint: "send",
    onkeydown: (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); sendText(); } } });
  const row = h("div.lg-row",
    h("span.lg-tolabel", "发给"), toSel, input,
    h("button.lg-btn", { type: "button", onclick: () => sendText() }, "发送"),
    h("button.lg-btn.ghost", { type: "button", title: "表情", "aria-label": "表情", onclick: () => toggleStickers() }, "🙂"),
    h("button.lg-btn.ghost", { type: "button", title: "戳一下", "aria-label": "戳一下", onclick: () => port.post({ type: "poke", to: to || undefined }) }, "👉"));
  const stickerGrid = h("div.lg-stickers", { hidden: true });
  const logEl = h("div.lg-log", { role: "log", "aria-label": "群记录" });
  const card = h("div.lg-card", bar, banner, stage, emotes, row, stickerGrid, logEl);
  const capsule = h("button.lg-capsule", { type: "button", hidden: true, onclick: () => setCollapsed(false) });
  const notice = h("div.lg-notice", { hidden: true });
  const el = h("div.lounge", { dataset: { size } }, notice, card, capsule);
  if (standalone) el.classList.add("standalone");

  function sendText() {
    const t = input.value.trim();
    if (!t) return;
    port.post({ type: "text", text: t, to: to || undefined });
    input.value = "";
  }
  function toggleEmotes(v = !emotesOpen) { emotesOpen = v; emotes.hidden = !v; }
  function toggleStickers(v = !stickersOpen) {
    stickersOpen = v;
    stickerGrid.hidden = !v;
    if (v && !stickerGrid.childElementCount) {
      for (const s of stickers?.list?.() ?? []) {
        stickerGrid.append(h("button.lg-sticker", { type: "button", title: s.label, "aria-label": s.label,
          onclick: () => { port.post({ type: "sticker", stickerId: s.id, to: to || undefined }); toggleStickers(false); } }, stickers.thumb(s, 40, doc)));
      }
    }
  }
  function setSize(s) {
    size = s;
    writeSize(s);
    el.dataset.size = s;
    for (const b of sizeBtns) b.setAttribute("aria-pressed", String(b.dataset.s === s));
    for (const p of pets.values()) p.clipKey = null;   // re-size the canvases
  }
  function setCollapsed(v) {
    collapsed = v;
    card.hidden = v;
    capsule.hidden = !v;
    if (!v) unread = 0;
    renderCapsule();
    port.post({ type: "collapse", view: viewId, collapsed: v });
  }

  // ---- state from the controller ----
  function member(slot) { return snap?.members?.find((m) => m.slot === slot) ?? null; }

  function renderState() {
    const s = snap;
    const problem = !s ? "正在连接…" : s.state === "closed" || s.state === "removed" || s.state === "unsupported" || s.state === "misconfigured" ? s.reason
      : s.state === "elsewhere" ? "客厅在这台电脑的另一个标签页里开着" : null;
    notice.hidden = !problem;
    notice.textContent = problem ?? "";
    el.dataset.writing = s?.writing ? "1" : "0";   // this device writes my pet now (seat rule)
    const on = (s?.members ?? []).filter((m) => m.online);
    nameEl.textContent = `🏠 ${s?.name || "客厅"}`;
    // v0.26: why we can't reach the server — 「断网了」 only when this device has no network
    whoEl.textContent = s ? `${on.length} 人在` + (s.state === "offline" ? " · " + loungeLinkNote(s.trouble ?? "unreachable") : s.state === "polling" ? " · 慢速同步" : "") : "";
    // door plate: offline members, gray
    setChildren(plate, (s?.members ?? []).filter((m) => !m.online).map((m) => h("div", h("i"), m.nick)));
    plate.hidden = !plate.childElementCount;
    // recipients
    const opts = [h("option", { value: "" }, "大家")].concat((s?.members ?? []).filter((m) => !m.me).map((m) => h("option", { value: m.slot }, "@" + m.nick)));
    setChildren(toSel, opts);
    if (to && !(s?.members ?? []).some((m) => m.slot === to && !m.me)) to = "";
    toSel.value = to;
    renderBanner();
    renderLog();
    renderCapsule();
    for (const [slot, p] of pets) decorate(slot, p);
  }

  function renderBanner() {
    const g = snap?.gather;
    if (!g) { banner.hidden = true; return; }
    banner.hidden = false;
    const mine = g.from === snap.me.slot;
    const left = Math.max(0, Math.ceil((g.until - Date.now()) / 60_000));
    const answered = Object.entries(g.replies).map(([slot, a]) => `${member(slot)?.nick ?? "某人"}${a === "in" ? " ✓" : a === "later" ? " 等5分钟" : " ✗"}`);
    const head = mine ? "🎮 你喊了大家开黑" : `🎮 ${g.nick} 喊大家开黑！`;
    const parts = [h("span.lg-head", head), h("span.lg-timer", `还有 ${left} 分钟`), answered.length ? h("span.lg-muted", answered.join("、")) : null];
    if (!mine) {
      const pick = (answer, label) => h(g.mine === answer ? "button.lg-btn.primary" : "button.lg-btn", { type: "button", onclick: () => port.post({ type: "gatherReply", of: g.id, answer }) }, label);
      parts.push(h("span.lg-answers", pick("in", "来了"), pick("later", "等我 5 分钟"), pick("out", "这次不了")));
    }
    setChildren(banner, parts);
  }

  let logIds = "";
  /**
   * The record reads like a chat (as the Mac): oldest at the top, newest at the bottom. It follows new lines while the
   * person is at the bottom; scrolled up to read, it stays where it is.
   */
  function renderLog() {
    const lines = snap?.log ?? [];
    const ids = lines.map((l) => `${l.id}${l.failed ? "!" : ""}${l.help ? "?" : ""}${l.former ? "~" : ""}${l.color}|${l.nick}|${l.text}`).join("\n");
    if (ids === logIds) return;
    const first = logIds === "";
    logIds = ids;
    const atBottom = first || logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 24;
    const before = logEl.scrollTop;
    setChildren(logEl, lines.map((l) => {
      const color = l.former ? FORMER_COLOR : colorOf(l.color);
      const retry = l.failed ? h("button.lg-retry", { type: "button", title: "再发一次", onclick: () => port.post({ type: "resend", id: l.id }) }, "没发出去 · 重发") : null;
      // v0.26: the first line that did not go out this session: 「噜噜中转现在太挤了，… → 怎么建」 (once)
      const help = l.failed && l.help ? unsentHelpEl(l.help.trouble, l.help.hosted, { cls: "div.lg-unsent-help", publicURL: publicHelp }) : null;
      if (l.sys) return h(l.failed ? "div.sys.failed" : "div.sys", l.text, retry, help);
      const who = h("b", l.nick);
      who.style.color = color;   // CSSOM, not a style attribute (CSP)
      return h(`div${l.toMe ? ".to-me" : ""}${l.failed ? ".failed" : ""}`, who, "：", l.text, retry, help);
    }));
    logEl.scrollTop = atBottom ? logEl.scrollHeight : before;
  }

  function renderCapsule() {
    const n = (snap?.members ?? []).filter((m) => m.online).length;
    const last = snap?.log?.at(-1);
    setChildren(capsule, `🏠 客厅 · ${n} 人在`, unread ? h("span.lg-dot") : null, unread && last ? h("span.lg-muted", ` ${last.nick}：${[...last.text].slice(0, 8).join("")}`) : null);
  }

  // ---- pets ----
  function petFor(slot) {
    let p = pets.get(slot);
    if (p) return p;
    const canvas = doc.createElement("canvas");
    canvas.className = "lg-sprite";
    const tag = h("span.lg-tag");
    const badge = h("span.lg-state");
    const bubble = h("div.lg-bubble", { hidden: true });
    const petEl = h("div.lg-pet", { dataset: { slot } }, bubble, badge, canvas, tag);
    stage.append(petEl);
    p = { el: petEl, canvas, tag, badge, bubble, player: new SpritePlayer(canvas, timers, url), clipKey: null, action: null, idleSince: Date.now(), bubbleTimer: 0 };
    pets.set(slot, p);
    petEl.addEventListener("pointerdown", (e) => startDrag(slot, e));
    decorate(slot, p);
    return p;
  }

  function decorate(slot, p) {
    const m = member(slot);
    if (!m) return;
    p.tag.textContent = tagText(m, snap?.gather, snap?.me?.slot);
    p.tag.style.background = colorOf(m.color);
    p.badge.textContent = m.focus ? "📖" : m.dnd ? m.dnd : m.away ? "💤" : "";
    p.el.classList.toggle("mine", !!m.me);
    p.el.title = m.me ? "点我发表情，拖我走动" : m.nick;
  }

  function wantedAction(slot, shown, now) {
    const o = overlay.get(slot);
    if (o && o.until > now) return o.action;
    if (o) overlay.delete(slot);
    if (drag?.slot === slot) return "drag";
    if (shown.moving || shown.action === "walk" || shown.action === "drag") return shown.action === "drag" ? "drag" : "walk";
    const m = member(slot);
    // status poses (§4a): 勿扰 > 专注 > away
    if (m?.dnd) return "rest:dnd";
    if (m?.focus) return "rest:focus";
    if (m?.away) return "rest:away";
    return shown.action;
  }

  function frame() {
    raf = 0;
    if (destroyed) return;
    const now = Date.now();
    for (const slot of model.prune(now)) { pets.get(slot)?.el.remove(); pets.delete(slot); }
    const sz = SIZES[size];
    const W = stage.clientWidth || 520;
    for (const slot of model.slots()) {
      const m = member(slot);
      const shown = drag?.slot === slot ? { x: drag.x, y: drag.y, facing: "r", action: "drag", moving: true } : model.shown(slot, now);
      if (!shown) continue;
      const p = petFor(slot);
      const action = wantedAction(slot, shown, now);
      const character = m?.character ?? "lulu", outfit = m?.outfit ?? null;
      let key = `${character}/${outfit}/${action}/${size}`;
      // idle variety: now and then one of the outfit's own fidgets, then back to idle
      if (action === "idle" && p.action === "idle" && now - p.idleSince > p.fidgetAfter) {
        const f = fidgetsOf(manifest, character, outfit);
        if (f.length) { key = `${key}/f${now}`; play(p, f[Math.floor(Math.random() * f.length)], character, outfit, sz, false); p.clipKey = key; }
        p.idleSince = now; p.fidgetAfter = 20_000 + Math.random() * 25_000;
      }
      if (action !== p.action) { p.action = action; if (action === "idle") { p.idleSince = now; p.fidgetAfter = 20_000 + Math.random() * 25_000; } }
      if (p.clipKey === null || (!p.clipKey.startsWith(key) && !(p.clipKey.includes("/f") && action === "idle"))) {
        p.clipKey = key;
        if (action.startsWith("rest:")) {
          const r = restClip(manifest, character, outfit, action.slice(5));
          play(p, r.clip, character, outfit, sz, true, r.still);
        } else {
          play(p, clipFor(manifest, character, outfit, action), character, outfit, sz, true);
        }
      }
      const pad = Math.min(48, W * 0.08);   // x is the pet's centre: keep the whole pet inside the room
      const left = pad + shown.x * (W - 2 * pad);
      p.el.style.left = `${left}px`;
      p.el.dataset.x = shown.x.toFixed(3);   // the room position shown (0…1; tools/e2e_groups_cross.mjs compares it with the Mac's)
      const bottomPct = (1 - FLOOR_TOP) * 0.45 * 100 + shown.y * 45;
      p.el.style.bottom = `${bottomPct}%`;
      p.el.style.opacity = shown.leaving && shown.x >= DOOR_X - 0.001 ? "0" : "1";
      p.el.style.zIndex = String(10 + Math.round((1 - shown.y) * 10) + (m?.me ? 1 : 0));   // my own pet on top: always grabbable
      placed.push({ p, left, bottomPct });
    }
    unstackTags(placed, W, stage.clientHeight || SIZES[size].stage);
    placed.length = 0;
    schedule();
  }
  const placed = [];

  /**
   * Nickname pills of pets standing close must not cover each other: left to right, a pill that would overlap the
   * previous one in its row drops to a second row just below; with both rows taken it slides right of the last one.
   * Their speech bubbles slide back inside the room, and a newer bubble rises above an older one it would cover
   * (bubbleLifts, the Mac's rule).
   */
  function unstackTags(list, W, H) {
    const GAP = 3, ROW = 17, EDGE = 2;
    const rows = [-Infinity, -Infinity];   // right edge of the last pill per row
    list.sort((a, b) => a.left - b.left);
    const bubbles = [];
    for (const { p, left, bottomPct } of list) {
      if (p.tagW == null || p.tagText !== p.tag.textContent) { p.tagText = p.tag.textContent; p.tagW = p.tag.offsetWidth || 40; }
      const l = left - p.tagW / 2;
      const start = Math.max(l, EDGE);   // a pet at the very edge keeps its whole name inside the room
      let row = rows.findIndex((right) => start >= right + GAP);
      let dx = start - l;
      if (row < 0) { row = 0; dx = rows[0] + GAP - l; }
      dx = Math.min(dx, W - EDGE - p.tagW - l);
      rows[row] = l + dx + p.tagW;
      const t = dx || row ? `translate(${Math.round(dx)}px, ${row * ROW}px)` : "";
      if (p.tag.style.transform !== t) p.tag.style.transform = t;
      // and its words: the bubble slides back inside the room
      if (!p.bubble.hidden) {
        const bw = (p.bubbleW ??= p.bubble.offsetWidth), lb = left - bw / 2, rb = left + bw / 2;   // measured once per bubble
        const shift = Math.round(lb < EDGE ? EDGE - lb : rb > W - EDGE ? W - EDGE - rb : 0);
        const bh = (p.bubbleH ??= p.bubble.offsetHeight);
        // y up from the room's floor edge: the pet's bottom + its sprite + pill, then the bubble's 4 px
        const base = H * bottomPct / 100 + (parseFloat(p.canvas.style.height) || 0) + TAG_H + 4;
        bubbles.push({ p, shift, box: { minX: lb + shift, maxX: rb + shift, bottom: base, height: bh } });
      }
    }
    bubbles.sort((a, b) => a.p.bubbleSeq - b.p.bubbleSeq);
    const lifts = bubbleLifts(bubbles.map((b) => b.box));
    bubbles.forEach(({ p, shift }, i) => {
      const lift = Math.round(lifts[i]);
      const bt = shift || lift ? `translate(calc(-50% + ${shift}px), ${-4 - lift}px)` : "";
      if (p.bubble.style.transform !== bt) p.bubble.style.transform = bt;
    });
  }

  function play(p, clip, character, outfit, sz, loop, still = false) {
    if (!clip) return;
    const ih = idleHeightOf(manifest, character, outfit);
    const dh = Math.round(sz.pet * ((clip.src?.[1] || clip.h) / ih));
    p.canvas.style.height = `${dh}px`;
    p.canvas.style.width = `${Math.round(dh * (clip.w / clip.h))}px`;
    p.player.play(clip, still ? { still: true } : loop ? { loop: true } : { onEnd: () => { p.clipKey = null; } });
  }

  function schedule() { if (!raf && !destroyed) raf = win.requestAnimationFrame(frame); }

  // ---- dragging my pet / tapping it ----
  function startDrag(slot, e) {
    const m = member(slot);
    // my pet can be dragged whenever this device may write at all: dragging here takes my slot over (seat rule)
    if (!m?.me || !(snap?.canWrite ?? snap?.writing)) { if (!m?.me) flash(slot, m?.nick ?? ""); return; }
    e.preventDefault();
    const r = stage.getBoundingClientRect();
    const start = { x: e.clientX, y: e.clientY };
    let moved = false;
    const pad = Math.min(48, r.width * 0.08);
    const pos = (ev) => ({
      x: Math.min(1, Math.max(0, (ev.clientX - r.left - pad) / (r.width - 2 * pad))),
      y: Math.min(1, Math.max(0, ((r.bottom - ev.clientY) / r.height - (1 - FLOOR_TOP) * 0.45 - 0.2) / 0.6)),
    });
    const move = (ev) => {
      if (!moved && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 5) return;
      moved = true;
      const p = pos(ev);
      drag = { slot, ...p };
      port.post({ type: "drag", x: p.x, y: p.y });
      schedule();
    };
    const up = (ev) => {
      win.removeEventListener("pointermove", move);
      win.removeEventListener("pointerup", up);
      win.removeEventListener("pointercancel", up);
      if (!moved) { toggleEmotes(); return; }
      const p = pos(ev);
      model.place(slot, { x: p.x, y: 0 }, Date.now());   // stays where it was dropped until the final sample arrives
      drag = null;
      port.post({ type: "drop", x: p.x });
    };
    win.addEventListener("pointermove", move);
    win.addEventListener("pointerup", up);
    win.addEventListener("pointercancel", up);
  }

  function flash(slot, text) { if (text) bubbleOn(slot, { text }); }

  function bubbleOn(slot, { text, stickerId, emoji }) {
    if (!model.has(slot)) return;
    const p = petFor(slot);
    timers.cancel(p.bubbleTimer);
    const s = stickerId ? stickers?.byId?.(stickerId) : null;
    if (s) setChildren(p.bubble, stickers.thumb(s, 44, doc));
    else setChildren(p.bubble, emoji ?? [...String(text ?? "")].slice(0, 40).join("") + ([...String(text ?? "")].length > 40 ? "…" : ""));
    p.bubble.classList.toggle("big", !!emoji || !!s);
    p.bubble.hidden = false;
    p.bubbleW = p.bubbleH = null;
    p.bubbleSeq = ++bubbleSeq;
    p.bubbleTimer = timers.after(BUBBLE_MS, () => { p.bubble.hidden = true; });
  }

  // ---- messages from the controller ----
  const off = port.onMessage((m) => {
    const now = Date.now();
    switch (m.type) {
      case "state": {
        const before = snap?.log?.at(-1)?.id;
        snap = m.snap;
        if (collapsed && snap.log?.at(-1)?.id !== before && before !== undefined) unread++;
        renderState();
        break;
      }
      case "enter":
        if (m.instant) { if (!model.has(m.slot)) model.enter(m.slot, now - 120_000); }
        else model.enter(m.slot, now);
        break;
      case "leave": model.leave(m.slot, now); break;
      case "room": if (drag?.slot !== m.slot) model.accept(m.slot, m.pos, now); break;
      case "act": overlay.set(m.slot, { action: m.action, until: now + ACT_MS }); break;
      case "wave": {
        // from left to right, 0.25 s apart (choreography only: each pet plays its own outfit's happy clip)
        const xs = (slot) => model.shown(slot, now)?.x ?? 2;
        m.slots.filter((s) => model.has(s)).sort((a, b) => xs(a) - xs(b))
          .forEach((slot, i) => timers.after(i * 250, () => overlay.set(slot, { action: "happy", until: Date.now() + 1800 })));
        break;
      }
      case "bubble": bubbleOn(m.slot, m); break;
      default: break;
    }
    schedule();
  });

  const ping = win.setInterval(() => port.post({ type: "ping", view: viewId }), 10_000);
  // Input in this view = the person is using this device (the seat rule's activeAt); at most one note per 5 s.
  let lastInput = 0;
  const onInput = () => { const t = Date.now(); if (t - lastInput > 5000) { lastInput = t; port.post({ type: "input" }); } };
  for (const ev of ["pointerdown", "keydown", "wheel"]) el.addEventListener(ev, onInput, { passive: true });
  port.post({ type: "hello", view: viewId, collapsed });
  const onHide = () => port.post({ type: "bye", view: viewId });
  win.addEventListener("pagehide", onHide);
  renderState();
  schedule();

  return {
    el,
    viewId,
    setCollapsed,
    focusInput: () => input.focus(),
    destroy() {
      destroyed = true;
      off();
      win.clearInterval(ping);
      win.removeEventListener("pagehide", onHide);
      if (raf) win.cancelAnimationFrame(raf);
      timers.clear();
      for (const p of pets.values()) p.player.stop();
      port.post({ type: "bye", view: viewId });
      el.remove();
    },
  };
}
