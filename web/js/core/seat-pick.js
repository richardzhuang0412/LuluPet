// Picking a seat while pairing (web / Windows, js/ui/setup.js) must never depend on reading the seats (v0.26.1,
// 「选不了座位」 during the relay outage). Pure.
//
//   seatReadFailure(e, {hosted, online, failures}) → {blocking, text}
//     blocking: the entered data is wrong (own Firebase: 400 / 401 / 403 / 404) → say so, no seats (picking would not
//     help); anything else (no network, the relay busy / over its limit / down, timeouts, a 1027 page = a network error)
//     → the seats are shown without their state, with a gentle note; the pick is checked once the app can read them.
//   initialPick({current, code, preferred, read}) → the seat checked when the options appear.
//   blindSeatHint({mine, partner, myDevice, myCharacter}) → null | {seat, text}: a seat picked without the read, once
//     both seats are readable: someone else's device is on my seat while the other seat was never used → one hint.
//
// Wording follows core/link.js: 「网络断开」 only when this device has no network; 「噜噜中转现在太挤了」 when the
// relay said "wait" (429 / 5xx / throttled) or keeps failing while the network is fine.

import { classifyLink } from "./link.js";

/** lulupet.<key>: {seat, character} after a seat was picked without reading the seats (js/ui/seat-check.js). */
export const SEAT_UNVERIFIED_KEY = "seatUnverified";

export const SEAT_NAME = Object.freeze({ lulu: "噜噜座", lumei: "噜妹座" });
const CHAR_NAME = { lulu: "噜噜", lumei: "噜妹" };

/** Why the seats could not be read, as the setup page says it. `failures` = reads that failed in a row (≥ 1). */
export function seatReadFailure(e, { hosted = false, online = true, failures = 1 } = {}) {
  const s = Number(e?.status) || null;
  if (!hosted && (s === 400 || s === 401 || s === 403 || s === 404)) {
    if (s === 404) return { blocking: true, text: "数据库地址有误 (HTTP 404)" };
    if (s === 400) return { blocking: true, text: "数据库规则缺少 ts 索引 (HTTP 400)" };
    return { blocking: true, text: `数据库规则拒绝访问 (HTTP ${s})` };
  }
  const kind = e?.kind ?? null;
  const trouble = classifyLink({ kind, status: s, online, failures, hosted });
  if (trouble === "offline") return { blocking: false, text: "这台电脑现在网络断开了" };
  if (trouble === "busy") return { blocking: false, text: s ? `噜噜中转现在太挤了 (HTTP ${s})` : "噜噜中转现在太挤了" };
  if (hosted) return { blocking: false, text: s ? `噜噜中转暂时出错了 (HTTP ${s})` : "暂时连不上噜噜中转" };
  return { blocking: false, text: s ? `数据库暂时出错了 (HTTP ${s})` : "连不上数据库（公司网络或代理可能拦了 firebaseio.com）" };
}

/** The note under the two seats when their state is unknown. */
export function blindSeatNote(reason, { hosted = true } = {}) {
  return hosted
    ? `暂时看不到两边的状态（${reason}），可以先按你的角色选那一边，之后会自动对上`
    : `暂时看不到两边的状态（${reason}），可以先选你那台 Mac 坐的那一边（一般就是你的角色），之后会自动对上`;
}

/** The option label when the seat's state is unknown. */
export function blindSeatLine(seat) {
  return `${SEAT_NAME[seat]}：现在看不到状态`;
}

/**
 * The seat checked when the options appear: the saved seat when the code is the saved one; with the seats unread,
 * the character the person already uses (`preferred`: 一个人用's character when pairing from there); else none.
 */
export function initialPick({ current = null, code = null, preferred = null, read = true } = {}) {
  if (current?.pairCode && current.pairCode === code && (current.seat === "lulu" || current.seat === "lumei")) return current.seat;
  if (!read && (preferred === "lulu" || preferred === "lumei")) return preferred;
  return null;
}

/**
 * After a seat picked without the read (stored `seatUnverified` = {seat, character}): `mine` = my seat's presence
 * as first read (before this device's own heartbeat lands), `partner` = the other seat's. Hint when another device
 * wrote my seat and the other seat was never used — the likely case of having taken TA's seat — unless that device
 * plays the character I already use (then it is probably my own Mac / other browser).
 */
export function blindSeatHint({ mine, partner, myDevice, myCharacter = null, seat }) {
  const d = mine && typeof mine === "object" ? mine.device : null;
  if (typeof d !== "string" || !d || d === myDevice) return null;
  if (partner != null) return null;   // the other seat is in use: I am most likely on mine
  const theirs = mine.character === "lulu" || mine.character === "lumei" ? mine.character : null;
  if (myCharacter && theirs === myCharacter) return null;
  const other = seat === "lulu" ? "lumei" : "lulu";
  const what = [theirs ? CHAR_NAME[theirs] : null, d.startsWith("web-") ? "网页版 / Windows" : "Mac"].filter(Boolean).join(" · ");
  return {
    seat,
    text: `你选的${SEAT_NAME[seat]}上已经有另一台设备（${what}），${SEAT_NAME[other]}还没人坐过。` +
      `如果那是 TA，去 设置 → 连接 → 改连接设置 换到${SEAT_NAME[other]}；是你自己的设备就不用管。`,
  };
}

/**
 * The app's side of a seat picked without the read: feed it my seat's presence (`mySeat`, only the first read counts:
 * it is taken before this device's own heartbeat) and TA's (`partner`); once both are in, the stored flag is cleared
 * and `show(text)` is called at most once. `st` = {get, remove} (js/ui/store.js). A flag for another seat (the
 * connection was changed since) is dropped right away.
 */
export function createSeatCheck({ config, myDevice, show, st }) {
  const flag = st.get(SEAT_UNVERIFIED_KEY);
  const idle = { mySeat() {}, partner() {}, active: false };
  if (!flag || typeof flag !== "object") return idle;
  if (!config || config.server === "solo" || flag.seat !== config.seat) { st.remove(SEAT_UNVERIFIED_KEY); return idle; }
  let mine;            // undefined = not read yet
  let partner;
  let partnerKnown = false;
  let done = false;
  const check = () => {
    if (done || mine === undefined || !partnerKnown) return;
    done = true;
    st.remove(SEAT_UNVERIFIED_KEY);
    const hint = blindSeatHint({ mine, partner, myDevice, myCharacter: flag.character ?? null, seat: config.seat });
    if (hint) show(hint.text);
  };
  return {
    active: true,
    mySeat(presence) { if (mine === undefined) { mine = presence ?? null; check(); } },
    partner(presence) { partner = presence ?? null; partnerKnown = true; check(); },
  };
}
