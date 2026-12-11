// Windows installer settings (windows/packaging/electron-builder.yml + installer.nsh). The installer itself is only
// exercised in a Windows VM (design/v0271-win-installdir/); this pins the choices that VM run depended on, so a later
// edit cannot quietly turn them back: per-user / no admin, the 「选择安装位置」 page, the not-writable check placed where
// electron-builder's pages leave it working, the moved-install fix-ups and the uninstall clean-up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "../../windows/packaging");
const yml = readFileSync(resolve(PKG, "electron-builder.yml"), "utf8");
const nshRaw = readFileSync(resolve(PKG, "installer.nsh"));
const nsh = nshRaw.toString("utf8");
// `key: value` under nsis: (flat YAML, comments stripped)
const nsis = Object.fromEntries(
  yml.split(/\nnsis:\n/)[1].split("\n").filter((l) => /^ {2}\w/.test(l))
    .map((l) => l.replace(/\s+#.*$/, "").trim().split(/:\s*/, 2)),
);

test("per-user, never asks for admin, and lets the user choose the folder", () => {
  assert.equal(nsis.oneClick, "false");
  assert.equal(nsis.perMachine, "false");
  assert.equal(nsis.allowElevation, "false");
  assert.equal(nsis.allowToChangeInstallationDirectory, "true");
  assert.match(nsh, /!macro customInstallMode\s+StrCpy \$isForceCurrentInstall "1"/);
});

test("installer.nsh is UTF-8 with a BOM (NSIS reads the Chinese text as Unicode only then)", () => {
  assert.deepEqual([...nshRaw.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.equal(nsis.unicode, "true");
});

test("the folder check is its own page after the directory page, not the directory page's LEAVE", () => {
  // electron-builder's install-mode page (between welcome and directory) consumes MUI_PAGE_CUSTOMFUNCTION_LEAVE,
  // so a LEAVE defined earlier never reached the directory page (VM: C:\Program Files went through to the
  // obscure 「无法关闭」 error).
  assert.doesNotMatch(nsh, /^\s*!define MUI_PAGE_CUSTOMFUNCTION_(LEAVE|SHOW|PRE)\b/m);
  assert.match(nsh, /!macro customPageAfterChangeDir\s+!ifdef allowToChangeInstallationDirectory\s+Page custom luluCheckInstDir/);
  const fn = nsh.slice(nsh.indexOf("Function luluCheckInstDir"), nsh.indexOf("FunctionEnd", nsh.indexOf("Function luluCheckInstDir")));
  assert.match(fn, /CreateDirectory "\$INSTDIR"/);
  assert.match(fn, /FileOpen \$1 "\$INSTDIR\\\.lulupet-write-test" w/);
  assert.match(fn, /RMDir "\$1"/, "removes the folders it created, without /r");
  assert.doesNotMatch(fn, /RMDir \/r/);
  assert.match(fn, /MessageBox [^\n]*没法装到这个文件夹/);
  assert.match(fn, /SendMessage \$HWNDPARENT 0x408 -1 0/, "goes back to the directory page");
  assert.match(nsh, /Function \.onVerifyInstDir[\s\S]*?\$\(\^InstallBtn\)/, "the directory page's button still says 安装");
  assert.match(nsh, /MUI_DIRECTORYPAGE_TEXT_TOP/);
});

test("moving the install: autostart and desktop shortcut follow the new exe; uninstall removes the picked folder if empty", () => {
  assert.match(nsh, /!macro customInstall\s+Call luluFixMovedInstall/);
  const fix = nsh.slice(nsh.indexOf("Function luluFixMovedInstall"), nsh.indexOf("FunctionEnd", nsh.indexOf("Function luluFixMovedInstall")));
  assert.match(fix, /IfFileExists "\$3" lulu_fix_loop/, "only entries whose exe is gone");
  assert.match(fix, /WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" \$1 '"\$appExe"\$2'/);
  const un = nsh.slice(nsh.indexOf("Function un.onUninstSuccess"), nsh.indexOf("FunctionEnd", nsh.indexOf("Function un.onUninstSuccess")));
  assert.match(un, /\$\{ifNot\} \$\{isUpdated\}/);
  assert.match(un, /\$LOCALAPPDATA\\Programs/);
  assert.match(un, /RMDir "\$0"/);
  assert.doesNotMatch(un, /RMDir \/r/);
});

test("windows: an enabled 开机启动 is re-registered at every start (packaged only)", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../../windows/main.js", import.meta.url), "utf8");
  const ready = src.slice(src.indexOf("app.whenReady().then("));
  const head = ready.slice(0, ready.indexOf("startStaticServer"));
  assert.match(head, /if \(app\.isPackaged && desktopPrefs\.autoLaunch\) applyAutoLaunch\(true\);/);
});
