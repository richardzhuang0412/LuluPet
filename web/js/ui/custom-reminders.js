// ⏰ 自定义提醒 controller (docs/upgrade-compat.md §39; the Mac's twin is Sources/LuluPet/CustomRemindersController.swift).
// Rules: js/core/custom-reminders.js (pure, shared vectors with LuluCore). Network: js/net/custom-reminders-sync.js
// (`tools/{seat}/reminders`, sealed on the hosted relay); null = 一个人用 / no pair → this browser only.
//
// Local keys (lulupet.*): customReminders = {items: {id: wire leaf}} (tombstones included, so a delete made offline
// still wins later) · customRemindersRun = {id: {handled: ms, snooze?: {occ, until}}} (this device's own progress) ·
// customRemindersPending = {items: [ids], occ: {id: leaf}} (writes that failed; retried with backoff).
//
// Firing: one timer (≤ 60 s, so a background tab and a sleeping laptop catch up) runs `step`: every bubble that is up
// re-reads its occurrence record (closes when done / snoozed / taken elsewhere, renews its claim while I'm using this
// device); every reminder that is due asks `claim` whether this device shows it. This module imports the core
// directly (not through deps.js) so node can test it without a DOM.

import * as C from "../core/custom-reminders.js";

const REFRESH_MS = 30 * 60_000;
const MAX_TIMER_MS = 60_000;
const BACKOFF_MS = [30_000, 60_000, 120_000, 300_000];

/**
 * createCustomReminders({sync, deviceId, scheduler, store, tz, now, inUse, activeAt, show, hide, onChange, log, intervals})
 *   inUse()     → this device may take an unclaimed occurrence (page visible / input in the last 5 min — js/ui/activity.js)
 *   activeAt()  → ms of the last real input here (renews the claim while within ACTIVE_WINDOW_MS); 0 = unknown
 *   show(rem, occ) / hide(id) — put up / take down the bubble + notification
 */
