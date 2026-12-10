// 一个人用 on the web / Windows (no pair; core/solo.js): the stored config, which tabs and pair features exist, the
// first-run page's storage, the stand-in channel, and how app.js / the first-run page / the Windows renderer use them.
// Paired configs must load and behave exactly as before.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { validateConfig, storedConfig, parseStoredConfig } from "../js/core/config.js";
import { isSolo, tabsFor, tabFor, pairFeatures, saveSolo, SoloChannel, ALL_TABS, SOLO_TABS } from "../js/core/solo.js";

const src = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const SELF = { databaseURL: "http://127.0.0.1:9000", pairCode: "ABCDEFGHJKLMNPQRSTUVWXYZ", seat: "lumei" };
const HOSTED = { server: "hosted", pairCode: "R1" + "ABCDEFGHJKLMNPQRSTUVWXYZ", seat: "lulu" };
const relayURL = () => "http://127.0.0.1:9001";

test("config: solo is stored as {server, character}; seat = character; bad characters are no config", () => {
  const v = validateConfig({ server: "solo", character: "lumei" }, { relayURL });
  assert.deepEqual(v, { ok: true, config: { server: "solo", character: "lumei", seat: "lumei" } });
  assert.deepEqual(storedConfig(v.config), { server: "solo", character: "lumei" }, "no seat / code / URL in storage");
  assert.deepEqual(parseStoredConfig(JSON.stringify({ server: "solo", character: "lulu" })), { server: "solo", character: "lulu", seat: "lulu" });
  for (const bad of [{ server: "solo" }, { server: "solo", character: "cat" }, { server: "solo", character: null }]) {
    assert.equal(validateConfig(bad).ok, false, JSON.stringify(bad));
  }
  // a solo config never carries pair data, even if someone wrote it there
  const extra = validateConfig({ server: "solo", character: "lulu", pairCode: SELF.pairCode, databaseURL: SELF.databaseURL }).config;
  assert.equal(extra.pairCode, undefined);
  assert.equal(extra.databaseURL, undefined);
});

test("config: existing stored pairs load exactly as before (self-hosted and 噜噜中转)", () => {
  assert.deepEqual(validateConfig(SELF), { ok: true, config: SELF });
  assert.deepEqual(storedConfig(validateConfig(SELF).config), SELF);
  const h = validateConfig(HOSTED, { relayURL });
  assert.deepEqual(h, { ok: true, config: { ...HOSTED, databaseURL: relayURL() } });
  assert.deepEqual(storedConfig(h.config), HOSTED);
  assert.equal(isSolo(SELF), false);
  assert.equal(isSolo(h.config), false);
  assert.equal(isSolo(null), false);
});

test("tabs and features: paired unchanged; solo = 客厅 · 小工具 · 设置, nothing that needs TA", () => {
  assert.deepEqual(tabsFor(SELF), ALL_TABS);
  assert.deepEqual(tabsFor(HOSTED), ALL_TABS);
  for (const t of ALL_TABS) assert.equal(tabFor(SELF, t), t, `paired keeps ${t}`);
  assert.equal(tabFor(SELF, "nope"), "compose");
  assert.ok(Object.values(pairFeatures(SELF)).every((v) => v === true), "paired: every pair feature");

  const solo = { server: "solo", character: "lulu", seat: "lulu" };
  assert.deepEqual(tabsFor(solo), SOLO_TABS);
  assert.deepEqual([...SOLO_TABS], ["lounge", "tools", "settings"]);
  assert.equal(tabFor(solo, "compose"), "tools", "传话 → 小工具 without a group");
  assert.equal(tabFor(solo, "history"), "tools");
  assert.equal(tabFor(solo, "compose", { inGroup: true }), "lounge", "…and → 客厅 in a group");
  assert.equal(tabFor(solo, null, { inGroup: true }), "lounge");
  for (const t of SOLO_TABS) assert.equal(tabFor(solo, t), t);
  const f = pairFeatures(solo);
  assert.ok(Object.values(f).every((v) => v === false), JSON.stringify(f));
  assert.ok(Object.isFrozen(f));
});

test("saveSolo: config, outfit (kept with other characters' picks), the tab to open", () => {
  const data = new Map([["outfitCurrent", { lulu: "bear" }], ["config", null]]);
  const store = { get: (k, d = null) => (data.has(k) ? data.get(k) : d), set: (k, v) => data.set(k, v) };
  saveSolo(store, { character: "lumei", outfit: "lace" });
  assert.deepEqual(data.get("config"), { server: "solo", character: "lumei" });
  assert.deepEqual(data.get("outfitCurrent"), { lulu: "bear", lumei: "lace" });
  assert.equal(data.get("panelTab"), "tools");
  assert.equal(data.get("openLoungeOnce"), false);
  saveSolo(store, { character: "lulu", joined: true });
  assert.equal(data.get("openLoungeOnce"), true, "joined: Windows opens the 客厅 window once after the reload");
  assert.deepEqual(data.get("outfitCurrent"), { lulu: "bear", lumei: "lace" }, "no outfit: untouched");
  assert.equal(data.get("panelTab"), "lounge", "joined a group: the 客厅 opens");
  data.set("outfitCurrent", ["junk"]);
  saveSolo(store, { character: "lulu", outfit: "classic" });
  assert.deepEqual(data.get("outfitCurrent"), { lulu: "classic" });
  assert.throws(() => saveSolo(store, { character: "cat" }));
  assert.deepEqual(parseStoredConfig(JSON.stringify(data.get("config"))), { server: "solo", character: "lulu", seat: "lulu" }, "what it stores loads");
});

