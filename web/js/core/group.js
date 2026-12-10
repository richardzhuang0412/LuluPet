// Groups (噜噜客厅, docs/group-protocol.md): G1 code, keys, sealed records, and the validation every receiver applies.
// Port of relay/spec/group-e2e.mjs on top of e2e.js (same seal / open, own info strings and AAD prefix);
// relay/spec/group-vectors.json pins the bytes (web/tests/group.test.mjs). Pure + WebCrypto; nothing here logs.
//
//   code "G1-ABCDEF-GHJKLM-NPQRST-UVWXYZ" → secret = the 24 chars (same alphabet / generator as R1)
//   routingId = base32lower(HKDF(secret, "lulupet-hosted-v1", "lulupet/group-route/v1", 20 bytes))
//   key       = HKDF(secret, "lulupet-hosted-v1", "lulupet/group-e2e/v1", 32) → non-extractable AES-256-GCM CryptoKey
//   aad       = "lulupet/group-e2e/v1\n" + routingId + "\n" + path + "\n" + canonical(outer)
// Paths are relative to /groups/<routingId>/.

import { CODE_ALPHABET, SECRET_LENGTH, base32lower, hkdfParams, ikm, seal, open } from "./e2e.js";

export const GROUP_PREFIX = "G1";
export const GROUP_ROUTE_INFO = "lulupet/group-route/v1";
export const GROUP_KEY_INFO = "lulupet/group-e2e/v1";
export const GROUP_AAD_PREFIX = "lulupet/group-e2e/v1";
export const GROUP_SLOTS = Object.freeze(["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8"]);
export const SLOT = /^m[1-8]$/;
export const CLAIM_KEY = /^[a-z2-7]{16}$/;
export const GROUP_MESSAGE_KINDS = Object.freeze(["text", "sticker", "poke", "emote", "gather", "gatherReply", "join", "leave", "rename", "recode"]);
export const ROOM_ACTIONS_MAX = 24;
export const NICK_MAX = 32;            // wire limit (UTF-16 units); the UI keeps nicknames ≤ 8 characters
export const NICK_UI_MAX = 8;
export const GROUP_NAME_MAX = 24;      // wire limit; the UI keeps names ≤ 12 characters
export const GROUP_NAME_UI_MAX = 12;
export const TEXT_MAX = 500;
export const GATHER_MS = 30 * 60_000;  // 开黑集合 lasts 30 min
export const ONLINE_MS = 120_000;      // online = now − lastSeen < 120 s (receiver's clock)
export const HEARTBEAT_MS = 45_000;
export const AWAY_MS = 10 * 60_000;    // 离开电脑: online, but no input for 10 min (the sealed `activeAt`)

/** Away per §4a: not me, online, and the last input more than 10 min ago (receiver's clock). */
export const groupAway = (presence, now) => Number.isSafeInteger(presence?.activeAt) && now - presence.activeAt > AWAY_MS;

/**
 * The 8 member colours (index 0–7 on the wire). Shared with the Mac (Sources/…): the same index must look the same
 * everywhere, so change both together.
 */
export const GROUP_COLORS = Object.freeze(["#ff9f43", "#3d8bfd", "#ef5da8", "#8e6cf1", "#20b486", "#e5534b", "#c9a227", "#17a2b8"]);
export const GROUP_COLOR_NAMES = Object.freeze(["橙", "蓝", "粉", "紫", "绿", "红", "金", "青"]);
export const FORMER_COLOR = "#9aa0a6";

/** "g1-abcd ef…" → the 24 secret chars, or null. R1 codes and old 24-char codes are not group codes. */
export function parseGroupCode(raw) {
  if (typeof raw !== "string") return null;
  const s = raw.toUpperCase().replace(/[\s-]/gu, "");
  if (!s.startsWith(GROUP_PREFIX)) return null;
  const body = s.slice(GROUP_PREFIX.length);
  if (body.length !== SECRET_LENGTH || [...body].some((c) => !CODE_ALPHABET.includes(c))) return null;
  return body;
}
export const formatGroupCode = (secret) => [GROUP_PREFIX, ...secret.match(/.{6}/g)].join("-");
/** Stored form: "G1" + 24 chars. */
export const storedGroupCode = (secret) => GROUP_PREFIX + secret;
/** Masked like pair codes: "G1-ABCDEF-••••••-••••••-••WXYZ" (enough to recognise it, not to use it). */
export const maskGroupCode = (secret) => {
  const f = formatGroupCode(secret);
  return f.slice(0, 9) + f.slice(9, -4).replace(/[A-Z0-9]/g, "•") + f.slice(-4);
};

