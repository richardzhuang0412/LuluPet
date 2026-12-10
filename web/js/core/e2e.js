// End-to-end encryption for 噜噜中转 pairs (design/hosted/DESIGN.md §1–§2), WebCrypto only. Port of
// relay/spec/e2e.mjs; relay/spec/e2e-vectors.json pins the bytes (web/tests/e2e.test.mjs checks every vector, the
// Mac's CryptoKit port checks the same file).
//
//   code "R1-ABCDEF-GHJKLM-NPQRST-UVWXYZ"  → secret = the 24 code chars (ASCII)
//   routing id = base32lower(HKDF-SHA256(secret, salt "lulupet-hosted-v1", info "lulupet/route/v1", 20 bytes))
//   key        =             HKDF-SHA256(secret, salt "lulupet-hosted-v1", info "lulupet/e2e/v1",   32 bytes)
//   envelope   = {...outer, n: b64url(nonce 12), c: b64url(AES-256-GCM(key, nonce, pad(JSON(inner)), aad))}
//   pad        = trailing spaces up to 128 / 256 / 512 / 1024 / 2048 / 4096 bytes (JSON parsers ignore them)
//   aad        = "lulupet/e2e/v1\n" + routingId + "\n" + path + "\n" + canonical(outer)
//
// Key handling: the AES key is derived straight into a non-extractable CryptoKey (HKDF deriveKey), so its bytes never
// exist in JavaScript. The code itself stays in localStorage (`lulupet.config`, like the self-hosted pair code); the
// routing id is not secret. Nothing in this module logs anything.

const enc = new TextEncoder();
const dec = new TextDecoder();
const subtle = () => globalThis.crypto.subtle;

export const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const HOSTED_PREFIX = "R1";
export const SECRET_LENGTH = 24;
const SALT = "lulupet-hosted-v1";
const INFO_ROUTE = "lulupet/route/v1";
const INFO_E2E = "lulupet/e2e/v1";
const AAD_PREFIX = "lulupet/e2e/v1";

/** "r1-abcd ef…" → the 24 secret chars, or null. Old 24-char self-hosted codes are not hosted codes. */
export function parseHostedCode(raw) {
  if (typeof raw !== "string") return null;
  const s = raw.toUpperCase().replace(/[\s-]/gu, "");
  if (!s.startsWith(HOSTED_PREFIX)) return null;
  const body = s.slice(HOSTED_PREFIX.length);
  if (body.length !== SECRET_LENGTH || [...body].some((c) => !CODE_ALPHABET.includes(c))) return null;
  return body;
}

export const isHostedCode = (raw) => parseHostedCode(raw) !== null;

/** Display form: R1-XXXXXX-XXXXXX-XXXXXX-XXXXXX (has "1" and "-", so every released app rejects it). */
export const formatHostedCode = (secret) => [HOSTED_PREFIX, ...secret.match(/.{6}/g)].join("-");

/** Canonical stored form: "R1" + the 24 secret chars (no dashes). */
export const storedHostedCode = (secret) => HOSTED_PREFIX + secret;

/** A fresh hosted code (display form). 24 × 5 bits = 120 bits from the CSPRNG (256 % 32 = 0, so no modulo bias). */
export function generateHostedCode(random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n))) {
  const bytes = random(SECRET_LENGTH);
  let s = "";
  for (const b of bytes) s += CODE_ALPHABET[b & 31];
  return formatHostedCode(s);
}