export function createCustomReminders({ sync, deviceId, scheduler, store, tz, now = () => Date.now(), inUse = () => true,
  activeAt = () => 0, show, hide, onChange = () => {}, log = () => {}, intervals = true, timing = {} }) {
  const me = deviceId;
  // Tests only (the e2e): shorter claim / check times. Real pages use the core's constants.
  const T = { claimMs: timing.claimMs ?? C.CLAIM_MS, renewMs: timing.renewMs ?? C.RENEW_MS, checkMs: timing.checkMs ?? C.CHECK_MS };
  const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  const loadItems = () => {
    const raw = store.get("customReminders", null);
    return C.decodeItems(isObj(raw) ? raw.items : null);
  };
  let items = loadItems();
  let run = (() => { const r = store.get("customRemindersRun", null); return isObj(r) ? r : {}; })();
  let pending = (() => {
    const p = store.get("customRemindersPending", null);
    return { items: Array.isArray(p?.items) ? p.items.filter(C.isId) : [], occ: isObj(p?.occ) ? p.occ : {} };
  })();
  /** id → {occ, claimedAt, nextCheck} for the bubbles that are up. */
  const showing = new Map();
  /** id → {occ, at}: another device holds it / not in use — look again at `at`. */
  const waiting = new Map();
  let syncState = sync ? "unknown" : "solo";
  let timer = null, busy = false, again = false;
  let failures = 0, retryAt = 0;

  function persist() {
    store.set("customReminders", { items: Object.fromEntries(Object.entries(items).map(([id, r]) => [id, C.encodeItem(r)])) });
    store.set("customRemindersRun", run);
    if (pending.items.length || Object.keys(pending.occ).length) store.set("customRemindersPending", pending);
    else store.remove("customRemindersPending");
    onChange();
  }
  const runOf = (id) => (run[id] ??= { handled: 0 });

  // ---- network ----
  const noteFail = (e) => {
    syncState = "failed";
    failures++;
    retryAt = now() + BACKOFF_MS[Math.min(failures, BACKOFF_MS.length) - 1];
    log(`custom: sync failed (${e?.message ?? e})`);
  };
  const noteOk = () => { if (syncState !== "ok") onChange(); syncState = "ok"; failures = 0; retryAt = 0; };

  async function flush() {
    if (!sync) return;
    const ids = [...new Set(pending.items)];
    const occ = { ...pending.occ };
    let failed = null;
    for (const id of ids) {
      const r = items[id];
      try {
        if (r) await sync.putItem(id, C.encodeItem(r));
        pending.items = pending.items.filter((x) => x !== id);
      } catch (e) { failed = e; }
    }
    for (const [id, leaf] of Object.entries(occ)) {
      try {
        await sync.putOcc(id, leaf);
        if (pending.occ[id] === leaf) delete pending.occ[id];
      } catch (e) { failed = e; }
    }
    if (failed) noteFail(failed); else if (ids.length || Object.keys(occ).length) noteOk();
    persist();
  }

  async function refresh() {
    if (!sync) return;
    let remote;
    try { remote = await sync.getAll(); } catch (e) { noteFail(e); onChange(); return; }
    const merged = C.mergeItems(items, C.decodeItems(isObj(remote) ? remote.items : null));
    for (const id of merged.changed) applied(items[id], merged.items[id]);
    items = merged.items;
    pending.items = [...new Set([...pending.items, ...merged.upload])];
    if (merged.changed.length) log(`custom: ${merged.changed.length} change(s) from my other devices`);
    // Old tombstones go away everywhere (whoever sees them first).
    for (const r of Object.values(items)) {
      if (!C.prunable(r, now())) continue;
      try { await sync.deleteItem(r.id); delete items[r.id]; delete run[r.id]; } catch { /* next time */ }
    }
    noteOk();
    persist();
    await flush();
    log(`custom: synced ${C.visible(items).length} reminder(s) (${merged.upload.length} up, ${merged.changed.length} down)`);
    kick();
  }

  /** A reminder changed (here or from another device): its snooze and bubble follow. */
  function applied(prev, next) {
    const id = (next ?? prev)?.id;
    if (!id) return;
    const live = next && !next.deleted && !next.unknown && next.enabled;
    if (!live || !prev || prev.deleted || prev.anchor !== next.anchor || !C.sameSchedule(prev.schedule, next.schedule)) {
      if (run[id]) delete run[id].snooze;
      waiting.delete(id);
      if (showing.has(id) && (!live || prev?.anchor !== next?.anchor)) close(id, next?.deleted ? "deleted-elsewhere" : null);
    }
    if (next?.deleted) delete run[id];
  }

  function close(id, why) {
    if (!showing.delete(id)) return;
    hide(id);
    if (why) log(`custom: closed ${id} (${why})`);
  }

  // ---- the step ----
  function arm(at) {
    if (timer != null) scheduler.clearTimeout(timer);
    const ms = Math.max(1000, Math.min((at ?? Infinity) - now(), MAX_TIMER_MS));
    timer = scheduler.setTimeout(() => { timer = null; return step(); }, ms);
  }
  function kick() { return step(); }

  async function step() {
    if (busy) { again = true; return; }
    busy = true;
    try {
      do {
        again = false;
        await stepBody();
      } while (again);
    } finally { busy = false; }
  }

  async function stepBody() {
    const t0 = now();
    let wake = Infinity;
    if (sync && (pending.items.length || Object.keys(pending.occ).length) && t0 >= retryAt) await flush();
    // 1. bubbles that are up
    for (const [id, s] of [...showing]) {
      const rem = items[id];
      if (!rem || rem.deleted || !rem.enabled) { close(id, null); continue; }
      if (!sync) continue;
      const t = now();
      if (t < s.nextCheck) { wake = Math.min(wake, s.nextCheck); continue; }
      s.nextCheck = t + T.checkMs;
      wake = Math.min(wake, s.nextCheck);
      let leaf;
      try { leaf = await sync.getOcc(id, { timeoutMs: 3000 }); noteOk(); } catch (e) { noteFail(e); continue; }
      if (!showing.has(id)) continue;   // answered meanwhile
      const w = C.watch({ occ: s.occ, leaf, me, now: now(), claimedAt: s.claimedAt, activeAt: activeAt(), renewMs: T.renewMs });
      const r = runOf(id);
      if (w.action === "done" || w.action === "superseded" || w.action === "taken") {
        r.handled = Math.max(r.handled ?? 0, s.occ);
        delete r.snooze;
        close(id, `${w.action}-elsewhere`.replace("taken-elsewhere", "taken"));
      } else if (w.action === "snoozed") {
        r.handled = Math.max(r.handled ?? 0, s.occ);
        r.snooze = { occ: s.occ, until: w.until };
        close(id, "snoozed-elsewhere");
      } else if (w.action === "renew") {
        s.claimedAt = now();
        sync.putOcc(id, C.occLeaf({ occ: s.occ, state: "shown", device: me, at: s.claimedAt })).catch(() => {});
      }
    }
    // 2. reminders that are due
    for (const rem of C.visible(items)) {
      const id = rem.id;
      if (showing.has(id) || rem.unknown) continue;
      const t = now();
      const r = runOf(id);
      const d = C.due(rem, r, t, tz);
      if (d.action === "wait") { if (d.wake != null) wake = Math.min(wake, d.wake); continue; }
      if (d.action === "skip") {
        r.handled = Math.max(r.handled ?? 0, d.occ);
        delete r.snooze;
        log(`custom: skip ${id} occ ${d.occ} (missed by more than 2 h)`);
        persist();
        continue;
      }
      const w = waiting.get(id);
      if (w && w.occ === d.occ && t < w.at) { wake = Math.min(wake, w.at); continue; }
      let leaf = null, fetched = false;
      if (sync) {
        try { leaf = await sync.getOcc(id, { timeoutMs: 3000 }); fetched = true; noteOk(); } catch (e) { noteFail(e); }
      }
      if (!items[id] || items[id].deleted || showing.has(id)) continue;   // changed while we waited
      const c = C.claim({ occ: d.occ, leaf, me, now: now(), inUse: inUse(), synced: fetched, claimMs: T.claimMs, checkMs: T.checkMs });
      if (c.action === "wait") {
        waiting.set(id, { occ: d.occ, at: c.wake });
        wake = Math.min(wake, c.wake);
        log(`custom: wait ${id} (${leaf && C.decodeOcc(leaf)?.state === "shown" && C.decodeOcc(leaf).device !== me ? "another device shows it" : "not in use"})`);
        continue;
      }
      waiting.delete(id);
      if (c.action === "done" || c.action === "superseded") {
        r.handled = Math.max(r.handled ?? 0, d.occ);
        delete r.snooze;
        log(`custom: skip ${id} (${c.action}-elsewhere)`);
        persist();
        continue;
      }
      if (c.action === "snoozed") {
        r.handled = Math.max(r.handled ?? 0, d.occ);
        r.snooze = { occ: d.occ, until: c.until };
        wake = Math.min(wake, c.until);
        log(`custom: wait ${id} (snoozed-elsewhere)`);
        persist();
        continue;
      }
      // show
      r.handled = Math.max(r.handled ?? 0, d.occ);
      delete r.snooze;
      const claimedAt = now();
      showing.set(id, { occ: d.occ, claimedAt, nextCheck: claimedAt + T.checkMs });
      if (fetched) sync.putOcc(id, C.occLeaf({ occ: d.occ, state: "shown", device: me, at: claimedAt })).catch(() => {});
      if (sync) wake = Math.min(wake, claimedAt + T.checkMs);
      persist();
      log(`custom: shown ${id} occ ${d.occ}`);
      show(rem, d.occ);
    }
    if (sync && retryAt) wake = Math.min(wake, retryAt);
    arm(wake);
  }

  // ---- answers ----
  function answer(id, state) {
    const s = showing.get(id);
    if (!s) return false;
    showing.delete(id);
    hide(id);
    const t = now();
    const r = runOf(id);
    r.handled = Math.max(r.handled ?? 0, s.occ);
    let leaf;
    if (state === "snoozed") {
      r.snooze = { occ: s.occ, until: t + snoozeMs() };
      leaf = C.occLeaf({ occ: s.occ, state, device: me, at: t, until: r.snooze.until });
    } else {
      delete r.snooze;
      leaf = C.occLeaf({ occ: s.occ, state: "done", device: me, at: t });
    }
    log(`custom: ${state === "snoozed" ? "snoozed" : "done"} ${id}`);
    if (sync) pending.occ[id] = leaf;
    persist();
    if (sync) flush().then(kick); else kick();
    return true;
  }
  let snoozeMs = () => C.SNOOZE_MS;

  // ---- edits ----
  function save({ id, title, schedule, enabled }) {
    const t = C.checkTitle(title);
    if (t.error) return { error: t.error };
    if (!schedule || (schedule.kind !== "interval" && schedule.kind !== "daily")) return { error: "提醒时间不对" };
    const prev = id ? items[id] : null;
    if (!prev && C.visible(items).length >= C.MAX_COUNT) return { error: `最多 ${C.MAX_COUNT} 条自定义提醒` };
    const next = C.edit(prev && !prev.deleted ? prev : null, { id: id ?? C.newId(), title: t.title, schedule, enabled: enabled !== false }, now(), me);
    applied(prev, next);
    if (showing.has(next.id) && (!next.enabled || prev?.anchor !== next.anchor)) close(next.id, null);
    items[next.id] = next;
    upload(next.id);
    return { ok: true, id: next.id };
  }

  function setEnabled(id, enabled) {
    const r = items[id];
    if (!r || r.deleted || r.unknown || r.enabled === enabled) return;
    save({ id, title: r.title, schedule: r.schedule, enabled });
  }

  function remove(id) {
    const prev = items[id];
    if (!prev || prev.deleted) return;
    close(id, null);
    items[id] = C.tombstone(id, now(), me);
    delete run[id];
    waiting.delete(id);
    upload(id);
  }

  function upload(id) {
    if (sync) pending.items = [...new Set([...pending.items, id])];
    persist();
    if (sync) flush().then(kick); else kick();
  }

  if (intervals) {
    setInterval(() => refresh(), REFRESH_MS);
    let last = now();
    globalThis.document?.addEventListener?.("visibilitychange", () => {
      if (document.visibilityState !== "visible") return;
      if (now() - last > 5 * 60_000) { last = now(); refresh(); } else kick();
    });
  }
  // First look a moment after the page has built its pet (a reminder due at load must find the bubble there).
  scheduler.setTimeout(() => (sync ? refresh() : kick()), 1500);

  return {
    synced: !!sync,
    list: () => C.visible(items),
    get: (id) => items[id] ?? null,
    showing: () => [...showing.keys()],
    isShowing: (id) => showing.has(id),
    save, remove, setEnabled,
    done: (id) => answer(id, "done"),
    snooze: (id) => answer(id, "snoozed"),
    refresh,
    /** Test hook (dev pages): 等会儿 after `ms` instead of 10 minutes. */
    setSnoozeMs(ms) { snoozeMs = () => ms; },
    syncLine: () => (!sync ? "一个人用：只在这个浏览器"
      : syncState === "ok" ? (pending.items.length || Object.keys(pending.occ).length ? "同步中…" : "已和你的其他设备同步 ✓")
        : syncState === "failed" ? "同步失败，稍后重试" : "同步中…"),
    limits: { title: C.TITLE_LIMIT, count: C.MAX_COUNT, times: C.MAX_DAILY_TIMES, intervalMax: C.INTERVAL_MAX },
  };
}
