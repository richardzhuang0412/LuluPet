// 一个人用 (no pair) on the web and Windows, like the Mac's 「一个人」 mode: my own pet on the desktop, the tools, the
// group (群 / 客厅) and the settings — nothing that needs TA. Pure rules only; js/app.js applies them.
//   stored config {server: "solo", character} (core/config.js) — a paired config is never "solo", so paired users
//   see exactly what they saw before.

/** The panel's tabs in order (index.html #tabbar). */
export const ALL_TABS = Object.freeze(["compose", "history", "lounge", "tools", "settings"]);
/** Without a pair there is nobody to 传话 to and no pair record (记录) to read. */
export const SOLO_TABS = Object.freeze(["lounge", "tools", "settings"]);

export const isSolo = (config) => config?.server === "solo";

/** The tabs shown for this config. */
export const tabsFor = (config) => (isSolo(config) ? SOLO_TABS : ALL_TABS);

/**
 * The tab actually opened when `tab` is asked for (a stored panelTab, ?tab=, 传话… from a shortcut or the tray, a
 * double-click on the pet). Paired: unchanged (unknown → 传话). Solo: 传话 / 记录 / unknown → the 客厅 when in a group,
 * else 小工具.
 */
export function tabFor(config, tab, { inGroup = false } = {}) {
  const tabs = tabsFor(config);
  if (tabs.includes(tab)) return tab;
  if (!isSolo(config)) return "compose";
  return inGroup ? "lounge" : "tools";
}

/**
 * What a pair needs, by feature: false in solo. One place to read, so the app gates by name rather than by
 * scattered `server === "solo"` checks.
 */
export function pairFeatures(config) {
  const paired = !isSolo(config);
  return Object.freeze({
    channel: paired,        // the pair channel (presence, messages, read receipts, heartbeats)
    compose: paired,        // 传话… (menu, compose button, Windows tray / Ctrl+Alt+M)
    history: paired,        // 记录 (the pair's chat record)
    visit: paired,          // 去找TA 🏃
    peek: paired,           // 偷看 TA 👀
    partnerLine: paired,    // TA's status line (title bar, 🍊 menu note, Windows tray)
    toolsSync: paired,      // 眼药水 synced through the pair's database (solo: this browser only)
    minimal: paired,        // 极简模式 is a pair inbox; solo keeps the pet
  });
}

/**
 * The first-run 「一个人用」 page finished: what goes into storage (`store` = {get, set} over `lulupet.*`, like
 * js/ui/store.js). The outfit is the outfit controller's `outfitCurrent[character]` (it keeps changing every 30
 * minutes unless pinned, as for everyone); the panel opens on the 客厅 after joining a group, else on 小工具.
 */
export function saveSolo(store, { character, outfit = null, joined = false }) {
  if (character !== "lulu" && character !== "lumei") throw new Error("character must be lulu or lumei");
  store.set("config", { server: "solo", character });
  if (typeof outfit === "string" && outfit) {
    const cur = store.get("outfitCurrent", {});
    store.set("outfitCurrent", { ...(cur && typeof cur === "object" && !Array.isArray(cur) ? cur : {}), [character]: outfit });
  }
  store.set("panelTab", joined ? "lounge" : "tools");
  // Windows: the panel is not on screen after the reload (only the pet), so the 客厅 window opens once by itself
  store.set("openLoungeOnce", !!joined);
}

/**
 * Stands in for the pair channel (net/channel.js) when there is no pair: no network at all. start() reports my
 * seat once — not yielding (no Mac holds it), my character, mode "solo" — so the outfit controller, the pet and
 * 设置 →「我」 work as usual. Everything else is a no-op (the app does not offer what would call it).
 */
export class SoloChannel extends EventTarget {
  constructor({ config } = {}) {
    super();
    this.character = config?.character === "lumei" ? "lumei" : "lulu";
  }
  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  start() {
    this.emit("mySeat", { presence: null, yielding: false, identity: { character: this.character, mode: "solo" } });
    return Promise.resolve();
  }
  stop() {}
  send(msg) { return msg; }
  markRead() {}
  setLook() {}
  setDnd() {}
  setFocus() {}
  peekPartner() { return Promise.resolve(null); }
  signOff() { return Promise.resolve(false); }
}
