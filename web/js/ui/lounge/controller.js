// The 客厅's controller: the only piece that talks to the GroupChannel. Views (panel tab, PiP, the Windows 客厅
// window) attach through a port (port.js) and get the same state + room samples; they send back what the user did.
// My own pet: dragging (≤ 2 Hz + final sample, RoomWriter), idle wandering while a view is open, walking to the
// middle when I answer a 集合 with 来了. Everyone else's pets move only by their own samples.

import { RoomWriter, homeX, DOOR_X, gatherX, comingSlots, GATHER_MIDDLE, GATHER_ASIDE } from "../../core/room.js";
import { groupOnline, groupAway, LOGGED_KINDS, GATHER_MS, isRoomPos, GROUP_SLOTS } from "../../core/group.js";
import { dndActive, focusActive } from "../../core/presence.js";
import { moodEmoji } from "../../core/dnd.js";
import { emoteEmoji } from "./clips.js";
import { createHelperSlot } from "../../core/link.js";

const LOG_KEPT = 80;
const PING_TIMEOUT_MS = 30_000;
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * One line of the group record, in plain Chinese (null = not shown). `members` = slot → member. Same wording as the
 * Mac's GroupLogLine (Sources/LuluCore/GroupRoom.swift); the web puts the nick in front of system lines.
 */
const ANSWERS = { in: "来了 ✓", later: "等我 5 分钟", out: "这次不了" };
export function describeGroupMessage(m, members, { stickerLabel = () => null, me = null } = {}) {
  if (!LOGGED_KINDS.includes(m.kind) && !(m.kind === "gatherReply" && ANSWERS[m.answer])) return null;
  const cur = members[m.from];
  const former = !cur || (m.k && cur.k !== m.k);
  const nick = m.nick || cur?.nick || "某人";
  const to = m.to ? members[m.to] : null;
  const toNick = m.to ? (m.to === me ? "我" : to?.nick ?? "某人") : null;
  const at = toNick ? `@${toNick} ` : "";
  let text, sys = false;
  switch (m.kind) {
    case "text": text = at + m.text; break;
    case "sticker": text = `${at}[表情] ${stickerLabel(m.stickerId) ?? ""}`.trim(); break;
    case "poke": text = toNick ? `戳了戳 ${toNick}` : "戳了戳大家"; break;
    case "gather": text = "喊大家开黑！🎮"; break;
    case "gatherReply": text = `${nick} ${ANSWERS[m.answer]}`; sys = true; break;
    case "join": text = `${nick} 加入了群`; sys = true; break;
    case "leave": text = `${nick} 退出了这个群`; sys = true; break;
    case "rename": text = `${nick} 把群名改成了「${m.name}」`; sys = true; break;
    case "recode": text = `${nick} 换了新群码，这个群要关了`; sys = true; break;
    default: return null;
  }
  return { id: m.id, ts: m.ts, from: m.from, nick, color: m.color ?? cur?.color ?? 0, former, kind: m.kind, text, sys, toMe: !!me && m.to === me };
}

