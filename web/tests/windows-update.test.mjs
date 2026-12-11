// One-click update of the Windows / Linux client (windows/update-check.js): the URL allow-list, the release feed,
// which installer this machine gets, the Ed25519 signature check (good / bad / missing / malformed), the download
// (redirects checked hop by hop, size cap, HTTP errors) and the whole flow under fake Electron pieces: check → menu →
// confirm → download → verify → run the installer silently in the current folder and quit — or refuse and offer 去下载.
// The real installer run is tested in the Windows VM (design/v029-win-update/).
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync, statSync, existsSync, readdirSync } from "node:fs";
import * as nodeFs from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { generateKeyPairSync, sign as edSign } from "node:crypto";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const require = createRequire(import.meta.url);
const U = require(join(ROOT, "windows/update-check.js"));
const KEY = require(join(ROOT, "windows/update-key.js"));

// A throwaway test key pair (never the release key).
function testKeys() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  return { pub: raw.toString("base64"), sign: (buf) => edSign(null, buf, privateKey).toString("base64") };
}

const DL = "https://github.com/richardzhuang0412/LuluConnect/releases/download/v9.9.9";

test("the Windows client's public key is the Mac's (Sources/LuluCore/UpdateKey.swift)", () => {
  const swift = readFileSync(join(ROOT, "Sources/LuluCore/UpdateKey.swift"), "utf8");
  const m = /publicKeyBase64 = "([^"]+)"/.exec(swift);
  assert.ok(m);
  assert.equal(KEY.publicKeyBase64, m[1]);
  assert.equal(Buffer.from(KEY.publicKeyBase64, "base64").length, 32);
  // update_signing_key.sh init rewrites both
  assert.match(readFileSync(join(ROOT, "scripts/update_signing_key.sh"), "utf8"), /windows\/update-key\.js/);
});

test("versions", () => {
  assert.ok(U.isNewer("v0.29.0", "0.28.1"));
  assert.ok(U.isNewer("1.0.0", "0.99.99"));
  assert.ok(!U.isNewer("0.28.1", "0.28.1"));
  assert.ok(!U.isNewer("0.28.0", "0.28.1"));
  assert.ok(!U.isNewer("junk", "0.28.1"));
});

test("feed override: https anywhere, http only to this machine", () => {
  assert.equal(U.sanitizeFeedOverride("https://example.com/feed.json"), "https://example.com/feed.json");
  assert.equal(U.sanitizeFeedOverride("http://127.0.0.1:18799/latest"), "http://127.0.0.1:18799/latest");
  assert.equal(U.sanitizeFeedOverride("http://localhost:1/x"), "http://localhost:1/x");
  assert.equal(U.sanitizeFeedOverride("http://[::1]:1/x"), "http://[::1]:1/x");
  for (const bad of ["http://192.168.64.1:8765/x", "http://evil.example/x", "file:///C:/x.json", "ftp://127.0.0.1/x", "", "  ", "nonsense", null, undefined]) {
    assert.equal(U.sanitizeFeedOverride(bad), null, String(bad));
  }
});

test("asset URL allow-list: GitHub release downloads of this repo and GitHub's download hosts; loopback only for a local test feed", () => {
  const ok = [
    `${DL}/LuluPet-Windows-Setup-x64.exe`,
    "https://release-assets.githubusercontent.com/github-production-release-asset/123/abc?sp=r&sig=x",
    "https://objects.githubusercontent.com/github-production-release-asset-2e65be/1/2",
  ];
  for (const u of ok) assert.ok(U.isTrustedAssetURL(u), u);
  const bad = [
    "http://github.com/richardzhuang0412/LuluConnect/releases/download/v1/x.exe",          // not https
    "https://github.com/someone-else/LuluConnect/releases/download/v1/x.exe",              // another repo
    "https://github.com/richardzhuang0412/LuluConnect/archive/main.zip",                   // not a release asset
    "https://github.com.evil.example/richardzhuang0412/LuluConnect/releases/download/v1/x.exe",
    "https://evil.example/x.exe",
    "https://user:pw" + "\u0040" + "github.com/richardzhuang0412/LuluConnect/releases/download/v1/x.exe",
    "https://github.com:8443/richardzhuang0412/LuluConnect/releases/download/v1/x.exe",
    "https://raw.githubusercontent.com/richardzhuang0412/LuluConnect/main/x.exe",
    "http://127.0.0.1:18799/x.exe",                                                         // loopback without a local feed
    "file:///C:/x.exe", "javascript:alert(1)", "", "junk",
  ];
  for (const u of bad) assert.ok(!U.isTrustedAssetURL(u), u);
  assert.ok(U.isTrustedAssetURL("http://127.0.0.1:18799/x.exe", { allowLoopback: true }));
  assert.ok(U.isTrustedAssetURL("http://localhost:18799/x.exe", { allowLoopback: true }));
  assert.ok(!U.isTrustedAssetURL("http://192.168.1.5:18799/x.exe", { allowLoopback: true }));
});

