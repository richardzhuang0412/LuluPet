// A fake browser subscription and push service for the relay's Web Push tests (v0.30, §40): RFC 8291 decryption with
// node:crypto, independent of core/webpush.js, and an RFC 8292 VAPID header check.
import assert from "node:assert/strict";
import { createECDH, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

const b64u = (b) => Buffer.from(b).toString("base64url");

/** {ecdh, auth, keys: {p256dh, auth}} as PushSubscription.toJSON().keys would give. */
export function fakeBrowser() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return { ecdh, auth, keys: { p256dh: b64u(ecdh.getPublicKey()), auth: b64u(auth) } };
}

/** The body a push service received → the plaintext the browser's service worker would get. */
export function decrypt(browser, body) {
  body = Buffer.from(body);
  const salt = body.subarray(0, 16);
  const rs = body.readUInt32BE(16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const ct = body.subarray(21 + idlen);
  assert.equal(idlen, 65);
  assert.ok(ct.length <= rs, "one record");
  assert.ok(body.length <= 4096, "fits one push message (Apple / FCM limit)");
  const secret = browser.ecdh.computeSecret(asPublic);
  const info = Buffer.concat([Buffer.from("WebPush: info\0"), browser.ecdh.getPublicKey(), asPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", secret, browser.auth, info, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const d = createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  assert.equal(plain[plain.length - 1], 2, "last record delimiter");
  return plain.subarray(0, plain.length - 1).toString("utf8");
}

/** A fresh VAPID key pair in the relay's format, plus the public CryptoKey to verify with. */
export async function newVapid(subject = "mailto:test@example.invalid") {
  const k = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", k.privateKey);
  return { publicKey: b64u(new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey))), privateKey: jwk.d, subject, verifyKey: k.publicKey };
}

/** Checks `Authorization: vapid t=<jwt>, k=<key>` (RFC 8292): ES256 over the first two parts, aud / exp / sub. */
export async function checkVapid(header, vapid, endpoint, nowS) {
  const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header);
  assert.ok(m, "vapid header shape");
  assert.equal(m[4], vapid.publicKey);
  assert.deepEqual(JSON.parse(Buffer.from(m[1], "base64url")), { typ: "JWT", alg: "ES256" });
  const claims = JSON.parse(Buffer.from(m[2], "base64url"));
  assert.equal(claims.aud, new URL(endpoint).origin);
  assert.equal(claims.sub, vapid.subject);
  assert.ok(claims.exp > nowS && claims.exp <= nowS + 24 * 3600, "exp within 24 h (RFC 8292)");
  const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, vapid.verifyKey, Buffer.from(m[3], "base64url"), new TextEncoder().encode(`${m[1]}.${m[2]}`));
  assert.ok(ok, "ES256 signature verifies with the public key");
}