export function createLoungeController({ channel, clock = () => Date.now(), sched = globalThis, stickerLabel = () => null,
  stickerAllowed = () => true, onGather = () => {}, onRoomOpen = () => {}, onActivity = () => {}, onOpenSettings = () => {}, onPopout = () => {}, random = Math.random, wander = true } = {}) {
  const ports = new Set();
  const views = new Map();        // view id → {collapsed, seen}
  const log = [];
  const helpSlot = createHelperSlot();   // v0.26: which unsent line carries the one-per-session helper
  const gathers = new Map();      // gather id → {id, from, nick, until, replies: {slot: answer}}
  let online = new Set();
  let wanderTimer = null, tickTimer = null;
  let myAnswer = new Map();
  let roomOpen = false;

  const me = () => channel.slot;
  let userMove = false;   // the sample comes from a drag here: it takes my slot over from my other device
  let localOnly = false;  // v0.25.1: an idle walk nobody else sees stays on this screen (see scheduleWander)
  const writer = new RoomWriter({
    clock, sched, random,
    send: (pos) => {
      if (!localOnly) channel.writeRoom(pos, { takeOver: userMove || pos.action === "drag" });
      broadcast({ type: "room", slot: me(), pos });
    },
  });

  function broadcast(msg) { for (const p of ports) p.post(msg); }

  function memberList(now = clock()) {
    return GROUP_SLOTS.filter((s) => channel.members[s]).map((s) => {
      const m = channel.members[s];
      const p = channel.presence[s];
      const on = groupOnline(p?.lastSeen, now);
      return {
        slot: s, nick: m.nick, color: m.color, character: p?.character === "lumei" || p?.character === "lulu" ? p.character : m.character,
        outfit: (typeof p?.outfit === "string" ? p.outfit : null) ?? m.outfit, online: on, me: s === me(),
        dnd: on && dndActive(p?.dnd, now) ? moodEmoji(p.dnd.mood) ?? "🔕" : null,
        focus: on && focusActive(p?.focus, now),
        away: on && s !== me() && groupAway(p, now),   // 离开电脑: no input for 10 min (same rule as the Mac)
        roomOpen: !!p?.roomOpen,
      };
    });
  }

  function activeGather(now = clock()) {
    let best = null;
    for (const g of gathers.values()) if (g.until > now && (!best || g.until > best.until)) best = g;
    if (!best) return null;
    const { replyTs, ...g } = best;
    return { ...g, replies: { ...best.replies }, mine: myAnswer.get(best.id) ?? best.replies[me()] ?? null };
  }

  function snapshot() {
    const now = clock();
    return {
      state: channel.state, reason: channel.reason, writing: channel.writing, canWrite: channel.canWrite,
      trouble: channel.trouble ?? null, hosted: channel.isHosted ?? true,   // v0.26: why we can't reach the server
      name: channel.meta?.name?.name ?? null,
      me: { ...channel.me() },
      members: memberList(now),
      // v0.26: the first line of mine that did not go out this session carries the helper (once, shared with the pair)
      log: log.slice(-LOG_KEPT).map((l) => (l.failed && helpSlot.forId(l.id) ? { ...l, help: helpSlot.forId(l.id) } : l)),
      gather: activeGather(now),
      now,
    };
  }
  const pushState = () => broadcast({ type: "state", snap: snapshot() });

  // ---- online tracking: enter / leave walks ----
  function tick() {
    tickTimer = null;
    const now = clock();
    const next = new Set(channel.onlineSlots(now));
    for (const s of next) if (!online.has(s)) {
      broadcast({ type: "enter", slot: s });
      const pos = channel.presence[s]?.room;
      if (isRoomPos(pos)) broadcast({ type: "room", slot: s, pos });
    }
    for (const s of online) if (!next.has(s)) broadcast({ type: "leave", slot: s });
    const changed = next.size !== online.size || [...next].some((s) => !online.has(s));
    online = next;
    if (changed) pushState();
    for (const [id, v] of views) if (v.port === null && now - v.seen > PING_TIMEOUT_MS) { views.delete(id); updateOpen(); }
    tickTimer = sched.setTimeout(tick, 2000);
  }

  function updateOpen() {
    const open = [...views.values()].some((v) => !v.collapsed);
    if (open === roomOpen) return;
    roomOpen = open;
    channel.setRoomOpen(open);
    onRoomOpen(open);
    if (open) { placeMe(); scheduleWander(); } else cancelWander();
  }

  /** My pet's first appearance this session: from my last sample, else a walk in from the door to my spot. */
  function placeMe() {
    if (writer.current || !channel.writing) return;
    const pos = channel.presence[me()]?.room;
    if (isRoomPos(pos)) writer.current = { x: pos.x, y: 0, facing: pos.facing, action: "idle" };
    else writer.walkTo(homeX(me()), DOOR_X);
  }

  function scheduleWander() {
    cancelWander();
    if (!wander) return;   // tests only (lulupet.devGroup noWander)
    const others = channel.onlineSlots().filter((s) => s !== me()).map((s) => channel.presence[s]?.room?.x).filter(Number.isFinite);
    const { wait, x } = writer.nextWander(writer.current?.x, others);
    wanderTimer = sched.setTimeout(() => {
      wanderTimer = null;
      if (!roomOpen) return;
      if (channel.writing && !dragging && !comingSlots(activeGather()).includes(me())) {   // stays in the 集合
        // v0.25.1: written only while another online member has the 客厅 open (Mac: RoomWander.publishes); alone, my
        // pet still wanders here, and the next walk after someone opens their room goes out again.
        localOnly = !watched();
        try { writer.walkTo(x); } finally { localOnly = false; }
      }
      scheduleWander();
    }, wait);
  }
  /** Another online member has the 客厅 open (sees my pet move). */
  function watched() {
    return channel.onlineSlots().some((s) => s !== me() && channel.presence[s]?.roomOpen === true);
  }
  function cancelWander() { if (wanderTimer !== null) { sched.clearTimeout(wanderTimer); wanderTimer = null; } }
  let dragging = false;

  // ---- channel events ----
  const on = (type, fn) => channel.addEventListener(type, (e) => fn(e.detail));
  on("meta", () => pushState());
  on("connection", () => pushState());
  on("profile", () => pushState());
  on("presence", () => { pushState(); });
  // this device just became the writer: place my pet, and walk it to its 集合 spot if it should stand there
  on("yield", ({ writing }) => { if (writing && roomOpen) { placeMe(); lastComing = []; updateGather(); } pushState(); });
  on("room", ({ slot, pos }) => {
    if (slot === me() && channel.writing) return;   // my own sample echoed back
    // my pet moved by my other device: remember where it is, so a walk from here starts at the right place later
    if (slot === me()) writer.current = { x: pos.x, y: 0, facing: pos.facing, action: pos.action };
    broadcast({ type: "room", slot, pos });
  });
  on("message", ({ msg, backlog, own }) => {
    const now = clock();
    noteGather(msg);
    if (msg.kind === "gather" && isObj(msg) && !backlog && !own && msg.until > now) {
      onGather(msg);
      broadcast({ type: "wave", slots: [...online] });
    }
    if (msg.kind === "gather" || msg.kind === "gatherReply") updateGather({ live: !backlog });
    if (!backlog && !own) {
      if (msg.kind === "text") broadcast({ type: "bubble", slot: msg.from, text: msg.text });
      else if (msg.kind === "sticker") broadcast({ type: "bubble", slot: msg.from, stickerId: msg.stickerId });
      else if (msg.kind === "poke") broadcast({ type: "bubble", slot: msg.from, emoji: "👉" });
      else if (msg.kind === "emote") { broadcast({ type: "act", slot: msg.from, action: msg.emote }); broadcast({ type: "bubble", slot: msg.from, emoji: emoteEmoji(msg.emote) }); }
    }
    const line = describeGroupMessage(msg, channel.members, { stickerLabel, me: me() });
    const had = line && log.find((l) => l.id === line.id);
    if (had) {
      if (had.failed) { delete had.failed; }   // it went out after all (its echo is here)
    } else if (line) {
      addLine(line, msg);
      if (!backlog && !own && !line.sys) onActivity(line, msg);   // system lines (join, replies…) do not count as new messages (as the Mac)
    }
    channel.markRead(msg.ts);
    pushState();
  });

  const sources = new Map();   // line id → its message (lines are worded again when the members change)
  function addLine(line, msg) {
    log.push(line);
    sources.set(line.id, msg);
    log.sort((a, b) => a.ts - b.ts);
    if (log.length > LOG_KEPT * 2) for (const l of log.splice(0, log.length - LOG_KEPT)) sources.delete(l.id);
  }
  /**
   * The member list arrived / changed: lines written before it — a new member's 「加入了群」, my own lines from before a
   * reload — get their colour and @nick now, instead of the grey of a former member (as the Mac).
   */
  function reword() {
    let changed = false;
    log.forEach((l, i) => {
      const m = sources.get(l.id);
      const nl = m && describeGroupMessage(m, channel.members, { stickerLabel, me: me() });
      if (!nl) return;
      if (l.failed) nl.failed = true;
      if (nl.former !== l.former || nl.color !== l.color || nl.text !== l.text || nl.nick !== l.nick) { log[i] = nl; changed = true; }
    });
    return changed;
  }
  on("members", () => { reword(); pushState(); });
  // My own sends are in the record at once (as the Mac); one that did not go out says so: 「没发出去 · 重发」.
  const ownLine = (msg, failed) => {
    const line = describeGroupMessage(msg, channel.members, { stickerLabel, me: me() });
    if (!line || log.some((l) => l.id === line.id)) return;
    addLine(failed ? { ...line, failed: true } : line, msg);
  };
  for (const m of channel.outbox ?? []) ownLine(m, true);
  on("sent", ({ msg }) => { ownLine(msg, false); pushState(); });
  on("sendFailed", ({ msg, trouble }) => {
    if (trouble !== undefined) helpSlot.note(msg.id, trouble, channel.isHosted ?? true);
    const l = log.find((x) => x.id === msg.id);
    if (l) l.failed = true; else ownLine(msg, true);
    pushState();
  });
  on("sendOk", ({ id }) => { helpSlot.drop(id); const l = log.find((x) => x.id === id); if (l?.failed) { delete l.failed; pushState(); } });
  on("unsent", ({ id }) => { helpSlot.drop(id); const i = log.findIndex((x) => x.id === id); sources.delete(id); if (i >= 0) { log.splice(i, 1); pushState(); } });

  /** A 集合 or a reply into `gathers` (each member's latest answer by ts, whatever order they arrive in). */
  function noteGather(msg) {
    if (msg.kind === "gather" && isObj(msg)) {
      if (!gathers.has(msg.id)) gathers.set(msg.id, { id: msg.id, from: msg.from, nick: msg.nick, until: Math.min(msg.until, msg.ts + GATHER_MS), replies: {}, replyTs: {} });
    } else if (msg.kind === "gatherReply") {
      const g = gathers.get(msg.of);
      if (g && !((g.replyTs[msg.from] ?? -Infinity) > msg.ts)) { g.replies[msg.from] = msg.answer; g.replyTs[msg.from] = msg.ts; }
    }
  }

  // ---- 开黑集合 choreography (same as the Mac's GroupController.updateGather) ----
  // The pets coming (the caller + everyone whose latest answer is 来了, by slot) stand side by side in the middle at
  // gatherX(i, n) — each device moves only its own pet there; once newcomers arrive, the coming pets jump left to right.
  let lastComing = [];
  function updateGather({ live = false } = {}) {
    const g = activeGather();
    const coming = comingSlots(g);
    if (coming.join() === lastComing.join()) return;
    const newcomers = coming.filter((s) => !lastComing.includes(s));
    lastComing = coming;
    const i = coming.indexOf(me());
    if (i >= 0 && channel.writing && !dragging) {
      const x = gatherX(i, coming.length);
      if (Math.abs((writer.current?.x ?? homeX(me())) - x) > 0.01) writer.walkTo(x, writer.current?.x ?? homeX(me()));
    }
    if (live && newcomers.length) {
      const order = coming.filter((s) => online.has(s) || s === me());
      sched.setTimeout(() => broadcast({ type: "wave", slots: order }), 2600);
    }
    pushState();
  }

  // ---- what the views send ----
  const INPUT = new Set(["drag", "drop", "emote", "text", "sticker", "poke", "gather", "gatherReply", "input", "resend"]);
  async function handle(msg, port) {
    if (INPUT.has(msg.type)) channel.noteInput?.();   // the person is using this device (seat rule)
    switch (msg.type) {
      case "input": break;
      case "ping":
        // A view we have not heard a hello from (its window opened before this page was up): greet it like one.
        if (views.has(msg.view)) { views.get(msg.view).seen = clock(); break; }
      // falls through
      case "hello": {
        views.set(msg.view, { collapsed: !!msg.collapsed, seen: clock(), port: port.local ? port : null });
        port.post({ type: "state", snap: snapshot() });
        for (const s of online) {
          port.post({ type: "enter", slot: s, instant: true });
          const pos = s === me() && writer.current ? null : channel.presence[s]?.room;
          if (isRoomPos(pos)) port.post({ type: "room", slot: s, pos });
        }
        if (writer.current) port.post({ type: "room", slot: me(), pos: { ...writer.current, at: writer.lastAt || clock() } });
        updateOpen();
        break;
      }
      case "bye": views.delete(msg.view); updateOpen(); break;
      case "collapse": { const v = views.get(msg.view); if (v) { v.collapsed = !!msg.collapsed; updateOpen(); } break; }
      case "drag": dragging = true; userMove = true; try { writer.drag(msg.x, msg.y ?? 0); } finally { userMove = false; } break;
      case "drop": dragging = false; userMove = true; try { writer.drop(msg.x); } finally { userMove = false; } scheduleWander(); break;
      case "emote":
        broadcast({ type: "act", slot: me(), action: msg.emote });
        broadcast({ type: "bubble", slot: me(), emoji: emoteEmoji(msg.emote) });
        await channel.emote(msg.emote).catch(() => {});
        break;
      case "text": {
        const text = String(msg.text ?? "").trim();
        if (!text) break;
        broadcast({ type: "bubble", slot: me(), text });
        await channel.sendText(text, { to: msg.to || undefined }).catch(() => {});
        break;
      }
      case "sticker":
        if (!stickerAllowed(msg.stickerId)) break;
        broadcast({ type: "bubble", slot: me(), stickerId: msg.stickerId });
        await channel.sendSticker(msg.stickerId, { to: msg.to || undefined }).catch(() => {});
        break;
      case "poke": broadcast({ type: "bubble", slot: me(), emoji: "👉" }); await channel.poke({ to: msg.to || undefined }).catch(() => {}); break;
      case "gather": {
        const g = await channel.gather().catch(() => null);
        if (g) broadcast({ type: "wave", slots: [...online] });
        break;
      }
      case "gatherReply": {
        myAnswer.set(msg.of, msg.answer);
        const g = gathers.get(msg.of);
        if (g) g.replies[me()] = msg.answer;
        updateGather({ live: true });
        // Not coming (yet): my pet makes room in the middle for those who are (as the Mac).
        const x = writer.current?.x;
        if (msg.answer !== "in" && channel.writing && Number.isFinite(x) && Math.abs(x - GATHER_MIDDLE) < 0.3) {
          writer.walkTo(x < GATHER_MIDDLE ? GATHER_ASIDE.left : GATHER_ASIDE.right);
        }
        pushState();
        await channel.gatherReply(msg.of, msg.answer).catch(() => {});
        break;
      }
      case "resend": await Promise.resolve(channel.resend?.(msg.id)).catch(() => {}); break;
      case "openSettings": onOpenSettings(); break;
      case "popout": onPopout(); break;
      default: break;
    }
  }

  tick();
  return {
    /** Connect a view's port; returns detach(). `local` = same page (no ping needed). */
    attach(port, { local = true } = {}) {
      port.local = local;
      ports.add(port);
      const off = port.onMessage((m) => { handle(m, port).catch(() => {}); });
      return () => { off(); ports.delete(port); for (const [id, v] of views) if (v.port === port) views.delete(id); updateOpen(); };
    },
    snapshot,
    get roomOpen() { return roomOpen; },
    writer,
    /** Lines arrived from the backlog log (IndexedDB) at start. */
    // The channel resumes after the newest message it has seen, so a 集合 still running when this device (re)starts
    // comes from here: its banner, the ✓ and the places in the middle come back (the Mac reads them from its history).
    seed(lines) {
      const sorted = [...lines].sort((a, b) => a.ts - b.ts);
      for (const m of sorted) {
        noteGather(m);
        const l = describeGroupMessage(m, channel.members, { stickerLabel, me: me() });
        if (l && !log.some((x) => x.id === l.id)) addLine(l, m);
      }
      if (sorted.some((m) => m.kind === "gather" || m.kind === "gatherReply")) updateGather();
      pushState();
    },
    stop() { cancelWander(); writer.stop(); if (tickTimer !== null) sched.clearTimeout(tickTimer); for (const p of ports) p.close?.(); ports.clear(); },
  };
}