test("release feed: version + trusted assets by name; drafts, prereleases and bad tags are no release", () => {
  const feed = {
    tag_name: "v9.9.9", draft: false, prerelease: false,
    assets: [
      { name: "LuluPet-Windows-Setup-x64.exe", browser_download_url: `${DL}/LuluPet-Windows-Setup-x64.exe` },
      { name: "LuluPet-Windows-Setup-x64.exe.sig", browser_download_url: `${DL}/LuluPet-Windows-Setup-x64.exe.sig` },
      { name: "LuluPet-Windows-Setup-arm64.exe", browser_download_url: "https://evil.example/x.exe" },
    ],
  };
  const r = U.parseRelease(feed);
  assert.equal(r.version, "9.9.9");
  assert.deepEqual(Object.keys(r.assets).sort(), ["LuluPet-Windows-Setup-x64.exe", "LuluPet-Windows-Setup-x64.exe.sig"]);
  assert.equal(U.parseRelease({ ...feed, draft: true }), null);
  assert.equal(U.parseRelease({ ...feed, prerelease: true }), null);
  assert.equal(U.parseRelease({ ...feed, tag_name: "nightly" }), null);
  assert.equal(U.parseRelease(null), null);
  const local = { tag_name: "9.9.9", assets: [{ name: "a", browser_download_url: "http://127.0.0.1:1/a" }] };
  assert.deepEqual(U.parseRelease(local).assets, {});
  assert.deepEqual(U.parseRelease(local, { allowLoopback: true }).assets, { a: "http://127.0.0.1:1/a" });
});

test("which installer: the build's own arch; x64 under emulation on an ARM64 Windows → arm64; unknown → x64; 32-bit → none", () => {
  assert.equal(U.pickWindowsArch({ processArch: "arm64" }), "arm64");
  assert.equal(U.pickWindowsArch({ processArch: "arm64", nativeArch: "AMD64" }), "arm64");
  assert.equal(U.pickWindowsArch({ processArch: "x64", nativeArch: "AMD64" }), "x64");
  assert.equal(U.pickWindowsArch({ processArch: "x64", nativeArch: "ARM64" }), "arm64");
  assert.equal(U.pickWindowsArch({ processArch: "x64", nativeArch: " arm64\r\n" }), "arm64");
  assert.equal(U.pickWindowsArch({ processArch: "x64", nativeArch: null }), "x64");
  assert.equal(U.pickWindowsArch({ processArch: "x64", nativeArch: "x86" }), "x64");
  assert.equal(U.pickWindowsArch({ processArch: "ia32", nativeArch: "AMD64" }), null);
  assert.deepEqual(U.assetNames("win32", "arm64"), { file: "LuluPet-Windows-Setup-arm64.exe", sig: "LuluPet-Windows-Setup-arm64.exe.sig" });
  assert.deepEqual(U.assetNames("linux", "x64"), { file: "LuluPet-Linux-x64.AppImage", sig: "LuluPet-Linux-x64.AppImage.sig" });
  assert.equal(U.assetNames("win32", null), null);
  assert.equal(U.assetNames("darwin", "arm64"), null);
});

