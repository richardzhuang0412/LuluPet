// Regenerates custom-reminders.json from js/core/custom-reminders.js:  node web/tests/vectors/make-custom-reminders.mjs
// The JSON is checked by web/tests/custom-reminders.test.mjs (JS) and Sources/LuluCoreTests/CustomReminderVectors.swift
// (LuluCore). Hand-checked expectations for the same rules live in those test files too, so a wrong rule here
// does not silently become "the truth".
import { writeFileSync } from "node:fs";
import * as C from "../../js/core/custom-reminders.js";
import { localToMs } from "../../js/core/tz.js";

const LA = "America/Los_Angeles", SH = "Asia/Shanghai";
const ID = ["0b0e6c4e-8f37-4d0a-9a7b-1f2e3d4c5b6a", "1c1f7d5f-9048-4e1b-8b8c-2031425364a7", "2d208e60-a159-4f2c-9c9d-3142536475b8"];
const t = (tz, y, mo, d, h, mi) => localToMs(y, mo, d, h, mi, tz);

const parseDaily = ["10:00, 12:00, 16:00", "16:00，10:00, 12:00, 10:00", "9:30、12：00；16:00, ", "10:00 16:00", "", " , ",
  "10:00, 下午", "10:0", "123:00", "-1:00", "１０:００", "24:00", "23:59", "0:00",
  Array.from({ length: 24 }, (_, i) => `${String(i).padStart(2, "0")}:00`).join(","),
  Array.from({ length: 25 }, (_, i) => `${String(i % 24).padStart(2, "0")}:${i >= 24 ? "30" : "00"}`).join(","),
  "08:00\n12:00\t18:00"].map((input) => ({ input, minutes: C.parseDailyTimes(input) }));
const parseInterval = ["45", " 45 ", "+45", "0", "1", "10080", "10081", "4.5", "abc", "", "-5", "０４５"].map((input) => ({ input, minutes: C.parseInterval(input) }));
const titles = ["休息一下", "  喝水  ", "", "   ", "一".repeat(40), "一".repeat(41), "👨‍👩‍👧".repeat(40), "👨‍👩‍👧".repeat(41)]
  .map((input) => { const r = C.checkTitle(input); return { input, title: r.title ?? null }; });

const leaves = [
  [ID[0], { v: 1, title: "休息一下", schedule: { kind: "interval", minutes: 45 }, enabled: true, anchor: 1765440000000, updatedAt: 1765440000000, device: "web-abc" }],
  [ID[1].toUpperCase(), { v: 1, title: "吃药", schedule: { kind: "daily", times: ["16:00", "08:00", "08:00", "25:00", 7] }, enabled: false, anchor: 1765440000000, updatedAt: 1765440001000, device: "MAC-1" }],
  [ID[2], { v: 1, deleted: true, updatedAt: 1765440002000, device: "web-abc" }],
  [ID[0], { v: 2, title: "新版本", schedule: { kind: "weekly", days: [1, 3] }, enabled: true, anchor: 1, updatedAt: 5, device: "mac" }],
  [ID[0], { title: "没有 anchor", schedule: { kind: "interval", minutes: 30 }, enabled: true, updatedAt: 1765440000000 }],
  [ID[0], { title: "x".repeat(50), schedule: { kind: "interval", minutes: 30 }, enabled: true, anchor: 10, updatedAt: 20 }],
  [ID[0], { title: "坏间隔", schedule: { kind: "interval", minutes: 0 }, enabled: true, anchor: 10, updatedAt: 20 }],
  [ID[0], { title: "", schedule: { kind: "interval", minutes: 30 }, enabled: true, anchor: 10, updatedAt: 20 }],
  ["not-a-uuid", { title: "x", schedule: { kind: "interval", minutes: 30 }, enabled: true, anchor: 10, updatedAt: 20 }],
  [ID[0], "plain string"],
  [ID[0], { title: "无日程", enabled: true, anchor: 10, updatedAt: 20 }],
];
const decode = leaves.map(([key, value]) => {
  const r = C.decodeItem(key, value);
  return { key, value, decoded: r, encoded: r ? C.encodeItem(r) : null };
});

