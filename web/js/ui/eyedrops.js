// 眼药水 controller (spec §2): local mirror `eyedrops` {settings, days (last 14)}, `eyedropsNag`, `eyedropsPending`,
// `eyedropsPrunedAt` (§42: remote days older than 30 are deleted once a day);
// W1 eyedrops.js decides (plan / progress / merge), W3 tools-sync talks to `tools/{seat}/eyedrops`. Re-plans every
// minute (scheduler: keeps firing in a background tab) and at plan.nextWakeMs. Before every show / re-show, and on
// every replan while the bubble is up, it GETs that day's check-ins (3 s timeout) so a 滴了 on the Mac closes the
// bubble here within a minute and stops the nag. Fires during 勿扰 / 专注 too, with
// sound and notification (user decision).

import { v2, TZ } from "./deps.js";
import { store } from "./store.js";
import { isActive } from "./activity.js";

const SETTINGS_EVERY_MS = 30 * 60_000;   // v0.25.1 (was 10 min)
const KEEP_DAYS = 14;
const DEFAULT_COUNT = 4;
const PRUNED_KEY = "eyedropsPrunedAt";   // §42: when this browser last pruned the remote days (ms)
const FORCED_PRUNE_GAP_MS = 3_600_000;   // a 413 asks for a prune at most once an hour

/**
 * show({slot, copy:{header,line,done,later}, shown, notify}) — put the bubble up (replacing an older one) and notify.
 * hide() — take bubble + notification away. onChange() — re-render cards / title.
 */