test("signature: good / tampered / other key / missing / malformed / no key", () => {
  const k = testKeys(), other = testKeys();
  const data = Buffer.from("MZ pretend installer bytes ".repeat(1000));
  const sig = k.sign(data);
  assert.equal(U.verifySignature(data, sig, k.pub), "ok");
  assert.equal(U.verifySignature(data, sig + "\n", k.pub), "ok", "trailing newline from `sign > file`");
  const tampered = Buffer.from(data); tampered[5] ^= 1;
  assert.equal(U.verifySignature(tampered, sig, k.pub), "mismatch");
  assert.equal(U.verifySignature(data, other.sign(data), k.pub), "mismatch");
  assert.equal(U.verifySignature(data, sig, KEY.publicKeyBase64), "mismatch", "the release key does not accept a test signature");
  assert.equal(U.verifySignature(data, "", k.pub), "missing");
  assert.equal(U.verifySignature(data, null, k.pub), "missing");
  assert.equal(U.verifySignature(data, "not base64 !!", k.pub), "malformed");
  assert.equal(U.verifySignature(data, Buffer.alloc(32).toString("base64"), k.pub), "malformed");
  assert.equal(U.verifySignature(data, sig, "UPDATE-KEY-PLACEHOLDER"), "noKey");
  assert.equal(U.verifySignature(data, sig, ""), "noKey");
});

// ---- fake Electron net ----
// routes: url → { redirect } | { status, body, length }
function fakeNet(routes, feed) {
  const seen = [];
  return {
    seen,
    async fetch(url) { seen.push(["fetch", url]); return { ok: true, status: 200, json: async () => feed }; },
    request({ url }) {
      const req = new EventEmitter();
      let cur = url;
      req.setHeader = () => {};
      req.abort = () => { req.aborted = true; };
      const serve = () => {
        seen.push(["get", cur]);
        const r = routes[cur];
        if (!r) { req.emit("error", new Error("net::ERR_NAME_NOT_RESOLVED")); return; }
        if (r.redirect) { req.emit("redirect", 302, "GET", r.redirect, {}); return; }
        const res = new EventEmitter();
        const body = r.body || Buffer.alloc(0);
        res.statusCode = r.status || 200;
        res.headers = { "content-length": String(r.length ?? body.length) };
        req.emit("response", res);
        if (req.aborted) return;
        for (let i = 0; i < body.length; i += 4096) { if (req.aborted) return; res.emit("data", body.subarray(i, i + 4096)); }
        res.emit("end");
      };
      req.followRedirect = () => { cur = routes[cur].redirect; setImmediate(serve); };
      req.end = () => setImmediate(serve);
      return req;
    },
  };
}

test("download: follows GitHub's redirect, refuses a hop off the allow-list, checks status, size and completeness", async () => {
  const body = Buffer.from("x".repeat(10000));
  const cdn = "https://release-assets.githubusercontent.com/asset/1?sig=a";
  const net = fakeNet({
    [`${DL}/a.exe`]: { redirect: cdn },
    [cdn]: { body },
    [`${DL}/evil.exe`]: { redirect: "https://evil.example/a.exe" },
    [`${DL}/404.exe`]: { status: 404 },
    [`${DL}/short.exe`]: { body, length: 20000 },
    [`${DL}/big.exe`]: { body },
  });
  const progress = [];
  const got = await U.download({ net, url: `${DL}/a.exe`, onProgress: (g, t) => progress.push([g, t]) });
  assert.equal(got.toString(), body.toString());
  assert.deepEqual(progress.at(-1), [10000, 10000]);
  await assert.rejects(U.download({ net, url: `${DL}/evil.exe` }), (e) => e.code === "url");
  assert.ok(!net.seen.some(([, u]) => u.includes("evil.example")), "never requested the off-list host");
  await assert.rejects(U.download({ net, url: "https://evil.example/direct.exe" }), (e) => e.code === "url");
  await assert.rejects(U.download({ net, url: `${DL}/404.exe` }), (e) => e.code === "net" && /404/.test(e.reason));
  await assert.rejects(U.download({ net, url: `${DL}/short.exe` }), (e) => e.code === "net");
  await assert.rejects(U.download({ net, url: `${DL}/big.exe`, maxBytes: 5000 }), (e) => e.code === "size");
});

