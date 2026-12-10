// The link between the 客厅's controller (the one place that talks to the group's server) and its views. A view in
// the same page (the panel tab, a Document PiP window) gets a local pair; a view in another window of the same
// origin (the Windows 客厅 window, windows/renderer/lounge.html) gets a BroadcastChannel — so only one process ever
// talks to the relay. Messages are plain JSON-able objects (structured clone on both kinds, same semantics).
//
//   controller → views   {type: "state", snap} · {type: "room", slot, pos} · {type: "enter" | "leave", slot}
//                        {type: "bubble", slot, text? | stickerId? | emoji?} · {type: "wave", slots} · {type: "act", slot, action}
//   views → controller   {type: "hello", view} · {type: "bye", view} · {type: "ping", view} · {type: "collapse", view, collapsed}
//                        {type: "drag", x, y} · {type: "drop", x} · {type: "emote", emote}
//                        {type: "text", text, to?} · {type: "sticker", stickerId, to?} · {type: "poke", to?}
//                        {type: "gather"} · {type: "gatherReply", of, answer} · {type: "openSettings"} · {type: "popout"}
//                        {type: "input"} (the person used this view: the seat rule's activeAt)

export const LOUNGE_CHANNEL = "lulupet-lounge";
export const VIEW_TO_CONTROLLER = Object.freeze(["hello", "bye", "ping", "collapse", "drag", "drop", "emote", "text", "sticker", "poke",
  "gather", "gatherReply", "openSettings", "popout", "input", "resend"]);
export const CONTROLLER_TO_VIEW = Object.freeze(["state", "room", "enter", "leave", "bubble", "wave", "act"]);

const clone = (m) => (typeof structuredClone === "function" ? structuredClone(m) : JSON.parse(JSON.stringify(m)));

/** Two connected endpoints in one page. Delivery is async (like postMessage) and cloned. */
export function localPair() {
  const make = () => ({ fns: new Set(), closed: false, peer: null });
  const a = make(), b = make();
  a.peer = b; b.peer = a;
  const endpoint = (self) => ({
    post(msg) {
      if (self.closed || self.peer.closed) return;
      const copy = clone(msg);
      queueMicrotask(() => { if (!self.peer.closed) for (const fn of [...self.peer.fns]) fn(copy); });
    },
    onMessage(fn) { self.fns.add(fn); return () => self.fns.delete(fn); },
    close() { self.closed = true; self.fns.clear(); },
  });
  return [endpoint(a), endpoint(b)];
}

/**
 * One end of the BroadcastChannel link. `role` = "controller" | "view": an end only takes messages from the other
 * role and only of that role's types (anything else on the channel is ignored).
 */
export function broadcastEndpoint(role, { name = LOUNGE_CHANNEL, BC = globalThis.BroadcastChannel } = {}) {
  if (typeof BC !== "function") return null;
  const ch = new BC(name);
  const fns = new Set();
  const accept = role === "controller" ? VIEW_TO_CONTROLLER : CONTROLLER_TO_VIEW;
  const other = role === "controller" ? "view" : "controller";
  ch.onmessage = (e) => {
    const m = e.data;
    if (!m || typeof m !== "object" || m.role !== other || !accept.includes(m.type)) return;
    const { role: _r, ...msg } = m;
    for (const fn of [...fns]) fn(msg);
  };
  return {
    post(msg) { try { ch.postMessage({ ...msg, role }); } catch { /* closed */ } },
    onMessage(fn) { fns.add(fn); return () => fns.delete(fn); },
    close() { fns.clear(); try { ch.close(); } catch { /* ignore */ } },
  };
}
