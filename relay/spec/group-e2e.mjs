// Reference implementation of the group crypto and wire format (docs/group-protocol.md), on top of e2e.mjs.
// WebCrypto only. relay/spec/group-vectors.json pins the bytes; check_vectors.swift reads the info strings and the
// AAD prefix from the vector file, so CryptoKit is checked with the same script as for pairs.
//
//   code "G1-ABCDEF-GHJKLM-NPQRST-UVWXYZ"  → secret = the 24 code chars (ASCII), same alphabet as R1
//   routing id = base32lower(HKDF-SHA256(secret, salt "lulupet-hosted-v1", info "lulupet/group-route/v1", 20 bytes))
//   key        =             HKDF-SHA256(secret, salt "lulupet-hosted-v1", info "lulupet/group-e2e/v1",   32 bytes)
//   aad        = "lulupet/group-e2e/v1\n" + routingId + "\n" + path + "\n" + canonical(outer)
// Paths are relative to /groups/<routingId>/ ("members/m3", "presence/m3", "presence/m3/room", "messages/<key>",
// "meta/name").

import { CODE_ALPHABET, base32lower, hkdf, hex, seal, open } from "./e2e.mjs";

export const GROUP_PREFIX = "G1";
export const GROUP_ROUTE_INFO = "lulupet/group-route/v1";
export const GROUP_KEY_INFO = "lulupet/group-e2e/v1";
export const GROUP_AAD_PREFIX = "lulupet/group-e2e/v1";
/** Member slots. The slot IS the member id on the wire (`from`, `to`, path keys). Max 8 members. */
export const GROUP_SLOTS = ["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8"];
export const SLOT = /^m[1-8]$/;
/** Claim key of a member record: 16 chars base32 lower (80 random bits), plaintext, never changes for that member. */
export const CLAIM_KEY = /^[a-z2-7]{16}$/;
export const GROUP_MESSAGE_KINDS = ["text", "sticker", "poke", "emote", "gather", "gatherReply", "join", "leave", "rename", "recode"];
export const ROOM_ACTIONS_MAX = 24;   // `action` is a short token ("idle", "walk", "drag", "happy", "sleep", …)

const subtle = globalThis.crypto.subtle;

/** "g1-abcd ef…" → the 24 secret chars, or null. R1 codes and old 24-char codes are not group codes. */
export function parseGroupCode(raw) {
  const s = String(raw).toUpperCase().replace(/[\s-]/gu, "");
  if (!s.startsWith(GROUP_PREFIX)) return null;
  const body = s.slice(GROUP_PREFIX.length);
  if (body.length !== 24 || [...body].some((c) => !CODE_ALPHABET.includes(c))) return null;
  return body;
}
export const formatGroupCode = (secret) => [GROUP_PREFIX, ...secret.match(/.{6}/g)].join("-");

/** A fresh group secret (24 chars, 120 bits; rejection sampling is unnecessary: 32 chars = 5 bits exactly). */
export function generateGroupSecret() {
  return Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => CODE_ALPHABET[b & 31]).join("");
}
export const newClaimKey = () => base32lower(crypto.getRandomValues(new Uint8Array(10)));

/** {routingId, key, keyHex, aad} — pass it to seal() / open() of e2e.mjs or the helpers below. */
export async function deriveGroup(secret) {
  const routingId = base32lower(await hkdf(secret, GROUP_ROUTE_INFO, 20));
  const raw = await hkdf(secret, GROUP_KEY_INFO, 32);
  const key = await subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  return { routingId, key, keyHex: hex(raw), aad: GROUP_AAD_PREFIX };
}

/** members/<slot> = {k, at, n, c}; inner {k, nick, character, color, outfit?, joinedAt, app?}. */
export function sealMember(g, slot, { k, at, ...inner }, nonce) {
  return seal(g, `members/${slot}`, { k, at }, { k, ...inner }, nonce);
}
/** presence/<slot> heartbeat part = {lastSeen, device?, n, c} (written with PATCH so `room` stays). */
export function sealPresence(g, slot, { lastSeen, device, ...inner }, nonce) {
  const outer = { lastSeen };
  if (device !== undefined) outer.device = device;
  return seal(g, `presence/${slot}`, outer, inner, nonce);
}
/** presence/<slot>/room = {n, c}; inner {x, y?, facing, action, at, dur?}. */
export function sealRoom(g, slot, pos, nonce) {
  return seal(g, `presence/${slot}/room`, {}, pos, nonce);
}
/** messages/<key> = {from, ts, kind: "sealed", v: 2, p, n, c}; inner carries `to` (absent = everyone). */
export function sealGroupMessage(g, msgKey, msg, pushHint = "0", nonce) {
  return seal(g, `messages/${msgKey}`, { from: msg.from, ts: msg.ts, kind: "sealed", v: 2, p: pushHint }, msg, nonce);
}
/** meta/name = {at, n, c}; inner {name, by, nick, at}. */
export function sealMetaName(g, { at, ...inner }, nonce) {
  return seal(g, "meta/name", { at }, { at, ...inner }, nonce);
}
export const openGroup = (g, path, envelope) => open(g, path, envelope);

/** Validates an opened room position (receivers drop anything else). */
export function isRoomPos(p) {
  const unit = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;
  return p !== null && typeof p === "object" && unit(p.x) && (p.y === undefined || unit(p.y))
    && (p.facing === "l" || p.facing === "r") && typeof p.action === "string" && p.action.length >= 1
    && p.action.length <= ROOM_ACTIONS_MAX && Number.isSafeInteger(p.at)
    && (p.dur === undefined || (Number.isSafeInteger(p.dur) && p.dur >= 0 && p.dur <= 60_000));
}

/**
 * Reference slot claim (both backends): try the free slots in order with a conditional PUT
 * `if-match: null_etag` (= "only if this slot is empty"). 200 → claimed; 412 → someone else got it first, try the
 * next. Returns the slot or null when all 8 are taken. `fetchFn(url, init)`; `base` = ".../groups/<id>".
 * A GET of members?shallow=true first only saves round trips; correctness comes from the conditional PUT.
 */
export async function claimSlot(fetchFn, base, makeRecord) {
  const taken = (await (await fetchFn(`${base}/members.json?shallow=true`)).json()) ?? {};
  for (const slot of GROUP_SLOTS) {
    if (taken[slot]) continue;
    const body = await makeRecord(slot);
    const res = await fetchFn(`${base}/members/${slot}.json`, {
      method: "PUT", headers: { "if-match": "null_etag", "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    if (res.ok) return slot;
    if (res.status !== 412) throw new Error(`claim ${slot}: HTTP ${res.status} ${await res.text()}`);
  }
  return null;
}