test("installer command line: silent, marked as an update, reopen afterwards, same folder last (no quotes, spaces ok)", () => {
  assert.deepEqual(U.windowsInstallerArgs("C:\\我的 软件\\噜噜桌宠\\LuluPet"), ["/S", "--updated", "--force-run", "/D=C:\\我的 软件\\噜噜桌宠\\LuluPet"]);
  assert.deepEqual(U.relaunchArgs(["--profile=x", "--update-feed", "http://127.0.0.1:1/f", "--update-test-key=abc", "--ozone-platform=x11", "--update-feed=http://x"]),
    ["--profile=x", "--ozone-platform=x11"]);
  const [cmd, args] = U.linuxRelaunchCommand({ pid: 42, appImage: "/home/a b/LuluPet.AppImage", args: ["--profile=x"] });
  assert.equal(cmd, "/bin/sh");
  assert.deepEqual(args.slice(2), ["sh", "42", "/home/a b/LuluPet.AppImage", "--profile=x"]);
  assert.match(args[1], /kill -0 "\$p"/);
});

test("the NSIS template we rely on: a silent assisted install with --force-run starts the app again", () => {
  const nsis = join(ROOT, "windows/packaging/node_modules/app-builder-lib/templates/nsis/installSection.nsh");
  if (!existsSync(nsis)) return;   // electron-builder not installed here (npm ci in windows/packaging)
  const text = readFileSync(nsis, "utf8");
  assert.match(text, /\$\{if\} \$\{isForceRun\}\s+\$\{andIf\} \$\{Silent\}\s+!insertmacro doStartApp/);
});

// ---- the whole flow, with fake Electron ----

