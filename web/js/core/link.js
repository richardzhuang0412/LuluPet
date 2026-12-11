// Why the server can't be reached right now (v0.26, = the Mac's LuluCore RelayLink): the person sees the real reason —
// 「网络断开」 only when this device really has no network; 「噜噜中转现在太挤了」 when the hosted relay said "wait"
// (429 / 503 / 5xx / Cloudflare's daily limit / a hold of ours) or keeps failing while the network is fine (a real
// Cloudflare 1027 page has no CORS headers: a page only sees a network error); otherwise 「连不上…」. Pure.
//
//   classifyLink({kind, status, online, failures, hosted}) → "offline" | "busy" | "unreachable"
//   kind: FirebaseError kind ("network" | "timeout" | "throttled" | "http" …), status: HTTP status (or null),
//   online: navigator.onLine, failures: network errors to this server in a row, hosted: 噜噜中转 (else own Firebase).

/** This many network errors in a row to the relay while the device is online read as "busy". */
export const BUSY_AFTER_FAILURES = 3;

export function classifyLink({ kind = null, status = null, online = true, failures = 0, hosted = false } = {}) {
  if (online === false) return "offline";
  if (!hosted) return "unreachable";
  if (kind === "throttled") return "busy";
  const s = Number(status);
  if (s === 429 || (s >= 500 && s <= 599)) return "busy";
  if (failures >= BUSY_AFTER_FAILURES) return "busy";
  return "unreachable";
}

export const LINK_TEXT = Object.freeze({
  offline: "未连接：网络断开，正在重试",
  busy: "噜噜中转现在太挤了，正在等它空出来",
  unreachableHosted: "连不上噜噜中转，正在重试",
  unreachableOwn: "连不上数据库，正在重试",
});

/** The status line (pet's red text, settings) while the pair / group can't reach its server. */
export function linkLine(trouble, hosted) {
  if (trouble === "offline") return LINK_TEXT.offline;
  if (trouble === "busy" && hosted) return LINK_TEXT.busy;
  return hosted ? LINK_TEXT.unreachableHosted : LINK_TEXT.unreachableOwn;
}

/**
 * v0.27.1: the short form for the 桌宠 window's small pill (the whole sentence is its tooltip and shows on a tap):
 * the sentence was wider than the smallest pet window and covered 💬 / 🍊 (Windows VM test v0.27).
 */
export function linkShort(trouble, hosted) {
  if (trouble === "offline") return "⚠️ 网络断开";
  if (trouble === "busy" && hosted) return "⚠️ 中转太挤";
  return hosted ? "⚠️ 连不上中转" : "⚠️ 连不上数据库";
}

/** TA's badge while we can't reach the server (instead of a stale 🟢 在线). */
export function linkBadge(trouble, hosted) {
  if (trouble === "offline") return { dot: "⚠️", text: "网络断开" };
  return { dot: "⚠️", text: hosted ? "连不上中转" : "连不上数据库" };
}

/** The 客厅's short note after 「N 人在 · 」. */
export function loungeLinkNote(trouble) {
  if (trouble === "offline") return "断网了，重连中";
  if (trouble === "busy") return "中转太挤了，等它空出来";
  return "连不上服务器，重连中";
}

export const UNSENT_TEXT = Object.freeze({
  retry: "没发出去 · 重发",
  busy: "噜噜中转现在太挤了，这条没发出去。可以过一会儿点重发；想一直稳定，可以 10 分钟建一个自己的免费数据库 → ",
  busyLink: "怎么建",
  offline: "网络断开了，这条没发出去。连上网后点重发",
  own: "连不上数据库，这条没发出去。过一会儿点重发",
  refused: "这条没发出去（服务器不收），可以改一改再发",
});

/**
 * The helper line next to a message that did not go out: {text, link} — `link` true = append 「怎么建」 (help page
 * #relay-full). trouble null = the server refused this message for good (parked).
 */
export function unsentHelp(trouble, hosted) {
  if (trouble == null) return { text: UNSENT_TEXT.refused, link: false };
  if (trouble === "offline") return { text: UNSENT_TEXT.offline, link: false };
  if (!hosted) return { text: UNSENT_TEXT.own, link: false };
  return { text: UNSENT_TEXT.busy, link: true };
}

/** The helper is shown once per page session (pair and group share it). */
export class OnceGate {
  constructor() { this.used = false; }
  take() { if (this.used) return false; this.used = true; return true; }
}
export const helperOnce = new OnceGate();

/**
 * Which failed message carries the helper (the first one of this page session). `note(id, trouble, hosted)` after a
 * failure: true when this one gets it. `forId(id)` → {trouble, hosted} | null.
 */
export function createHelperSlot(gate = helperOnce) {
  let slot = null;
  return {
    note(id, trouble, hosted) {
      if (slot || !gate.take()) return false;
      slot = { id, trouble, hosted };
      return true;
    },
    forId: (id) => (slot && slot.id === id ? slot : null),
    /** The message was sent again / went out after all: the helper goes with it. */
    drop(id) { if (slot?.id === id) slot = { ...slot, id: null }; },
  };
}
