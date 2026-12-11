// The Android app (android/): it reuses web/ in WebViews and gives the page a window.luluDesktop bridge with
// platform "android" (android/renderer/android-early.js). These pin what the web side does with that bridge, and that
// android/overrides.json only swaps modules for files with the same exports (like windows-overrides.test.mjs).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { groupDeviceId, isDesktopDevice, groupShouldWrite, GROUP_IN_USE_MS } from "../js/core/group-seat.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../..");
globalThis.location ??= new URL("http://127.0.0.1/");

const ANDROID = { isDesktop: true, platform: "android", groupDevicePrefix: "and-", version: "0.27.0" };
const WINDOWS = { isDesktop: true, version: "0.27.0" };

test("groups: Android is a desktop client with its own prefix; pairs keep web-", () => {
  assert.equal(groupDeviceId("web-abc", ANDROID), "and-abc");
  assert.equal(groupDeviceId("web-abc", WINDOWS), "win-abc", "Windows unchanged");
  assert.equal(groupDeviceId("web-abc", null), "web-abc", "browser unchanged");
  // only a three-letter prefix other than web- is taken; anything else falls back to Windows' win-
  assert.equal(groupDeviceId("web-abc", { isDesktop: true, groupDevicePrefix: "web-" }), "win-abc");
  assert.equal(groupDeviceId("web-abc", { isDesktop: true, groupDevicePrefix: "x" }), "win-abc");
  assert.equal(isDesktopDevice("and-abc"), true);
  // the seat rule treats it like the Mac / Windows: a desktop takes over from an idle web tab
  const now = 10_000_000;
  const tab = { device: "web-tab", lastSeen: now - 5_000, activeAt: now - GROUP_IN_USE_MS - 1 };
  assert.equal(groupShouldWrite({ holder: tab, myDevice: "and-abc", myActiveAt: 0, now }), true);
  assert.equal(groupShouldWrite({ holder: { ...tab, device: "and-abc" }, myDevice: "web-tab", myActiveAt: 0, now }), false,
    "an idle web tab does not take over from the phone");
});

test("settings: version line names the Android app", async () => {
  const { versionLine, keepAliveNote } = await import("../js/ui/settings-tab.js");
  assert.equal(versionLine("0.27.0", ANDROID), "Android 版 v0.27.0（实验版）");
  assert.equal(versionLine("0.27.0", { ...ANDROID, version: "" }), "Android 版（实验版）");
  assert.equal(versionLine("0.27.0", WINDOWS), "Windows 版 v0.27.0");
  assert.equal(keepAliveNote(ANDROID), null, "no Chrome keep-alive tip in the app");
});

test("客厅: in the tab on Android (no openLounge), its own window only where the bridge can open one", () => {
  const src = readFileSync(resolve(HERE, "../js/ui/lounge/group-feature.js"), "utf8");
  const m = src.match(/export const loungeInOwnWindow = \(desktop\) => (.+);/);
  assert.ok(m, "loungeInOwnWindow is exported");
  const loungeInOwnWindow = new Function("desktop", "return " + m[1]);
  assert.equal(loungeInOwnWindow(ANDROID), false);
  assert.equal(loungeInOwnWindow({ ...WINDOWS, openLounge() {} }), true);
  assert.equal(loungeInOwnWindow(null), false);
  // both places that chose the window used `if (desktop)` before; they must use the helper now
  assert.equal((src.match(/if \(loungeInOwnWindow\(desktop\)\)/g) || []).length, 2);
});

test("android/overrides.json: each override exists and exports what the web module exports", () => {
  const map = JSON.parse(readFileSync(resolve(REPO, "android/overrides.json"), "utf8"));
  const names = (src) => [...src.matchAll(/^export\s+(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z0-9_$]+)/gm)].map((x) => x[1]).sort();
  assert.ok(Object.keys(map).length > 0);
  for (const [url, file] of Object.entries(map)) {
    const original = resolve(REPO, "web" + url);
    const swap = resolve(REPO, file);
    assert.ok(existsSync(original), url + " exists in web/");
    assert.ok(existsSync(swap), file + " exists");
    assert.deepEqual(names(readFileSync(swap, "utf8")), names(readFileSync(original, "utf8")), file + " exports = " + url);
  }
});

