// Reference implementation of the hosted-pair crypto (design/hosted/DESIGN.md §1–§2), WebCrypto only, so the same
// code runs in browsers, Electron, Node ≥ 18 and Workers. Phase 2 ports it into web/js/core and LuluCore (CryptoKit);
// relay/spec/e2e-vectors.json pins the bytes, relay/spec/check_vectors.swift checks CryptoKit gives the same.
//
//   code "R1-ABCDEF-GHJKLM-NPQRST-UVWXYZ"  → secret = the 24 code chars (ASCII)
//   routing id = base32lower(HKDF-SHA256(secret, salt "lulupet-hosted-v1", info "lulupet/route/v1", 20 bytes))
//   key        =             HKDF-SHA256(secret, salt "lulupet-hosted-v1", info "lulupet/e2e/v1",   32 bytes)
//   envelope   = {...outer, n: b64url(nonce 12), c: b64url(AES-256-GCM(key, nonce, pad(JSON(inner)), aad))}
//   pad        = trailing spaces up to 128 / 256 / 512 / 1024 / 2048 / 4096 bytes (JSON parsers ignore them)
//   aad        = "lulupet/e2e/v1\n" + routingId + "\n" + path + "\n" + canonical(outer)

const enc = new TextEncoder();
const dec = new TextDecoder();
export const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const HOSTED_PREFIX = "R1";
const SALT = enc.encode("lulupet-hosted-v1");
const subtle = globalThis.crypto.subtle;

/** "r1-abcd ef…" → the 24 secret chars, or null. Old 24-char self-hosted codes are not hosted codes. */
export function parseHostedCode(raw) {
  const s = String(raw).toUpperCase().replace(/[\s-]/gu, "");
  if (!s.startsWith(HOSTED_PREFIX)) return null;
  const body = s.slice(HOSTED_PREFIX.length);
  if (body.length !== 24 || [...body].some((c) => !CODE_ALPHABET.includes(c))) return null;
  return body;
}
/** Display form: R1-XXXXXX-XXXXXX-XXXXXX-XXXXXX (contains "1" and "-", so every released app rejects it). */
export const formatHostedCode = (secret) => [HOSTED_PREFIX, ...secret.match(/.{6}/g)].join("-");

export function base32lower(bytes) {
  const A = "abcdefghijklmnopqrstuvwxyz234567";
  let out = "", bits = 0, acc = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b; bits += 8;
    while (bits >= 5) { out += A[(acc >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += A[(acc << (5 - bits)) & 31];
  return out;
}
export const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const unb64url = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (ch) => ch.charCodeAt(0));
export const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

export async function hkdf(secret, info, length) {
  const ikm = await subtle.importKey("raw", enc.encode(secret), "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: SALT, info: enc.encode(info) }, ikm, length * 8));
}

/** {routingId, key (CryptoKey), keyHex (vectors only)} from the 24 secret chars. */
export async function derive(secret) {
  const routingId = base32lower(await hkdf(secret, "lulupet/route/v1", 20));
  const raw = await hkdf(secret, "lulupet/e2e/v1", 32);
  const key = await subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  return { routingId, key, keyHex: hex(raw), aad: AAD_PREFIX };
}

const OUTER_VALUE = /^[A-Za-z0-9._:-]{0,64}$/;
/** Sorted keys, no whitespace; values: safe integers or short ASCII tokens (so Swift and JS agree byte for byte). */
export function canonical(outer) {
  const keys = Object.keys(outer).sort();
  for (const k of keys) {
    const v = outer[k];
    if (!(Number.isSafeInteger(v) || (typeof v === "string" && OUTER_VALUE.test(v)))) throw new Error(`outer field ${k}`);
  }
  return "{" + keys.map((k) => `${JSON.stringify(k)}:${JSON.stringify(outer[k])}`).join(",") + "}";
}
/** AAD prefix of pairs. Groups use "lulupet/group-e2e/v1" (group-e2e.mjs); a key object carries its own in `aad`. */
export const AAD_PREFIX = "lulupet/e2e/v1";
export const aadFor = (routingId, path, outer, prefix = AAD_PREFIX) => enc.encode(`${prefix}\n${routingId}\n${path}\n${canonical(outer)}`);

/** Plaintext sizes are padded with ASCII spaces (valid trailing JSON whitespace) up to the next bucket. */
export const PAD_BUCKETS = [128, 256, 512, 1024, 2048, 4096];
export function padded(json) {
  const bytes = enc.encode(json);
  const target = PAD_BUCKETS.find((b) => b >= bytes.length) ?? bytes.length;
  const out = new Uint8Array(target).fill(0x20);
  out.set(bytes);
  return out;
}

/** Seals `inner` (any JSON) at `path` ("messages/<key>", "presence/lulu", "tools/lulu/eyedrops/settings"). */
export async function seal({ key, routingId, aad }, path, outer, inner, nonce = crypto.getRandomValues(new Uint8Array(12))) {
  const ct = await subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: aadFor(routingId, path, outer, aad), tagLength: 128 },
    key, padded(JSON.stringify(inner)));
  return { ...outer, n: b64url(nonce), c: b64url(new Uint8Array(ct)) };
}

/** Opens an envelope; throws on any tampering (moved to another path / pair, outer field changed, bytes changed). */
export async function open({ key, routingId, aad }, path, envelope) {
  const { n, c, ...outer } = envelope;
  const pt = await subtle.decrypt({ name: "AES-GCM", iv: unb64url(n), additionalData: aadFor(routingId, path, outer, aad), tagLength: 128 },
    key, unb64url(c));
  const inner = JSON.parse(dec.decode(pt));
  if (path.startsWith("messages/") && (inner.from !== outer.from || inner.ts !== outer.ts)) throw new Error("outer/inner mismatch");
  return inner;
}

/** Message → sealed envelope as written to /messages/<key> (DESIGN §2.3). */
export function sealMessage(k, msgKey, msg, pushHint) {
  const outer = { from: msg.from, ts: msg.ts, kind: "sealed", v: 2 };
  if (pushHint) outer.p = pushHint;
  return seal(k, `messages/${msgKey}`, outer, msg);
}
