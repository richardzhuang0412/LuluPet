// Windows 版的 web/js/core/seat.js（main.js 按 URL 换掉原文件；导出接口必须和原文件一致，
// web/tests/windows-overrides.test.mjs 会检查）。
//
// 身份规则（docs/upgrade-compat.md §21）：
//   - 这个座位上有 Mac（现在或以前写过它）→ 和网页版完全一样：角色 / 模式 / 城市从座位的 presence 照抄，自己从不改。
//   - 这个座位上从来没有 Mac → Windows 可以用自己设置的角色 / 模式 / 城市（localStorage `lulupet.winIdentity`）。
//   - 还不知道（刚启动，设备列表还没读到）→ 先按网页版照抄，读到之后再决定。
// 「有 Mac」只看线上已有的数据，不改任何格式：
//   1. presence/{seat}.device 不是 `web-` 开头（Mac 的 deviceId 是不带前缀的 UUID；网页版和 Windows 都是 `web-…`）；
//   2. /pairs/{code}/devices/{seat} 里有 kind == "mac" 的记录，或有不带 `web-` 前缀的设备 id（Mac ≥ 0.19 会写）；
//   3. 这台 Windows 以前在同一个配对 / 座位上见过 Mac（本地记住：`lulupet.winSeatMac`，换配对或座位就失效）。
// 噜噜中转（加密）配对：presence 的 `device` 是明文外层字段，规则 1 照样成立；presence 解不开时 channel 交来的
// 只有 {lastSeen, device}，同样够用。规则 2 的设备表在中转上只有开了推送才写（DESIGN §1.4），读不到就是"还不知道"，
// 最后靠规则 1 / 3。读设备表走 pair-db.js（中转 = /pairs/<路由 id>/，自托管 = 原来的 createFirebase）。

import { isOnline } from "./presence.js";
import { validateConfig } from "./config.js";
import { relayURLFrom } from "./hosted.js";
import { createPairDb } from "../net/pair-db.js";

export const WEB_DEVICE_PREFIX = "web-";
/** How often the web reads its own seat (s); a heartbeat needs ≥ 20 s since its last PUT. */
export const SEAT_CHECK_S = 10;

export function isWebDevice(id) {
  return typeof id === "string" && id.startsWith(WEB_DEVICE_PREFIX);
}

export function seatYield({ mine, myDevice, now }) {
  const d = mine?.device;
  if (typeof d === "string" && d !== myDevice && !isWebDevice(d) && isOnline(mine.lastSeen, now)) return "yield";
  return "beat";
}

export function maySignOff(lastReadDevice, myDevice) {
  return lastReadDevice === myDevice;
}

// ---- 纯函数（测试用） ----

const CHARACTERS = ["lulu", "lumei"];
const MODES = ["couple", "friend"];

/** A device id written by a Mac (non-empty, not `web-…`). */
export function isMacDevice(id) {
  return typeof id === "string" && id.length > 0 && !isWebDevice(id);
}

/** `/devices/{seat}` node (raw JSON) → does it show a Mac? Stale records count too: "ever written". */
export function devicesShowMac(node) {
  if (!node || typeof node !== "object" || Array.isArray(node)) return false;
  return Object.keys(node).some((k) => isMacDevice(k) || node[k]?.kind === "mac");
}

/** The web client's rule (web/js/core/seat.js adoptIdentity), unchanged. */
function copyIdentity(presence, seat, defaultOutfits) {
  const character = presence?.character ?? seat;
  return {
    character,
    mode: presence?.mode ?? "couple",
    outfit: presence?.outfit ?? defaultOutfits[character] ?? null,
    place: presence?.place ?? null,
  };
}

/**
 * The identity this Windows client publishes for its seat.
 * `macOnSeat`: true (a Mac has written this seat) | false (checked: never) | null (not known yet).
 * Only `false` lets the local Windows settings (`local` = {character?, mode?, place?}) win.
 */
export function windowsIdentity({ presence, seat, defaultOutfits = {}, local, macOnSeat }) {
  if (macOnSeat !== false || isMacDevice(presence?.device)) return copyIdentity(presence, seat, defaultOutfits);
  const character = CHARACTERS.includes(local?.character) ? local.character : (presence?.character ?? seat);
  return {
    character,
    mode: MODES.includes(local?.mode) ? local.mode : (presence?.mode ?? "couple"),
    outfit: presence?.outfit ?? defaultOutfits[character] ?? null,
    place: local?.place ?? presence?.place ?? null,
  };
}