test("android-early.js wraps the native bridge into the luluDesktop interface notify.js / menu use", () => {
  const src = readFileSync(resolve(REPO, "android/renderer/android-early.js"), "utf8");
  for (const fn of ["notify(", "closeNotification(", "onNotification(", "openExternal(", "copyText(", "popupMenu("]) assert.ok(src.includes(fn), fn);
  assert.ok(src.includes('platform: "android"') && src.includes('groupDevicePrefix: "and-"'));
  // the phone-layout query it neutralises in the floating pet must be the one app.js uses
  const app = readFileSync(resolve(HERE, "../js/app.js"), "utf8");
  const q = src.match(/const PHONE_QUERY = "([^"]+)"/)[1];
  assert.ok(app.includes(`matchMedia("${q}")`), "app.js isPhone uses " + q);
  // and the page it stands aside for is the web's own 桌宠小窗 channel
  const popup = readFileSync(resolve(HERE, "../js/ui/petpopup.js"), "utf8");
  assert.ok(popup.includes('const BC_NAME = "lulupet-petwindow"') && src.includes('new BroadcastChannel("lulupet-petwindow")'));
});

// v2 一直在线: the settings section calls bridge methods that exist on the native side, and the help page / README
// carry the same per-brand steps as the app (android/app/.../OemGuide.kt).
test("keep-alive: settings section ↔ Bridge.kt methods, help FAQ and README name every brand's setting", () => {
  const early = readFileSync(resolve(REPO, "android/renderer/android-early.js"), "utf8");
  const bridge = readFileSync(resolve(REPO, "android/app/src/main/java/com/lulupet/android/Bridge.kt"), "utf8");
  for (const m of ["setAutostart", "requestBatteryExemption", "openOemSettings", "status"]) {
    assert.match(early, new RegExp(`native\\.${m}\\(`), `android-early.js calls ${m}`);
    assert.match(bridge, new RegExp(`@JavascriptInterface\\s+fun ${m}\\(`), `Bridge.kt exposes ${m}`);
  }
  for (const k of ["autostart", "batteryExempt", "oemBrand", "oemSteps"]) {
    assert.match(bridge, new RegExp(`put\\("${k}"`), `status() has ${k}`);
    assert.match(early, new RegExp(`st\\.${k}\\b`), `the section reads ${k}`);
  }
  const help = readFileSync(resolve(REPO, "web/help.html"), "utf8");
  const faq = /<details id="android-online">([\s\S]*?)<\/details>/.exec(help)?.[1] ?? "";
  const readme = readFileSync(resolve(REPO, "android/README.md"), "utf8");
  const oem = readFileSync(resolve(REPO, "android/app/src/main/java/com/lulupet/android/OemGuide.kt"), "utf8");
  for (const word of ["自启动", "省电策略", "无限制", "应用启动管理", "手动管理", "后台行为", "后台高耗电", "休眠应用", "不受限制"]) {
    assert.ok(faq.includes(word), `help FAQ mentions ${word}`);
    assert.ok(readme.includes(word), `README mentions ${word}`);
    assert.ok(oem.includes(word), `OemGuide.kt mentions ${word}`);
  }
  // the manifest has the receiver and both permissions
  const manifest = readFileSync(resolve(REPO, "android/app/src/main/AndroidManifest.xml"), "utf8");
  for (const s of ["RECEIVE_BOOT_COMPLETED", "REQUEST_IGNORE_BATTERY_OPTIMIZATIONS", ".BootReceiver", "BOOT_COMPLETED", "MY_PACKAGE_REPLACED"]) {
    assert.ok(manifest.includes(s), `manifest has ${s}`);
  }
});

test("update notice + release asset: one stable APK name in the app, the build script, release.sh and the docs", () => {
  const ASSET = "LuluPet-Android.apk";
  const read = (p) => readFileSync(resolve(REPO, p), "utf8");
  const check = read("android/app/src/main/java/com/lulupet/android/UpdateCheck.kt");
  assert.ok(check.includes(`/releases/latest/download/${ASSET}"`), "UpdateCheck downloads the stable asset");
  assert.ok(read("scripts/android_build.sh").includes(`ASSET="${ASSET}"`), "android_build.sh builds the stable asset");
  assert.match(read("scripts/release.sh"), /android_assets\(\)[\s\S]*scripts\/android_build\.sh verify "\$VER"/, "release.sh attaches it after verify");
  for (const p of ["README.md", "web/help.html", "android/README.md"]) {
    assert.ok(read(p).includes(`https://github.com/richardzhuang0412/LuluConnect/releases/latest/download/${ASSET}`), `${p} links the APK`);
    assert.ok(read(p).includes("实验版"), `${p} says 实验版`);
  }
  const bridge = read("android/app/src/main/java/com/lulupet/android/Bridge.kt");
  const early = read("android/renderer/android-early.js");
  assert.match(bridge, /@JavascriptInterface\s+fun openUpdate\(/);
  assert.match(bridge, /put\("updateLatest"/);
  assert.match(early, /st\.updateLatest/);
  assert.match(early, /有新版本 v\$\{st\.updateLatest\} · 去下载/);
});