const item = (id, updatedAt, device, title = "提醒", extra = {}) => ({ v: 1, title, schedule: { kind: "interval", minutes: 30 }, enabled: true, anchor: 1000, updatedAt, device, ...extra });
const merge = [
  { name: "remote newer wins, local newer uploads, one-sided kept",
    local: { [ID[0]]: item(ID[0], 200, "mac", "本地新"), [ID[1]]: item(ID[1], 100, "mac", "本地旧"), [ID[2]]: item(ID[2], 50, "mac", "只在本地") },
    remote: { [ID[0]]: item(ID[0], 150, "web-1", "远端旧"), [ID[1]]: item(ID[1], 120, "web-1", "远端新") } },
  { name: "tombstone newer than the edit deletes; older tombstone loses",
    local: { [ID[0]]: item(ID[0], 100, "mac"), [ID[1]]: { v: 1, deleted: true, updatedAt: 90, device: "mac" } },
    remote: { [ID[0]]: { v: 1, deleted: true, updatedAt: 101, device: "web-1" }, [ID[1]]: item(ID[1], 95, "web-1", "复活") } },
  { name: "tie on updatedAt: the larger device id wins; identical leaves need nothing",
    local: { [ID[0]]: item(ID[0], 100, "mac-a", "A"), [ID[1]]: item(ID[1], 100, "web-z", "Z"), [ID[2]]: item(ID[2], 7, "mac") },
    remote: { [ID[0]]: item(ID[0], 100, "web-b", "B"), [ID[1]]: item(ID[1], 100, "mac-a", "A2"), [ID[2]]: item(ID[2], 7, "mac") } },
].map((c) => {
  const r = C.mergeItems(C.decodeItems(c.local), C.decodeItems(c.remote));
  return { ...c, winners: Object.fromEntries(Object.entries(r.items).map(([id, x]) => [id, C.encodeItem(x)])), upload: r.upload, changed: r.changed };
});

// ---- schedule ----
const anchorLA = t(LA, 2027, 3, 13, 12, 0);
const sched = [
  { name: "interval 45 from 09:00 Shanghai", tz: SH, rem: item(ID[0], 0, "m", "走一走", { schedule: { kind: "interval", minutes: 45 }, anchor: t(SH, 2026, 12, 11, 9, 0) }),
    at: [t(SH, 2026, 12, 11, 8, 0), t(SH, 2026, 12, 11, 9, 0), t(SH, 2026, 12, 11, 9, 44), t(SH, 2026, 12, 11, 9, 45), t(SH, 2026, 12, 11, 10, 30), t(SH, 2026, 12, 11, 12, 1)] },
  { name: "daily 10:00 12:00 16:00 Shanghai", tz: SH, rem: item(ID[0], 0, "m", "休息", { schedule: { kind: "daily", times: ["10:00", "12:00", "16:00"] }, anchor: t(SH, 2026, 12, 11, 9, 0) }),
    at: [t(SH, 2026, 12, 11, 9, 0), t(SH, 2026, 12, 11, 10, 0), t(SH, 2026, 12, 11, 11, 59), t(SH, 2026, 12, 11, 16, 30), t(SH, 2026, 12, 12, 9, 0), t(SH, 2026, 12, 14, 0, 0)] },
  { name: "daily 02:30 across spring-forward (LA 2027-03-14)", tz: LA, rem: item(ID[0], 0, "m", "x", { schedule: { kind: "daily", times: ["02:30", "03:00"] }, anchor: anchorLA }),
    at: [anchorLA, t(LA, 2027, 3, 14, 1, 59), t(LA, 2027, 3, 14, 3, 0), t(LA, 2027, 3, 14, 4, 0)] },
  { name: "daily 01:30 across fall-back (LA 2027-11-07, once)", tz: LA, rem: item(ID[0], 0, "m", "x", { schedule: { kind: "daily", times: ["01:30"] }, anchor: t(LA, 2027, 11, 6, 12, 0) }),
    at: [t(LA, 2027, 11, 6, 12, 0), t(LA, 2027, 11, 7, 1, 30), t(LA, 2027, 11, 7, 1, 30) + 3_600_000, t(LA, 2027, 11, 7, 9, 0)] },
  { name: "interval 60 across spring-forward is plain ms", tz: LA, rem: item(ID[0], 0, "m", "x", { schedule: { kind: "interval", minutes: 60 }, anchor: t(LA, 2027, 3, 14, 0, 30) }),
    at: [t(LA, 2027, 3, 14, 1, 0), t(LA, 2027, 3, 14, 3, 31)] },
  { name: "paused", tz: SH, rem: item(ID[0], 0, "m", "x", { enabled: false, anchor: 0 }), at: [1000, 99_000_000] },
].map((c) => {
  const r = C.decodeItem(ID[0], c.rem);
  return { ...c, expect: c.at.map((x) => ({ at: x, next: C.nextOccurrence(r, x, c.tz), latest: C.latestOccurrence(r, x, c.tz) })) };
});

