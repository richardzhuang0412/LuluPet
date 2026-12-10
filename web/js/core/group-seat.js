// Groups (噜噜客厅): which of a member's devices writes its presence and room position — one writer per member.
// docs/group-protocol.md §4b; the Mac runs the same rule (Sources/LuluCore/GroupRoom.swift `GroupSeat`) and both are
// checked against the cases in relay/spec/group-room.json. Its own module (not core/seat.js), because the Windows
// client swaps seat.js for its pair rules (windows/overrides.json) and must run this one unchanged. Pure.

import { groupOnline } from "./group.js";

/** A device counts as in use while its last input (`activeAt`) is at most this old. */
export const GROUP_IN_USE_MS = 60_000;
/** A device must have had input at least this much later than the holder to take over. */
export const GROUP_SLACK_MS = 2000;

/** Desktop clients (Mac, Windows "win-…") are every device id that does not start with "web-". */
export const isDesktopDevice = (id) => typeof id === "string" && !id.startsWith("web-");

/**
 * The device id a group sees. Windows is a desktop client in groups (like the Mac): "win-…" instead of the
 * browser's "web-…" (pairs keep "web-…"; only this rule looks at the prefix). `desktop` = window.luluDesktop or null.
 */
export function groupDeviceId(deviceId, desktop) {
  return desktop?.isDesktop && typeof deviceId === "string" ? deviceId.replace(/^web-/, "win-") : deviceId;
}

/**
 * Should this device write my slot now? `holder` = my slot's presence as last read ({device, lastSeen, activeAt}) or
 * null. The holder keeps the slot while it is in use (input ≤ 60 s ago); a device that is in use itself, with input
 * ≥ 2 s newer, takes over from an idle holder; a desktop takes over from a web tab that is not in use even when idle
 * itself. (Dragging takes over at once, and nothing is written before the first presence snapshot: GroupChannel.)
 */
export function groupShouldWrite({ holder, myDevice, myActiveAt, now }) {
  const d = holder?.device;
  if (!holder || typeof d !== "string" || d === myDevice || !groupOnline(holder.lastSeen, now)) return true;
  const theirs = holder.activeAt;
  if (!Number.isSafeInteger(theirs)) return true;
  if (now - theirs <= GROUP_IN_USE_MS) return false;
  if (isDesktopDevice(myDevice) && !isDesktopDevice(d)) return true;
  return now - myActiveAt <= GROUP_IN_USE_MS && myActiveAt > theirs + GROUP_SLACK_MS;
}