function harness({ sigFor = (k, d) => k.sign(d), withSig = true, installed = true, confirm = 0, platform = "win32", processArch = "x64", nativeArch = "ARM64", feedOverride = "http://127.0.0.1:18799/latest", useTestKey = true } = {}) {
  const k = testKeys();
  const dir = mkdtempSync(join(tmpdir(), "lulupet-upd-"));
  const installDir = join(dir, "我的 软件", "LuluPet");
  mkdirSync(installDir, { recursive: true });
  writeFileSync(join(installDir, "LuluPet.exe"), "old");
  if (installed) writeFileSync(join(installDir, "Uninstall 噜噜桌宠.exe"), "u");
  const tmp = join(dir, "Temp"); mkdirSync(tmp);
  const installer = Buffer.from("MZ new installer ".repeat(5000));
  const base = "http://127.0.0.1:18799";
  const name = `LuluPet-Windows-Setup-arm64.exe`;
  const assets = [{ name, browser_download_url: `${base}/${name}` }];
  if (withSig) assets.push({ name: `${name}.sig`, browser_download_url: `${base}/${name}.sig` });
  const net = fakeNet({
    [`${base}/${name}`]: { body: installer },
    [`${base}/${name}.sig`]: { body: Buffer.from(sigFor(k, installer) + "\n") },
  }, { tag_name: "v9.9.9", assets });
  const calls = { dialogs: [], spawned: [], quit: 0, opened: 0, notes: [], noteObjs: [], changes: 0 };
  class N {
    constructor(o) { this.o = o; calls.notes.push(o); calls.noteObjs.push(this); }
    on(e, f) { this.click = f; } show() {} close() { this.closed = true; } static isSupported() { return true; }
  }
  const up = U.createUpdater({
    net, Notification: N, fs: nodeFs, tmpdir: () => tmp,
    dialog: { showMessageBox: async (o) => { calls.dialogs.push(o); return { response: o.type === "question" ? confirm : 1 }; } },
    execFile: (cmd, args, opts, cb) => cb(null, `\r\nHKEY_LOCAL_MACHINE\\...\r\n    PROCESSOR_ARCHITECTURE    REG_SZ    ${nativeArch}\r\n`),
    spawn: (file, args, opts) => { calls.spawned.push({ file, args, opts, bytes: readFileSync(file) }); return { on() {}, unref() {} }; },
    platform, processArch, execPath: join(installDir, "LuluPet.exe"), env: {}, pid: 4242, argv: [], isPackaged: true,
    currentVersion: "0.28.1", feedOverride, testKey: useTestKey ? k.pub : null,
    wasNotified: () => false, markNotified: () => {}, openPage: () => { calls.opened++; }, onChange: () => { calls.changes++; },
    quit: () => { calls.quit++; }, log: { log() {}, warn() {} },
  });
  return { up, calls, dir, installDir, installer, tmp, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
const settle = () => new Promise((r) => setTimeout(r, 700));   // the installer path quits after 500 ms

test("flow: new version → 「更新到 vX（一键）」 + 去下载 fallback; 以后 → nothing happens", async () => {
  const h = harness({ confirm: 1 });
  try {
    assert.deepEqual(h.up.menuItems(), []);
    await h.up.check();
    assert.deepEqual(h.up.menuItems().map((i) => i.label), ["⬆️ 更新到 v9.9.9（一键）", "　去 GitHub 下载 v9.9.9 的安装包"]);
    assert.equal(h.calls.notes.length, 1, "one notification");
    assert.match(h.calls.notes[0].body, /更新到 v9\.9\.9（一键）/);
    assert.deepEqual(h.up.state(), { version: "9.9.9", oneClick: true, busy: false, label: "⬆️ 更新到 v9.9.9（一键）" });
    await h.up.install();
    assert.equal(h.calls.dialogs.length, 1);
    assert.equal(h.calls.dialogs[0].message, "现在更新到 v9.9.9？");
    assert.deepEqual(h.calls.dialogs[0].buttons, ["现在更新", "以后"]);
    assert.match(h.calls.dialogs[0].detail, /大约 1–2 分钟，会自动重新打开/);
    assert.equal(h.calls.spawned.length, 0);
    assert.equal(h.up.phase, "available");
    h.up.menuItems()[1].click();
    assert.equal(h.calls.opened, 1);
  } finally { h.cleanup(); }
});

test("flow: 现在更新 → arm64 installer (x64 build on ARM64 Windows), signature ok → run silently into the same folder, then quit", async () => {
  const h = harness();
  try {
    await h.up.check();
    await h.up.install();
    await settle();
    assert.equal(h.calls.spawned.length, 1);
    const s = h.calls.spawned[0];
    assert.equal(s.args.at(-1), `/D=${h.installDir}`);
    assert.deepEqual(s.args.slice(0, 3), ["/S", "--updated", "--force-run"]);
    assert.ok(s.file.endsWith("LuluPet-Windows-Setup-arm64.exe"));
    assert.ok(s.file.startsWith(h.tmp), "written to a fresh temp folder");
    assert.ok(s.bytes.equals(h.installer), "the exact bytes that were verified");
    assert.equal(s.opts.detached, true);
    assert.equal(s.opts.windowsVerbatimArguments, true);
    assert.equal(s.opts.argv0, `"${s.file}"`);
    assert.equal(h.calls.quit, 1);
    assert.ok(h.calls.noteObjs.every((n) => n.closed), "its notifications are closed before quitting");
    assert.equal(h.up.phase, "installing");
    assert.deepEqual(h.up.menuItems().map((i) => [i.label, i.enabled]), [["⏳ 正在安装 v9.9.9，马上重新打开…", false]]);
  } finally { h.cleanup(); }
});

test("flow: bad signature → refused, nothing run, friendly message, 去下载 offered; still on 「更新到」", async () => {
  for (const [what, opts] of [
    ["tampered", { sigFor: (k, d) => k.sign(Buffer.concat([d, Buffer.from("x")])) }],
    ["other key", { sigFor: (_k, d) => testKeys().sign(d) }],
    ["missing .sig asset", { withSig: false }],
    ["garbage .sig", { sigFor: () => "%%%" }],
    ["test signature, release key (no --update-test-key)", { useTestKey: false }],
  ]) {
    const h = harness(opts);
    try {
      await h.up.check();
      await h.up.install();
      await settle();
      assert.equal(h.calls.spawned.length, 0, what);
      assert.equal(h.calls.quit, 0, what);
      const warn = h.calls.dialogs.at(-1);
      assert.equal(warn.type, "warning", what);
      assert.equal(warn.message, "这次没能自动更新", what);
      assert.match(warn.detail, /签名|没有签名/, what);
      assert.deepEqual(warn.buttons, ["去下载", "关闭"]);
      assert.equal(h.up.phase, "available", what);
      assert.equal(readdirSync(h.tmp).length, 0, `${what}: nothing written`);
    } finally { h.cleanup(); }
  }
});

test("flow: not an installed copy (no uninstaller next to the exe) → only 「有新版本 · 去下载」, clicking opens the page", async () => {
  const h = harness({ installed: false });
  try {
    await h.up.check();
    assert.deepEqual(h.up.menuItems().map((i) => i.label), ["⬆️ 有新版本 v9.9.9 · 去下载"]);
    assert.equal(h.up.state().oneClick, false);
    await h.up.install();
    assert.equal(h.calls.opened, 1);
    assert.equal(h.calls.dialogs.length, 0);
  } finally { h.cleanup(); }
});

test("test key only with a local feed: an https feed keeps the compiled-in key; a LAN http feed is ignored", async () => {
  const h = harness({ feedOverride: "https://example.com/feed" });   // test key passed, but not loopback → release key
  try {
    // assets on 127.0.0.1 are not trusted for an https feed: the release has no usable installer
    await h.up.check();
    await h.up.install();
    assert.equal(h.calls.spawned.length, 0);
    assert.match(h.calls.dialogs.at(-1).detail, /没有适合这台电脑的安装包/);
  } finally { h.cleanup(); }
  const lan = harness({ feedOverride: "http://192.168.64.1:8765/latest", installed: true });
  try {
    // feed rejected → behaves like the real GitHub (isPackaged) feed, which the fake net serves the same JSON for,
    // but the loopback assets are then not trusted
    await lan.up.check();
    assert.ok(lan.up.release === null || Object.keys(lan.up.release.assets).length === 0);
  } finally { lan.cleanup(); }
});

test("Linux AppImage: verified file replaces the AppImage in place (mode 755), relaunch waits for this process", async () => {
  const k = testKeys();
  const dir = mkdtempSync(join(tmpdir(), "lulupet-upd-linux-"));
  try {
    const img = join(dir, "LuluPet-Linux-x64.AppImage");
    writeFileSync(img, "old", { mode: 0o755 });
    const data = Buffer.from("ELF new appimage ".repeat(3000));
    const base = "http://127.0.0.1:18799";
    const net = fakeNet({ [`${base}/a`]: { body: data }, [`${base}/a.sig`]: { body: Buffer.from(k.sign(data)) } },
      { tag_name: "9.9.9", assets: [{ name: "LuluPet-Linux-x64.AppImage", browser_download_url: `${base}/a` }, { name: "LuluPet-Linux-x64.AppImage.sig", browser_download_url: `${base}/a.sig` }] });
    const spawned = [];
    let quit = 0;
    const up = U.createUpdater({
      net, Notification: null, fs: nodeFs, tmpdir: () => dir, dialog: { showMessageBox: async () => ({ response: 0 }) },
      spawn: (cmd, args) => { spawned.push([cmd, args]); return { unref() {} }; },
      platform: "linux", processArch: "x64", execPath: "/tmp/.mount_x/lulupet", env: { APPIMAGE: img }, pid: 77,
      argv: ["--ozone-platform=x11", "--update-feed", `${base}/latest`, "--update-test-key", k.pub], isPackaged: true, currentVersion: "0.28.1",
      feedOverride: `${base}/latest`, testKey: k.pub, openPage() {}, quit: () => { quit++; }, log: { log() {}, warn() {} },
    });
    await up.check();
    assert.equal(up.menuItems()[0].label, "⬆️ 更新到 v9.9.9（一键）");
    await up.install();
    await settle();
    assert.ok(readFileSync(img).equals(data));
    assert.equal(statSync(img).mode & 0o777, 0o755);
    assert.equal(spawned.length, 1);
    assert.deepEqual(spawned[0][1].slice(3), ["77", img, "--ozone-platform=x11"]);
    assert.equal(quit, 1);
    assert.deepEqual(readdirSync(dir), ["LuluPet-Linux-x64.AppImage"], "no leftovers");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("Linux .deb / not an AppImage → notice only", async () => {
  const up = U.createUpdater({
    net: fakeNet({}, { tag_name: "9.9.9", assets: [] }), fs: nodeFs, platform: "linux", processArch: "x64", env: {}, isPackaged: true,
    currentVersion: "0.28.1", openPage() {}, log: { log() {}, warn() {} },
  });
  await up.check();
  assert.deepEqual(up.menuItems().map((i) => i.label), ["⬆️ 有新版本 v9.9.9 · 去下载"]);
});

test("not packaged and no test feed → never checks", async () => {
  const net = fakeNet({}, { tag_name: "9.9.9", assets: [] });
  const up = U.createUpdater({ net, fs: nodeFs, platform: "win32", isPackaged: false, currentVersion: "0.28.1", log: { log() {}, warn() {} } });
  assert.equal(await up.check(), null);
  assert.equal(net.seen.length, 0);
});

test("wired into the tray, the pet's right-click menu, settings and the packages", async () => {
  const main = readFileSync(join(ROOT, "windows/main.js"), "utf8");
  assert.match(main, /\.\.\.\(updater \? updater\.menuItems\(\) : \[\]\)/, "tray");
  assert.match(main, /updater\.menuItems\(\)\.map\(\(it\) => \(it\.click \? \{ \.\.\.it, click: \(\) => \{ finish\(null\); it\.click\(\); \} \}/, "right-click menu");
  assert.match(main, /desktop:getUpdateStateSync/);
  assert.match(main, /desktop:installUpdate/);
  assert.match(readFileSync(join(ROOT, "windows/preload.js"), "utf8"), /getUpdateStateSync\(\)/);
  for (const s of ["scripts/windows_installers.sh", "scripts/linux_installers.sh"]) {
    assert.match(readFileSync(join(ROOT, s), "utf8"), /windows\/update-key\.js/, s);
  }
  globalThis.location ??= new URL("http://127.0.0.1/");   // web/js/ui/deps.js reads it at import (as in link.test.mjs)
  const { desktopUpdateAction } = await import("../js/ui/settings-tab.js");
  assert.equal(desktopUpdateAction(null), null);
  assert.equal(desktopUpdateAction({ isDesktop: true }), null);
  assert.equal(desktopUpdateAction({ isDesktop: true, getUpdateStateSync: () => null }), null);
  let ran = 0;
  const d = { isDesktop: true, installUpdate: () => ran++, getUpdateStateSync: () => ({ version: "9.9.9", oneClick: true, busy: false }) };
  const a = desktopUpdateAction(d);
  assert.equal(a.label, "⬆️ 更新到 v9.9.9（一键）");
  a.run();
  assert.equal(ran, 1);
  assert.equal(desktopUpdateAction({ ...d, getUpdateStateSync: () => ({ version: "9.9.9", oneClick: false }) }).label, "⬆️ 有新版本 v9.9.9 · 去下载");
  assert.deepEqual(desktopUpdateAction({ ...d, getUpdateStateSync: () => ({ version: "9.9.9", busy: true, label: "⬇️ 正在下载 v9.9.9… 40%" }) }),
    { label: "⬇️ 正在下载 v9.9.9… 40%", busy: true });
});

test("release.sh signs the Windows installers and Linux packages with the same key and uploads *.sig", () => {
  const rel = readFileSync(join(ROOT, "scripts/release.sh"), "utf8");
  assert.match(rel, /sign_installers/);
  assert.match(rel, /update_signing_key\.sh sign "\$f" > "\$TMP\/asset\/\$\(basename "\$f"\)\.sig"/);
  assert.match(rel, /update_signing_key\.sh verify "\$TMP\/asset\/\$\(basename "\$f"\)" "\$TMP\/asset\/\$\(basename "\$f"\)\.sig"/);
});

test("clicking the 「有新版本」 notification starts the one-click flow (asks first)", async () => {
  const h = harness({ confirm: 1 });
  try {
    await h.up.check();
    h.calls.noteObjs[0].click();
    await new Promise((r) => setImmediate(r));
    assert.equal(h.calls.dialogs.length, 1);
    assert.equal(h.calls.dialogs[0].message, "现在更新到 v9.9.9？");
  } finally { h.cleanup(); }
});

test("the next start removes the temp folders a previous update left (the installer can't delete itself), nothing else", () => {
  const h = harness();
  try {
    mkdirSync(join(h.tmp, "LuluPet-update-3vPAkP"));
    writeFileSync(join(h.tmp, "LuluPet-update-3vPAkP", "LuluPet-Windows-Setup-arm64.exe"), "x");
    mkdirSync(join(h.tmp, "LuluPet-update-keepme-too-long"));
    mkdirSync(join(h.tmp, "other"));
    assert.equal(h.up.cleanupLeftovers(), 1);
    assert.deepEqual(readdirSync(h.tmp).sort(), ["LuluPet-update-keepme-too-long", "other"]);
  } finally { h.cleanup(); }
});
