// 群 / 客厅 in the web app: the group's config (localStorage `lulupet.group`, separate from the pair's), the
// GroupChannel + controller, the 「客厅」 tab, the pop-out into a Document PiP window, the Windows 客厅 window bridge
// (BroadcastChannel; the main renderer stays the only one talking to the relay) and the settings 「群」 section.

import { h, setChildren, toast, copyText } from "../dom.js";
import { createLoungeController } from "./controller.js";
import { createLoungeView } from "./view.js";
import { localPair, broadcastEndpoint } from "./port.js";
import { GroupChannel, joinGroup, createGroup, peekGroup, GroupFullError, groupStateStore } from "../../net/group-channel.js";
import { openGroupLog, deleteGroupLog } from "../../net/group-log.js";
import * as notify from "../notify.js";
import { validateGroupConfig, storedGroupConfig, groupErrorReason, cleanProfile, GROUP_STORAGE_KEY } from "../../core/group-config.js";
import {
  parseInvite, inviteText, maskGroupCode, formatGroupCode, GROUP_COLORS, GROUP_COLOR_NAMES, freeColor, NICK_UI_MAX,
  GROUP_NAME_UI_MAX, groupOnline, colorOf, deriveGroup,
} from "../../core/group.js";
import { relayURLFrom } from "../../core/hosted.js";
import { groupDeviceId } from "../../core/group-seat.js";
import { validateDatabaseURL } from "../../core/config.js";
import { loungeLinkNote } from "../../core/link.js";
import { url as assetURL, getManifest, stickerList, stickerById, thumbEl, outfitIds, outfitLabel } from "../assets.js";
import { lookPicker } from "../wardrobe.js";

const KEY = "lulupet." + GROUP_STORAGE_KEY;
const readRaw = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };
const writeRaw = (v) => { try { if (v) localStorage.setItem(KEY, JSON.stringify(v)); else localStorage.removeItem(KEY); } catch { /* blocked */ } };
const relayURL = () => relayURLFrom(globalThis.localStorage);
export const loadGroupConfig = () => { const v = validateGroupConfig(readRaw(), { relayURL }); return v.ok ? v.config : null; };

const friendStickers = () => stickerList().filter((s) => !s.intimate);

/**
 * Last input on this device for the seat rule (`activeAt`). Web: pointer / key / wheel events in this page (and the
 * room's views, through the controller). Windows: the system idle time (any app), read every 15 s.
 */
function createActivity() {
  let timer = null, channel = null, last = 0;
  const onInput = () => { const t = Date.now(); if (t - last > 2000) { last = t; channel?.noteInput(t); } };
  const EVENTS = ["pointerdown", "keydown", "wheel", "pointermove"];
  return {
    /** Feeds `ch.noteInput()`; the channel's own last-input time is its activeAt. */
    attach(ch, desktop) {
      channel = ch;
      if (typeof window !== "undefined") for (const ev of EVENTS) window.addEventListener(ev, onInput, { passive: true });
      if (desktop?.getSystemIdleSeconds) {
        const read = () => Promise.resolve(desktop.getSystemIdleSeconds()).then((s) => {
          if (Number.isFinite(s) && s >= 0) channel?.noteInput(Date.now() - Math.round(s * 1000));
        }).catch(() => {});
        read();
        timer = setInterval(read, 15_000);
      }
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
      if (typeof window !== "undefined") for (const ev of EVENTS) window.removeEventListener(ev, onInput);
      channel = null;
    },
  };
}
const activity = createActivity();

/**
 * The 客厅 in its own framed window (Windows: the bridge has openLounge) instead of in the 「客厅」 tab. The Android
 * app's bridge has none: its 客厅 stays in the tab, like the web's.
 */
export const loungeInOwnWindow = (desktop) => typeof desktop?.openLounge === "function";

/**
 * Test knobs, set by hand in the browser console like `lulupet.devRelayURL` (tools/e2e_groups_cross.mjs):
 * localStorage `lulupet.devGroup` = {"heartbeatMs": 1000–45000, "noWander": true}. Absent or invalid = normal.
 */
