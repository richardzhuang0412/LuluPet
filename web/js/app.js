// Entry (web v2, spec §3–§4): the shell around W5's world and W3's channel. W1 / W3 / W5 are reached only through
// js/ui/deps.js. Two layouts: 桌宠模式 (installed app default, and the 桌宠小窗 popup a plain tab opens: a pet-sized window, the panel in its own small window —
// js/ui/petmode.js) and 展开面板 (tabs / phones: world on top or left, panel tabs 传话 · 记录 · 小工具 · 设置); 🍊 menu;
// 置顶小窗 (PiP) moves the world element; controllers for 勿扰 / 番茄钟 / 换装 / 喝水站立 / 眼药水 live in js/ui.

import { DEV, loadNet, v2, TZ, build, msgKey, allowsIntimate, allowsIntimateAutomatically, prefersFriendActions, decodeReply, SEATS, dndActive, focusActive, createScheduler, createToolsSync,
  isSolo, tabsFor, tabFor, pairFeatures, SoloChannel } from "./ui/deps.js";
import { h, $, setChildren, toast, nameOf, setToastDoc } from "./ui/dom.js";
import { store, deviceId, loadConfig } from "./ui/store.js";
import { loadManifest, stickerById, outfitOf, getManifest } from "./ui/assets.js";
import { describe } from "./ui/describe.js";
import { createCompose } from "./ui/compose.js";
import { createWeatherCard, snapshotFor } from "./ui/weather-card.js";
import { createAwayCard } from "./ui/away-card.js";
import { createSetup, noteHostedPartner, watchBlindSeat } from "./ui/setup.js";
import { createSoloSetup } from "./ui/solo-setup.js";
import { helpButton } from "./ui/help.js";
import { createPip, pipSupported } from "./ui/pip.js";
import { connectionLine, connChildren, partnerBadge, partnerNote, linkFor } from "./ui/status.js";
import { watchInput, idlePermission, startIdle, onActiveChange, isActive, lastActiveAt } from "./ui/activity.js";
import { createReminders } from "./ui/reminders.js";
import { createEyedrops } from "./ui/eyedrops.js";
import { createCustomReminders } from "./ui/custom-reminders.js";
import { createCustomRemindersSync } from "./net/custom-reminders-sync.js";
import { createPomodoro } from "./ui/pomodoro.js";
import { createDnd } from "./ui/dnd.js";
import { createOutfits } from "./ui/outfits.js";
import { openWardrobe, refreshWardrobe } from "./ui/wardrobe.js";
import { createHistoryTab } from "./ui/history-tab.js";
import { createHelperSlot } from "./ui/unsent.js";
import { createToolsTab } from "./ui/tools-tab.js";
import { createSettingsTab, versionLine } from "./ui/settings-tab.js";
import { createGroupFeature } from "./ui/lounge/group-feature.js";
import { openMenu, closeMenu } from "./ui/menu.js";
import { openFeedback } from "./ui/feedback.js";
import { openSheet, openTodos, openChangelog, setupTodos, whatsNew, isStandalone, setSheetDoc, canInstall, onInstallable, promptInstall, installHow } from "./ui/sheets.js";
import { createBackdrop } from "./ui/backdrop.js";
import { createPetMode, layoutFor } from "./ui/petmode.js";
import { isPetPopup, popupSupported, openPetPopup, petPopupOpen, claimPetWindow, onPetOpened, askPetBack, whenPetGone } from "./ui/petpopup.js";
import { prefs, SIZES, VOLUMES } from "./ui/prefs.js";
import { prefetch, prefetchList } from "./ui/prefetch.js";
import { migrateV1 } from "./ui/migrate.js";
import * as notify from "./ui/notify.js";
import { watchVersion } from "./ui/version.js";
import { setClientVersion } from "./net/relay-socket.js";
import { minimalPrefs, finePointer, switchMode, setFavicon } from "./ui/minimal/mode.js";
import { useMinimal, shouldOffer, titleText } from "./ui/minimal/logic.js";
import { modeSection } from "./ui/minimal/settings-section.js";

const view = {
  setup: $("#setup-view"),
  main: $("#main-view"),
  conn: $("#conn"),
  ta: $("#ta-line"),
  update: $("#update"),
  blocked: $("#blocked"),
  parked: $("#parked"),
  desk: $("#desk"),
  boot: $("#boot"),
  worldFrame: $("#world-frame"),
  worldHost: $("#world-host"),
  strip: $("#world-strip"),
  pinBtn: $("#pin-btn"),
  menuBtn: $("#menu-btn"),
  composeBtn: $("#compose-btn"),
  tabbar: $("#tabbar"),
};
const TABS = ["compose", "history", "lounge", "tools", "settings"];
const HIDE_FOR = [{ label: "5 分钟", ms: 5 * 60_000 }, { label: "30 分钟", ms: 30 * 60_000 }, { label: "1 小时", ms: 60 * 60_000 }];
const VISIT_COOLDOWN_MS = 10_000;
const PRESENCE_CHECK_MS = 1500;   // PairChannel.refreshPartnerPresence(timeout: 1.5)
const hhmm = (ms) => new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ms));
let version = null;

async function main() {
  migrateV1(store);
  watchInput(document);
  notify.registerSW();
  watchVersion({
    onVersion: (v) => { version = v; setClientVersion(v); },   // §38: the socket says web-<version>
    onUpdate: () => {
      setChildren(view.update, "网页版有更新 · ", h("button.link", { type: "button", onclick: () => location.reload() }, "刷新"));
      view.update.hidden = false;
    },
  });
  // 极简模式 (js/ui/minimal): per device, never on a phone; no pet, so the 桌宠小窗 handover doesn't apply.
  const mini = minimalPrefs.get();
  const solo = isSolo(loadConfig());   // 一个人用: no pair inbox to show, so never 极简模式
  let minimal = !solo && useMinimal(mini, { phone: isPhone() });
  if (minimal) {
    if (mini.discreet) { document.title = titleText({ discreet: true }); setFavicon(true); }
    if (isPetPopup()) { store.set("petPopup", false); window.close(); }   // a pet popup from before: the tab takes over
  }
  // 桌宠小窗: the popup owns everything while it is open; a normal tab steps aside (js/ui/petpopup.js).
  else if (isPetPopup() && popupSupported()) await claimPetWindow();
  else if (popupSupported() && loadConfig() && await petPopupOpen()) return showParked();
  if (await idlePermission() === "granted") startIdle();

  try {
    await loadManifest();
  } catch (e) {
    console.error(e);
    view.boot.hidden = true;
    setChildren(view.main, h("p.fatal", "素材没加载出来，请刷新试试。"));
    view.main.hidden = false;
    return;
  }
  view.boot.hidden = true;

  const config = loadConfig();
  if (!config) return showSetup();
  if (!minimal && !solo && shouldOffer(mini, { phone: isPhone(), fine: finePointer(), popup: isPetPopup() })) {
    minimal = await (await import("./ui/minimal/choice.js")).chooseMode(view.setup);
  }
  if (minimal) {
    view.main.hidden = true;
    const { runMinimal } = await import("./ui/minimal/run.js");
    return runMinimal(config, { version: () => version });
  }
  run(config);
}

/** The pet is in its popup: this tab shows only that, and takes over again as soon as the popup is gone. */
function showParked() {
  view.boot.hidden = true;
  document.body.classList.add("is-parked");
  document.title = "噜噜 · 在桌宠小窗里";
  view.parked.hidden = false;
  const hint = $("#parked-hint");
  $("#parked-back").onclick = () => {
    askPetBack();
    setTimeout(() => { hint.textContent = "小窗没有自己关上：直接关掉那个小窗就行。"; }, 2500);
  };
  whenPetGone(() => {
    // The popup closed while this tab is still here = the user brought the pet back. (Wait a moment: when Chrome
    // quits, both go, and the wish to have the pet out should survive that.)
    setTimeout(() => { store.set("petPopup", false); location.reload(); }, 800);
  });
}

