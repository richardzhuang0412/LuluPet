// System notifications through the Service Worker (spec §13.4): registration.showNotification with action buttons.
// sw.js answers notificationclick by posting {type:"lulupet-notification", action, data} to the open page, or — when no
// page is open — by keeping it in Cache Storage ("lulupet-pending") and opening the page, which picks it up here.
// Windows (Electron): a service-worker notification never hears its click there, so every notification goes to the main
// process instead (window.luluDesktop.notify, windows/notify.js) with the same buttons; its clicks come back through
// luluDesktop.onNotification as the same {action, data} the service worker posts. The browser path is unchanged.

let reg = null;
/** The Windows app's bridge when it can show notifications itself (windows/preload.js), else null. */
const desktop = () => {
  const d = globalThis.window?.luluDesktop;
  return d?.isDesktop && typeof d.notify === "function" ? d : null;
};
const PENDING_CACHE = "lulupet-pending";
const PENDING_URL = new URL("../../pending-action", import.meta.url).href;   // same key sw.js uses (scope + name)

export async function registerSW() {
  if (!("serviceWorker" in navigator)) return null;
  try {
    reg = await navigator.serviceWorker.register(new URL("../../sw.js", import.meta.url), { scope: new URL("../../", import.meta.url).pathname });
  } catch (e) {
    console.warn("[lulu] service worker", e);
  }
  return reg;
}

export const supported = () => "Notification" in window && "serviceWorker" in navigator;
export const permission = () => (supported() ? Notification.permission : "unsupported");

/** Needs a user gesture. Resolves to "granted" / "denied" / "default" / "unsupported". */
export async function requestPermission() {
  if (!supported()) return "unsupported";
  try { return await Notification.requestPermission(); } catch { return Notification.permission; }
}

/**
 * kind:
 * - "message": {title, body, key}
 * - "partner-remind": {title, body, key, remind} → buttons 马上 / 等会儿
 * - "own-remind": {title, body, remind, comply} → buttons 喝了 (好的) / 等会儿
 * - "eyedrops": {title, body, slot} → buttons 滴了 / 等会儿; tag "eyedrops" (the 2nd / 3rd nag replaces it)
 * - "pomodoro": {title, body} → no buttons
 * - "group": {title, body, key} → no buttons, silent (Windows: @me / 开黑集合 while the 客厅 is closed; a click opens it)
 * My own reminders make the system sound (they fire in 勿扰 / 专注 too — user decision); TA's messages are silent.
 */
export async function notify(kind, { title, body, key, remind, comply, slot, icon: iconURL }) {
  if (permission() !== "granted") return false;
  const own = kind === "own-remind" || kind === "eyedrops" || kind === "pomodoro";
  const actions = kind === "partner-remind" ? [{ action: "now", title: "马上" }, { action: "later", title: "等会儿" }]
    : kind === "own-remind" ? [{ action: "done", title: comply || (remind === "water" ? "喝了" : "好的") }, { action: "later", title: "等会儿" }]
      : kind === "eyedrops" ? [{ action: "done", title: "滴了" }, { action: "later", title: "等会儿" }]
        : [];
  const tag = kind === "own-remind" ? "own-" + remind : kind === "eyedrops" ? "eyedrops" : kind === "pomodoro" ? "pomodoro" : key ? "msg-" + key : undefined;
  const requireInteraction = kind !== "message" && kind !== "pomodoro" && kind !== "group";
  const data = { kind, key: key ?? null, remind: remind ?? null, slot: slot ?? null };
  const d = desktop();
  if (d) {
    // a click on the body brings the pet / panel up first (main process); a group one opens the 客厅 window instead
    try {
      d.notify({ title, body, silent: !own, sticky: requireInteraction, tag: tag ?? null, route: JSON.stringify(data),
        show: kind !== "group", actions: actions.map((a) => ({ id: a.action, title: a.title })) });
      return true;
    } catch (e) {
      console.warn("[lulu] notification", e);
      return false;
    }
  }
  const r = reg || (await navigator.serviceWorker.getRegistration());
  if (!r) return false;
  const icon = iconURL || new URL("../../icons/icon-192.png", import.meta.url).href;   // 极简模式 低调标题: a plain bell
  try {
    await r.showNotification(title, {
      body, icon, badge: icon, actions, silent: !own, tag, renotify: own, requireInteraction, data,
    });
    return true;
  } catch (e) {
    console.warn("[lulu] notification", e);
    return false;
  }
}

/** App icon badge (installed app) — unread count; 0 clears. */
export function setBadge(n) {
  try {
    const p = n > 0 ? navigator.setAppBadge?.(n) : navigator.clearAppBadge?.();
    p?.catch?.(() => {});
  } catch { /* unsupported */ }
}

/** Closes the notification for a message answered on the page. */
export async function closeFor(tag) {
  const d = desktop();
  if (d) { d.closeNotification?.(tag); return; }
  if (!("serviceWorker" in navigator)) return;
  const r = reg || (await navigator.serviceWorker.getRegistration());
  if (!r) return;
  for (const n of await r.getNotifications({ tag })) n.close();
}

/** handler({action, data}) for clicks while the page is open. */
export function onAction(handler) {
  navigator.serviceWorker?.addEventListener("message", (e) => {
    if (e.data?.type === "lulupet-notification") handler(e.data);
  });
  desktop()?.onNotification?.(({ action, route }) => {
    const data = parseRoute(route);
    if (data) handler({ type: "lulupet-notification", action: typeof action === "string" && action ? action : "open", data });
  });
}

const KINDS = ["message", "partner-remind", "own-remind", "eyedrops", "pomodoro", "group"];
const field = (v) => (typeof v === "string" && v.length <= 200 ? v : null);
/** The route a desktop notification carried (notify() above wrote it) → the same data a service-worker click has. */
export function parseRoute(route) {
  let p;
  try { p = JSON.parse(route); } catch { return null; }
  if (!p || typeof p !== "object" || !KINDS.includes(p.kind)) return null;
  return { kind: p.kind, key: field(p.key), remind: field(p.remind), slot: field(p.slot) };
}

/** A click that happened while no page was open (sw.js stored it, then opened us). Taken once. */
export async function takePending() {
  if (!("caches" in window)) return null;
  try {
    const c = await caches.open(PENDING_CACHE);
    const r = await c.match(PENDING_URL);
    if (!r) return null;
    await c.delete(PENDING_URL);
    const p = await r.json();
    return Date.now() - (p.at || 0) < 10 * 60_000 ? p : null;
  } catch { return null; }
}
