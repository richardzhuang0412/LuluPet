// 💬 意见反馈 sheet (设置 → 更多, and the Windows / Linux tray's 「💬 意见反馈…」). The rules (payload, limits, draft,
// answers) are js/core/feedback.js; this file only draws its state. Sent to the author's relay (relayURL(): the
// built-in 噜噜中转 address or the dev override `lulupet.devRelayURL`), never to a pair's own database.

import { h, setChildren } from "./dom.js";
import { openSheet } from "./sheets.js";
import { store } from "./store.js";
import { relayURL } from "./deps.js";
import { CATEGORIES, createFeedbackForm, feedbackPlatform, sendFeedback } from "../core/feedback.js";

/** Opens the sheet. `version()` → this app's version ("0.28.1"; the web reads version.json, the apps their own). */
export function openFeedback({ version = () => null } = {}) {
  const desktop = globalThis.window?.luluDesktop ?? null;
  const platform = feedbackPlatform(desktop);
  const sheet = openSheet({ icon: "💬", title: "意见反馈", subtitle: "遇到问题、想要的功能、想夸夸，都可以告诉作者", body: [] });
  const card = sheet.el;
  const form = createFeedbackForm({
    storage: store,
    platform,
    version: () => (desktop?.isDesktop ? desktop.version : null) || version(),
    send: (payload) => sendFeedback(payload, { base: relayURL(), fetchFn: (...a) => fetch(...a), online: globalThis.navigator?.onLine !== false }),
    onChange: () => update(),
  });

  // Built once; edits only update text / attributes, so typing never loses the caret.
  const segs = CATEGORIES.map((c) => h("button.seg", { type: "button", role: "radio", dataset: { value: c.value },
    onclick: () => form.setCategory(c.value) }, c.label));
  const text = h("textarea.fb-text", { rows: 6, maxlength: 2000, "aria-label": "想说的话", oninput: (e) => form.setText(e.target.value) });
  const counter = h("span.fb-count", { "aria-live": "off" });
  const contact = h("input.fb-contact", { type: "text", maxlength: 100, autocomplete: "off", placeholder: "比如小红书昵称 / 邮箱",
    "aria-label": "联系方式（选填）", oninput: (e) => form.setContact(e.target.value) });
  const along = h("div.set-note.fb-along");
  const status = h("div.fb-status", { role: "status", "aria-live": "polite" });
  const send = h("button.pill-btn.filled.fb-send", { type: "button", onclick: () => form.submit() }, "发送");
  const formBox = h("div.fb-form",
    h("div.segmented.fb-cats", { role: "radiogroup", "aria-label": "反馈类型" }, segs),
    text,
    h("div.fb-row", counter),
    h("label.fb-label", "联系方式（选填，比如小红书昵称 / 邮箱）", contact),
    along,
    h("div.fb-actions", status, send));
  const thanks = h("div.fb-thanks", { hidden: true },
    h("div.fb-thanks-big", "🥰"),
    h("div.fb-thanks-line", "谢谢！已经收到啦"),
    h("div.set-note", "作者会看到的～"),
    h("div.fb-actions", h("button.pill-btn", { type: "button", onclick: () => form.again() }, "再写一条")));
  sheet.set([formBox, thanks]);

  function update() {
    const st = form.state();
    const sent = st.status === "sent";
    formBox.hidden = sent;
    thanks.hidden = !sent;
    for (const b of segs) b.setAttribute("aria-checked", String(b.dataset.value === st.category));
    if (text.value !== st.text) text.value = st.text;
    if (contact.value !== st.contact) contact.value = st.contact;
    text.placeholder = st.placeholder;
    counter.textContent = `${st.count} / ${st.max}`;
    counter.classList.toggle("over", st.count > st.max);
    along.textContent = st.sentAlong;
    const err = !["idle", "sending", "sent"].includes(st.status);
    status.textContent = st.status === "idle" ? "" : (st.message ?? "");
    status.classList.toggle("err", err);
    send.disabled = !st.canSend;
    send.textContent = st.status === "sending" ? "发送中…" : "发送";
    text.disabled = contact.disabled = st.status === "sending";
  }
  update();
  if (!form.state().text) text.focus({ preventScroll: true });
  return { el: card, form };
}

/** The 「💬 意见反馈」 button in 设置 → 更多. */
export function feedbackButton(version) {
  return h("button.pill-btn", { type: "button", onclick: () => openFeedback({ version }) }, "💬 意见反馈");
}