async function showSetup() {
  if (isStandalone()) try { window.resizeTo(440, 700); } catch { /* not allowed */ }   // a pet-sized window from before
  const seatsReader = DEV ? (await import("./ui/dev/fake-channel.js")).fakeReadSeats : undefined;
  // Two ways in: 和 TA 配对 (the pairing form, as before) or 一个人用 / 只加群 (js/ui/solo-setup.js), like the Mac's
  // welcome window offers 一个人 next to 情侣 / 朋友.
  const pair = createSetup({ current: null, seatsReader, heading: "和 TA 配对", onSave: () => location.reload() });
  const solo = createSoloSetup({ onSave: () => location.reload() });
  let path = new URLSearchParams(location.search).get("setup") === "solo" ? "solo" : "pair";
  const show = () => { pair.el.hidden = path !== "pair"; solo.el.hidden = path !== "solo"; };
  const choice = (value, title, sub) => {
    const radio = h("input", { type: "radio", name: "path", value, checked: path === value });
    radio.addEventListener("change", () => { path = value; show(); });
    return h("label.seat-option", radio, h("span.seat-text", h("b", title), h("div.muted.small", sub)));
  };
  const pick = h("section.first-choice", { "aria-label": "怎么用" },
    h("h2", "第一次用噜噜"),
    choice("pair", "和 TA 配对", "两个人各有一只，能传话、串门、偷看"),
    choice("solo", "一个人用 / 只加群（不用配对）", "桌面上住一只自己的宠物；有群邀请的话可以直接加入"));
  const foot = h("div.setup-foot", h("span.muted.small", "不知道怎么选？"), helpButton("帮助 / 常见问题", "", "button.link"));
  setChildren(view.setup, pick, pair.el, solo.el, foot);
  show();
  document.body.classList.add("first-run");
  view.setup.hidden = false;
}

/** 展开面板 as an installed app window, first time: 380×680 in the bottom-right corner (Chrome remembers it afterwards). */
function placeWindow(force = false) {
  if (petMode) return petMode.place(force);
  if (!isStandalone() || (!force && store.get("windowPlaced", false))) return;
  try {
    const w = 380, hgt = 680, s = window.screen;
    window.resizeTo(w, hgt);
    window.moveTo((s.availLeft ?? 0) + s.availWidth - w - 16, (s.availTop ?? 0) + s.availHeight - hgt - 16);
    store.set("windowPlaced", true);
  } catch { /* not allowed here (a normal tab) */ }
}

let petMode = null;
const backdrop = createBackdrop();
const isPhone = () => matchMedia("(pointer: coarse) and (max-width: 479px)").matches;
const layout = () => layoutFor({ standalone: isStandalone(), phone: isPhone(), pref: store.get("layout", null), petWindow: isPetPopup(),
  dev: DEV ? new URLSearchParams(location.search).get("layout") : null });

