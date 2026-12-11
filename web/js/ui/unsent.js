// v0.26 「没发出去 · 重发」 for the pair (传话 / 记录) and the 客厅: the red retry button and the one-line helper. The
// helper shows once per page session (pair and group share it, core/link.js helperOnce): next to the first message
// that did not go out; on 噜噜中转 it offers 自建数据库 (help page #relay-full: a new tab, or the system browser in the
// Windows client — help.js helpTarget).

import { h } from "./dom.js";
import { unsentHelp, UNSENT_TEXT, createHelperSlot } from "../core/link.js";
import { helpTarget, HELP_URL } from "./help.js";

export { createHelperSlot };

/**
 * Opens the help page at #relay-full (from a click in `win`). `publicURL`: the Windows 客厅 window (no desktop bridge;
 * its window-open handler sends web addresses to the system browser, so it opens the public page).
 */
export function openRelayHelp(win = globalThis.window, { publicURL = false } = {}) {
  const desktop = win?.luluDesktop ?? globalThis.window?.luluDesktop ?? null;
  if (publicURL && !desktop?.isDesktop) { win?.open?.(HELP_URL + "#relay-full", "_blank", "noopener"); return; }
  const [how, url] = helpTarget("relay-full", { desktop, base: win?.document?.baseURI ?? globalThis.document?.baseURI ?? "" });
  if (how === "external") desktop.openExternal(url);
  else win?.open?.(url, "_blank", "noopener");
}

/** The helper line for a failed message: 「噜噜中转现在太挤了，这条没发出去。…→ 怎么建」 (or the plain wording). */
export function unsentHelpEl(trouble, hosted, { cls = "div.unsent-help", publicURL = false } = {}) {
  const { text, link } = unsentHelp(trouble, hosted);
  return h(cls, { role: "note" }, text, link
    ? h("a.unsent-help-link", { href: HELP_URL + "#relay-full", target: "_blank", rel: "noopener",
      onclick: (e) => { e.preventDefault(); openRelayHelp(e.currentTarget.ownerDocument.defaultView ?? window, { publicURL }); } }, UNSENT_TEXT.busyLink)
    : null);
}

/** The 「没发出去 · 重发」 button. */
export function retryButton(onResend, cls = "button.unsent-retry") {
  return h(cls, { type: "button", title: "再发一次", onclick: onResend }, UNSENT_TEXT.retry);
}

/** A short description of my message for the 传话 strip: “晚上吃啥” / ［表情］抱抱 / ❤️ 爱心 / 💧 叫 TA 喝水 … */
export function unsentLabel(m) {
  if (!m) return "";
  if (m.kind === "text") {
    const t = String(m.text ?? "").replace(/\s+/g, " ");
    return `“${t.length > 14 ? t.slice(0, 13) + "…" : t}”`;
  }
  if (m.kind === "sticker") return `［表情］${m.label ?? m.text?.replace(/^\[表情\]\s*/, "") ?? ""}`;
  if (m.kind === "poke") return "❤️ 爱心";
  if (m.kind === "visit") return "🏃 去找 TA";
  if (m.kind === "remind" && !m.ackOf) return m.remind === "stand" ? "🧍 叫 TA 动动" : "💧 叫 TA 喝水";
  if (m.ackOf) return "回 TA 的提醒";
  return "一条消息";
}
