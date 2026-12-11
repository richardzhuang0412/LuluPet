// 「帮助」 buttons to the help page (help.html: 自建数据库 step by step + 常见问题). In a browser it opens the copy next to
// this app in a new tab (any deployment: app.richzlulupet.com, a pair's own Firebase Hosting, local dev). In the Windows
// client the page runs on http://127.0.0.1:<port>, where new windows are denied (windows/main.js), so it opens the
// public page in the system browser instead, like every other external link there.
// Sections: #firebase (自建数据库), #firebase-group (群搬家), #faq, #install, #relay, #relay-full (「噜噜中转现在满了」),
// #update, #uninstall, #windows-blocked, #solo, #feedback (怎么给作者提意见).

import { h } from "./dom.js";

export const HELP_URL = "https://app.richzlulupet.com/help";

/** Where 「帮助」 goes: [how, url]. `desktop` = window.luluDesktop (Windows) or null; `base` = this page's URL. */
export function helpTarget(section = "", { desktop = null, base = "" } = {}) {
  const hash = section ? `#${section}` : "";
  if (desktop?.isDesktop && typeof desktop.openExternal === "function") return ["external", HELP_URL + hash];
  return ["tab", new URL(`help.html${hash}`, base).href];
}

/** A button that opens the help page (`section` = an id above, optional). */
export function helpButton(text = "帮助", section = "", cls = "button.pill-btn") {
  return h(cls, { type: "button", onclick: (e) => {
    // The window the click happened in (the panel may be its own popup window: that one has the user activation).
    const win = e.currentTarget.ownerDocument.defaultView ?? window;
    const desktop = globalThis.window?.luluDesktop ?? null;
    const [how, url] = helpTarget(section, { desktop, base: document.baseURI });
    if (how === "external") desktop.openExternal(url);
    else win.open(url, "_blank", "noopener");
  } }, text);
}
