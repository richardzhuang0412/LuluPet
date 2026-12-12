// First run, second path: 「一个人用 / 只加群（不用配对）」 (web and Windows; the Mac's 「一个人」). Pick 噜噜 / 噜妹 and
// an outfit, start — or paste a group invite (G1-…) and join right here (昵称, 颜色; the same join as 设置 →「群」).
// Stored as lulupet.config {server: "solo", character} (core/config.js, core/solo.js); pairing later goes through
// 设置 → 连接 →「和 TA 配对…」 (the usual form, js/ui/setup.js).
// The section is NOT `.setup`: the Windows client rewrites `.setup` forms (Firebase guide bar, pair-code buttons).

import { h, setChildren } from "./dom.js";
import { store } from "./store.js";
import { outfitIds, outfitLabel, outfitOf } from "./assets.js";
import { lookPicker } from "./wardrobe.js";
import { saveSolo } from "./deps.js";
import { peekInvite, joinInvite, freshProfile, profileFields } from "./lounge/group-feature.js";
import { GroupFullError } from "../net/group-channel.js";
import { groupErrorReason } from "../core/group-config.js";

/** `onSave()` once everything is stored (the page reloads into the app). */
export function createSoloSetup({ onSave }) {
  let character = "lulu";
  let outfit = outfitOf(character);
  let peeked = null;      // {secret, databaseURL, url, peek} after 「看看这个群」
  let profile = null;     // the new member's 昵称 / 颜色 (character + outfit come from the pickers above)
  let busy = false;

  // ---- 角色 + 造型 ----
  const outfitSelect = h("select.lg-to", { "aria-label": "造型", onchange: (e) => { outfit = e.target.value; lookPick.update(); } });
  // 节日限定 outfits are left out here (they come by themselves in their season), and so are 试玩 ones (v0.28)
  const choosable = () => outfitIds(character).filter((o) => !o.season && !o.trial);
  // v0.30: 「看看样子」 — the same choice as pictures (loaded only when opened)
  const lookPick = lookPicker({ character: () => character, ids: () => choosable().map((o) => o.id), value: () => outfit,
    onPick: (id) => { outfit = id; outfitSelect.value = id; } });
  function fillOutfits() {
    const ids = choosable();
    setChildren(outfitSelect, ids.map((o) => h("option", { value: o.id }, outfitLabel(character, o.id) || o.id)));
    if (!ids.some((o) => o.id === outfit)) outfit = outfitOf(character);
    outfitSelect.value = outfit;
    lookPick.update();
  }
  const chars = h("span.segmented", { role: "radiogroup", "aria-label": "角色" }, ["lulu", "lumei"].map((c) =>
    h("button.seg", { type: "button", role: "radio", "aria-checked": String(character === c), onclick: (e) => {
      character = c;
      for (const b of e.target.parentElement.children) b.setAttribute("aria-checked", String(b === e.target));
      fillOutfits();
    } }, c === "lumei" ? "噜妹" : "噜噜")));
  fillOutfits();

  function finish(joined) {
    saveSolo(store, { character, outfit, joined });
    onSave();
  }
  const startBtn = h("button.btn.primary", { type: "button", onclick: () => finish(false) }, "开始");

  // ---- 有群邀请？ ----
  const inviteInput = h("textarea.set-input", { rows: "2", placeholder: "把朋友发的邀请文字（G1- 开头的群码）粘贴到这里", "aria-label": "群码" });
  const dbInput = h("input.set-input", { type: "url", placeholder: "自己的 Firebase 群才填：https://<项目>.firebaseio.com", "aria-label": "Firebase 数据库地址" });
  const msg = h("div.field-msg");
  const joinBox = h("div.solo-join-result");
  const peekBtn = h("button.btn", { type: "button", onclick: () => look() }, "看看这个群");

  const fail = (e, server) => {
    msg.textContent = e instanceof GroupFullError ? e.message : groupErrorReason(e, server) ?? e?.message ?? "没成功，稍后再试";
    msg.className = "field-msg bad";
  };
  const setBusy = (on) => { busy = on; peekBtn.disabled = on; startBtn.disabled = on; for (const b of joinBox.querySelectorAll("button")) b.disabled = on; };

  async function look() {
    if (busy) return;
    msg.textContent = "正在看这个群…"; msg.className = "field-msg";
    setChildren(joinBox);
    peeked = null;
    setBusy(true);
    try {
      peeked = await peekInvite(inviteInput.value, dbInput.value);
      profile = freshProfile(peeked.peek.members);
      msg.textContent = ""; msg.className = "field-msg";
      showGroup();
    } catch (e) {
      fail(e, dbInput.value.trim() ? "firebase" : "hosted");
    } finally {
      setBusy(false);
    }
  }

  async function join(asSlot = null) {
    if (busy || !peeked) return;
    if (!asSlot && !profile.nick.trim()) { msg.textContent = "先起个昵称吧"; msg.className = "field-msg bad"; return; }
    setBusy(true);
    msg.textContent = "正在加入…"; msg.className = "field-msg";
    try {
      const c = await joinInvite(peeked, { ...profile, character, outfit }, asSlot);
      if (asSlot && (c.profile?.character === "lulu" || c.profile?.character === "lumei")) {
        // my other device's member: the pet on this desktop is that member's character (and outfit) too
        character = c.profile.character;
        if (typeof c.profile.outfit === "string") outfit = c.profile.outfit;
      }
      finish(true);
    } catch (e) {
      fail(e, peeked.databaseURL ? "firebase" : "hosted");
      setBusy(false);
    }
  }

  function showGroup() {
    const { peek } = peeked;
    const list = Object.values(peek.members);
    const full = list.length >= 8;
    setChildren(joinBox,
      h("div.set-note", `「${peek.name ?? "没起名的群"}」 · ${list.length} / 8 人：${list.map((m) => m.nick).join("、") || "还没人"}`),
      full ? h("div.field-msg.bad", "这个群满了（最多 8 人）") : null,
      full ? null : profileFields(profile, { look: false }),
      full ? null : h("div.row-end", h("button.btn.primary", { type: "button", onclick: () => join(null) }, "加入并开始")),
      list.length ? h("div.set-note", "已经在群里（这是我的另一台设备）：") : null,
      list.length ? h("div.set-actions", list.map((m) => h("button.btn.small", { type: "button", onclick: () => join(m.slot) }, `我是 ${m.nick}`))) : null);
  }

  const el = h("section.solo-setup", { "aria-label": "一个人用" },
    h("h2", "一个人用（不用配对）"),
    h("div.muted", "桌面上住一只你自己的宠物。传话、串门要配对才有；以后想配对，设置 → 连接 里随时能加。"),
    h("div.field", h("span.field-label", "角色"), h("div", chars)),
    h("div.field", h("span.field-label", "造型"), h("div.wd-select-row", outfitSelect, lookPick.button), lookPick.grid),
    h("div.row-end", startBtn),
    h("div.solo-join",
      h("div.field-label", "有群邀请？粘贴进来直接加入"),
      h("div.muted.small", "群是 2–8 个朋友一起的客厅，只要邀请文字，不用配对、不用账号。"),
      inviteInput, dbInput,
      h("div.row-end", peekBtn),
      msg,
      joinBox));
  return { el };
}