function devGroup() {
  try {
    const v = JSON.parse(globalThis.localStorage?.getItem("lulupet.devGroup") ?? "null");
    const hb = Number(v?.heartbeatMs);
    return { heartbeatMs: Number.isInteger(hb) && hb >= 1000 && hb <= 45_000 ? hb : null, noWander: v?.noWander === true, logNotes: v?.logNotes === true };
  } catch { return { heartbeatMs: null, noWander: false, logNotes: false }; }
}
const stickerApi = { list: friendStickers, byId: (id) => { const s = stickerById(id); return s && !s.intimate ? s : null; }, thumb: (s, px, doc) => thumbEl(s, px, doc) };

/**
 * deviceId: this browser's; isQuiet(): 勿扰 / 专注 on (a 集合 then only shows a badge); openRoom(): bring the 客厅 up
 * (the panel's tab, or on Windows the 客厅 window); onBadge(n): unread group lines while the room is closed;
 * desktop: window.luluDesktop on Windows / Android (else null).
 */
export function createGroupFeature({ deviceId, isQuiet = () => false, openRoom = () => {}, onBadge = () => {}, openSettings = () => {}, desktop = null, look = () => ({}), myLook = () => ({}) }) {
  let config = loadGroupConfig();
  let channel = null, controller = null, bridge = null, unbridge = null;
  let pane = null, tabView = null, tabDetach = null, pip = null;
  let badge = 0;
  const listeners = new Set();
  const changed = () => { for (const fn of listeners) fn(); summaryChanged(); };
  // 「🏠 客厅 · N 人在」 (极简模式's row): who is here and the unread count, on presence / badge changes.
  const summaryListeners = new Set();
  let lastSummary = "";
  function summary() {
    const now = Date.now();
    const members = channel ? Object.keys(channel.members) : [];
    return { inGroup: !!config, online: channel ? members.filter((s) => channel.online(s, now)).length : 0, members: members.length, unread: badge, open: !!controller?.roomOpen };
  }
  function summaryChanged() {
    const s = summary();
    const key = JSON.stringify(s);
    if (key === lastSummary) return;
    lastSummary = key;
    for (const fn of summaryListeners) fn(s);
  }
  // a click on a group notification (Windows) opens the 客厅
  notify.onAction?.(({ data }) => { if (data?.kind === "group") openRoom({}); });

  async function start() {
    stop();
    config = loadGroupConfig();
    if (!config) { changed(); renderPane(); return; }
    draft = { name: "", profile: { ...config.profile } };
    const routingId = (await deriveGroup(config.secret)).routingId;
    const log = await openGroupLog(routingId).catch(() => null);
    const dev = devGroup();
    channel = new GroupChannel({ config, deviceId: groupDeviceId(deviceId, desktop), store: groupStateStore(globalThis.localStorage, routingId), log,
      timing: dev.heartbeatMs ? { heartbeatMs: dev.heartbeatMs, presencePollMs: Math.min(15_000, dev.heartbeatMs) } : {} });
    activity.attach(channel, desktop);
    channel.setLook(look());
    channel.addEventListener("presence", () => summaryChanged());
    // Windows: @me and 开黑集合 while the 客厅 window is not open also come as a (silent) system notification, unless
    // 勿扰 / 专注 / a fullscreen app; a click opens the 客厅. The web tab has its 「客厅」 tab badge.
    const notifyGroup = async (title, body, id) => {
      if (!desktop || controller?.roomOpen || isQuiet() || await fullscreenNow()) return;
      const note = { title, body, key: "grp-" + id };
      if (dev.logNotes) (globalThis.__groupNotes ??= []).push(note);
      // notify.js hands it to the Windows main process (a page's service-worker notification never hears its click in
      // Electron); the click comes back as kind "group" → onAction above opens the 客厅 window
      notify.notify("group", note).catch(() => {});
    };
    controller = createLoungeController({
      channel, wander: !dev.noWander,
      stickerLabel: (id) => stickerById(id)?.label ?? null,
      stickerAllowed: (id) => !!stickerApi.byId(id),
      onGather: async (msg) => {
        // 勿扰 / 专注, or (Windows) a fullscreen app in front: only the badge, the room does not pop up
        const fullscreen = await fullscreenNow();
        const quiet = isQuiet() || fullscreen;
        notifyGroup(`🎮 ${msg.nick} 喊大家开黑！`, "点这里打开客厅", msg.id);
        if (!quiet) openRoom({ gather: true });
        else bump();
        toast(`🎮 ${msg.nick} 喊大家开黑！${quiet ? (fullscreen ? "（全屏中，客厅里看）" : "（勿扰中，客厅里看）") : ""}`);
      },
      onActivity: (line) => {
        if (line.toMe) notifyGroup(`🏠 ${line.nick} @了你`, line.text, line.id);
        if (!controller?.roomOpen) bump(line);
      },
      onRoomOpen: (open) => { if (open) { badge = 0; onBadge(0); } summaryChanged(); },
      onOpenSettings: openSettings,
      onPopout: () => popout(),
    });
    // Windows: the 客厅 window is another renderer of the same origin; it reaches the controller over a BroadcastChannel.
    if (loungeInOwnWindow(desktop)) {
      bridge = broadcastEndpoint("controller");
      if (bridge) unbridge = controller.attach(bridge, { local: false });
    }
    channel.addEventListener("connection", () => changed());
    channel.addEventListener("members", () => changed());
    channel.addEventListener("meta", () => changed());
    channel.addEventListener("profile", (e) => { persist({ ...config, profile: e.detail.profile }); changed(); });
    await channel.start();
    log?.recent(80).then((m) => controller?.seed(m)).catch(() => {});
    renderPane();
    changed();
  }

  function bump() { badge++; onBadge(badge); summaryChanged(); }
  const fullscreenNow = async () => (desktop?.isFullscreen ? (await Promise.resolve(desktop.isFullscreen()).catch(() => false)) === true : false);

  function stop() {
    activity.stop();
    tabDetach?.(); tabDetach = null;
    tabView?.destroy(); tabView = null;
    pip?.close(); pip = null;
    unbridge?.(); unbridge = null;
    bridge?.close(); bridge = null;
    controller?.stop(); controller = null;
    channel?.stop(); channel = null;
  }

  function persist(c) {
    config = c;
    writeRaw(c ? storedGroupConfig(c) : null);
  }

  // ---- the 「客厅」 tab ----
  let paneShown = () => true;
  function mountPane(el, isShown = () => true) { pane = el; paneShown = isShown; renderPane(); }

  function renderPane() {
    if (!pane) return;
    tabDetach?.(); tabDetach = null;
    tabView?.destroy(); tabView = null;
    if (!config || !controller) {
      setChildren(pane, h("div.lounge", h("div.lg-empty",
        h("div", "🏠 客厅是群里大家的公共空间：每个人的宠物都在里面，位置大家同步看到。"),
        h("div", "2–8 个朋友，用噜噜中转或者自己的 Firebase。"),
        h("button.lg-btn.primary", { type: "button", onclick: () => openSettings() }, "去设置里建群 / 加入群"))));
      return;
    }
    if (loungeInOwnWindow(desktop)) {   // Windows: the 客厅 is its own framed window
      setChildren(pane, h("div.lounge", h("div.lg-empty",
        h("div", "客厅在单独的窗口里（托盘 🍊 →「打开客厅」也行）。"),
        h("button.lg-btn.primary", { type: "button", onclick: () => desktop.openLounge?.() }, "🏠 打开客厅"))));
      return;
    }
    if (pip) {
      setChildren(pane, h("div.lounge", h("div.lg-popped", "客厅在置顶小窗里",
        h("div", h("button.lg-btn", { type: "button", onclick: () => pip?.close() }, "收回到这里")))));
      return;
    }
    if (!paneShown()) { setChildren(pane); return; }   // only drawn while shown (roomOpen = really looking at it)
    const [a, b] = localPair();
    tabDetach = controller.attach(a);
    tabView = createLoungeView({ doc: pane.ownerDocument, port: b, manifest: getManifest(), url: assetURL, stickers: stickerApi, canPopout: pipOK() });
    setChildren(pane, tabView.el);
  }

  const pipOK = () => typeof window !== "undefined" && "documentPictureInPicture" in window && !matchMedia("(pointer: coarse)").matches;

  /** Opens the 客厅 in a pinned Document PiP window; false when that did not work (`quiet`: no toast, the caller falls back). */
  async function popout({ quiet = false } = {}) {
    if (pip) return true;
    if (!controller || !pipOK()) return false;
    let w;
    try { w = await window.documentPictureInPicture.requestWindow({ width: 540, height: 360 }); } catch {
      if (!quiet) toast("小窗没打开：要在 Chrome 116 以上点按钮打开");
      return false;
    }
    const doc = w.document;
    doc.title = "噜噜客厅";
    doc.documentElement.lang = "zh-CN";
    doc.head.append(Object.assign(doc.createElement("link"), { rel: "stylesheet", href: new URL("css/lounge.css", location.href).href }));
    doc.body.classList.add("lg-pip");
    const [a, b] = localPair();
    const detach = controller.attach(a);
    const v = createLoungeView({ doc, port: b, manifest: getManifest(), url: assetURL, stickers: stickerApi, standalone: true });
    doc.body.append(v.el);
    pip = { close: () => { try { w.close(); } catch { /* gone */ } } };
    w.addEventListener("pagehide", () => { v.destroy(); detach(); pip = null; renderPane(); }, { once: true });
    renderPane();
    return true;
  }

  // ---- settings 「群」 ----
  let form = null;   // "create" | "join" | null
  let joinState = null;
  let busy = false;

  function settingsSection(rerender) {
    const section = (...c) => h("section.set-section", h("h3.set-title", "群"), c);
    const note = (t) => h("div.set-note", t);
    const row = (label, ...right) => h("div.set-row", h("span.set-label", label), h("span.set-right", right));
    const act = (label, fn, cls = "pill-btn") => h(`button.${cls}`, { type: "button", disabled: busy, onclick: async () => {
      busy = true; rerender();
      try { await fn(); } catch (e) { toast(errText(e)); } finally { busy = false; rerender(); }
    } }, label);
    const errText = (e) => (e instanceof GroupFullError ? e.message : groupErrorReason(e, form === "create" ? createBackend.server : config?.server ?? joinBackend()) ?? e?.message ?? "没成功，稍后再试");

    if (!config) {
      if (form === "create") return section(note("建一个群：最多 8 人。建好后把邀请文字发到微信群。"), profileForm(), groupNameField(), backendPicker(), h("div.set-actions",
        act("建好了", async () => {
          const c = await createGroup({ server: createBackend.server, databaseURL: backendURL(createBackend), name: draft.name, profile: draft.profile });
          persist(c); form = null; justCreated = true; await start();
        }, "btn.primary"), h("button.btn", { type: "button", onclick: () => { form = null; rerender(); } }, "取消")));
      if (form === "join") return section(...joinForm(rerender, act));
      return section(
        note("和朋友一起：客厅里大家的宠物都在，位置实时同步；可以一起「开黑集合」。和两人配对互不影响。"),
        h("div.set-actions",
          h("button.pill-btn.filled", { type: "button", onclick: () => { form = "create"; draft = newDraft(); rerender(); } }, "建一个群"),
          h("button.pill-btn", { type: "button", onclick: () => { form = "join"; joinState = null; draft = newDraft(); rerender(); } }, "加入一个群")));
    }

    const st = channel?.state;
    const reason = channel?.reason;
    const members = channel ? Object.values(channel.members) : [];
    const now = Date.now();
    const shown = revealed ? formatGroupCode(config.secret) : maskGroupCode(config.secret);
    const invite = inviteText(config.secret, config.server === "firebase" ? config.databaseURL : null);
    const out = [
      justCreated ? note("建好啦！把下面的邀请文字发给朋友（微信群里就行）。") : null,
      row("群名", channel?.meta?.name?.name ?? "（没起名）", act("改名", async () => {
        const n = window.prompt(`新群名（最多 ${GROUP_NAME_UI_MAX} 个字）`, channel?.meta?.name?.name ?? "");
        if (n != null && n.trim()) await channel.rename(n);
      }, "btn.small")),
      row("群码", h("code.code-masked", shown),
        h("button.btn.small", { type: "button", onclick: () => { revealed = !revealed; rerender(); } }, revealed ? "隐藏" : "显示"),
        h("button.btn.small", { type: "button", onclick: async () => { try { await copyText(invite); toast("邀请文字复制好啦"); } catch { toast("没复制上，稍后再试"); } } }, "复制邀请")),
      row("放在", config.server === "firebase" ? `自己的 Firebase（${config.databaseURL.replace(/^https?:\/\//, "")}）` : "噜噜中转（端到端加密）"),
      st && st !== "connected" ? note(reason ?? ({ connecting: "连接中…", polling: "慢速同步中", offline: loungeLinkNote(channel?.trouble ?? "unreachable"), elsewhere: "在这台电脑的另一个标签页里连着" }[st] ?? st)) : null,
      channel?.yielding ? note("你的另一台设备正在用：客厅里你的宠物跟着那台走（在这里拖一下宠物就换到这台）") : null,
      h("div.set-note", "成员（", String(members.length), " / 8）"),
      h("div.lg-members", members.sort((a, b) => a.slot.localeCompare(b.slot)).map((m) => {
        const dot = h("i.lg-mdot");
        dot.style.background = colorOf(m.color);
        const on = groupOnline(channel.presence[m.slot]?.lastSeen, now);
        return h("div.lg-member", dot, m.nick, m.slot === config.slot ? "（我）" : "", h("span.set-note", on ? " 在线" : " 不在"));
      })),
      h("div.set-note", "我在群里的样子"),
      profileForm(),
      h("div.set-actions", act("保存我的样子", async () => { await channel.updateProfile(draft.profile); persist({ ...config, profile: draft.profile }); toast("改好啦"); })),
      h("div.set-actions",
        act("换新群码（移出某人）", async () => {
          if (!window.confirm("换新群码 = 建一个新群（新码、新钥匙）。旧群会关掉，旧码的人只看到「这个群换码了」。\n\n新码请私下发给要留下的人（每人要重新粘一次）。确定？")) return;
          const name = channel?.meta?.name?.name ?? null;
          const c = await createGroup({ server: config.server, databaseURL: config.databaseURL, name, profile: config.profile });
          await channel.closeForRecode();
          await deleteGroupLog().catch(() => {});
          persist(c); justCreated = true; revealed = false; await start();
        }),
        act("退出这个群", async () => {
          if (!window.confirm("退出后你在客厅里就没了；你发过的消息还留在群里（显示成灰色名字）。确定退出？")) return;
          await channel.leave();
          await deleteGroupLog().catch(() => {});
          persist(null); stop(); renderPane(); changed();
        }),
        act("删除我们的群数据", async () => {
          if (!window.confirm("会删掉服务器上这个群的全部消息、成员和位置——对所有人都删了，不能恢复。确定删除？")) return;
          await channel.deleteGroup();
          await deleteGroupLog().catch(() => {});
          persist(null); stop(); renderPane(); changed();
        }, "btn.danger")),
      note("群消息端到端加密（中转和 Firebase 都只看到密文）。保留 1 年。一个浏览器同时可以有配对和一个群。"),
    ];
    return section(...out);
  }
  let revealed = false, justCreated = false;

  // drafts for the create / join / profile forms
  let draft = newDraft();
  function newDraft(profile = null, taken = {}) {
    if (profile) { const p = cleanProfile(profile); return { name: "", profile: { ...p } }; }
    let l = {};
    try { l = myLook() ?? {}; } catch { l = {}; }
    return { name: "", profile: freshProfile(taken, l) };
  }
  const createBackend = { server: "hosted", databaseURL: "" };
  const backendURL = (b) => {
    if (b.server !== "firebase") return relayURL();
    const v = validateDatabaseURL(b.databaseURL);
    if (!v.ok) throw new Error(v.reason);
    return v.url;
  };
  const joinBackend = () => (joinState?.databaseURL ? "firebase" : "hosted");

  const profileForm = () => profileFields(draft.profile);

  function groupNameField() {
    return h("div.set-row", h("span.set-label", "群名（可选）"), h("span.set-right",
      h("input.set-input", { type: "text", maxlength: String(GROUP_NAME_UI_MAX), placeholder: "比如：周五开黑小分队", "aria-label": "群名", value: draft.name, oninput: (e) => { draft.name = e.target.value; } })));
  }

  function backendPicker() {
    const url = h("input.set-input", { type: "url", placeholder: "https://<项目>.firebaseio.com", value: createBackend.databaseURL, hidden: createBackend.server !== "firebase",
      "aria-label": "Firebase 数据库地址", oninput: (e) => { createBackend.databaseURL = e.target.value; } });
    const seg = h("span.segmented", { role: "radiogroup", "aria-label": "放在哪" }, [["hosted", "噜噜中转"], ["firebase", "自己的 Firebase"]].map(([v, label]) =>
      h("button.seg", { type: "button", role: "radio", "aria-checked": String(createBackend.server === v), onclick: (e) => {
        createBackend.server = v; url.hidden = v !== "firebase";
        for (const b of e.target.parentElement.children) b.setAttribute("aria-checked", String(b === e.target));
      } }, label)));
    return h("div", h("div.set-row", h("span.set-label", "放在"), h("span.set-right", seg)), url,
      h("div.set-note", "自己的 Firebase：数据库规则里要有群（groups）那一段，见 Firebase 配置教程。"));
  }

  function joinForm(rerender, act) {
    const cancel = h("button.btn", { type: "button", onclick: () => { form = null; joinState = null; rerender(); } }, "取消");
    if (!joinState?.peek) {
      // what is typed survives a re-render of the settings tab (kept in joinState.draftText / draftDb until 「看看这个群」)
      const keep = (k) => (e) => { joinState = { ...joinState, [k]: e.target.value }; };
      const text = h("textarea.set-input", { rows: "2", placeholder: "把朋友发的邀请文字（G1- 开头的群码）粘贴到这里", "aria-label": "群码",
        oninput: keep("draftText") }, joinState?.draftText ?? joinState?.text ?? "");   // a textarea's value is its text, not an attribute
      const db = h("input.set-input", { type: "url", placeholder: "自己的 Firebase 群才填：https://<项目>.firebaseio.com", "aria-label": "Firebase 数据库地址",
        value: joinState?.draftDb ?? joinState?.databaseURL ?? "", oninput: keep("draftDb") });
      return [h("div.set-note", "加入朋友的群"), text, db, h("div.set-actions", act("看看这个群", async () => {
        // (kept on a failed look: the text stays, and the error names the right server)
        joinState = { text: text.value, databaseURL: db.value.trim() || parseInvite(text.value)?.databaseURL || null };
        joinState = { text: text.value, ...await peekInvite(text.value, db.value) };
        draft = newDraft(null, joinState.peek.members);
      }, "btn.primary"), cancel)];
    }
    const { peek } = joinState;
    const list = Object.values(peek.members);
    const join = (asSlot) => act(asSlot ? `我是 ${peek.members[asSlot].nick}` : "我是新成员，加入", async () => {
      const c = await joinInvite(joinState, draft.profile, asSlot);
      config = c; form = null; joinState = null; await start();
    }, asSlot ? "btn.small" : "btn.primary");
    const sameLook = list.filter((m) => m.character === draft.profile.character && m.outfit === draft.profile.outfit).length;
    return [
      h("div.set-note", `「${peek.name ?? "没起名的群"}」 · ${list.length} / 8 人：${list.map((m) => m.nick).join("、") || "还没人"}`),
      list.length >= 8 ? h("div.set-note", "这个群满了（最多 8 人）") : null,
      list.length ? h("div.set-note", "已经在群里（这是我的另一台设备）：") : null,
      list.length ? h("div.set-actions", list.map((m) => join(m.slot))) : null,
      list.length < 8 ? h("div.set-note", "新成员：") : null,
      list.length < 8 ? profileForm() : null,
      sameLook >= 1 ? h("div.set-note", "已经有同样造型的宠物啦，要不要换个造型？") : null,
      h("div.set-actions", list.length < 8 ? join(null) : null, cancel),
    ];
  }

  return {
    start, stop,
    get config() { return config; },
    get channel() { return channel; },
    get controller() { return controller; },
    mountPane,
    /** The tab was shown / hidden (the view is only drawn while shown). */
    paneVisibility() { renderPane(); },
    popout,
    pipOK,
    /** 极简模式: the 客厅 drawn into `container` (a sheet); returns detach(). */
    attachView(container) {
      if (!controller) return () => {};
      const [a, b] = localPair();
      const detach = controller.attach(a);
      const v = createLoungeView({ doc: container.ownerDocument, port: b, manifest: getManifest(), url: assetURL, stickers: stickerApi, standalone: true });
      setChildren(container, v.el);
      return () => { v.destroy(); detach(); };
    },
    summary,
    onSummary(fn) { summaryListeners.add(fn); return () => summaryListeners.delete(fn); },
    settingsSection,
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    setLook(l) { channel?.setLook(l); },
    get badge() { return badge; },
  };
}

