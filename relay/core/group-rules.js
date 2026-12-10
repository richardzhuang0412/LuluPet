// Path and data rules of groups (/groups/<routingId>/…, docs/group-protocol.md §3). Pure, like rules.js.
// Groups are always end-to-end sealed, in "hosted" and in "compat" mode alike: there is no plaintext group format.
// The same structure is enforced on self-hosted Firebase by the rules block in docs/firebase-setup.md.

import { RuleError, CHILD_KEY, NODE_KEY, DAY_MS, isSealedFields, byteLength } from "./rules.js";

/** Member slots m1…m8: the slot is the member id on the wire. 8 slots = the member cap, structurally. */
export const GROUP_SLOT = /^m[1-8]$/;
export const CLAIM_KEY = /^[a-z2-7]{16}$/;
export const GROUP_SECTIONS = ["meta", "members", "presence", "read", "messages"];
/** Node sections (stored one row per `section/child`, like a pair's seats). */
export const GROUP_NODE_SECTIONS = ["meta", "members", "presence", "read"];
const META_KEYS = ["name", "closed"];

export const GROUP_SIZE = Object.freeze({
  message: 6144,     // sealed, ≤ 4096 bytes of padded plaintext
  members: 4096,
  presence: 8192,    // heartbeat envelope + room envelope
  read: 1024,
  meta: 2048,
});

const deny = (why) => new RuleError(403, `Permission denied (${why})`);
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isInt = (v) => typeof v === "number" && Number.isSafeInteger(v);
const onlyKeys = (v, keys) => Object.keys(v).find((k) => !keys.includes(k));

/** `segs` below /groups/{id}/ → {section, seat, key, rest}; `seat` = slot, or the meta child. Throws RuleError. */
export function checkGroupPath(segs) {
  if (segs.length === 0) return { section: null, seat: null, rest: [] };
  const [section, seat, ...rest] = segs;
  if (!GROUP_SECTIONS.includes(section)) throw deny("unknown path");
  if (section === "messages") {
    if (seat !== undefined && !CHILD_KEY.test(seat)) throw deny("bad message key");
    return { section, seat: null, key: seat ?? null, rest };
  }
  if (seat !== undefined) {
    if (section === "meta" ? !META_KEYS.includes(seat) : !GROUP_SLOT.test(seat)) throw deny(section === "meta" ? "unknown meta" : "bad slot");
  }
  for (const k of rest) if (!NODE_KEY.test(k)) throw deny("bad key");
  if (rest.length > 3) throw deny("too deep");
  return { section, seat: seat ?? null, rest };
}

const MESSAGE_KEYS = ["from", "ts", "kind", "v", "p", "n", "c"];
export function validateGroupMessage(v, { now }) {
  let why = null;
  if (!isObj(v)) why = "not an object";
  else if (onlyKeys(v, MESSAGE_KEYS)) why = `plaintext field ${onlyKeys(v, MESSAGE_KEYS)}`;
  else if (typeof v.from !== "string" || !GROUP_SLOT.test(v.from)) why = "bad from";
  else if (v.kind !== "sealed") why = "kind must be sealed";
  else if (!isInt(v.ts) || v.ts < 0 || v.ts > now + DAY_MS) why = "bad ts";
  else if ("v" in v && !isInt(v.v)) why = "bad v";
  else if ("p" in v && !["m", "r", "a", "0"].includes(v.p)) why = "bad p";
  else if (!isSealedFields(v, 8192)) why = "bad envelope";
  if (why) throw deny(why);
  if (byteLength(JSON.stringify(v)) > GROUP_SIZE.message) throw new RuleError(413, "Payload too large");
}

function membersRule(v) {
  if (!isObj(v)) return "not an object";
  if (onlyKeys(v, ["k", "at", "n", "c"])) return `plaintext field ${onlyKeys(v, ["k", "at", "n", "c"])}`;
  if (typeof v.k !== "string" || !CLAIM_KEY.test(v.k)) return "bad claim key";
  if (!isInt(v.at) || v.at < 0) return "bad at";
  return isSealedFields(v, 4096) ? null : "bad envelope";
}
function presenceRule(v) {
  if (!isObj(v)) return "not an object";
  const bad = onlyKeys(v, ["lastSeen", "device", "q", "n", "c", "room"]);
  if (bad) return `plaintext field ${bad}`;
  if (!isInt(v.lastSeen) || v.lastSeen < 0) return "bad lastSeen";
  if ("device" in v && !(typeof v.device === "string" && v.device.length <= 64)) return "bad device";
  if ("q" in v && !isInt(v.q)) return "bad q";
  if (!isSealedFields(v, 4096)) return "bad envelope";
  if ("room" in v) {
    const r = v.room;
    if (!isObj(r) || onlyKeys(r, ["n", "c"]) || !isSealedFields(r, 1024)) return "bad room envelope";
  }
  return null;
}
function readRule(v) {
  if (!isObj(v)) return "not an object";
  if (typeof v.ts !== "number" || !Number.isFinite(v.ts)) return "bad ts";
  if ("device" in v && !(typeof v.device === "string" && v.device.length <= 64)) return "bad device";
  if ("at" in v && !(typeof v.at === "number" && Number.isFinite(v.at))) return "bad at";
  return null;
}
function metaRule(v, seat) {
  if (!isObj(v)) return "not an object";
  if (seat === "closed") return onlyKeys(v, ["at"]) || !isInt(v.at) ? "bad closed" : null;
  if (onlyKeys(v, ["at", "n", "c"])) return `plaintext field ${onlyKeys(v, ["at", "n", "c"])}`;
  if (!isInt(v.at) || v.at < 0) return "bad at";
  return isSealedFields(v, 1024) ? null : "bad envelope";
}

/** Validates the whole `section/seat` node as stored after the write (null = deleted). Throws RuleError. */
export function validateGroupNode(section, seat, value) {
  if (value === null) return;
  const why = section === "members" ? membersRule(value)
    : section === "presence" ? presenceRule(value)
    : section === "read" ? readRule(value)
    : metaRule(value, seat);
  if (why) throw deny(why);
  if (byteLength(JSON.stringify(value)) > GROUP_SIZE[section]) throw new RuleError(413, "Payload too large");
}

/**
 * Rules that need the stored group (`node(name)` reads a stored node). Throws RuleError.
 *   - a closed group (meta/closed) takes no writes, only DELETE of the whole group;
 *   - members/<slot>: a slot that is taken keeps its claim key `k` (a second claimer is refused, and so is any
 *     write that would silently replace another member); clients claim with `if-match: null_etag`;
 *   - presence/<slot> and read/<slot> only for a slot that has a member.
 */
export function checkGroupWrite({ node, section, seat, old, next }) {
  if (node("meta/closed") !== null) throw deny("group closed");
  if (section === "members" && old !== null && next !== null && old.k !== next.k) throw deny("slot taken");
  if ((section === "presence" || section === "read") && next !== null && node(`members/${seat}`) === null) throw deny("no such member");
}
