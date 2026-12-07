// Windows 座位与身份解析模块（完全兼容 web/js/core/seat.js 导出接口）
// 相比纯网页版：允许 Windows 端独立保存并广播自己的城市（place）、模式（couple/friend）与角色，
// 即使双方都没有 Mac，也能完整体验双方天气卡片、下雨撑伞造型与「想 TA」天气泡泡。

import { isOnline } from "./presence.js";

export const WEB_DEVICE_PREFIX = "web-";
export const SEAT_CHECK_S = 10;

export function isWebDevice(id) {
  return typeof id === "string" && id.startsWith(WEB_DEVICE_PREFIX);
}

export function seatYield({ mine, myDevice, now }) {
  const d = mine?.device;
  if (typeof d === "string" && d !== myDevice && !isWebDevice(d) && isOnline(mine.lastSeen, now)) return "yield";
  return "beat";
}

function readLocalWinIdentity() {
  try {
    const raw = globalThis.localStorage?.getItem("lulupet.winIdentity");
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function adoptIdentity(presence, seat, defaultOutfits = {}) {
  const local = readLocalWinIdentity();
  // 若远端已有非网页端（即家里的 Mac）写入的身份，则优先沿用 Mac，否则优先采用本机 Windows 设置
  const fromMac = !!(presence && typeof presence.device === "string" && !isWebDevice(presence.device));
  const character = fromMac
    ? (presence?.character ?? seat)
    : (local?.character === "lulu" || local?.character === "lumei" ? local.character : (presence?.character ?? seat));
  const mode = fromMac
    ? (presence?.mode ?? "couple")
    : (local?.mode === "couple" || local?.mode === "friend" ? local.mode : (presence?.mode ?? "couple"));
  const place = fromMac
    ? (presence?.place ?? local?.place ?? null)
    : (local?.place ?? presence?.place ?? null);
  return {
    character,
    mode,
    outfit: presence?.outfit ?? defaultOutfits[character] ?? null,
    place,
  };
}

export function maySignOff(lastReadDevice, myDevice) {
  return lastReadDevice === myDevice;
}