const remSH = item(ID[0], 0, "m", "休息", { schedule: { kind: "daily", times: ["10:00", "16:00"] }, anchor: t(SH, 2026, 12, 11, 9, 0) });
const remI = item(ID[0], 0, "m", "走", { schedule: { kind: "interval", minutes: 45 }, anchor: t(SH, 2026, 12, 11, 9, 0) });
const H = (h, m = 0, d = 11) => t(SH, 2026, 12, d, h, m);
const dueCases = [
  ["fresh occurrence on time", remSH, { handled: 0, snooze: null }, H(10)],
  ["already handled → wait for the next", remSH, { handled: H(10), snooze: null }, H(10, 5)],
  ["two missed: the latest within 2 h shows", remSH, { handled: 0, snooze: null }, H(16, 30)],
  ["missed by more than 2 h → skip", remSH, { handled: 0, snooze: null }, H(18, 1)],
  ["overnight: yesterday 16:00 is skipped at 09:00", remSH, { handled: H(10), snooze: null }, H(9, 0, 12)],
  ["snoozed, not yet", remSH, { handled: H(10), snooze: { occ: H(10), until: H(10, 10) } }, H(10, 5)],
  ["snooze over → show again", remSH, { handled: H(10), snooze: { occ: H(10), until: H(10, 10) } }, H(10, 10)],
  ["snooze missed by more than 2 h → skip", remSH, { handled: H(10), snooze: { occ: H(10), until: H(10, 10) } }, H(12, 11)],
  ["a newer occurrence replaces the snooze", remSH, { handled: H(10), snooze: { occ: H(10), until: H(16, 30) } }, H(16, 1)],
  ["interval exactly on the grid", remI, { handled: 0, snooze: null }, H(9, 45)],
  ["interval: a long gap shows only the latest grid point", remI, { handled: H(9, 45), snooze: null }, H(12, 46)],
  ["interval 180: the latest grid point is 2.5 h old → skip", item(ID[0], 0, "m", "x", { schedule: { kind: "interval", minutes: 180 }, anchor: H(9) }), { handled: 0, snooze: null }, H(14, 30)],
  ["paused", item(ID[0], 0, "m", "x", { enabled: false }), { handled: 0, snooze: null }, H(10)],
].map(([name, rem, run, now]) => ({ name, rem, run, now, tz: SH, expect: C.due(C.decodeItem(ID[0], rem), run, now, SH) }));

