// 自定义提醒 (v0.30, docs/upgrade-compat.md §39): the user's own reminders — every N minutes, or at fixed local times
// every day. Pure (no DOM, no network); the Swift port is LuluCore `CustomReminder` / `CustomReminderRules`, and both
// are checked against web/tests/vectors/custom-reminders.json so they cannot drift apart.
//
// Wire format (all times are Unix MILLISECONDS; the Mac's local cache keeps Swift `Date`s, see upgrade-compat §39):
//   /pairs/{code}/tools/{seat}/reminders/items/{id}   one reminder (last writer wins by `updatedAt`, per reminder)
//     {"v": 1, "title": "休息一下", "schedule": {"kind": "interval", "minutes": 45} | {"kind": "daily", "times": ["10:00", …]},
//      "enabled": true, "anchor": ms, "updatedAt": ms, "device": "<who wrote it>"}
//     deleted: {"v": 1, "deleted": true, "updatedAt": ms, "device"}   (a tombstone; dropped after 30 days)
//   /pairs/{code}/tools/{seat}/reminders/occ/{id}     the latest occurrence of that reminder, across my devices
//     {"v": 1, "occ": ms (the scheduled instant), "state": "shown" | "done" | "snoozed", "device", "at": ms, "until"?: ms}
//   `id` = a lower-case UUID. Hosted relay: every leaf is sealed {n, c} to its own path (like eye drops).
//
// Schedule: interval = anchor + k·N minutes (k ≥ 1; the anchor is set when the reminder is switched on or its schedule
// changes, so every device computes the same instants); daily = the given local times after the anchor, in each
// device's own time zone (DST: a skipped time fires at the jump, a repeated one once — js/core/tz.js). Missed
// occurrences coalesce into the latest one; one missed by more than CATCH_UP_MS (2 h) is skipped silently.
//
// One device shows an occurrence (「正在用的那台提醒」): a device that is in use and finds no fresh claim writes
// {state: "shown"} and shows it; the others leave it alone while that claim is younger than CLAIM_MS. The holder renews
// the claim while someone is really using it (input within ACTIVE_WINDOW_MS, js/core/devices.js); otherwise the claim
// lapses and the device now in use takes over (the first one closes its bubble). 完成了 / 等会儿 write "done" /
// "snoozed", which closes the bubble on every device within a minute.

import { ACTIVE_WINDOW_MS } from "./devices.js";
import { addDays, dayString, localToMs, parseDay } from "./tz.js";