// ---- shared by the settings 「加入一个群」 form and the first-run 「一个人用」 page (js/ui/solo-setup.js) ----

/**
 * The invite text (G1- code, maybe with a Firebase address in it) and the optional Firebase field → what the group
 * looks like now: {secret, databaseURL (null = 噜噜中转), url (where it lives), peek}. Throws with a reason to show.
 */
export async function peekInvite(text, dbText = "") {
  const inv = parseInvite(text);
  if (!inv) throw new Error("没找到群码：应为 G1- 开头，后面 24 位");
  const dbURL = (String(dbText ?? "").trim() || inv.databaseURL || "").trim();
  let url = relayURL();
  if (dbURL) { const v = validateDatabaseURL(dbURL); if (!v.ok) throw new Error(v.reason); url = v.url; }
  const peek = await peekGroup({ databaseURL: url, secret: inv.secret });
  if (peek.closed) throw new Error("这个群换了新群码，问问朋友要新码");
  return { secret: inv.secret, databaseURL: dbURL ? url : null, url, peek };
}

/** Joins (a new member, or `asSlot` = my other device) and stores the group config here. Resolves the config. */
export async function joinInvite(peeked, profile, asSlot = null) {
  const c = await joinGroup({ server: peeked.databaseURL ? "firebase" : "hosted", databaseURL: peeked.url, secret: peeked.secret, profile, asSlot });
  writeRaw(storedGroupConfig(c));
  return c;
}

