// Path and data rules of the relay. Two modes:
//   "compat" — exactly the checks of docs/firebase-setup.md (today's plaintext clients), plus size caps;
//   "hosted" — 噜噜中转: only end-to-end encrypted envelopes are accepted (design/hosted/DESIGN.md §2), so a buggy
//              client can never leave plaintext on the relay. Plaintext stays only where the relay needs it.
// Everything here is pure (no I/O) so the Node server and the Cloudflare Durable Object share it.

export const SEATS = ["lulu", "lumei"];
/** Top-level children of /pairs/{id}/. `messages` is stored per child; the others per seat (`presence/lulu`). */
export const SEAT_SECTIONS = ["presence", "read", "devices", "push", "tools"];
export const SECTIONS = ["messages", ...SEAT_SECTIONS];

/** Routing ids of hosted pairs: 32 chars of RFC 4648 base32, lower case (HKDF output, DESIGN §1). */
export const HOSTED_ID = /^[a-z2-7]{32}$/;
/** Self-hosted style pair codes (firebase-setup.md rules). */
export const PAIR_CODE = /^[A-HJ-NP-Z2-9]{24}$/;
/** Firebase push keys (client PUT keys are 20 chars; server POST keys too). */
export const CHILD_KEY = /^[-0-9A-Za-z_]{1,64}$/;
/** Free-form keys below a seat (device ids, subscription ids, dates, HHmm). No `.`, `#`, `$`, `[`, `]`, `/`. */
export const NODE_KEY = /^[^.#$[\]/\u0000-\u001f\u007f]{1,64}$/u;
const B64URL = /^[-_0-9A-Za-z]*$/;

export const DAY_MS = 86_400_000;

/** Byte caps (UTF-8 of the JSON as stored). Over → 413. */
export const SIZE = Object.freeze({
  message: 4096,          // compat: a client drops anything larger on receive anyway (upgrade-compat §15)
  sealedMessage: 6144,    // hosted: 4096 bytes of plaintext → base64url(ciphertext + tag) ≈ 5.5 KB
  presence: 8192,
  read: 1024,
  devices: 8192,
  push: 24_576,
  tools: 262_144,          // §42 (was 64 KB): 90 days of eye-drop check-ins (≤ 8 a day) + 20 自定义提醒 fit with room
  body: 65_536,           // any request body (PATCH of many message deletions is the biggest legit one)
  compatBody: 1_048_576,  // compat mode also accepts a whole-list PUT of `messages` (Firebase does)
});
export const MAX_CHILDREN = Object.freeze({ devices: 8, push: 8 });

export const byteLength = (s) => new TextEncoder().encode(s).length;
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isInt = (v) => typeof v === "number" && Number.isSafeInteger(v);
const optStr = (o, k, max) => !(k in o) || (typeof o[k] === "string" && o[k].length <= max);
const optNum = (o, k) => !(k in o) || (typeof o[k] === "number" && Number.isFinite(o[k]));

export class RuleError extends Error {
  /** status: 400 malformed, 403 rule ("Permission denied", like Firebase), 413 too big */
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const deny = (why) => new RuleError(403, `Permission denied (${why})`);

/**
 * `segs` = path below /pairs/{id}/ as decoded segments. Returns {section, seat, rest} or throws RuleError.
 * Reads and writes are both limited to the paths the clients use.
 */
export function checkPath(segs) {
  if (segs.length === 0) return { section: null, seat: null, rest: [] };   // the pair root (only DELETE / shallow GET)
  const [section, seat, ...rest] = segs;
  if (!SECTIONS.includes(section)) throw deny("unknown path");
  if (section === "messages") {
    if (seat !== undefined && !CHILD_KEY.test(seat)) throw deny("bad message key");
    return { section, seat: null, key: seat ?? null, rest };
  }
  if (seat !== undefined && !SEATS.includes(seat)) throw deny("unknown seat");
  for (const k of rest) if (!NODE_KEY.test(k)) throw deny("bad key");
  if (rest.length > 6) throw deny("too deep");
  return { section, seat: seat ?? null, rest };
}

/** A sealed blob: base64url nonce (12 bytes → 16 chars) and ciphertext+tag. */
export function isSealedFields(o, maxC = 8192) {
  return typeof o.n === "string" && o.n.length === 16 && B64URL.test(o.n)
    && typeof o.c === "string" && o.c.length >= 22 && o.c.length <= maxC && B64URL.test(o.c);
}

/** docs/firebase-setup.md `messages/$id/.validate`, verbatim in JS. */
function firebaseMessageRule(v, now) {
  if (!isObj(v)) return "not an object";
  for (const k of ["from", "kind", "ts"]) if (!(k in v) || v[k] === null) return `missing ${k}`;
  if (typeof v.ts !== "number" || v.ts > now + DAY_MS) return "bad ts";
  if (!optStr(v, "text", 500)) return "text too long";
  for (const k of ["stickerId", "outfit", "remind", "answer"]) if (!optStr(v, k, 64)) return `${k} too long`;
  return null;
}

const SEALED_MESSAGE_KEYS = new Set(["from", "ts", "kind", "v", "p", "n", "c"]);
/** Push hint of a sealed message (DESIGN §2.4): m = message, r = reminder, a = answer to a reminder, 0 = never push. */
export const PUSH_HINTS = ["m", "r", "a", "0"];

function sealedMessageRule(v, now) {
  if (!isObj(v)) return "not an object";
  for (const k of Object.keys(v)) if (!SEALED_MESSAGE_KEYS.has(k)) return `plaintext field ${k}`;
  if (!SEATS.includes(v.from)) return "bad from";
  if (v.kind !== "sealed") return "kind must be sealed";
  if (!isInt(v.ts) || v.ts < 0 || v.ts > now + DAY_MS) return "bad ts";
  if ("v" in v && !isInt(v.v)) return "bad v";
  if ("p" in v && !PUSH_HINTS.includes(v.p)) return "bad p";
  if (!isSealedFields(v, 8192)) return "bad envelope";
  return null;
}

/** Validates one message child. Throws RuleError. */
export function validateMessage(value, { mode, now }) {
  const json = JSON.stringify(value);
  const cap = mode === "hosted" ? SIZE.sealedMessage : SIZE.message;
  const why = mode === "hosted" ? sealedMessageRule(value, now) : firebaseMessageRule(value, now);
  if (why) throw deny(why);
  if (byteLength(json) > cap) throw new RuleError(413, "Payload too large");
}

// ---- per-seat nodes (the whole node after the write is checked) ----

function presenceRule(v, mode) {
  if (!isObj(v)) return "not an object";
  if (mode !== "hosted") return null;   // compat: Firebase has no presence rule
  for (const k of Object.keys(v)) if (!["lastSeen", "device", "q", "n", "c"].includes(k)) return `plaintext field ${k}`;
  if (!isInt(v.lastSeen) || v.lastSeen < 0) return "bad lastSeen";
  if (!optStr(v, "device", 64) || !optNum(v, "q")) return "bad field";
  if (("n" in v || "c" in v) && !isSealedFields(v, 4096)) return "bad envelope";
  return null;
}

function readRule(v) {
  if (!isObj(v)) return "not an object";
  if (typeof v.ts !== "number" || !Number.isFinite(v.ts)) return "bad ts";
  if (!optStr(v, "device", 64) || !optNum(v, "at")) return "bad field";
  return null;
}

function devicesRule(v) {
  if (!isObj(v)) return "not an object";
  const ids = Object.keys(v);
  if (ids.length > MAX_CHILDREN.devices) return "too many devices";
  for (const id of ids) {
    const d = v[id];
    if (!isObj(d)) return "device not an object";
    for (const k of Object.keys(d)) if (!["kind", "activeAt", "at", "vis"].includes(k)) return `unknown device field ${k}`;
    if (!optStr(d, "kind", 16) || !optStr(d, "vis", 16) || !optNum(d, "activeAt") || !optNum(d, "at")) return "bad device";
  }
  return null;
}

/**
 * v0.30 (§40): the push services browsers use. The hosted relay POSTs to a stored endpoint on every pushed message,
 * so it only stores endpoints of these hosts (anything else would let a client make the relay call any URL).
 *   Chrome / Edge on Android / Opera / Samsung → fcm.googleapis.com · Safari (macOS, iOS 16.4+ home-screen apps) →
 *   web.push.apple.com · Firefox → updates.push.services.mozilla.com · Edge on Windows → *.notify.windows.com
 */
export const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /^([a-z0-9-]+\.)?push\.apple\.com$/,
  /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/,
];
export function isPushEndpoint(endpoint) {
  if (typeof endpoint !== "string" || endpoint.length > 1024 || !endpoint.startsWith("https://")) return false;
  try {
    const u = new URL(endpoint);
    return u.protocol === "https:" && !u.username && !u.password && !u.port && PUSH_HOSTS.some((re) => re.test(u.hostname));
  } catch {
    return false;
  }
}
const SUB_FIELDS = new Set(["endpoint", "keys", "device", "phone", "tz", "at", "key", "prefs", "vis"]);
const PREF_BOOLS = ["messages", "reminders", "eyedrops", "onlyWhenAway"];

/** Hosted: a subscription record exactly as web/js/net/push.js writes it, nothing else (no `ua`). */
function hostedSubRule(s) {
  for (const k of Object.keys(s)) if (!SUB_FIELDS.has(k)) return k === "ua" ? "ua is not sent to the hosted relay" : `unknown subscription field ${k}`;
  if (!isPushEndpoint(s.endpoint)) return "endpoint is not a known push service";
  const k = s.keys;
  if (!isObj(k) || Object.keys(k).length !== 2 || typeof k.p256dh !== "string" || !/^B[A-Za-z0-9_-]{86}$/.test(k.p256dh)
    || typeof k.auth !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(k.auth)) return "bad subscription keys";
  if (!optStr(s, "device", 64) || !optStr(s, "tz", 64) || !optStr(s, "key", 16) || !optNum(s, "at")) return "bad subscription field";
  if ("phone" in s && typeof s.phone !== "boolean") return "bad phone";
  if ("prefs" in s) {
    const p = s.prefs;
    if (!isObj(p)) return "bad prefs";
    for (const f of Object.keys(p)) {
      if (PREF_BOOLS.includes(f) ? typeof p[f] !== "boolean" : !(f === "dnd" && (p.dnd === "silent" || p.dnd === "skip"))) return "bad prefs";
    }
  }
  if ("vis" in s && !(isObj(s.vis) && Object.keys(s.vis).every((f) => (f === "hidden" && typeof s.vis.hidden === "boolean") || (f === "at" && typeof s.vis.at === "number")))) return "bad vis";
  return null;
}

function pushRule(v, mode) {
  if (!isObj(v)) return "not an object";
  const ids = Object.keys(v);
  if (ids.length > MAX_CHILDREN.push) return "too many subscriptions";
  for (const id of ids) {
    const s = v[id];
    if (!isObj(s)) return "subscription not an object";
    if (typeof s.endpoint !== "string" || !s.endpoint.startsWith("https://") || s.endpoint.length > 1024) return "bad endpoint";
    if (mode === "hosted") {
      const why = hostedSubRule(s);
      if (why) return why;
    }
  }
  return null;
}

/** Hosted: every leaf below tools/{seat} is a sealed blob {n, c}; folders only hold objects. */
function sealedTree(v, depth = 0) {
  if (!isObj(v)) return "plaintext value";
  const keys = Object.keys(v);
  if (keys.length === 2 && "n" in v && "c" in v) return isSealedFields(v, 16_384) ? null : "bad envelope";
  if (depth > 6) return "too deep";
  for (const k of keys) {
    const why = sealedTree(v[k], depth + 1);
    if (why) return why;
  }
  return null;
}

/**
 * §42: eye-drop check-ins `tools/{seat}/eyedrops/days/<yyyy-MM-dd>` older than this many days are dropped by the relay
 * whenever the node is written. The day key is a plaintext path segment (only the leaves below it are sealed), so the
 * relay can do it without opening anything. Clients prune at 30 days themselves (v0.30); this is the safety net for
 * older clients, which never delete a day. No client reads a day older than 14 days.
 */
export const TOOLS_DAYS_KEEP = 90;
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** The `tools/{seat}` node with day records older than TOOLS_DAYS_KEEP (UTC) dropped; the same object when none are. */
export function pruneToolsDays(v, now) {
  const days = isObj(v) && isObj(v.eyedrops) ? v.eyedrops.days : null;
  if (!isObj(days)) return v;
  const cutoff = new Date(now - TOOLS_DAYS_KEEP * DAY_MS).toISOString().slice(0, 10);
  const old = Object.keys(days).filter((k) => DAY_KEY.test(k) && k < cutoff);
  if (old.length === 0) return v;
  const kept = { ...days };
  for (const k of old) delete kept[k];
  const eyedrops = { ...v.eyedrops };
  if (Object.keys(kept).length) eyedrops.days = kept; else delete eyedrops.days;
  const out = { ...v };
  if (Object.keys(eyedrops).length) out.eyedrops = eyedrops; else delete out.eyedrops;
  return Object.keys(out).length ? out : null;
}

function toolsRule(v, mode) {
  if (!isObj(v)) return "not an object";
  return mode === "hosted" ? sealedTree(v) : null;
}

const NODE_RULES = { presence: presenceRule, read: readRule, devices: devicesRule, push: pushRule, tools: toolsRule };

/** Validates the whole `section/seat` node as it would be stored (null = deleted, always fine). Throws RuleError. */
export function validateNode(section, value, { mode }) {
  if (value === null) return;
  const why = NODE_RULES[section](value, mode);
  if (why) throw deny(why);
  if (byteLength(JSON.stringify(value)) > SIZE[section]) throw new RuleError(413, "Payload too large");
}