const N = 1_765_440_000_000, O = N - 60_000;
const occ = (state, device, at, until) => C.occLeaf({ occ: O, state, device, at, until });
const claimCases = [
  ["solo: always show", { leaf: occ("shown", "web-x", N - 1000), inUse: false, synced: false }],
  ["no record, in use → show", { leaf: null, inUse: true, synced: true }],
  ["no record, not in use → wait a minute", { leaf: null, inUse: false, synced: true }],
  ["done elsewhere", { leaf: occ("done", "web-x", N - 1000), inUse: true, synced: true }],
  ["snoozed elsewhere", { leaf: occ("snoozed", "web-x", N - 1000, N + 540_000), inUse: true, synced: true }],
  ["snooze already over → claim like no record", { leaf: occ("snoozed", "web-x", N - 700_000, N - 100_000), inUse: true, synced: true }],
  ["fresh claim by another device → wait for it to lapse", { leaf: occ("shown", "web-x", N - 60_000), inUse: true, synced: true }],
  ["lapsed claim, in use → take over", { leaf: occ("shown", "web-x", N - 300_000), inUse: true, synced: true }],
  ["my own claim → show", { leaf: occ("shown", "mac-1", N - 10_000), inUse: true, synced: true }],
  ["record of a newer occurrence → superseded", { leaf: C.occLeaf({ occ: O + 3_600_000, state: "shown", device: "web-x", at: N }), inUse: true, synced: true }],
  ["record of an older occurrence → as no record", { leaf: C.occLeaf({ occ: O - 3_600_000, state: "done", device: "web-x", at: N - 3_600_000 }), inUse: true, synced: true }],
  ["unknown state → as no record", { leaf: { v: 2, occ: O, state: "claimed", device: "web-x", at: N }, inUse: true, synced: true }],
].map(([name, c]) => ({ name, occ: O, me: "mac-1", now: N, ...c, expect: C.claim({ occ: O, me: "mac-1", now: N, ...c }) }));
const watchCases = [
  ["my claim, recent, idle → keep", { leaf: occ("shown", "mac-1", N - 60_000), claimedAt: N - 60_000, activeAt: 0 }],
  ["my claim, 4 min old, in use → renew", { leaf: occ("shown", "mac-1", N - 240_000), claimedAt: N - 240_000, activeAt: N - 10_000 }],
  ["my claim, 4 min old, input 4 min ago → keep (lapses)", { leaf: occ("shown", "mac-1", N - 240_000), claimedAt: N - 240_000, activeAt: N - 240_000 }],
  ["claim missing, in use → renew", { leaf: null, claimedAt: N - 60_000, activeAt: N - 1000 }],
  ["done elsewhere", { leaf: occ("done", "web-x", N - 1000), claimedAt: N - 60_000, activeAt: N }],
  ["snoozed elsewhere", { leaf: occ("snoozed", "web-x", N - 1000, N + 599_000), claimedAt: N - 60_000, activeAt: N }],
  ["taken over by another device", { leaf: occ("shown", "web-x", N - 1000), claimedAt: N - 300_000, activeAt: 0 }],
  ["newer occurrence → superseded", { leaf: C.occLeaf({ occ: O + 2_700_000, state: "shown", device: "web-x", at: N }), claimedAt: N - 60_000, activeAt: N }],
].map(([name, c]) => ({ name, occ: O, me: "mac-1", now: N, ...c, expect: C.watch({ occ: O, me: "mac-1", now: N, ...c }) }));

const out = {
  comment: "自定义提醒 shared vectors (docs/upgrade-compat.md §39). Generated by make-custom-reminders.mjs; checked by web/tests/custom-reminders.test.mjs and LuluCoreTests. Times are Unix ms.",
  constants: { WIRE_VERSION: C.WIRE_VERSION, TITLE_LIMIT: C.TITLE_LIMIT, MAX_COUNT: C.MAX_COUNT, MAX_DAILY_TIMES: C.MAX_DAILY_TIMES, INTERVAL_MIN: C.INTERVAL_MIN, INTERVAL_MAX: C.INTERVAL_MAX,
    CATCH_UP_MS: C.CATCH_UP_MS, SNOOZE_MS: C.SNOOZE_MS, CLAIM_MS: C.CLAIM_MS, RENEW_MS: C.RENEW_MS, CHECK_MS: C.CHECK_MS, TOMBSTONE_KEEP_MS: C.TOMBSTONE_KEEP_MS, ACTIVE_WINDOW_MS: C.ACTIVE_WINDOW_MS },
  parseDaily, parseInterval, titles, decode, merge, schedule: sched, due: dueCases, claim: claimCases, watch: watchCases,
};
writeFileSync(new URL("./custom-reminders.json", import.meta.url), JSON.stringify(out, null, 1) + "\n");
console.log("custom-reminders.json:", Object.entries(out).filter(([, v]) => Array.isArray(v)).map(([k, v]) => `${k} ${v.length}`).join(", "));