// ---- 运行时：判断「这个座位有没有 Mac」 ----

export const MAC_SEEN_KEY = "lulupet.winSeatMac";
const PROBE_RETRY_MS = 30_000;

/** Which pair / seat the remembered answer belongs to (same string desktop-early.js builds). */
export function seatKey(cfg) {
  return cfg && cfg.pairCode && cfg.seat ? `${cfg.seat}@${cfg.pairCode}@${cfg.databaseURL ?? ""}` : null;
}

function readJSON(storage, key) {
  try { return JSON.parse(storage?.getItem(key) ?? "null"); } catch { return null; }
}

/**
 * State machine kept per page. `storage` = localStorage, `fetch` = for the devices read.
 * Exported so the test can drive it with fakes.
 */
export function createMacTracker({ storage, fetch: fetchImpl, now = () => Date.now(), relayURL: relayFor } = {}) {
  let key = null, mac = null, probing = false, lastProbe = -Infinity;
  const st = () => storage ?? globalThis.localStorage;

  function sync() {
    const cfg = readJSON(st(), "lulupet.config");
    const k = seatKey(cfg);
    if (k !== key) {
      key = k; probing = false; lastProbe = -Infinity;
      mac = k && readJSON(st(), MAC_SEEN_KEY)?.key === k ? true : null;
    }
    return cfg;
  }
  function markMac() {
    if (mac === true || !key) return;
    mac = true;
    try { st()?.setItem(MAC_SEEN_KEY, JSON.stringify({ key })); } catch { /* blocked */ }
  }
  function probe(cfg) {
    if (!key || mac !== null || probing || now() - lastProbe < PROBE_RETRY_MS) return;
    probing = true; lastProbe = now();
    const k = key;
    let fb;
    try {
      // Self-hosted: the stored config as is (exactly the old createFirebase call); hosted: normalized (relay URL).
      let conf = cfg;
      if (cfg?.server === "hosted") {
        const v = validateConfig(cfg, { relayURL: relayFor ?? (() => relayURLFrom(st())) });
        if (!v.ok) throw new Error(v.reason);
        conf = v.config;
      }
      fb = createPairDb(conf, { fetch: fetchImpl });
    } catch { probing = false; return; }
    return Promise.resolve()
      .then(() => fb.get(`devices/${cfg.seat}`, { timeoutMs: 8000 }))
      .then((node) => {
        if (k !== key) return;
        if (devicesShowMac(node)) markMac();
        else if (mac === null) mac = false;
      })
      .catch(() => { /* not known yet; retried after PROBE_RETRY_MS */ })
      .finally(() => { if (k === key) probing = false; });
  }
  /** Call with every presence read of my seat; returns true | false | null and starts a probe when needed. */
  function observe(presence) {
    const cfg = sync();
    if (isMacDevice(presence?.device)) markMac();
    const p = mac === null && cfg ? probe(cfg) : undefined;
    return { mac, probe: p };
  }
  return { observe, get mac() { sync(); return mac; } };
}

let tracker = null;

function readLocalWinIdentity() {
  return readJSON(globalThis.localStorage, "lulupet.winIdentity");
}

export function adoptIdentity(presence, seat, defaultOutfits = {}) {
  tracker ??= createMacTracker();
  const { mac } = tracker.observe(presence);
  return windowsIdentity({ presence, seat, defaultOutfits, local: readLocalWinIdentity(), macOnSeat: mac });
}

/**
 * The weather card's hint when my seat has no city yet. A Mac on this seat (seen now or before) → its settings, like the
 * web; otherwise (never had a Mac, or not known yet — the same test 「设置 → 我」 uses to offer the city picker) → there.
 */
export function cityHint() {
  tracker ??= createMacTracker();
  return tracker.mac === true
    ? "我的城市跟着家里 Mac 的设置走（🍊 → 设置 → 通用）"
    : "我的城市在「设置 → 我」里设置";
}

/** Settings → 连接 → 座位: names the Mac only when one is (or was) on this seat; a Windows-only seat is just 「噜噜座」. */
export function seatRowText(name) {
  tracker ??= createMacTracker();
  return tracker.mac === true ? `${name}座（我的 Mac 坐的那边）` : `${name}座`;
}
