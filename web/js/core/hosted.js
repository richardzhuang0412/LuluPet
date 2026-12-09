// 噜噜中转 (hosted pairs, design/hosted/DESIGN.md): where the relay is, and the plaintext parts of the wire format
// (push hint `p` on messages, `lastSeen` / `device` / `q` on presence). Pure; crypto lives in e2e.js.

import { reminderKind, decodeReply } from "./remind.js";

/**
 * The relay's address (噜噜中转 on the owner's Cloudflare account). Changing it means changing this constant and the
 * CSP `connect-src` in web/index.html + scripts/lib/web_build.sh together.
 */
export const RELAY_URL = "https://relay.richzlulupet.com";

/**
 * Dev / test override, set by hand in the browser console: browser storage key `lulupet.devRelayURL` =
 * "http://127.0.0.1:<port>" (a local relay/node/server.mjs --mode hosted) or another https origin. Never read from
 * the page URL (config must not go into URLs). Anything else is ignored. (Read by the UI / Windows layers; core
 * stays pure and only gets the value.)
 */
export const DEV_RELAY_KEY = "lulupet.devRelayURL";
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost):\d{1,5}$/;
const HTTPS_ORIGIN = /^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/;

export function validRelayURL(s) {
  if (typeof s !== "string") return null;
  let u = s.trim().toLowerCase();
  while (u.endsWith("/")) u = u.slice(0, -1);
  return LOCAL.test(u) || HTTPS_ORIGIN.test(u) ? u : null;
}

/** The relay base URL: the dev override (the stored DEV_RELAY_KEY value, or null) when valid, else RELAY_URL. */
export const resolveRelayURL = (devValue) => validRelayURL(devValue) ?? RELAY_URL;

/** Reads the dev override from a Storage-like object ({getItem}); never throws. */
export function relayURLFrom(storage) {
  try { return resolveRelayURL(storage?.getItem?.(DEV_RELAY_KEY) ?? null); } catch { return RELAY_URL; }
}

/** True while the relay address is still the placeholder (the UI says the relay is not open yet). */
export const relayIsPlaceholder = (url) => /\.invalid$/.test(new URL(url).hostname);

/**
 * Lowest app version (Mac `app` in presence) that speaks the current hosted protocol (DESIGN §8.4). A partner Mac
 * below it → 「TA 需要升级才能继续用噜噜中转」. Web clients don't write `app` (they are always the latest), so a
 * presence without `app` never warns.
 */
export const HOSTED_MIN_APP = "0.23.0";

const parts = (v) => String(v).split(/[.-]/).slice(0, 3).map((x) => Number.parseInt(x, 10) || 0);
export function versionLess(a, b) {
  const x = parts(a), y = parts(b);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  return false;
}
export const partnerTooOld = (presence, min = HOSTED_MIN_APP) =>
  typeof presence?.app === "string" && presence.app !== "" && versionLess(presence.app, min);

/**
 * Push hint `p` (DESIGN §2.3), same split as functions/src/rules.js messagePush: "m" text / sticker / poke / visit,
 * "r" a new reminder, "a" an answer to one, "0" nothing to push. `msg` = the plaintext payload.
 */
export function pushHint(msg) {
  switch (msg?.kind) {
    case "text": return typeof msg.text === "string" && msg.text !== "" ? "m" : "0";
    case "sticker": case "poke": case "visit": return "m";
    case "remind":
      if (reminderKind(msg)) return "r";
      return decodeReply(msg) ? "a" : "0";
    default: return "0";
  }
}

/**
 * `q` (DESIGN §2.3): while 勿扰 / 专注 is in the body, until when (ms; 0 = until turned off); otherwise undefined
 * (not written). Both on → the later end (0 wins).
 */
export function quietUntil(body) {
  const ends = [];
  if (body?.dnd && typeof body.dnd === "object") ends.push(Number.isSafeInteger(body.dnd.until) ? body.dnd.until : 0);
  if (body?.focus && typeof body.focus === "object" && Number.isSafeInteger(body.focus.until)) ends.push(body.focus.until);
  if (!ends.length) return undefined;
  return ends.includes(0) ? 0 : Math.max(...ends);
}

/**
 * Presence body → {outer, inner}: outer = {lastSeen, device?, q?} (readable by the relay), inner = everything else.
 * Matches relay/spec/e2e-vectors.json (`presence/lumei`).
 */
export function splitPresence(body) {
  const { lastSeen, device, ...inner } = body ?? {};
  const outer = { lastSeen: Number.isSafeInteger(lastSeen) && lastSeen >= 0 ? lastSeen : 0 };
  if (typeof device === "string" && device) outer.device = device;
  const q = quietUntil(inner);
  if (q !== undefined) outer.q = q;
  return { outer, inner };
}

/** Opened presence: inner fields + the outer lastSeen / device (outer wins; `q` stays out). */
export function joinPresence(outer, inner) {
  const out = inner && typeof inner === "object" && !Array.isArray(inner) ? { ...inner } : {};
  delete out.lastSeen; delete out.device;
  if (outer?.lastSeen !== undefined) out.lastSeen = outer.lastSeen;
  if (outer?.device !== undefined) out.device = outer.device;
  return out;
}