export function createEyedrops({ sync, deviceId, scheduler, show, hide, onChange, log = () => {} }) {
  const E = v2.eyedrops;
  const now = () => Date.now();
  const blank = () => ({ enabled: false, times: [], notify: false, at: 0, device: "" });
  let { settings, days } = E.decodeEyedrops(store.get("eyedrops", null));
  settings = settings ?? blank();
  let nag = E.decodeNag(store.get("eyedropsNag", null), now());
  let pending = Array.isArray(store.get("eyedropsPending", null)) ? store.get("eyedropsPending") : [];
  let timer = null;
  let syncState = "local";      // "ok" | "local" | "failed"
  let showingSlot = null;
  let busy = false;

  const todayKey = () => E.dayKey(now(), TZ);

  function persist() {
    const keep = Object.keys(days).sort().slice(-KEEP_DAYS);
    days = Object.fromEntries(keep.map((k) => [k, days[k]]));
    store.set("eyedrops", { settings: E.settingsJSON(settings), days });
    if (nag) store.set("eyedropsNag", nag); else store.remove("eyedropsNag");
    if (pending.length) store.set("eyedropsPending", pending); else store.remove("eyedropsPending");
    onChange();
  }

  // ---- remote ----
  // §42: once a day the remote `days` older than E.REMOTE_KEEP_DAYS go (a shallow list, then one PATCH of nulls), so
  // `tools/{seat}` stays small (the hosted relay caps the node). The local mirror keeps its own 14 days.
  let pruning = false, lastForced = 0;
  async function pruneRemote(force = false) {
    if (!sync?.listDays || !sync?.deleteDays || pruning) return;
    const last = Number(store.get(PRUNED_KEY, 0)) || 0;
    if (force ? now() - lastForced < FORCED_PRUNE_GAP_MS : (now() - last < E.PRUNE_EVERY_MS && last <= now())) return;
    if (force) lastForced = now();
    pruning = true;
    try {
      const old = E.staleDays(await sync.listDays(), now(), TZ);
      if (old.length) {
        await sync.deleteDays(old);
        log(`eyedrops: pruned ${old.length} old day(s) on the server`);
      }
      store.set(PRUNED_KEY, now());
    } catch (e) {
      console.warn("[lulu] eyedrops prune", e);   // next pull (30 min) tries again
    } finally {
      pruning = false;
    }
  }
  /** A write refused as too large (413): the node is full of old days — prune now; the write stays pending (no retry loop). */
  const tooLarge = (e) => e?.status === 413;

  async function flushPending() {
    if (!sync || !pending.length) return;
    const left = [];
    let full = false;
    for (const op of pending) {
      try {
        if (op.op === "settings") await sync.putSettings(E.settingsJSON(settings));
        else if (op.op === "done") await sync.putDone(op.day, op.slot, op.entry);
        else if (op.op === "undo") await sync.deleteDone(op.day, op.slot);
      } catch (e) { left.push(op); full ||= tooLarge(e); }
    }
    pending = left;
    syncState = left.length ? "failed" : "ok";
    persist();
    if (full) await pruneRemote(true);
  }
  async function remote(op, fn) {
    if (!sync) return;
    let full = false;
    try { await fn(); syncState = "ok"; } catch (e) {
      console.warn("[lulu] eyedrops sync", e);
      if (op.op === "settings") pending = pending.filter((p) => p.op !== "settings");
      pending.push(op);
      syncState = "failed";
      full = tooLarge(e);
    }
    persist();
    if (full) await pruneRemote(true);
  }

  async function pullSettings() {
    if (!sync) return;
    try {
      const remoteS = E.decodeSettings(await sync.getSettings());
      await pruneRemote();   // before any write below: a node full of old days would refuse it (413)
      const merged = E.mergeSettings(settings, remoteS);
      if (merged !== settings) { settings = merged; persist(); }
      if (settings.at > 0 && settings.at > (remoteS?.at ?? -1)) await sync.putSettings(E.settingsJSON(settings));
      syncState = "ok";
      await flushPending();
    } catch (e) {
      syncState = "failed";
      console.warn("[lulu] eyedrops settings", e);
      if (tooLarge(e)) await pruneRemote(true);
    }
    onChange();
    replan();
  }

  /** That day's check-ins from the remote; my own not-yet-written ones are kept. */
  async function pullDay(day) {
    if (!sync) return;
    try {
      const got = E.decodeDays({ [day]: await sync.getDay(day, { timeoutMs: 3000 }) })[day] ?? {};
      const mine = days[day] ?? {};
      const unsent = Object.fromEntries(Object.entries(mine).filter(([k]) => !got[k] && pending.some((p) => p.op === "done" && p.day === day && p.slot === k)));
      days[day] = { ...got, ...unsent };
      persist();
    } catch { /* 3 s timeout / offline: go by the local mirror */ }
  }

  // ---- planning ----
  function arm(at) {
    if (timer != null) scheduler.clearTimeout(timer);
    timer = scheduler.setTimeout(replan, Math.max(1000, Math.min(at - now(), 60_000)));
  }
  const planNow = () => E.plan({ settings, today: days, nag: E.decodeNag(nag, now()), now: now(), active: isActive(), tz: TZ });

  async function replan() {
    if (busy) return arm(now() + 5000);
    busy = true;
    try {
      // While the bubble is up, every replan (at least once a minute) asks whether another device checked in, so the
      // bubble and 「👁️ 该滴了」 go away within a minute like on the Mac, not only at the next 15-minute nag.
      let pulled = null;
      if (showingSlot) {
        const at = E.parseSlotId(showingSlot);
        if (at) {
          await pullDay(at.day);
          pulled = at.day;
          if (days[at.day]?.[at.key]) {
            log(`eyedrops: close ${at.key} done-elsewhere`);
            if (nag?.slot === showingSlot) nag = E.afterDone(nag);
            showingSlot = null; hide();
            persist();
          }
        }
      }
      let p = planNow();
      if (showingSlot && p.slot !== showingSlot) { hide(); showingSlot = null; }       // superseded / past its window
      if (p.action === "show") {
        const at = E.parseSlotId(p.slot);
        if (pulled !== at.day) await pullDay(at.day);
        if (days[at.day]?.[at.key]) {
          log(`eyedrops: skip ${at.key} done-elsewhere`);
          if (showingSlot === p.slot) { hide(); showingSlot = null; }
          nag = E.afterDone(nag);
          persist();
          p = planNow();
        }
      }
      if (p.action === "show") {
        const at = E.parseSlotId(p.slot);
        nag = E.afterShow(nag, p.slot, now());
        persist();
        const index = settings.times.indexOf(at.time) + 1;
        showingSlot = p.slot;
        // A catch-up / later nag (≥ 10 min after the slot) says how late it is.
        const copy = E.bubbleCopy(p.slot, index, settings.times.length, now() - E.slotInstant(at.day, at.time, TZ));
        show({ slot: p.slot, copy, shown: nag.shown, notify: settings.notify });
        log(`eyedrops: shown ${at.key} #${nag.shown}`);
        p = planNow();
      }
      arm(p.nextWakeMs);
    } finally { busy = false; }
  }

  // ---- actions ----
  function markDone(slot) {
    const at = E.parseSlotId(slot);
    if (!at) return;
    const entry = { done: now(), device: deviceId };
    days[at.day] = { ...(days[at.day] ?? {}), [at.key]: entry };
    if (nag?.slot === slot) nag = E.afterDone(nag);
    if (showingSlot === slot) { hide(); showingSlot = null; }
    persist();
    log(`eyedrops: done ${at.key} (${sync ? "remote" : "local"})`);
    remote({ op: "done", day: at.day, slot: at.key, entry }, () => sync.putDone(at.day, at.key, entry));
    replan();
  }

  function undo(slot) {
    const at = E.parseSlotId(slot);
    const e = at ? days[at.day]?.[at.key] : null;
    if (!e || e.device !== deviceId) return false;      // only my own check-ins
    const d = { ...days[at.day] };
    delete d[at.key];
    days[at.day] = d;
    pending = pending.filter((p) => !(p.op === "done" && p.day === at.day && p.slot === at.key));
    persist();
    remote({ op: "undo", day: at.day, slot: at.key }, () => sync.deleteDone(at.day, at.key));
    replan();
    return true;
  }

  /** 等会儿 / dismissed: only the bubble goes (nag.next is already 15 minutes out). */
  function later() {
    if (showingSlot) { hide(); showingSlot = null; }
  }

  function apply(next) {
    settings = { ...settings, ...next, at: now(), device: deviceId };
    if (settings.enabled && !settings.times.length) settings.times = E.suggestedTimes(DEFAULT_COUNT);
    persist();
    remote({ op: "settings" }, () => sync.putSettings(E.settingsJSON(settings)));
    replan();
  }

  const progress = () => E.progress(settings, days, now(), TZ, E.decodeNag(nag, now()));

  setInterval(() => replan(), 60_000);
  // v0.25.1: every 30 min (was 10) — one GET per device that rarely finds a change — and when the page comes back to
  // the front after a while (a change made on the Mac meanwhile shows up then).
  let lastPull = Date.now();
  const pull = () => { lastPull = Date.now(); return pullSettings(); };
  setInterval(() => pull(), SETTINGS_EVERY_MS);
  globalThis.document?.addEventListener?.("visibilitychange", () => {
    if (document.visibilityState === "visible" && Date.now() - lastPull > 5 * 60_000) pull();
  });
  if (sync) pull(); else replan();

  return {
    settings: () => settings,
    progress,
    todaySlot: (time) => E.slotId(todayKey(), time),
    entry: (time) => days[todayKey()]?.[E.slotKey(time)] ?? null,
    /** Today's `time` had already passed when the settings were last changed today (so it isn't reminded today). */
    beforeSetup: (time) => settings.at > 0 && E.dayKey(settings.at, TZ) === todayKey() && E.slotInstant(todayKey(), time, TZ) < settings.at,
    showing: () => showingSlot,
    syncLine: () => (!sync ? "只在这个浏览器" : syncState === "ok" ? "已和家里的 Mac 同步 ✓" : syncState === "failed" ? "同步失败，稍后重试" : "同步中…"),
    /** Title / PiP bar: 「👁️ 2/4」, 「👁️ 该滴了」 while a reminder is up; "" when off. */
    titleBit() {
      if (!settings.enabled) return "";
      return showingSlot ? "👁️ 该滴了" : E.badge(progress());
    },
    markDone, undo, later, apply,
    refresh: () => pullSettings(),
    suggested: (n) => E.suggestedTimes(n),
    validate: (times) => E.validateTimes(times),
    defaultCount: DEFAULT_COUNT,
  };
}