/** A fresh secret (24 × 5 bits from the CSPRNG; 256 % 32 = 0, so no bias). */
export function generateGroupSecret(random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n))) {
  return Array.from(random(SECRET_LENGTH), (b) => CODE_ALPHABET[b & 31]).join("");
}
export const newClaimKey = (random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n))) => base32lower(random(10));

/**
 * Pasted invite text → {secret, databaseURL?} or null. The text may carry a database URL (self-hosted groups:
 * "G1-… 数据库 <Firebase 地址>"); without one the group is on 噜噜中转.
 */
export function parseInvite(text) {
  if (typeof text !== "string") return null;
  const m = /G1[\s-]*(?:[A-Z0-9][\s-]*){24}/i.exec(text);
  const secret = m ? parseGroupCode(m[0]) : null;
  if (!secret) return null;
  const u = /https?:\/\/[A-Za-z0-9.:-]+/i.exec(text.slice(0, m.index) + " " + text.slice(m.index + m[0].length));
  return u ? { secret, databaseURL: u[0].replace(/[).,;]+$/, "") } : { secret };
}

/** The invite text people paste into WeChat. */
export function inviteText(secret, databaseURL = null) {
  const code = formatGroupCode(secret);
  return databaseURL
    ? `来噜噜客厅开黑：${code}　数据库 ${databaseURL}（打开噜噜桌宠 → 设置 → 群 → 加入）`
    : `来噜噜客厅开黑：${code}（打开噜噜桌宠 → 设置 → 群 → 加入）`;
}

/** {routingId, key, aad}: pass it to the seal / open helpers. The key is a non-extractable CryptoKey. */
export async function deriveGroup(secret) {
  if (typeof secret !== "string" || secret.length !== SECRET_LENGTH) throw new Error("bad group secret");
  const subtle = globalThis.crypto.subtle;
  const base = await ikm(secret);
  const routingId = base32lower(new Uint8Array(await subtle.deriveBits(hkdfParams(GROUP_ROUTE_INFO), base, 160)));
  const key = await subtle.deriveKey(hkdfParams(GROUP_KEY_INFO), base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  return { routingId, key, aad: GROUP_AAD_PREFIX };
}

// ---- sealing (same shapes as relay/spec/group-e2e.mjs) ----

/** members/<slot> = {k, at, n, c}; inner {k, nick, character, color, outfit?, joinedAt, app?}. */
export function sealMember(g, slot, { k, at, ...inner }, nonce) {
  return seal(g, `members/${slot}`, { k, at }, { k, ...inner }, nonce);
}
/** presence/<slot> heartbeat = {lastSeen, device?, n, c} (PATCH, so `room` stays). `device` outer only if a token. */
export function sealPresence(g, slot, { lastSeen, device, ...inner }, nonce) {
  const outer = { lastSeen };
  if (device !== undefined) {
    if (typeof device === "string" && /^[A-Za-z0-9._:-]{1,64}$/.test(device)) outer.device = device;
    else inner.device = device;
  }
  return seal(g, `presence/${slot}`, outer, inner, nonce);
}
/** presence/<slot>/room = {n, c}; inner = a room position. */
export const sealRoom = (g, slot, pos, nonce) => seal(g, `presence/${slot}/room`, {}, pos, nonce);
/** messages/<key> = {from, ts, kind: "sealed", v: 2, p, n, c}; `to` stays inside. */
export const sealGroupMessage = (g, msgKey, msg, pushHint = groupPushHint(msg?.kind), nonce) =>
  seal(g, `messages/${msgKey}`, { from: msg.from, ts: msg.ts, kind: "sealed", v: 2, p: pushHint }, msg, nonce);
/** meta/name = {at, n, c}; inner {name, by, nick, at}. */
export const sealMetaName = (g, { at, ...inner }, nonce) => seal(g, "meta/name", { at }, { at, ...inner }, nonce);
export const openGroup = (g, path, envelope) => open(g, path, envelope);

/** Push hint per kind (§6): "m" for text / sticker / poke / gather, "0" otherwise. */
export const groupPushHint = (kind) => (["text", "sticker", "poke", "gather"].includes(kind) ? "m" : "0");

// ---- validation (receivers drop anything that fails) ----

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v, max) => typeof v === "string" && v.length <= max;
export const isSlot = (s) => typeof s === "string" && SLOT.test(s);
export const isClaimKey = (k) => typeof k === "string" && CLAIM_KEY.test(k);
export const cleanCharacter = (c) => (c === "lumei" ? "lumei" : "lulu");
export const cleanColor = (c) => (Number.isInteger(c) && c >= 0 && c < GROUP_COLORS.length ? c : 0);
export const colorOf = (c) => GROUP_COLORS[cleanColor(c)];

