// Web Push sending with WebCrypto only (no Node modules), so the Cloudflare Durable Object and the Node server share
// it (docs/upgrade-compat.md §40, design/hosted/DESIGN.md §2.4):
//   - RFC 8291 message encryption ("aes128gcm" content coding of RFC 8188: ECDH P-256 + HKDF-SHA-256 + AES-128-GCM,
//     one record) to the subscription's p256dh / auth keys;
//   - RFC 8292 VAPID: an ES256 JWT {aud: endpoint origin, exp, sub} in `Authorization: vapid t=…, k=…`.
//
//   const vapid = await importVapid({publicKey, privateKey, subject});   // base64url, the web-push key format
//   const {url, init} = await pushRequest({sub: {endpoint, keys: {p256dh, auth}}, payload, vapid, ttl, urgency});
//   const res = await fetch(url, init);   // 201 = accepted; 404 / 410 = the subscription is gone
//
// Nothing here logs; the private key only exists as a non-extractable CryptoKey after importVapid.

const enc = new TextEncoder();
const subtle = () => globalThis.crypto.subtle;

/** Largest plaintext that fits one push message: 4096-byte body − 86-byte header − 16-byte tag − 1 delimiter. */
export const MAX_PLAINTEXT = 3993;
/** Record size written in the header (the one record is smaller; any value ≥ its size works). */
export const RECORD_SIZE = 4096;
/** A VAPID JWT is valid this long (RFC 8292 allows ≤ 24 h) and re-signed an hour before it ends. */
export const JWT_TTL_S = 12 * 3600;

export function b64u(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function unb64u(s) {
  if (typeof s !== "string" || !/^[A-Za-z0-9_-]*={0,2}$/.test(s)) throw new Error("bad base64url");
  return Uint8Array.from(atob(s.replace(/=+$/, "").replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
}
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
};

/** An uncompressed P-256 point (65 bytes, 0x04 ‖ x ‖ y) → JWK x / y. */
function pointXY(raw) {
  if (raw.length !== 65 || raw[0] !== 4) throw new Error("bad P-256 public key");
  return { x: b64u(raw.subarray(1, 33)), y: b64u(raw.subarray(33, 65)) };
}

/** Private scalar d + its public point → a non-extractable P-256 key for `algorithm` (ECDSA sign / ECDH derive). */
export function importPrivate(d, publicRaw, algorithm) {
  const usages = algorithm === "ECDSA" ? ["sign"] : ["deriveBits"];
  return subtle().importKey("jwk", { kty: "EC", crv: "P-256", d, ...pointXY(publicRaw), ext: false },
    { name: algorithm, namedCurve: "P-256" }, false, usages);
}

/**
 * {publicKey, privateKey, subject} (base64url as written by scripts/relay_push_setup.sh / web-push) → the signing
 * key. Throws on anything unusable. `subject` must be mailto: or https: (push services contact it about abuse).
 */
export async function importVapid({ publicKey, privateKey, subject }) {
  const pub = unb64u(String(publicKey ?? ""));
  const key = await importPrivate(String(privateKey ?? ""), pub, "ECDSA");
  const sub = typeof subject === "string" && /^(mailto:|https:\/\/)\S+$/.test(subject) ? subject : "mailto:lulupet@example.invalid";
  return { publicKey: b64u(pub), key, subject: sub, jwts: new Map() };
}

/** `Authorization` header for `endpoint` (one JWT per push service origin, re-used until an hour before it ends). */
export async function vapidAuthorization(vapid, endpoint, nowMs = Date.now()) {
  const aud = new URL(endpoint).origin;
  const now = Math.floor(nowMs / 1000);
  const hit = vapid.jwts.get(aud);
  if (hit && hit.exp - now > 3600) return hit.header;
  const exp = now + JWT_TTL_S;
  const part = (o) => b64u(enc.encode(JSON.stringify(o)));
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud, exp, sub: vapid.subject })}`;
  const sig = new Uint8Array(await subtle().sign({ name: "ECDSA", hash: "SHA-256" }, vapid.key, enc.encode(unsigned)));
  const header = `vapid t=${unsigned}.${b64u(sig)}, k=${vapid.publicKey}`;
  if (vapid.jwts.size > 32) vapid.jwts.clear();
  vapid.jwts.set(aud, { exp, header });
  return header;
}

async function hkdf(salt, ikm, info, bytes) {
  const k = await subtle().importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await subtle().deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, bytes * 8));
}

/**
 * RFC 8291 §3.4 + RFC 8188: the request body for `plaintext` (string or bytes) to a subscription's keys. `salt` and
 * `sender` ({publicRaw, privateKey}) are for the RFC test vectors only; normally both are fresh per message.
 */
export async function encryptPayload({ p256dh, auth }, plaintext, { salt, sender } = {}) {
  const data = typeof plaintext === "string" ? enc.encode(plaintext) : plaintext;
  if (data.length > MAX_PLAINTEXT) throw new Error("push payload too large");
  const uaPublic = unb64u(p256dh);
  const authSecret = unb64u(auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4 || authSecret.length !== 16) throw new Error("bad subscription keys");
  let asPublic, asPrivate;
  if (sender) {
    asPublic = sender.publicRaw;
    asPrivate = sender.privateKey;
  } else {
    const pair = await subtle().generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    asPublic = new Uint8Array(await subtle().exportKey("raw", pair.publicKey));
    asPrivate = pair.privateKey;
  }
  const uaKey = await subtle().importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdh = new Uint8Array(await subtle().deriveBits({ name: "ECDH", public: uaKey }, asPrivate, 256));
  const ikm = await hkdf(authSecret, ecdh, concat(enc.encode("WebPush: info\0"), uaPublic, asPublic), 32);
  const s = salt ?? globalThis.crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(s, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(s, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const aes = await subtle().importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ct = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv: nonce, tagLength: 128 }, aes, concat(data, Uint8Array.of(2))));
  const header = new Uint8Array(21);
  header.set(s, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = asPublic.length;
  return concat(header, asPublic, ct);
}

/**
 * One push: {url, init} for fetch. `payload` is an object (JSON-encoded here) or a string. `topic` (≤ 32 base64url
 * chars) lets the push service replace an undelivered older message of the same topic.
 */
export async function pushRequest({ sub, payload, vapid, ttl = 3600, urgency = "normal", topic, now = Date.now() }) {
  const body = await encryptPayload(sub.keys, typeof payload === "string" ? payload : JSON.stringify(payload));
  const headers = {
    Authorization: await vapidAuthorization(vapid, sub.endpoint, now),
    "Content-Encoding": "aes128gcm",
    "Content-Type": "application/octet-stream",
    TTL: String(Math.max(0, Math.floor(ttl))),
    Urgency: urgency,
  };
  if (topic && /^[A-Za-z0-9_-]{1,32}$/.test(topic)) headers.Topic = topic;
  return { url: sub.endpoint, init: { method: "POST", headers, body } };
}