/** A fresh profile for a new member of a group whose members are `taken` (a free colour). */
export function freshProfile(taken = {}, look = {}) {
  const p = cleanProfile({ nick: "", character: look.character ?? "lulu", color: freeColor(taken), outfit: look.outfit ?? null });
  return { ...p, nick: "" };
}

/**
 * 昵称 · 角色 · 颜色 · 造型 rows editing `p` in place. `look: false` = only 昵称 and 颜色 (the first-run page picks the
 * character and outfit above it).
 */
export function profileFields(p, { look = true } = {}) {
  const nick = h("input.set-input", { type: "text", maxlength: String(NICK_UI_MAX), value: p.nick, placeholder: `昵称（最多 ${NICK_UI_MAX} 个字）`,
    "aria-label": "昵称", oninput: (e) => { p.nick = e.target.value; } });
  const chars = h("span.segmented", { role: "radiogroup", "aria-label": "角色" }, ["lulu", "lumei"].map((c) =>
    h("button.seg", { type: "button", role: "radio", "aria-checked": String(p.character === c), onclick: (e) => {
      p.character = c; p.outfit = null;
      for (const b of e.target.parentElement.children) b.setAttribute("aria-checked", String(b === e.target));
      fillOutfits();
    } }, c === "lumei" ? "噜妹" : "噜噜")));
  const swatches = h("span.lg-swatches", { role: "radiogroup", "aria-label": "颜色" }, GROUP_COLORS.map((col, i) => {
    const b = h("button.lg-swatch", { type: "button", role: "radio", title: GROUP_COLOR_NAMES[i], "aria-label": GROUP_COLOR_NAMES[i], "aria-checked": String(p.color === i),
      onclick: () => { p.color = i; for (const x of swatches.children) x.setAttribute("aria-checked", String(x === b)); } });
    b.style.background = col;
    return b;
  }));
  const outfit = h("select.lg-to", { "aria-label": "造型", onchange: (e) => { p.outfit = e.target.value || null; look_.update(); } });
  const sortedIds = () => { const all = outfitIds(p.character); return [...all.filter((o) => !o.trial), ...all.filter((o) => o.trial)].map((o) => o.id); };
  // v0.30: 「看看样子」 — the same choice as pictures (loaded only when opened)
  const look_ = lookPicker({ character: () => p.character, ids: sortedIds, value: () => p.outfit,
    onPick: (id) => { p.outfit = id; outfit.value = id; } });
  function fillOutfits() {
    // v0.28 trial outfits last, marked 试玩 (like the Mac's group settings)
    const all = outfitIds(p.character), sorted = [...all.filter((o) => !o.trial), ...all.filter((o) => o.trial)];
    setChildren(outfit, sorted.map((o) => h("option", { value: o.id }, (outfitLabel(p.character, o.id) || o.id) + (o.trial ? "（试玩）" : ""))));
    outfit.value = p.outfit ?? outfitIds(p.character)[0]?.id ?? "";
    if (!p.outfit) p.outfit = outfit.value || null;
    look_.update();
  }
  if (look) fillOutfits();
  return h("div.lg-profile",
    h("div.set-row", h("span.set-label", "昵称"), h("span.set-right", nick)),
    look ? h("div.set-row", h("span.set-label", "角色"), h("span.set-right", chars)) : null,
    h("div.set-row", h("span.set-label", "颜色"), h("span.set-right", swatches)),
    look ? h("div.set-row", h("span.set-label", "造型"), h("span.set-right", outfit, look_.button)) : null,
    look ? look_.grid : null);
}