/** Opened room position check (same as the reference isRoomPos). */
export function isRoomPos(p) {
  const unit = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;
  return isObj(p) && unit(p.x) && (p.y === undefined || unit(p.y))
    && (p.facing === "l" || p.facing === "r") && typeof p.action === "string" && p.action.length >= 1
    && p.action.length <= ROOM_ACTIONS_MAX && Number.isSafeInteger(p.at)
    && (p.dur === undefined || (Number.isSafeInteger(p.dur) && p.dur >= 0 && p.dur <= 60_000));
}

/**
 * A member record (outer `k` + opened inner) → {slot, k, nick, character, color, outfit, joinedAt, app, at} or null.
 * Inner `k` must equal outer `k` (a record copied from another member is dropped).
 */
export function memberFrom(slot, outer, inner) {
  if (!isSlot(slot) || !isObj(outer) || !isObj(inner)) return null;
  if (!isClaimKey(outer.k) || inner.k !== outer.k) return null;
  if (!str(inner.nick, NICK_MAX) || inner.nick.trim() === "") return null;
  if (inner.character !== "lulu" && inner.character !== "lumei") return null;
  return {
    slot, k: outer.k, nick: inner.nick, character: inner.character, color: cleanColor(inner.color),
    outfit: str(inner.outfit, 64) ? inner.outfit : null,
    joinedAt: Number.isSafeInteger(inner.joinedAt) ? inner.joinedAt : 0,
    app: str(inner.app, 32) ? inner.app : null,
    at: Number.isSafeInteger(outer.at) ? outer.at : 0,
  };
}

/**
 * An opened group message → the message (unknown fields kept) or null. Checks `from` / `ts` (open() already ties
 * them to the outer ones), `k`, `nick`, `to`, and the per-kind fields the UI reads. Unknown kinds pass (kept, ignored).
 */
export function groupMessageFrom(key, m) {
  if (!isObj(m) || !isSlot(m.from) || !Number.isSafeInteger(m.ts) || m.ts <= 0) return null;
  if (!str(m.kind, 32) || m.kind === "") return null;
  if (m.k !== undefined && !isClaimKey(m.k)) return null;
  if (!str(m.nick ?? "", NICK_MAX)) return null;
  if (m.to !== undefined && !isSlot(m.to)) return null;
  switch (m.kind) {
    case "text": if (!str(m.text, TEXT_MAX) || m.text === "") return null; break;
    case "sticker": if (!str(m.stickerId, 64) || m.stickerId === "") return null; break;
    case "emote": if (!str(m.emote, ROOM_ACTIONS_MAX) || m.emote === "") return null; break;
    case "gather": if (!Number.isSafeInteger(m.until)) return null; break;
    case "gatherReply": if (!str(m.of, 64) || !["in", "later", "out"].includes(m.answer)) return null; break;
    case "rename": if (!str(m.name, GROUP_NAME_MAX)) return null; break;
    default: break;
  }
  return { ...m, id: key };
}

/** meta/name inner → {name, by, nick, at} or null. */
export function metaNameFrom(inner) {
  if (!isObj(inner) || !str(inner.name, GROUP_NAME_MAX)) return null;
  return { name: inner.name, by: isSlot(inner.by) ? inner.by : null, nick: str(inner.nick, NICK_MAX) ? inner.nick : "", at: Number.isSafeInteger(inner.at) ? inner.at : 0 };
}

/** Kinds shown as lines in the group record (emote / gatherReply only animate; unknown kinds are ignored). */
export const LOGGED_KINDS = Object.freeze(["text", "sticker", "poke", "gather", "join", "leave", "rename", "recode"]);

/** Base message fields for a member (copies of nick / character / outfit, so the record stays readable). */
export function baseMessage(me, kind, ts, extra = {}) {
  const m = { from: me.slot, k: me.k, nick: me.nick, kind, ts, v: 1, character: me.character, color: cleanColor(me.color) };
  if (me.outfit) m.outfit = me.outfit;
  return { ...m, ...extra };
}

/** First colour nobody in `members` uses (all used: the least used one), as the Mac's GroupColors.firstFree. */
export function freeColor(members, preferred = null) {
  const counts = GROUP_COLORS.map(() => 0);
  for (const m of Object.values(members ?? {})) if (Number.isInteger(m?.color) && counts[m.color] !== undefined) counts[m.color]++;
  if (preferred !== null && counts[cleanColor(preferred)] === 0) return cleanColor(preferred);
  return counts.indexOf(Math.min(...counts));
}

/** Trim a nickname / group name to the UI limit (code points, not UTF-16 units). */
export const clip = (s, max) => [...String(s ?? "").trim()].slice(0, max).join("");

/** Online per the spec: lastSeen within 120 s of the receiver's clock. */
export const groupOnline = (lastSeen, now) => Number.isSafeInteger(lastSeen) && lastSeen > 0 && now - lastSeen < ONLINE_MS;