test("SoloChannel: my seat once (not yielding, my character, mode solo), no network, no-ops", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error("no network in solo"); };
  try {
    const ch = new SoloChannel({ config: { server: "solo", character: "lumei", seat: "lumei" } });
    const seen = [];
    ch.addEventListener("mySeat", (e) => seen.push(e.detail));
    await ch.start();
    assert.deepEqual(seen, [{ presence: null, yielding: false, identity: { character: "lumei", mode: "solo" } }]);
    const m = { kind: "text", text: "x" };
    assert.equal(ch.send(m), m);
    assert.equal(await ch.peekPartner(), null);
    ch.markRead(m); ch.setLook({}); ch.setDnd(null); ch.setFocus(null); ch.stop();
    assert.equal(await ch.signOff(), false);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("app.js gates every pair feature on pairFeatures (and keeps the paired calls as they were)", () => {
  const app = src("../js/app.js");
  assert.match(app, /const channel = can\.channel \? createChannel\(\{ config, store: createStore\(\), deviceId: deviceId\(\),/);
  assert.match(app, /: new SoloChannel\(\{ config \}\);/);
  assert.match(app, /if \(can\.channel && DEV !== "fake"/, "device activity (push routing) only with a pair");
  assert.match(app, /sync: can\.toolsSync \? createToolsSync\(/, "眼药水 sync only with a pair");
  assert.match(app, /can\.history \? createHistoryTab\(/);
  assert.match(app, /can\.compose \? \{ label: "传话…"/);
  assert.match(app, /can\.visit \? \{ label: "去找TA 🏃"/);
  assert.match(app, /can\.peek \? \{ label: "偷看 TA 👀"/);
  assert.match(app, /can\.partnerLine \? \{ note:/);
  assert.match(app, /!isPhone\(\) && can\.minimal \? \{ label: "极简模式/);
  assert.match(app, /if \(!can\.channel\) return;/, "act(): the Windows tray / PiP can't send in solo");
  assert.match(app, /if \(!can\.partnerLine\) \{ view\.ta\.textContent = ""; return; \}/, "no TA line (the Windows tray reads it)");
  assert.match(app, /view\.composeBtn\.hidden = !petMode \|\| !can\.compose;/);
  assert.match(app, /paired: can\.compose/, "PiP without ❤️ / 💬");
  assert.match(app, /b\.hidden = !TABS_SHOWN\.includes\(b\.dataset\.tab\)/);
  assert.match(app, /t = shownTab\(t\);\s+tab = t;/, "selectTab maps 传话 / 记录 away in solo");
  assert.match(app, /let minimal = !solo && useMinimal\(/, "never 极简模式 in solo");
  // first run: both ways in, the pairing form first (as before)
  assert.match(app, /createSetup\(\{ current: null, seatsReader, heading: "和 TA 配对"/);
  assert.match(app, /createSoloSetup\(\{ onSave:/);
  assert.match(app, /"setup"\) === "solo" \? "solo" : "pair"/);
});

test("first-run page: not a `.setup` form (the Windows client rewrites those), saves through saveSolo, joins through the shared group helpers", () => {
  const s = src("../js/ui/solo-setup.js");
  assert.match(s, /h\("section\.solo-setup"/);
  assert.doesNotMatch(s, /section\.setup[".]/);
  assert.match(s, /saveSolo\(store, \{ character, outfit, joined \}\)/);
  const appSrc = src("../js/app.js");
  assert.match(appSrc, /if \(openLoungeOnce\) store\.set\("openLoungeOnce", false\);/, "the one-shot flag is taken once");
  assert.match(appSrc, /openLoungeOnce && group\.config && desktopBridge\?\.openLounge\) desktopBridge\.openLounge\(\{ focus: true \}\)/,
    "Windows: the 客厅 window opens after a first-run join");
  assert.match(s, /peekInvite\(inviteInput\.value, dbInput\.value\)/);
  assert.match(s, /joinInvite\(peeked, \{ \.\.\.profile, character, outfit \}, asSlot\)/);
  assert.match(s, /profileFields\(profile, \{ look: false \}\)/, "昵称 + 颜色 (character / outfit from the pickers above)");
  const g = src("../js/ui/lounge/group-feature.js");
  assert.match(g, /const c = await joinInvite\(joinState, draft\.profile, asSlot\);/, "settings 「加入一个群」 uses the same join");
  assert.match(g, /\.\.\.await peekInvite\(text\.value, db\.value\)/);
  const setup = src("../js/ui/setup.js");
  assert.match(setup, /if \(current\?\.server === "solo"\) current = null;/, "设置 → 连接 from solo = a fresh pairing form");
  const settings = src("../js/ui/settings-tab.js");
  assert.match(settings, /config\.server === "solo"[\s\S]*"和 TA 配对…"/);
});

test("Windows renderer: tells the tray it is solo, leaves 设置 →「我」 to the web in solo", () => {
  const w = src("../../windows/renderer/desktop-early.js");
  assert.match(w, /solo: isSoloConfig\(\),/);
  assert.match(w, /\?\.server === "solo"/);
  assert.match(w, /sec\.dataset\.winProfileAdded = "1";\s+\/\/[^\n]*\n\s+if \(isSoloConfig\(\)\) continue;/);
});
