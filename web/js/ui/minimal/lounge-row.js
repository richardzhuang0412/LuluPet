// 极简模式's 群 / 客厅: the same group feature as the full page (ui/lounge/group-feature.js: channel, controller, settings
// 「群」), shown as ONE plain row 「🏠 客厅 · 3 人在 · 2 条新消息」 above the chat — no pets, no animation. A click opens the
// 客厅 itself: a pinned Document PiP window where Chrome / Edge allow it, else a sheet over the page (the room is only
// drawn while it is open). Not in a group: no row (settings 「群」 builds or joins one).

import { h, setChildren } from "../dom.js";
import { openSheet } from "../sheets.js";
import { createGroupFeature } from "../lounge/group-feature.js";
import { loungeRowText } from "./logic.js";

export function createMiniLounge({ deviceId, isQuiet, look, openSettings }) {
  const row = h("button.mi-lounge", { type: "button", hidden: true, "aria-label": "打开客厅", onclick: () => open() });
  let detachSheet = null;

  const group = createGroupFeature({
    deviceId, isQuiet, look, openSettings,
    openRoom: () => open(),
    onBadge: () => render(),
  });

  async function open() {
    if (!group.controller) return;
    if (group.pipOK() && await group.popout({ quiet: true })) return;
    detachSheet?.();
    const box = h("div.mi-lounge-sheet");
    openSheet({ icon: "🏠", title: "客厅", body: box });
    const detach = group.attachView(box);
    // the sheet has no close callback: the room goes (and stops counting as open) once its box leaves the page
    let watch = null;
    const close = () => { watch?.disconnect(); detach(); if (detachSheet === close) detachSheet = null; };
    watch = new MutationObserver(() => { if (!box.isConnected) close(); });
    watch.observe(document.body, { childList: true, subtree: true });
    detachSheet = close;
  }

  function render() {
    const s = group.summary();
    row.hidden = !s.inGroup;
    if (!s.inGroup) return;
    const t = loungeRowText(s);
    setChildren(row, h("span.mi-lounge-text", t.main), t.unread ? h("span.mi-lounge-unread", t.unread) : null);
  }
  group.onSummary(render);
  group.onChange(render);
  // members go offline without any event (lastSeen older than 2 min): look again now and then
  setInterval(render, 15_000);

  return {
    el: row,
    group,
    start: () => group.start().then(render),
    settingsSection: (rerender) => group.settingsSection(rerender),
    setLook: (l) => group.setLook(l),
  };
}
