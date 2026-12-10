// The group's settings in this browser: localStorage `lulupet.group` — never inside `lulupet.config` (the pair's),
// so a pair change or an older build cannot drop it (upgrade-compat §24). Pure validation.
//
//   stored: {v: 1, server: "hosted" | "firebase", databaseURL? (firebase only), code: "G1…", slot, k,
//            profile: {nick, character, color, outfit?}}
//   normalized: the same + secret, databaseURL resolved (噜噜中转 → the relay address, never stored)

import { parseGroupCode, storedGroupCode, isSlot, isClaimKey, cleanCharacter, cleanColor, clip, NICK_UI_MAX } from "./group.js";
import { validateDatabaseURL } from "./config.js";
import { RELAY_URL } from "./hosted.js";

export const GROUP_STORAGE_KEY = "group";   // under the `lulupet.` prefix

export function cleanProfile(p) {
  const nick = clip(p?.nick, NICK_UI_MAX);
  return {
    nick: nick || "我",
    character: cleanCharacter(p?.character),
    color: cleanColor(p?.color),
    outfit: typeof p?.outfit === "string" && p.outfit.length <= 64 && !p.outfit.includes("/") ? p.outfit : null,
  };
}

/** → {ok: true, config} | {ok: false, reason}. */
export function validateGroupConfig(raw, { relayURL = () => RELAY_URL } = {}) {
  if (!raw || typeof raw !== "object") return { ok: false, reason: "还没有加入群" };
  const secret = parseGroupCode(raw.code ?? "");
  if (!secret) return { ok: false, reason: "群码应为 G1- 开头，后面 24 位" };
  if (!isSlot(raw.slot) || !isClaimKey(raw.k)) return { ok: false, reason: "群设置不完整" };
  let server = "hosted", databaseURL;
  if (raw.server === "firebase") {
    const db = validateDatabaseURL(raw.databaseURL);
    if (!db.ok) return db;
    server = "firebase";
    databaseURL = db.url;
  } else databaseURL = relayURL();
  return { ok: true, config: { server, databaseURL, secret, code: storedGroupCode(secret), slot: raw.slot, k: raw.k, profile: cleanProfile(raw.profile) } };
}

/** What goes into localStorage (no relay address, no derived values). */
export function storedGroupConfig(c) {
  const out = { v: 1, server: c.server === "firebase" ? "firebase" : "hosted", code: storedGroupCode(c.secret), slot: c.slot, k: c.k, profile: cleanProfile(c.profile) };
  if (out.server === "firebase") out.databaseURL = c.databaseURL;
  return out;
}

/** Chinese reason for a failed group request (null = transient: offline / timeout). */
export function groupErrorReason(err, server) {
  if (!err || typeof err !== "object") return null;
  if (err.kind === "http") {
    if (err.status === 404) return server === "firebase" ? "数据库地址有误 (HTTP 404)" : "中转还不支持群（等噜噜中转升级后再试）";
    if (err.status === 401 || err.status === 403) {
      return server === "firebase" ? "数据库规则里还没有群（groups）那一段，按 Firebase 配置教程补上" : `中转拒绝了这个请求 (HTTP ${err.status})`;
    }
    if (err.status === 400) return server === "firebase" ? "数据库规则缺少群消息的 ts 索引 (HTTP 400)" : "请求格式不对 (HTTP 400)";
    if (err.status === 429) return "请求太频繁，稍后再试";
    return null;
  }
  if (err.kind === "cancelled") return server === "firebase" ? "数据库规则拒绝访问群" : "中转拒绝访问";
  if (err.kind === "badURL") return "数据库地址格式有误";
  return null;
}

/** The feed reports pair wording (firebase.js misconfigurationReason); map it to the group's by HTTP status. */
export function groupFeedReason(reason, server) {
  const m = /HTTP (\d{3})/.exec(String(reason ?? ""));
  if (m) return groupErrorReason({ kind: "http", status: Number(m[1]) }, server) ?? reason;
  if (/拒绝访问/.test(String(reason))) return groupErrorReason({ kind: "cancelled" }, server);
  return reason;
}