async function run(config) {
  const me = config.seat;
  // 一个人用 (core/solo.js): no pair channel, no 传话 / 记录 / 去找TA / 偷看 / TA's line; the pet, the tools, the
  // 客厅 and the settings stay. Paired configs get every feature, exactly as before.
  const solo = isSolo(config);
  const can = pairFeatures(config);
  const TABS_SHOWN = tabsFor(config);
  const ta = SEATS.find((s) => s !== me);
  view.main.hidden = false;
  backdrop.load();

  const state = {
    mine: null, yielding: true, identity: null,
    partner: null, partnerKnown: false, online: false, wasOnline: null,
    connected: false,
    link: null,   // v0.26: {trouble, hosted} while the pair can't reach its server (TA's badge is not 🟢 then)
    worldPose: "idle",
    hiddenUntil: 0,
    unread: new Set(),
    held: { dnd: [], focus: [], hidden: [] },
    lastVisit: 0,
  };
  const pendingReminds = new Map();
  const scheduler = createScheduler({ tickMs: 15_000 });
  const myCharacter = () => {
    const p = state.identity || state.mine;
    return p?.character === "lulu" || p?.character === "lumei" ? p.character : me;
  };
  const myMode = () => ((state.identity || state.mine)?.mode === "friend" ? "friend" : "couple");
  const partnerLook = () => {
    const p = state.partner;
    const character = p?.character === "lulu" || p?.character === "lumei" ? p.character : ta;
    return { character, outfit: outfitOf(character, p?.outfit), mode: p?.mode === "friend" ? "friend" : "couple" };
  };
  const taName = () => nameOf(partnerLook().character);
  const intimate = () => allowsIntimate(myMode(), partnerLook().mode);
  // v0.26 「朋友动作优先」: friend mode lists intimate stickers last; only couple mode picks intimate clips by itself.
  const friendFirst = () => prefersFriendActions(myMode(), partnerLook().mode);
  const autoIntimate = () => allowsIntimateAutomatically(myMode(), partnerLook().mode);
  // Like the Mac's PairChannel.partnerNeverSeen: a presence with any lastSeen (0 = signed off) or a dnd means TA has paired.
  const everSeen = () => !!(state.partner && (typeof state.partner.lastSeen === "number" || state.partner.dnd || state.online));
  const partnerDnd = () => (state.online && dndActive(state.partner?.dnd, Date.now()) ? state.partner.dnd : null);
  const partnerFocus = () => (state.online && focusActive(state.partner?.focus, Date.now()) ? state.partner.focus : null);

  const { createChannel, createStore } = await loadNet();
  const channel = can.channel ? createChannel({ config, store: createStore(), deviceId: deviceId(),
    defaultOutfits: { lulu: outfitOf("lulu"), lumei: outfitOf("lumei") } }) : new SoloChannel({ config });
  // 噜噜中转 (v0.30): written only while my seat has a push subscription (net/devices.js createPushGate).
  if (can.channel && DEV !== "fake" && DEV !== "pip") import("./net/devices.js").then((m) => m.startDeviceActivity({ config, deviceId: deviceId() })).catch(console.error);   // which device I'm using → push routing
  const log =(line) => console.log("[lulu]", line);

  let started = false;   // set once every piece below exists (controllers may call back while being built)
  let world = null;
  // ---- controllers ----
  const dnd = createDnd({ scheduler, onChange: () => { renderMood(); publishLook(); refreshUi(); }, onEnded: () => flushHeld("dnd") });
  const outfits = createOutfits({ scheduler, onChange: () => { applyLook(); publishLook(); refreshUi(); } });
  const reminders = createReminders({ onFire: (kind, o) => showOwnReminder(kind, o) });   // 勿扰 / 专注 don't block (user decision)
  const pomodoro = createPomodoro({
    scheduler,
    config: () => reminders.settings().pomodoro,
    onChange: () => { renderMood(); publishLook(); refreshUi(); if (!pomodoro.focusing()) flushHeld("focus"); },
    onEvent: (e) => pomodoroEvent(e),
  });
  const eyedrops = createEyedrops({
    sync: can.toolsSync ? createToolsSync({ config, deviceId: deviceId() }) : null,   // solo: this browser only
    deviceId: deviceId(), scheduler, log,
    show: ({ slot, copy, shown, notify: n }) => {
      if (shown === 1) world.playTool("eyedrops");
      world.bubble({ header: copy.header, line: copy.line, tag: "eyedrops", replace: true, urgent: true, sound: "eyedrops",
        buttons: [{ title: copy.done, primary: true }, { title: copy.later }] })
        .then((i) => { if (i === 0) eyedrops.markDone(slot); else if (i === 1) eyedrops.later(); });
      if (n) notify.notify("eyedrops", { title: copy.header, body: copy.line, slot });
      refreshUi();
    },
    hide: () => { world.closeBubble("eyedrops"); notify.closeFor("eyedrops"); refreshUi(); },
    onChange: () => refreshUi(),
  });

  // ⏰ 自定义提醒 (upgrade-compat §39): synced with my other devices in a pair; only the device in use shows one.
  const custom = createCustomReminders({
    sync: can.toolsSync ? createCustomRemindersSync({ config }) : null,   // solo: this browser only
    deviceId: deviceId(), scheduler, store, tz: TZ, log, inUse: isActive, activeAt: lastActiveAt,
    show: (rem, occ) => showCustomReminder(rem, occ),
    hide: (id) => { world?.closeBubble("custom-" + id); notify.closeFor("own-custom:" + id); refreshUi(); },
    onChange: () => refreshUi(),
  });

  // ---- sound + world (W5) ----
  const sound = v2.createSound({ manifest: getManifest(), log: DEV ? (l) => console.log(l) : undefined });
  sound.setPrefs(prefs.get().sound);
  sound.unlock(document);
  world = v2.createWorld({
    manifest: getManifest(),
    sound,
    log: DEV ? (l) => console.log("[world]", l) : null,
    policy: () => {
      const p = partnerLook();
      return { allowsIntimate: intimate(), autoIntimate: autoIntimate(), allowsCoupleClips: p.character !== myCharacter(), partnerCharacter: p.character, partnerOutfit: p.outfit };
    },
    onReply: (msg, answer) => reply(msg, answer),
    onRead: (m) => markRead(m),
    onCompose: (t) => (t === "history" ? showPanel("history") : petMode ? petMode.togglePanel("compose") : showPanel("compose")),
    onMenu: (pt) => orangeMenu(pt),
    onPeekDone: () => {},
  });
  view.worldHost.append(world.element);
  world.mountIn(document);
  world.on("pose", (p) => { state.worldPose = typeof p === "string" ? p : "idle"; publishLook(); });
  world.on("dragged", ({ x }) => { if (!petMode) store.set("petX", x); });
  world.on("scaled", (s) => { prefs.set({ petScale: s }); settings?.render(); petMode?.fit(); });
  world.on("wantThink", (reason) => { if (state.partner) world.think(reason, partnerScene(state.partner, reason)); });
  world.on("collision", (c) => log(`collision: ${c?.winner ?? "?"} goes first`));

  // ---- 待设置 ----
  let todoCount = 0;
  const todoCtx = { macApp: () => (typeof state.mine?.app === "string" && !String(state.mine?.device ?? "").startsWith("web-") ? state.mine.app : null) };
  const setTodoCount = (n) => { todoCount = n; };
  const countTodos = () => setupTodos(todoCtx).then((t) => setTodoCount(t.length));

  // ---- panel ----
  const compose = createCompose({ send, act, onExpand: () => petMode?.composeExpanded() });
  let partnerLookWas = { look: null, had: false };
  const weather = createWeatherCard({ onChange: () => {
    world.setWeather(v2.weatherlook.weatherLook(withCondition(snapshotFor(state.mine?.place))));
    // TA's weather turned rainy / snowy / hot: a 想 TA bubble (ThinkRules.weatherTrigger; ignores the cooldown).
    const snap = withCondition(snapshotFor(state.partner?.place));
    const look = v2.weatherlook.weatherLook(snap);
    const trig = v2.think.weatherTrigger(partnerLookWas.look, partnerLookWas.had, look);
    partnerLookWas = { look, had: partnerLookWas.had || !!snap };
    if (trig && state.online) world.think("weather:" + trig, partnerScene(state.partner, "weather:" + trig));
  } });
  const away = createAwayCard({
    onReply: reply,
    onDone: (msgs) => { for (const m of msgs.slice().sort((a, b) => a.ts - b.ts)) markRead(m); },
  });
  const yieldNote = h("div.yield-note", { hidden: true }, "家里的 Mac 在线，TA 看到的是 Mac 上的状态");
  // v0.26 「没发出去 · 重发」: my messages that did not go out (never sent later by themselves) + the helper, once.
  const unsentSlot = createHelperSlot();
  const unsentIds = () => new Set((channel?.unsent ?? []).map((m) => m.id));
  const history = can.history ? createHistoryTab({ config, me, partnerName: taName,
    unsent: unsentIds, onResend: (id) => resendUnsent(id), helperFor: (id) => unsentSlot.forId(id) })
    : { el: h("div"), add() {}, open() {}, refresh() {}, remove() {} };
  const tools = createToolsTab({ pomodoro, reminders, eyedrops, custom, onSettingsChange: () => refreshUi() });
  // ---- 群 / 客厅 (separate from the pair: own config, channel, lock and record) ----
  const desktopBridge = window.luluDesktop?.isDesktop ? window.luluDesktop : null;
  const group = createGroupFeature({
    deviceId: deviceId(),
    isQuiet: () => dnd.isOn() || pomodoro.focusing(),
    // 开黑集合 opens the room by itself (Windows: the 客厅 window, without taking the keyboard focus)
    openRoom: (o = {}) => (desktopBridge?.openLounge ? desktopBridge.openLounge({ focus: !o.gather }) : showPanel("lounge")),
    onBadge: (n) => { view.tabbar.querySelector('[data-tab="lounge"]')?.classList.toggle("has-badge", n > 0); desktopBridge?.setLoungeBadge?.(n); },
    openSettings: () => showPanel("settings"),
    desktop: desktopBridge,
    look: () => groupLook(),
    myLook: () => ({ character: myCharacter(), outfit: outfits.current() }),
  });
  const groupLook = () => ({ pose: dnd.isOn() ? "dnd" : pomodoro.focusing() ? "focus" : state.worldPose, dnd: dnd.status(), focus: pomodoro.focus() });
  const settings = createSettingsTab({
    config, me, groupSection: (rerender) => group.settingsSection(rerender),
    seatInfo: () => ({ character: myCharacter(), mode: myMode(), place: state.mine?.place }),
    outfitLabel: () => outfits.label(), openWardrobe: () => wardrobe(),
    editConnection: () => openSheet({ icon: "🔗", title: "连接", body: createSetup({ current: config, heading: solo ? "和 TA 配对" : null, onSave: () => location.reload() }).el }),
    // 噜噜中转 data deleted: like the Mac (back to the welcome window), this tab leaves the pair. The channel stops
    // first (no heartbeat, no sign-off on unload), else it would write its presence into the emptied room again.
    // The chat history in this browser stays.
    leaveRelay: () => { channel.stop(); store.remove("config"); setTimeout(() => location.reload(), 1200); },
    setCharacter: (c) => { store.set("config", { server: "solo", character: c }); location.reload(); },   // 一个人用 only
    placeWindow, canPlaceWindow: () => isStandalone() || !!petMode,
    backdrop, layout: () => (petMode ? "pet" : "panel"),
    canChooseLayout: () => (isStandalone() || !!DEV) && !isPhone(),
    canChooseBackdrop: () => !isPhone() && (popupSupported() || pipSupported()),
    setLayout: (v) => { store.set("layout", v); petMode?.closePanel(); location.reload(); },
    openTodos: (page) => openTodos(todoCtx, setTodoCount, page === "set" ? "set" : "todo"),
    openChangelog: () => openChangelog(version),
    todoCount: () => todoCount,
    version: () => versionLine(version, window.luluDesktop),
    appVersion: () => version,
    onPrefs: (o = {}) => applyPrefs(o),
    downloadAll: (onProgress) => prefetch(prefetchList(looks(), { full: true }), { onProgress }),
    intimate, friendFirst,
    modeSection: () => (isPhone() || !can.minimal ? null : modeSection({ minimal: false })),
  });
  const loungePane = h("div.pane-lounge-inner");
  const panes = {
    compose: h("div.pane-stack", compose.el, yieldNote, away.el, weather.el),
    history: history.el,
    lounge: loungePane,
    tools: tools.el,
    settings: settings.el,
  };
  const paneEls = Object.fromEntries(TABS.map((t) => [t, $("#tab-" + t)]));   // kept: the panel may move to its own window
  for (const t of TABS) paneEls[t].append(panes[t]);
  compose.render();

  const askedTab = new URLSearchParams(location.search).get("tab");   // manifest shortcuts: ?tab=compose / ?tab=tools
  for (const b of view.tabbar.querySelectorAll("[role=tab]")) b.hidden = !TABS_SHOWN.includes(b.dataset.tab);
  const shownTab = (t) => tabFor(config, t, { inGroup: !!group.config });   // solo: 传话 / 记录 → 客厅 or 小工具
  let tab = shownTab(TABS.includes(askedTab) ? askedTab : TABS.includes(store.get("panelTab")) ? store.get("panelTab") : "compose");
  function selectTab(t) {
    t = shownTab(t);
    tab = t;
    store.set("panelTab", t);
    for (const b of view.tabbar.querySelectorAll("[role=tab]")) {
      const on = b.dataset.tab === t;
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
    }
    for (const x of TABS) paneEls[x].hidden = x !== t;
    if (t === "history") history.open();
    if (t === "tools") tools.show(); else tools.hide();
    if (t === "settings") settings.show(); else settings.hide();
    group.paneVisibility();
  }
  view.tabbar.addEventListener("click", (e) => { const b = e.target.closest("[role=tab]"); if (b) selectTab(b.dataset.tab); });
  view.tabbar.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const i = TABS_SHOWN.indexOf(tab) + (e.key === "ArrowRight" ? 1 : -1);
    selectTab(TABS_SHOWN[(i + TABS_SHOWN.length) % TABS_SHOWN.length]);
    view.tabbar.querySelector(`[data-tab="${tab}"]`).focus();
  });
  group.mountPane(loungePane, () => tab === "lounge");
  group.onChange(() => { settings.render(); desktopBridge?.setInGroup?.(!!group.config); });   // Windows: 「打开客厅」 or 「群…」 in the tray
  // 一个人用, just joined on the first-run page (core/solo.js saveSolo): Windows opens the 客厅 window once (the web
  // page already lands on the 客厅 tab)
  const openLoungeOnce = store.get("openLoungeOnce", false) === true;
  if (openLoungeOnce) store.set("openLoungeOnce", false);
  group.start().then(() => { if (openLoungeOnce && group.config && desktopBridge?.openLounge) desktopBridge.openLounge({ focus: true }); }).catch(console.error);
  selectTab(tab);

  // ---- 桌宠模式 / where the panel shows ----
  if (layout() === "pet") {
    petMode = createPetMode({
      world, panel: $(".panel"), compose, selectTab, backdrop, scale: () => prefs.get().petScale,
      setDocHost: (doc) => { setSheetDoc(doc); setToastDoc(doc); },
    });
    petMode.start();
  } else placeWindow();
  view.composeBtn.hidden = !petMode || !can.compose;
  view.composeBtn.onclick = () => showPanel("compose", { compact: true });
  /** The panel at a tab: its own small window in 桌宠模式 (compact = just the 传话 box), else the tab here. */
  function showPanel(t, { compact = false } = {}) {
    t = shownTab(t);
    if (t !== "compose") compact = false;   // the small window is only the 传话 box
    if (petMode) return petMode.openPanel(t, { compact });
    selectTab(t);
    if (t === "compose") compose.focus();
  }

  // ---- PiP ----
  const pip = createPip({
    world, worldHome: view.worldHost, compose, composeHome: panes.compose, backdrop, paired: can.compose,
    onHeart: () => act("heart"),
    eyeLabel: () => eyedrops.titleBit(),
    onEye: () => {
      const slot = eyedrops.showing();
      if (slot) eyedrops.markDone(slot);
      else world.bubble({ header: "👁️💧 眼药水", line: eyedrops.settings().enabled ? `今天 ${eyedrops.progress().done}/${eyedrops.progress().total}` : "眼药水提醒没开", tag: "eye-peek", autoHide: 3000, sound: null });
    },
    onDoc: (doc) => { watchInput(doc); sound.unlock(doc); },
    onState: (open) => { document.body.classList.toggle("pip-open", open); renderStrip(); view.pinBtn.setAttribute("aria-pressed", String(open));
      $("#desk-pip-title").textContent = open ? "收回置顶小窗" : "置顶小窗"; placeInsets(); },
  });
  const pipAvailable = (pipSupported() && !isPhone()) || DEV === "pip";   // no 置顶小窗 on phones
  view.pinBtn.hidden = !pipAvailable;
  function togglePip() {
    if (pip.isOpen()) pip.close();
    else if (DEV === "pip") pip.openSim($("#pip-sim-host"));
    else pip.open().catch((e) => { console.warn(e); toast("小窗没打开：要在 Chrome 116 以上点按钮打开"); });
  }
  view.pinBtn.onclick = togglePip;

  // ---- 桌宠小窗 (a Chrome popup; js/ui/petpopup.js) ----
  // In a normal tab (the panel layout) the landing shows two big buttons; opening the popup hands everything over.
  const canPopup = !petMode && !isPhone() && popupSupported();
  view.desk.hidden = !canPopup;
  if (canPopup) {
    onPetOpened(() => location.reload());   // the popup took the pet: this tab steps aside (parked page)
    const again = () => store.get("petPopup", false) === true;   // Chrome was quit with the pet out
    const renderDesk = () => {
      $("#desk-again").hidden = !again();
      $("#popup-title").textContent = again() ? "再打开桌宠小窗" : "打开桌宠小窗";
      $("#desk-pip").hidden = !pipAvailable;
      // Installing is the best pet (桌宠模式 in its own window); a suggestion, dismissable like any 待设置 item.
      const dismissed = (store.get("setupTodoDismissed", []) || []).includes("install");
      $("#desk-install").hidden = dismissed;
      $("#install-btn").textContent = canInstall() ? "安装" : "怎么装？";
    };
    $("#install-btn").onclick = async () => {
      if (!(await promptInstall())) openSheet({ icon: "🍊", title: "装成桌宠 App", subtitle: "装好后噜噜就有自己的小窗口",
        body: [h("p", installHow()), h("p.muted.small", "不想装也没关系：「打开桌宠小窗」差不多，只是窗口上面多一条细细的地址栏。")] });
      renderDesk();
    };
    onInstallable(() => renderDesk());
    $("#popup-btn").onclick = () => {
      if (!openPetPopup({ scale: prefs.get().petScale })) toast("Chrome 拦住了小窗：点地址栏右边的图标 →「始终允许」，再点一次", 6000);
    };
    $("#desk-pip").onclick = togglePip;
    $("#desk-nope").onclick = () => { store.set("petPopup", false); renderDesk(); };
    renderDesk();
  }
  /** In the popup: 「回到网页」 closes it; the tab that opened it (if still there) takes over. */
  function backToTab() {
    store.set("petPopup", false);
    try { if (window.opener && !window.opener.closed) window.opener.focus(); } catch { /* ignore */ }
    window.close();
  }
  /** Bubbles keep clear of 📌 / 🍊 (top-right of the world); in the PiP window there are no corner buttons. */
  function placeInsets() {
    if (petMode) return world.setInsets({});   // the hover buttons fade away; the small window needs all its room
    const tools = view.worldFrame.querySelector(".world-tools");
    const f = view.worldHost.getBoundingClientRect(), t = tools.getBoundingClientRect();
    if (pip.isOpen() || !t.width || !f.width) return world.setInsets({});
    world.setInsets({ top: Math.ceil(t.bottom - f.top + 4), right: Math.ceil(f.right - t.left + 4) });
  }
  window.addEventListener("resize", placeInsets);
  view.menuBtn.onclick = () => orangeMenu({ anchor: view.menuBtn });
  $("#title-menu-btn").onclick = (e) => orangeMenu({ anchor: e.currentTarget });   // window-controls-overlay title area

  // ---- sending ----
  // Like the Mac's send(): with the pet on screen and the database reachable, TA's presence is read fresh first
  // (1.5 s at most) so a TA who just quit is seen as away and the pet bounces. Sends stay in order.
  let sendChain = Promise.resolve();
  function send(partial) {
    const fresh = worldVisible() && state.connected;
    if (!fresh) { dispatchSend(partial); return; }
    sendChain = sendChain.then(async () => {
      try {
        await Promise.race([channel.peekPartner?.(), new Promise((r) => setTimeout(r, PRESENCE_CHECK_MS))]);
      } catch { /* go by what we know */ }
      dispatchSend(partial);
    });
  }

  function dispatchSend(partial) {
    let msg;
    if (partial.kind === "text") msg = build.text(partial.text, me);
    else if (partial.kind === "sticker") msg = build.sticker(partial.stickerId, partial.label, me);
    else if (partial.kind === "poke") msg = build.poke(me);
    else if (partial.kind === "visit") msg = build.visit(me);
    else if (partial.kind === "remind") msg = build.remind(partial.remind, me);
    if (!msg) return;
    // Like the Mac's dispatchSend: the world decides the trip (deliver / bounce / meeting / cooldown) and sets
    // msg.trip synchronously ("deliver" | "local" | null = don't send); the message goes out right after.
    const V = v2.visits;
    const pd = partnerDnd(), pf = !pd && partnerFocus();
    const visible = worldVisible();
    const verdict = {
      visible, reachable: state.online && state.connected && !pd && !pf,
      partnerDND: !!pd, partnerFocus: !!pf, notPaired: !everSeen(), bounceLine: pd ? v2.dnd.bounceLine(pd) : null,
    };
    const trip = world.goDeliver(msg, verdict);
    trip.catch(() => {});
    if (msg.trip == null) {
      if (!visible) toast(V.OFFLINE_LINE, 3000);
      return;
    }
    try {
      const sent = channel.send(msg, { trip: msg.trip });
      history.add([sent]);
    } catch (e) {
      console.error(e);
      toast("没发出去，等会儿再试试");
      return;
    }
    if (visible) return;
    // No pet on screen to run: a line instead.
    if (!everSeen()) toast(V.sendsWhenOffline(msg.kind) ? V.NOT_PAIRED_QUEUED_LINE : V.NOT_PAIRED_LINE, 3000);
    else if (pd) toast(v2.dnd.bounceLine(pd), 3000);
    else if (pf) toast(V.FOCUS_BOUNCE_LINE, 3000);
    else if (!state.online) toast(V.OFFLINE_QUEUED_LINE, 3000);
    else toast(partial.kind === "poke" ? "❤️ 送出去啦" : "发出去啦 ✓", 2000);
  }

  function act(kind) {
    if (!can.channel) return;   // 一个人用: nobody to send to (the Windows tray / PiP don't offer these then)
    if (kind === "heart") return send({ kind: "poke" });
    if (kind === "water" || kind === "stand") return send({ kind: "remind", remind: kind });
    if (kind === "visit") {
      if (Date.now() - state.lastVisit < VISIT_COOLDOWN_MS) return toast("刚去过啦，歇一会儿再去");
      state.lastVisit = Date.now();
      return send({ kind: "visit" });
    }
    if (kind === "peek") return peek();
  }

  // The Windows / Linux tray's 「💬 意见反馈…」: the panel at 设置 with the feedback sheet over it.
  window.__luluOpenFeedback = () => { showPanel("settings"); openFeedback({ version: () => version }); };
  // v0.30 👗 造型衣橱: 🍊 menu, 设置 →「我」, and the Windows / Linux tray's 「👗 造型衣橱…」 (the panel at 设置 under it).
  const wardrobe = () => { if (petMode) showPanel("settings"); openWardrobe({ outfits }); };
  window.__luluOpenWardrobe = () => { showPanel("settings"); openWardrobe({ outfits }); };
  window.__luluAct = act;   // the Windows tray's 去找 TA / 偷看 TA call this before any menu has ever been opened
  /** 偷看: one fresh GET of TA's presence, then a 9 s cloud (the world says 「还看不到 TA」 / 「TA 正在你这儿呢」 itself). */
  async function peek() {
    if (worldVisible()) toast(v2.think.PEEK_CHECKING_TOAST, 1500);   // the press is acknowledged at once (the read can take a moment)
    let p = state.partner;
    try { p = (await channel.peekPartner?.()) ?? p; } catch { /* use what we have */ }
    if (!worldVisible()) return toast(everSeen() ? "把宠物放出来才能偷看哦" : v2.think.PEEK_NEVER_SEEN_TOAST);
    world.peek(partnerScene(p, "peek"));
  }

  /** What the 想 TA / 偷看 cloud draws (world/think.js scene). */
  function partnerScene(p = state.partner, reason = "idle") {
    const look = partnerLook();
    const online = state.online && !!p;
    const snap = withCondition(snapshotFor(p?.place));
    const now = Date.now();
    const dnd = online && dndActive(p?.dnd, now) ? p.dnd : null;
    return {
      character: look.character, outfit: outfitOf(look.character, p?.outfit),
      // offline: the pet is drawn dozing (like the Mac's think bubble for an absent partner)
      pose: !online ? "doze" : dnd ? "dnd" : (p?.pose ?? "idle"),
      dndSign: dnd ? v2.pose.dndSign(dnd) : null,
      bar: reason === "peek" ? v2.think.peekBarText(online, p?.place ?? null, snap, now) : v2.think.barText(reason, p?.place ?? null, snap, now),
      flourish: v2.think.flourish(snap),
      everSeen: everSeen(),
    };
  }
  const withCondition = (snap) => (snap ? { ...snap, condition: snap.condition ?? null } : null);

  function reply(msg, answer, late = false) {
    const kind = msg.remind === "stand" ? "stand" : "water";
    const key = msgKey(msg);
    try {
      const sent = channel.send(build.reply(kind, answer, me, key, late));
      history.add([sent]);
    } catch (e) {
      console.error(e);
      toast("没发出去，等会儿再试试");
      return;
    }
    pendingReminds.delete(key);
    store.set("answeredReminds", [...(store.get("answeredReminds", []) || []), key].slice(-50));
    notify.closeFor("msg-" + key);
    away.resolved(key);
    world.closeBubble(key);
    if (answer === "later") reminders.partnerSnoozed(kind, key);
    else if (!late) reminders.partnerDone(kind);
  }

  function markRead(msg) {
    try { channel.markRead(msg); } catch (e) { console.error(e); }
    state.unread.delete(msgKey(msg));
    notify.closeFor("msg-" + msgKey(msg));
    renderTitle();
  }

  // ---- my reminders / pomodoro bubbles ----
  function showOwnReminder(kind, { partnerAck } = {}) {
    const copy = reminders.copy(kind);
    const header = kind === "water" ? "💧 喝水" : "🧍 站立";
    const line = partnerAck ? `${taName()}刚才叫你${kind === "water" ? "喝水" : "起来动动"}，现在去吧～` : copy.title;
    const done = () => {
      const ack = reminders.done(kind);
      notify.closeFor("own-" + kind);
      if (ack) reply({ id: ack, remind: kind }, "now", true);
    };
    const later = () => { reminders.snooze(kind); notify.closeFor("own-" + kind); };
    world.playTool(kind);
    world.bubble({ header, line, tag: "own-" + kind, replace: true, urgent: true, sound: "remind",
      buttons: [{ title: copy.comply + " ✓", primary: true }, { title: copy.snooze }] })
      .then((i) => { if (i === 0) done(); else if (i === 1) later(); });
    notify.notify("own-remind", { title: line, body: `「${copy.snooze}」10 分钟后再提醒`, remind: kind, comply: copy.comply });
    ownHandlers[kind] = { done, later };
  }
  const ownHandlers = {};

  function showCustomReminder(rem, occ) {
    if (!world) return;
    world.bubble({ header: "⏰ 自定义提醒", line: rem.title, tag: "custom-" + rem.id, replace: true, urgent: true, sound: "remind",
      buttons: [{ title: "完成了", primary: true }, { title: "等会儿" }] })
      .then((i) => { if (i === 0) custom.done(rem.id); else if (i === 1) custom.snooze(rem.id); });
    notify.notify("own-remind", { title: `⏰ ${rem.title}`, body: "「等会儿」10 分钟后再提醒", remind: "custom:" + rem.id, comply: "完成了", slot: String(occ) });
    refreshUi();
  }

  function pomodoroEvent(e) {
    if (!world) return;
    if (e.type === "focusDone") {
      const text = e.breakMinutes >= 1 ? `专注完成！休息 ${e.breakMinutes} 分钟吧` : "专注完成！休息一下吧";
      world.playTool("breakTime");
      world.bubble({ header: "🍅 番茄钟", line: text, tag: "pomodoro", replace: true, urgent: true, autoHide: 8000, sound: "pomodoro" });
      notify.notify("pomodoro", { title: "🍅 番茄钟", body: text });
    } else {
      world.playTool("breakTime");
      world.bubble({ header: "🍅 番茄钟", line: "休息好啦，开始下一个番茄？", tag: "pomodoro", replace: true, urgent: true, sound: "pomodoro",
        buttons: [{ title: "开始", primary: true }, { title: "先不了" }] })
        .then((i) => { if (i === 0) pomodoro.start(); });
      notify.notify("pomodoro", { title: "🍅 番茄钟", body: "休息好啦，开始下一个番茄？" });
    }
  }

  // ---- 隐藏 (the world folds into one line; spec §4.3) ----
  let hideTimer = null;
  function hideFor(ms) {
    state.hiddenUntil = Date.now() + ms;
    if (hideTimer != null) scheduler.clearTimeout(hideTimer);
    hideTimer = scheduler.setTimeout(unhide, ms);
    renderMood(); publishLook(); renderStrip();
  }
  function unhide() {
    if (!state.hiddenUntil) return;
    state.hiddenUntil = 0;
    if (hideTimer != null) scheduler.clearTimeout(hideTimer);
    hideTimer = null;
    renderMood(); publishLook(); renderStrip();
    flushHeld("hidden");
  }
  const worldVisible = () => !state.hiddenUntil && (pip.isOpen() || !document.hidden);

  function renderStrip() {
    const hidden = !!state.hiddenUntil;
    view.worldFrame.classList.toggle("folded", hidden || pip.isOpen());
    if (hidden) {
      setChildren(view.strip, h("span", `${nameOf(myCharacter())}藏起来了 · ${hhmm(state.hiddenUntil)} 自动出来`), h("button.link", { type: "button", onclick: unhide }, "现在出来"));
    } else if (pip.isOpen()) {
      setChildren(view.strip, h("span", `${nameOf(myCharacter())}在置顶小窗里`), h("button.link", { type: "button", onclick: () => pip.close() }, "收回来"));
    }
    view.strip.hidden = !hidden && !pip.isOpen();
  }

  // ---- held partner messages (勿扰 / 专注 / 隐藏) ----
  function holdReason() {
    if (dnd.isOn()) return "dnd";
    if (pomodoro.focusing()) return "focus";
    if (state.hiddenUntil) return "hidden";
    return null;
  }
  function flushHeld(kind) {
    if (!started) return;
    const msgs = state.held[kind];
    state.held[kind] = [];
    if (!msgs.length) return;
    const next = holdReason();
    if (next) { state.held[next].push(...msgs); return; }
    world.card(kind, msgs);
  }

  // ---- look / mood / presence ----
  function applyLook() { if (!started) return;
    const x = store.get("petX", null);
    // 桌宠模式: the pet stands in the middle (the window widens evenly for visits, so it doesn't jump)
    world.setMe({ character: myCharacter(), outfit: outfits.current(), scale: prefs.get().petScale, seat: me, x: petMode ? 0.5 : Number.isFinite(x) ? x : undefined });
  }
  function renderMood() { if (!started) return;
    const d = dnd.status();
    world.setMood({ dnd: d ? { ...d, sign: dnd.sign() } : null, focus: pomodoro.focusing(),
      pomodoroLabel: pomodoro.focusing() ? `🍅 ${pomodoro.minutesLeft()}` : null, hidden: !!state.hiddenUntil });
  }
  function publishLook() { if (!started) return;
    // The world derives its pose (PetPose.derive) from the mood it was given; this only guards the order of updates.
    const pose = state.hiddenUntil ? "hidden" : dnd.isOn() ? "dnd" : pomodoro.focusing() ? "focus" : state.worldPose;
    channel.setLook?.({ outfit: outfits.yielding() ? undefined : outfits.current(), pose });
    channel.setDnd?.(dnd.status());
    channel.setFocus?.(pomodoro.focus());
    group.setLook(groupLook());
  }
  setInterval(renderMood, 60_000);   // the 🍅 minutes under the pet

  function applyPrefs({ preview } = {}) {
    const p = prefs.get();
    sound.setPrefs(p.sound);
    applyLook();
    petMode?.fit();
    if (preview && p.sound.on) sound.play("click", { preview: true });
  }

  // ---- title / badge / ui refresh ----
  function renderTitle() { if (!started) return;
    const n = state.unread.size;
    const eye = eyedrops.titleBit();
    document.title = `${n ? `(${n}) ` : ""}噜噜${eye ? " · " + eye : ""}`;
    notify.setBadge(n);
    pip.refresh();
  }
  function refreshUi() { if (!started) return;
    renderTitle();
    tools.render();
    settings.render();
    refreshWardrobe();
    yieldNote.hidden = !(state.yielding && state.connected && (dnd.isOn() || pomodoro.focusing()));
  }

  function renderPartner() {
    if (!can.partnerLine) { view.ta.textContent = ""; return; }   // 一个人用: no TA
    const now = Date.now();
    // Before the first presence read, "还没上线过" would be a false alarm.
    const b = state.partnerKnown ? partnerBadge(state.partner, state.online, now, state.link) : { dot: "⏳", text: "看看 TA 在不在…" };
    view.ta.textContent = `${taName()} · ${b.dot} ${b.text}`;
    compose.setPartner(taName(), partnerNote(state.partner, state.online, now));
    compose.setPolicy(intimate(), friendFirst());
    weather.set(
      { place: state.mine?.place, avatar: myCharacter() === "lumei" ? "🎀" : "🍊" },
      { place: state.partner?.place, badge: b, avatar: partnerLook().character === "lumei" ? "🎀" : "🍊" });
  }
  setInterval(renderPartner, 60_000);

  // ---- 🍊 menu ----
  function orangeMenu({ anchor, x, y, doc } = {}) {
    const items = () => {
      const s = reminders.settings();
      const b = state.partnerKnown ? partnerBadge(state.partner, state.online, Date.now(), state.link) : { dot: "⏳", text: "看看 TA 在不在…" };
      const ps = pomodoro.state();
      const p = prefs.get();
      const dndOn = dnd.isOn();
      const yieldHint = outfits.yielding() ? "家里的 Mac 在线，造型跟着 Mac" : null;
      return [
        can.partnerLine ? { note: `${taName()}：${b.dot} ${b.text}` } : null,
        dndOn ? { note: dnd.statusLine() } : null,
        pomodoro.state().phase !== "idle" ? { note: `🍅 ${pomodoro.stateLine()}` } : null,
        can.partnerLine || dndOn || pomodoro.state().phase !== "idle" ? { separator: true } : null,
        can.compose ? { label: "传话…", onClick: () => showPanel("compose", { compact: true }) } : null,
        petMode ? { label: "打开面板…", onClick: () => showPanel(tab) } : null,
        can.visit ? { label: "去找TA 🏃", onClick: () => act("visit"), disabled: !state.online } : null,
        can.peek ? { label: "偷看 TA 👀", onClick: () => act("peek") } : null,
        can.compose || petMode ? { separator: true } : null,
        { label: dndOn ? "勿扰模式（开）" : "勿扰模式", submenu: [
          dndOn ? { label: dnd.offTitle(), onClick: () => dnd.turnOff() } : null,
          { header: "心情" },
          ...dnd.moods.map((m) => ({ label: m.title, checked: dnd.mood() === m.id, radio: true, keepOpen: true, onClick: () => dnd.setMood(m.id) })),
          { header: "开启" },
          ...dnd.durations.map((d) => ({ label: d.title, onClick: () => dnd.turnOn(d.id) })),
        ] },
        { label: ps.phase === "idle" ? "番茄钟" : `番茄钟（${ps.phase === "focus" ? "专注中" : "休息中"}）`, submenu: [
          { note: pomodoro.stateLine() },
          { label: ps.phase === "focus" ? "重新开始专注" : "开始专注", onClick: () => pomodoro.start() },
          ps.phase !== "idle" ? { label: pomodoro.isPaused() ? "继续" : "暂停", onClick: () => pomodoro.pauseResume() } : null,
          ps.phase === "shortBreak" || ps.phase === "longBreak" ? { label: "跳过休息", onClick: () => pomodoro.skipBreak() } : null,
          ps.phase !== "idle" ? { label: "结束", onClick: () => pomodoro.stop() } : null,
        ] },
        { label: "提醒", submenu: [
          { label: "喝水提醒 💧", checked: s.waterEnabled, keepOpen: true, onClick: () => reminders.update({ ...s, waterEnabled: !s.waterEnabled }) },
          { label: "站立提醒 🧍", checked: s.standEnabled, keepOpen: true, onClick: () => reminders.update({ ...s, standEnabled: !s.standEnabled }) },
          { label: eyedrops.settings().enabled ? `眼药水 ${eyedrops.titleBit()}` : "眼药水 👁️", checked: eyedrops.settings().enabled, onClick: () => showPanel("tools") },
          { note: `今天喝了 ${reminders.cups()} 杯` },
        ] },
        { separator: true },
        { label: "造型衣橱 👗…", hint: outfits.label(), onClick: () => wardrobe() },
        { label: "换个造型", disabled: outfits.yielding(), title: yieldHint, onClick: () => outfits.change() },
        { label: "换回上一个", disabled: !outfits.canGoBack(), onClick: () => outfits.back() },
        { label: "选择造型", disabled: outfits.yielding(), submenu: v2.outfits.outfitMenu(outfits.list(), outfits.current(), (id) => outfits.choose(id)) },
        { label: "固定这套造型", checked: outfits.isPinned(), disabled: outfits.yielding(), onClick: () => outfits.togglePin() },
        yieldHint ? { note: yieldHint } : null,
        { separator: true },
        { label: "大小", submenu: SIZES.map((z) => ({ label: z.label, checked: Math.abs(p.petScale - z.value) < 0.01, radio: true, keepOpen: true, onClick: () => { prefs.set({ petScale: z.value }); applyPrefs(); } })) },
        { label: "声音", hint: p.sound.on ? "开" : "关", submenu: [
          { label: "开", checked: p.sound.on, radio: true, keepOpen: true, onClick: () => { prefs.set({ sound: { on: true } }); applyPrefs(); settings.render(); } },
          { label: "关", checked: !p.sound.on, radio: true, keepOpen: true, onClick: () => { prefs.set({ sound: { on: false } }); applyPrefs(); settings.render(); } },
          { header: "音量" },
          ...VOLUMES.map((v) => ({ label: v.label, checked: p.sound.volume === v.value, radio: true, keepOpen: true, onClick: () => { prefs.set({ sound: { volume: v.value } }); applyPrefs({ preview: true }); } })),
          { label: "背景音乐", checked: p.sound.bgm, keepOpen: true, onClick: () => { prefs.set({ sound: { bgm: !p.sound.bgm } }); applyPrefs(); } },
        ] },
        state.hiddenUntil ? { label: `显示${nameOf(myCharacter())}（${hhmm(state.hiddenUntil)} 自动出现）`, onClick: unhide }
          : { label: "隐藏", submenu: HIDE_FOR.map((x) => ({ label: x.label, onClick: () => hideFor(x.ms) })) },
        pipAvailable ? { label: pip.isOpen() ? "收回置顶小窗" : "置顶小窗 📌", onClick: togglePip } : null,
        canPopup ? { label: "打开桌宠小窗 🪟", onClick: () => $("#popup-btn").click() } : null,
        isPetPopup() ? { label: "收回到网页", onClick: backToTab } : null,
        { separator: true },
        { label: "设置…", onClick: () => showPanel("settings") },
        !isPhone() && can.minimal ? { label: "极简模式（适合上班）", onClick: () => switchMode(true) } : null,
        { label: todoCount ? `待设置（${todoCount}）` : "待设置", onClick: () => { if (petMode) showPanel("settings"); openTodos(todoCtx, setTodoCount); } },
        { label: "更新日志…", onClick: () => { if (petMode) showPanel("settings"); openChangelog(version); } },
      ];
    };
    const m = openMenu(items, { anchor, x, y, doc: doc || pip.doc() || document });
    menuRefresh = m.refresh;
  }
  let menuRefresh = null;
  view.worldFrame.addEventListener("contextmenu", (e) => { if (!e.defaultPrevented) { e.preventDefault(); orangeMenu({ x: e.clientX, y: e.clientY }); } });

  // ---- channel events ----
  const on = (type, fn) => channel.addEventListener(type, (e) => { try { fn(e.detail || {}); } catch (err) { console.error(err); } });
  // 桌宠 window: the pill shows the short form under 💬 / 🍊; a tap shows the whole sentence (again: short).
  view.conn.addEventListener("click", () => { if (document.body.classList.contains("pet-mode")) view.conn.classList.toggle("open"); });
  on("connection", ({ state: s, reason, trouble }) => {
    const hosted = !!channel.isHosted;
    const line = connectionLine(s, reason, { trouble, hosted });
    setChildren(view.conn, connChildren(s === "connected" ? null : line, h));   // 桌宠 window: the short form (CSS)
    if (s === "connected") view.conn.classList.remove("open");
    view.conn.title = line.text;
    view.conn.dataset.tone = line.tone;
    state.connected = s === "connected" || s === "polling";
    // v0.26: while we can't reach the server, TA's badge (panel, 🍊, Windows tray) says so instead of a stale 🟢 在线.
    const linkWas = state.link;
    state.link = linkFor(s, trouble, hosted, state.link);
    if (linkWas !== state.link) renderPartner();
    const elsewhere = s === "elsewhere";
    // The pet popup waits a moment for the tab that opened it to step aside; it keeps showing the pet meanwhile.
    view.blocked.hidden = !elsewhere || isPetPopup();
    view.main.hidden = elsewhere && !isPetPopup();
    refreshUi();
  });
  const blindSeat = watchBlindSeat(config);   // a seat picked while the seats could not be read: checked once
  on("mySeat", ({ presence, yielding, identity }) => {
    blindSeat.mySeat(presence);
    state.mine = presence || null;
    state.yielding = !!yielding;
    if (identity) state.identity = identity;
    outfits.setSeat({ character: myCharacter(), yielding: state.yielding, outfit: state.mine?.outfit ?? state.identity?.outfit });
    applyLook();
    publishLook();
    renderPartner();
    refreshUi();
  });
  on("partner", ({ presence, online }) => {
    state.partnerKnown = true;
    state.partner = presence || null;
    blindSeat.partner(presence);
    noteHostedPartner(config, presence);   // 噜噜中转: TA's Mac too old for the hosted protocol → one toast
    state.online = !!online;
    if (state.wasOnline === false && state.online) world.cheer();
    state.wasOnline = state.online;
    renderPartner();
  });
  on("backlog", ({ msgs }) => {
    const all = msgs || [];
    history.add(all);
    const theirs = all.filter((m) => m.from !== me);
    for (const k of store.get("answeredReminds", []) || []) away.resolved(k);
    for (const m of theirs) {
      if (m.kind === "remind" && !m.ackOf) pendingReminds.set(msgKey(m), m);
      state.unread.add(msgKey(m));
    }
    if (theirs.length) away.add(theirs);
    renderTitle();
  });
  on("folded", ({ count }) => { if (count > 0) away.fold(count); });
  // v0.26: a message that did not go out (quick tries used up / the relay holding us / refused) is marked in 传话 and
  // 记录 with 「没发出去 · 重发」 (+ the helper the first time); it is never sent later by itself.
  on("sendFailed", ({ msg, trouble }) => {
    if (!msg) return;
    unsentSlot.note(msg.id, trouble ?? null, !!channel.isHosted);
    renderUnsent();
  });
  on("sendOk", ({ id }) => { unsentSlot.drop(id); renderUnsent(); });
  on("unsent", ({ id }) => { unsentSlot.drop(id); history.remove([id]); renderUnsent(); });
  function renderUnsent() {
    compose.setUnsent((channel.unsent ?? []).map((msg) => ({ msg, help: unsentSlot.forId(msg.id) })), resendUnsent);
    history.refresh();
  }
  /** 「重发」: a new copy goes out now (the old line leaves the record). */
  function resendUnsent(id) {
    const sent = channel.resend?.(id);
    if (sent) history.add([sent], { toBottom: true });
    renderUnsent();
  }
  if (can.channel) renderUnsent();   // what did not go out before this page was (re)loaded
  on("own", ({ msg }) => {
    if (!msg) return;
    history.add([msg]);
    if (msg.kind === "sticker" && msg.stickerId) compose.countSent(msg.stickerId, msg.id);
    if (decodeReply(msg) && typeof msg.ackOf === "string") {
      pendingReminds.delete(msg.ackOf);
      away.resolved(msg.ackOf);
      world.closeBubble(msg.ackOf);
    }
  });
  on("message", ({ msg, live }) => {
    if (!msg || msg.from === me || live === false) return;
    history.add([msg]);
    const key = msgKey(msg);
    if (msg.kind === "remind" && !msg.ackOf) pendingReminds.set(key, msg);
    state.unread.add(key);
    renderTitle();
    const hold = holdReason();
    if (hold) { state.held[hold].push(msg); return; }
    world.incoming(msg, { live: true });
    notifyIncoming(msg);
  });

  function notifyIncoming(msg) {
    if (!document.hidden || pip.isOpen()) return;    // the pet is on screen already
    const name = taName();
    const d = describe(msg);
    const key = msgKey(msg);
    if (decodeReply(msg)) return notify.notify("message", { title: name, body: d.line, key });
    if (d.remind) return notify.notify("partner-remind", { title: `${name}说：`, body: d.line, key, remind: d.remind });
    let body = d.line;
    if (msg.kind === "sticker") body = `［表情］${stickerById(msg.stickerId)?.label ?? ""}`;
    if (body.length > 80) body = body.slice(0, 79) + "…";
    notify.notify("message", { title: msg.kind === "text" ? `${name}说：` : name, body, key });
  }

  // ---- notification buttons ----
  function handleAction({ action, data }) {
    if (!data) return;
    // Windows: a click on TA's message opens 传话, like the tray's 「打开传话」 (the main process has already brought a
    // hidden pet back; a reminder's bubble with its buttons is on the pet). In a browser the click just focused this tab.
    if (action === "open") {
      if (desktopBridge && data.kind === "message" && can.compose) showPanel("compose", { compact: true });
      return;
    }
    if (data.kind === "eyedrops") {
      const slot = typeof data.slot === "string" ? data.slot : eyedrops.showing();
      if (action === "done" && slot) eyedrops.markDone(slot);
      else if (action === "later" || action === "close") eyedrops.later();
      return;
    }
    if (data.kind === "own-remind" && typeof data.remind === "string" && data.remind.startsWith("custom:")) {
      const id = data.remind.slice(7);
      world.closeBubble("custom-" + id);
      if (action === "done" || action === "close") custom.done(id);
      else if (action === "later") custom.snooze(id);
      return;
    }
    if (data.kind === "own-remind" && (data.remind === "water" || data.remind === "stand")) {
      const hnd = ownHandlers[data.remind];
      world.closeBubble("own-" + data.remind);
      if (action === "done" || action === "close") (hnd?.done ?? (() => reminders.done(data.remind)))();
      else if (action === "later") (hnd?.later ?? (() => reminders.snooze(data.remind)))();
      return;
    }
    if (data.kind === "partner-remind" && (action === "now" || action === "later") && typeof data.key === "string") {
      const msg = pendingReminds.get(data.key) || { id: data.key, remind: data.remind };
      reply(msg, action);
      if (msg.ts) markRead(msg);
    }
  }
  notify.onAction(handleAction);
  onActiveChange(() => {});

  // ---- go ----
  started = true;
  applyLook();
  renderMood();
  renderPartner();
  renderStrip();
  placeInsets();
  refreshUi();
  countTodos();
  document.addEventListener("visibilitychange", () => { if (!document.hidden) countTodos(); });
  Promise.resolve(channel.start()).catch((e) => {
    console.error(e);
    const text = "未连接：" + (e?.message || "出错了");
    setChildren(view.conn, connChildren({ text, short: "⚠️ 未连接" }, h));
    view.conn.title = text;
    view.conn.dataset.tone = "bad";
  });
  const pendingAction = await notify.takePending();
  if (pendingAction) handleAction(pendingAction);
  whatsNew(version, (seen) => {
    if (!petMode) return openChangelog(version, seen);
    // 桌宠模式: no room for a sheet here, and a new window needs a click — the pet says it instead
    world.bubble({ header: "🆕 网页版更新了", line: "看看这次改了什么？", tag: "whats-new", sound: null,
      buttons: [{ title: "看看", primary: true }, { title: "知道了" }] })
      .then((i) => { if (i === 0) { showPanel("settings"); openChangelog(version, seen); } });
  });
  const looks = () => [{ character: myCharacter(), outfit: outfits.current() }, ...(solo ? [] : [partnerLook()])];
  setTimeout(() => { if (navigator.serviceWorker?.controller) prefetch(prefetchList(looks()), { background: true }); }, 8000);

  if (DEV) {
    window.__lulu = { world, compose, pip, away, reminders, channel, eyedrops, custom, pomodoro, dnd, outfits, history, selectTab, orangeMenu, hideFor, state, closeMenu, menu: () => menuRefresh,
      backdrop, petMode, showPanel };
    if (DEV === "pip") {
      document.head.append(h("link", { rel: "stylesheet", href: "css/pip.css" }));
      pip.openSim($("#pip-sim-host"));
    }
  }
  return new Promise(() => {});   // keep the leader lock
}

main();