export const WIRE_VERSION = 1;
export const TITLE_LIMIT = 40;
export const MAX_COUNT = 20;
export const MAX_DAILY_TIMES = 24;
export const INTERVAL_MIN = 1;
export const INTERVAL_MAX = 10_080;
export const CATCH_UP_MS = 7_200_000;
/** 等会儿 = ask again in 10 minutes (same as water / stand). */
export const SNOOZE_MS = 600_000;
/** Another device's "shown" claim holds this long … */
export const CLAIM_MS = 300_000;
/** … and its holder renews it this often while someone is really using that device. */
export const RENEW_MS = 240_000;
/** While a bubble is up (or waiting for another device), the occurrence record is read at most this often. */
export const CHECK_MS = 60_000;
/** Tombstones older than this are removed. */
export const TOMBSTONE_KEEP_MS = 30 * 86_400_000;
export { ACTIVE_WINDOW_MS };

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isMs = (v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const pad2 = (n) => String(n).padStart(2, "0");

// ---- input -----------------------------------------------------------------------------------------------------

/** User-perceived characters (grapheme clusters, like Swift's `String.count`). */
export function titleLength(s) {
  const str = String(s ?? "");
  if (typeof Intl?.Segmenter === "function") {
    let n = 0;
    for (const _ of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(str)) n++;
    return n;
  }
  return Array.from(str).length;
}

/** Trimmed title, or {error} (empty / longer than TITLE_LIMIT). */
export function checkTitle(s) {
  const t = String(s ?? "").trim();
  if (!t) return { error: "填一下提醒名称" };
  const n = titleLength(t);
  if (n > TITLE_LIMIT) return { error: `名称最多 ${TITLE_LIMIT} 个字（现在 ${n} 个）` };
  return { title: t };
}

/** "45" / " 45 " / "+45" → 45; null when not a whole number in INTERVAL_MIN…INTERVAL_MAX. */
export function parseInterval(text) {
  const t = String(text ?? "").trim();
  if (!/^\+?[0-9]{1,6}$/.test(t)) return null;
  const n = Number(t);
  return n >= INTERVAL_MIN && n <= INTERVAL_MAX ? n : null;
}

/** "9:30" / "09:30" / "09：30" → 570; null otherwise (two-digit minutes, ASCII digits, h < 24). */
export function parseTime(field) {
  const parts = String(field).replace(/：/g, ":").split(":");
  if (parts.length !== 2) return null;
  const [h, m] = parts;
  if (!/^[0-9]{1,2}$/.test(h) || !/^[0-9]{2}$/.test(m)) return null;
  const hh = Number(h), mm = Number(m);
  return hh < 24 && mm < 60 ? hh * 60 + mm : null;
}

/** "10:00, 12:00，16:00" → [600, 720, 960] (sorted, unique). Separators: , ， 、 ; ； and spaces; empty fields ignored.
 *  null when a field is not a time, when there is none, or more than MAX_DAILY_TIMES. */
export function parseDailyTimes(text) {
  const fields = String(text ?? "").split(/[,，、;；\s]+/u).filter((f) => f !== "");
  const set = new Set();
  for (const f of fields) {
    const m = parseTime(f);
    if (m == null) return null;
    set.add(m);
  }
  if (set.size === 0 || set.size > MAX_DAILY_TIMES) return null;
  return [...set].sort((a, b) => a - b);
}

/** 570 → "09:30". */
export const formatTime = (m) => `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;

/** The list line under a reminder's title. */
export function summary(rem) {
  if (rem.unknown) return "新版本的提醒（这个版本看不懂，只能删除）";
  const s = rem.schedule.kind === "interval" ? `每隔 ${rem.schedule.minutes} 分钟`
    : "每天 " + rem.schedule.minutes.map(formatTime).join("、");
  return rem.enabled ? s : `已暂停 · ${s}`;
}

/** A fresh lower-case UUID. */
export const newId = (uuid = globalThis.crypto.randomUUID()) => String(uuid).toLowerCase();
export const isId = (id) => typeof id === "string" && ID_RE.test(id);

// ---- the reminder ------------------------------------------------------------------------------------------------
// In memory: {id, title, schedule: {kind: "interval", minutes} | {kind: "daily", minutes: [570, …]}, enabled, anchor,
// updatedAt, device} · tombstone {id, deleted: true, updatedAt, device} · from a newer client {id, unknown: true, raw,
// updatedAt, device} (kept and written back verbatim, never fired; it can only be deleted).

/** A new / edited reminder. `prev` (the same id) keeps its anchor when it stays on with the same schedule. */
export function edit(prev, { id, title, schedule, enabled }, now, device) {
  const same = prev && !prev.deleted && !prev.unknown && prev.enabled && enabled && sameSchedule(prev.schedule, schedule);
  return { id: prev?.id ?? id, title, schedule, enabled: !!enabled, anchor: same ? prev.anchor : now, updatedAt: now, device };
}

export const tombstone = (id, now, device) => ({ id, deleted: true, updatedAt: now, device });

export function sameSchedule(a, b) {
  if (!a || !b || a.kind !== b.kind) return false;
  return a.kind === "interval" ? a.minutes === b.minutes : a.minutes.length === b.minutes.length && a.minutes.every((m, i) => m === b.minutes[i]);
}

/** The reminder → its wire leaf. */
export function encodeItem(rem) {
  if (rem.deleted) return { v: WIRE_VERSION, deleted: true, updatedAt: rem.updatedAt, device: rem.device ?? "" };
  if (rem.unknown) return rem.raw;
  const schedule = rem.schedule.kind === "interval" ? { kind: "interval", minutes: rem.schedule.minutes }
    : { kind: "daily", times: rem.schedule.minutes.map(formatTime) };
  return { v: WIRE_VERSION, title: rem.title, schedule, enabled: rem.enabled, anchor: rem.anchor, updatedAt: rem.updatedAt, device: rem.device ?? "" };
}

function decodeSchedule(s) {
  if (!isObj(s)) return null;
  if (s.kind === "interval") {
    return Number.isInteger(s.minutes) && s.minutes >= INTERVAL_MIN && s.minutes <= INTERVAL_MAX ? { kind: "interval", minutes: s.minutes } : null;
  }
  if (s.kind === "daily") {
    if (!Array.isArray(s.times)) return null;
    const mins = [...new Set(s.times.filter((t) => typeof t === "string" && /^\d{2}:\d{2}$/.test(t)).map(parseTime).filter((m) => m != null))].sort((a, b) => a - b);
    return mins.length && mins.length <= MAX_DAILY_TIMES ? { kind: "daily", minutes: mins } : null;
  }
  return null;
}

function clipTitle(t) {
  if (titleLength(t) <= TITLE_LIMIT) return t;
  if (typeof Intl?.Segmenter === "function") {
    return [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(t)].slice(0, TITLE_LIMIT).map((x) => x.segment).join("");
  }
  return Array.from(t).slice(0, TITLE_LIMIT).join("");
}

/** One stored leaf → a reminder / tombstone / unknown, or null (not a UUID key, not an object, no title). Tolerant:
 *  a schedule this version doesn't know → `unknown` (kept verbatim); a long title is clipped; a missing anchor = updatedAt. */
export function decodeItem(key, v) {
  const id = typeof key === "string" ? key.toLowerCase() : "";
  if (!isId(id) || !isObj(v)) return null;
  const updatedAt = isMs(v.updatedAt) ? v.updatedAt : 0;
  const device = typeof v.device === "string" ? v.device.slice(0, 64) : "";
  if (v.deleted === true) return { id, deleted: true, updatedAt, device };
  const title = typeof v.title === "string" ? v.title.trim() : "";
  if (!title) return null;
  const schedule = decodeSchedule(v.schedule);
  if (!schedule) return { id, unknown: true, raw: v, updatedAt, device };
  return { id, title: clipTitle(title), schedule, enabled: v.enabled === true, anchor: isMs(v.anchor) ? v.anchor : updatedAt, updatedAt, device };
}

/** `items` node → {id: reminder} (bad leaves skipped). */
export function decodeItems(node) {
  const out = {};
  if (!isObj(node)) return out;
  for (const k of Object.keys(node).sort()) {
    const r = decodeItem(k, node[k]);
    if (r) out[r.id] = r;
  }
  return out;
}

/** Last writer wins: later updatedAt; a tie goes to the larger device id; a full tie is the same write. */
export function newer(a, b) {
  if (!b) return true;
  if (!a) return false;
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt;
  return (a.device ?? "") > (b.device ?? "");
}

const sameLeaf = (a, b) => JSON.stringify(canon(encodeItem(a))) === JSON.stringify(canon(encodeItem(b)));
function canon(v) {
  if (Array.isArray(v)) return v.map(canon);
  if (!isObj(v)) return v;
  return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])]));
}

/**
 * Per-reminder merge of my local copy with the remote `items` → {items, upload: [ids mine wins and the remote lacks /
 * differs], changed: [ids taken from the remote]}. Tombstones take part like any write.
 */
export function mergeItems(local, remote) {
  const items = {};
  const upload = [], changed = [];
  for (const id of [...new Set([...Object.keys(local ?? {}), ...Object.keys(remote ?? {})])].sort()) {
    const l = local?.[id], r = remote?.[id];
    if (l && (!r || newer(l, r))) {
      items[id] = l;
      if (!r || !sameLeaf(l, r)) upload.push(id);
    } else {
      items[id] = r;
      if (!l || !sameLeaf(l, r)) changed.push(id);
    }
  }
  return { items, upload, changed };
}

/** Live reminders (no tombstones), oldest first (by anchor then id — stable on every device). */
export function visible(items) {
  return Object.values(items ?? {}).filter((r) => !r.deleted).sort((a, b) => (a.unknown ? 1 : 0) - (b.unknown ? 1 : 0)
    || (a.anchor ?? a.updatedAt) - (b.anchor ?? b.updatedAt) || (a.id < b.id ? -1 : 1));
}

export const prunable = (rem, now) => !!rem.deleted && now - rem.updatedAt > TOMBSTONE_KEEP_MS;

// ---- schedule ------------------------------------------------------------------------------------------------------

const firing = (rem) => !!rem && !rem.deleted && !rem.unknown && rem.enabled && isMs(rem.anchor);

/** The first occurrence strictly after `after` (null: paused / deleted / unknown). */
export function nextOccurrence(rem, after, tz) {
  if (!firing(rem)) return null;
  if (rem.schedule.kind === "interval") {
    const p = rem.schedule.minutes * 60_000;
    if (after < rem.anchor + p) return rem.anchor + p;
    return rem.anchor + (Math.floor((after - rem.anchor) / p) + 1) * p;
  }
  const start = Math.max(after, rem.anchor);
  const day0 = dayString(start, tz);
  for (let i = 0; i <= 2; i++) {
    const p = parseDay(addDays(day0, i));
    let best = null;
    for (const m of rem.schedule.minutes) {
      const t = localToMs(p.year, p.month, p.day, Math.floor(m / 60), m % 60, tz);
      if (t > start && (best == null || t < best)) best = t;
    }
    if (best != null) return best;
  }
  return null;
}

/** The latest occurrence at or before `now` and after the anchor (daily: looked for over the last 2 days). */
export function latestOccurrence(rem, now, tz) {
  if (!firing(rem)) return null;
  if (rem.schedule.kind === "interval") {
    const p = rem.schedule.minutes * 60_000;
    if (now < rem.anchor + p) return null;
    return rem.anchor + Math.floor((now - rem.anchor) / p) * p;
  }
  const day0 = dayString(now, tz);
  for (let i = 0; i >= -2; i--) {
    const p = parseDay(addDays(day0, i));
    let best = null;
    for (const m of rem.schedule.minutes) {
      const t = localToMs(p.year, p.month, p.day, Math.floor(m / 60), m % 60, tz);
      if (t <= now && t > rem.anchor && (best == null || t > best)) best = t;
    }
    if (best != null) return best;
  }
  return null;
}

/**
 * What this device should do about `rem` now, from its own run state `run` = {handled: ms (latest occurrence dealt
 * with here: shown, done, skipped), snooze: {occ, until} | null}:
 *   {action: "show", occ, snoozed: bool}  — an occurrence (or a 等会儿) is due
 *   {action: "skip", occ}                 — due but missed by more than CATCH_UP_MS: mark handled, show nothing
 *   {action: "wait", wake: ms | null}     — nothing due; look again at `wake` (null = never: paused)
 */
export function due(rem, run, now, tz) {
  if (!firing(rem)) return { action: "wait", wake: null };
  const handled = isMs(run?.handled) ? run.handled : 0;
  const snooze = isObj(run?.snooze) && isMs(run.snooze.occ) && isMs(run.snooze.until) ? run.snooze : null;
  const latest = latestOccurrence(rem, now, tz);
  if (snooze && (latest == null || latest <= snooze.occ)) {
    if (now < snooze.until) return { action: "wait", wake: Math.min(snooze.until, nextOccurrence(rem, now, tz) ?? Infinity) };
    if (now - snooze.until <= CATCH_UP_MS) return { action: "show", occ: snooze.occ, snoozed: true };
    return { action: "skip", occ: snooze.occ };
  }
  if (latest != null && latest > handled) {
    if (now - latest <= CATCH_UP_MS) return { action: "show", occ: latest, snoozed: false };
    return { action: "skip", occ: latest };
  }
  return { action: "wait", wake: nextOccurrence(rem, now, tz) };
}

// ---- the occurrence record (one device shows it) --------------------------------------------------------------------

export const STATES = Object.freeze(["shown", "done", "snoozed"]);

export function occLeaf({ occ, state, device, at, until }) {
  const o = { v: WIRE_VERSION, occ, state, device: device ?? "", at };
  if (state === "snoozed") o.until = until;
  return o;
}

/** Stored leaf → {occ, state, device, at, until} or null. A state this version doesn't know reads as null. */
export function decodeOcc(v) {
  if (!isObj(v) || !isMs(v.occ) || !STATES.includes(v.state) || !isMs(v.at)) return null;
  if (v.state === "snoozed" && !isMs(v.until)) return null;
  return { occ: v.occ, state: v.state, device: typeof v.device === "string" ? v.device.slice(0, 64) : "", at: v.at, ...(v.state === "snoozed" ? { until: v.until } : {}) };
}

/**
 * Before showing occurrence `occ` (from `due`): the record says who handles it.
 *   synced  — this device shares the list with my other devices (paired); false → always "show"
 *   inUse   — this device is being used now (it may take an unclaimed occurrence)
 *   claimMs / checkMs — only tests shorten them (the e2e runs with 20 s / 4 s)
 * → {action: "show"} (write a claim and show) · {action: "wait", wake} · {action: "done"} (done elsewhere: handled) ·
 *   {action: "snoozed", until} (snoozed elsewhere) · {action: "superseded"} (a newer occurrence exists: handled)
 */
export function claim({ occ, leaf, me, now, inUse, synced, claimMs = CLAIM_MS, checkMs = CHECK_MS }) {
  if (!synced) return { action: "show" };
  const l = decodeOcc(leaf);
  if (l && l.occ > occ) return { action: "superseded" };
  if (l && l.occ === occ) {
    if (l.state === "done") return { action: "done" };
    if (l.state === "snoozed" && l.until > now) return { action: "snoozed", until: l.until };
    if (l.state === "shown" && l.device !== me && Math.abs(now - l.at) < claimMs) {
      return { action: "wait", wake: l.at + claimMs };
    }
  }
  return inUse ? { action: "show" } : { action: "wait", wake: now + checkMs };
}

/**
 * While my bubble for `occ` is up (checked every CHECK_MS): `claimedAt` = my latest claim; `activeAt` = this device's
 * last real input (ms, 0 = unknown).
 * → "keep" · "renew" (write my claim again: someone is using this device and the claim is RENEW_MS old, or the
 *   record does not have it) · "done" / "snoozed" (closed elsewhere; with `until`) · "taken" (the record names another
 *   device: it shows it now) · "superseded" (a newer occurrence: this bubble is stale)
 */
export function watch({ occ, leaf, me, now, claimedAt, activeAt, renewMs = RENEW_MS }) {
  const l = decodeOcc(leaf);
  if (l && l.occ > occ) return { action: "superseded" };
  if (l && l.occ === occ) {
    if (l.state === "done") return { action: "done" };
    if (l.state === "snoozed") return { action: "snoozed", until: l.until };
    if (l.device !== me) return { action: "taken" };   // the last claim written stays: both devices converge on it
  }
  const inUse = activeAt > 0 && now - activeAt <= ACTIVE_WINDOW_MS && activeAt <= now + CLAIM_MS;
  return inUse && (now - claimedAt >= renewMs || !l || l.occ !== occ) ? { action: "renew" } : { action: "keep" };
}