export function base32lower(bytes) {
  const A = "abcdefghijklmnopqrstuvwxyz234567";
  let out = "", bits = 0, acc = 0;
  for (const b of bytes) {
    acc = ((acc << 8) | b) & 0xffff; bits += 8;
    while (bits >= 5) { out += A[(acc >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += A[(acc << (5 - bits)) & 31];
  return out;
}

export function b64url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function unb64url(s) {
  if (typeof s !== "string" || !/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("bad base64url");
  return Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (ch) => ch.charCodeAt(0));
}

export const hkdfParams = (info) => ({ name: "HKDF", hash: "SHA-256", salt: enc.encode(SALT), info: enc.encode(info) });
export const ikm = (secret) => subtle().importKey("raw", enc.encode(secret), "HKDF", false, ["deriveBits", "deriveKey"]);

/** Raw HKDF output (routing id; tests compare the key bytes with the vectors through this). */
export async function hkdfBytes(secret, info, length) {
  return new Uint8Array(await subtle().deriveBits(hkdfParams(info), await ikm(secret), length * 8));
}

/** {routingId, key} from the 24 secret chars; `key` is a non-extractable AES-256-GCM CryptoKey. */
export async function derive(secret) {
  if (typeof secret !== "string" || secret.length !== SECRET_LENGTH) throw new Error("bad hosted secret");
  const base = await ikm(secret);
  const routingId = base32lower(new Uint8Array(await subtle().deriveBits(hkdfParams(INFO_ROUTE), base, 160)));
  const key = await subtle().deriveKey(hkdfParams(INFO_E2E), base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  return { routingId, key };
}
export const INFO = Object.freeze({ route: INFO_ROUTE, e2e: INFO_E2E });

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
export const aadFor = (routingId, path, outer, prefix = AAD_PREFIX) => enc.encode(`${prefix}\n${routingId}\n${path}\n${canonical(outer)}`);

/** Plaintext sizes are padded with ASCII spaces (valid trailing JSON whitespace) up to the next bucket. */
export const PAD_BUCKETS = Object.freeze([128, 256, 512, 1024, 2048, 4096]);
export function padded(json) {
  const bytes = enc.encode(json);
  const target = PAD_BUCKETS.find((b) => b >= bytes.length) ?? bytes.length;
  const out = new Uint8Array(target).fill(0x20);
  out.set(bytes);
  return out;
}

const randomNonce = () => globalThis.crypto.getRandomValues(new Uint8Array(12));

/**
 * Seals `inner` (any JSON) at `path` ("messages/<key>", "presence/lulu", "tools/lulu/eyedrops/settings"). `aad` =
 * the AAD prefix: absent for pairs; groups (core/group.js) pass "lulupet/group-e2e/v1".
 */
export async function seal({ key, routingId, aad }, path, outer, inner, nonce = randomNonce()) {
  const ct = await subtle().encrypt({ name: "AES-GCM", iv: nonce, additionalData: aadFor(routingId, path, outer, aad), tagLength: 128 },
    key, padded(JSON.stringify(inner)));
  return { ...outer, n: b64url(nonce), c: b64url(new Uint8Array(ct)) };
}

/** Opens an envelope; throws on any tampering (moved to another path / pair, outer field changed, bytes changed). */
export async function open({ key, routingId, aad }, path, envelope) {
  if (!envelope || typeof envelope !== "object" || typeof envelope.n !== "string" || typeof envelope.c !== "string") {
    throw new Error("not an envelope");
  }
  const { n, c, ...outer } = envelope;
  const iv = unb64url(n);
  if (iv.length !== 12) throw new Error("bad nonce");
  const pt = await subtle().decrypt({ name: "AES-GCM", iv, additionalData: aadFor(routingId, path, outer, aad), tagLength: 128 },
    key, unb64url(c));
  const inner = JSON.parse(dec.decode(pt));
  if (path.startsWith("messages/") && (inner?.from !== outer.from || inner?.ts !== outer.ts)) throw new Error("outer/inner mismatch");
  return inner;
}

/** Message → sealed envelope as written to /messages/<key> (DESIGN §2.3). */
export function sealMessage(k, msgKey, msg, pushHint, nonce) {
  const outer = { from: msg.from, ts: msg.ts, kind: "sealed", v: 2 };
  if (pushHint) outer.p = pushHint;
  return seal(k, `messages/${msgKey}`, outer, msg, nonce);
}
