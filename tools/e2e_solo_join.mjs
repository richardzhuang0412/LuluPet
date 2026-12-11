#!/usr/bin/env node
// 一个人用 → 群 (web / Windows without a pair, js/ui/solo-setup.js + core/solo.js): pages that NEVER paired finish the
// first run on the new path and end up in a group a Mac created, on the local Node relay or tools/fake_firebase.py.
//
//   node tools/e2e_solo_join.mjs relay|firebase [--shots DIR]
//
// Members: 小王 = Mac (creates the group), 阿杰 = a web tab with no config at all: first run →「一个人用 / 只加群」→
// 噜妹 + an outfit → pastes the invite on that page → 加入并开始; 小美 = the Windows main renderer (window.luluDesktop
// stub, as tools/e2e_groups_cross.mjs) with no config: first run →「一个人用」→ 开始 → 设置 →「群」→ 加入一个群.
// Checks: the stored config is {server:"solo", character}; only 客厅 / 小工具 / 设置; no TA line; no 传话 / 去找TA /
// 偷看 in the 🍊 menu; my own pet in my own outfit; three members everywhere; text both ways between the Mac and
// each solo page; the Windows tray hears 「在群里」; neither page ever asks for /pairs/; no page errors.
//
// Needs: `swift build` (.build/debug/LuluPet), Playwright (playwright-core from the npx cache, or PW=<dir>) and a
// Chromium headless shell (SHELL_BIN=<path>). The Mac instance runs `--offscreen --profile tmp-xs-a`, sound off,
// autoHideFullscreen=false; browsers are headless and muted. Ports are fixed and never 18765; processes, the profile
// and its defaults domain are removed on exit. Nothing touches /Applications/LuluPet.app or com.lulupet.app.
//
// v0.27 sockets (relay only): LULU_E2E_SOCKET=ws (default: every client on one WebSocket per room), fallback (the relay
// refuses sockets, `--no-ws`: everyone on REST + SSE), mixed (some clients talk like pre-v0.27 ones: the web tab has no WebSocket).
// LULU_E2E_PORT_BASE moves the ports (default 18821, +2, +4). The relay's counters (HTTP requests, socket upgrades,
// frames) are checked at the end.
import { spawn, execFileSync } from "node:child_process";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, normalize, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BACKEND = process.argv[2] === "firebase" ? "firebase" : "relay";
const SHOTS = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : null;
const SOCKET = process.env.LULU_E2E_SOCKET ?? "ws";   // v0.27: ws | fallback | mixed
const PORT_BASE = Number(process.env.LULU_E2E_PORT_BASE ?? 18821);
const PORTS = { relay: PORT_BASE, fake: PORT_BASE + 2, site: PORT_BASE + 4 };   // never 18765 (VM tooling); not the cross e2e's
const MIN_SOCKETS = 3;   // the Mac, the web tab, the Windows renderer
let relayOut = "";
const BIN = join(ROOT, ".build/debug/LuluPet");
const SUPPORT = join(homedir(), "Library/Application Support/LuluPet");
const LOGS = join(homedir(), "Library/Logs/LuluPet");
const PROF = "tmp-xs-a";
const TEXT = { mac: "今晚八点客厅见 LYCHEE-31", web: "我一个人也能来 PLUM-42", win: "Windows 也到了 FIG-53", name: "周五小客厅" };

const results = [];
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s]`, ...a);
const ok = (cond, name, detail = "") => { results.push({ ok: !!cond, name: `[${BACKEND}] ${name}`, detail: cond ? "" : String(detail).slice(0, 600) }); log(cond ? "PASS" : "FAIL", name, cond ? "" : detail); return !!cond; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred, { timeout = 20_000, step = 300 } = {}) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try { const v = await pred(); if (v) return v; } catch { /* not yet */ }
    await sleep(step);
  }
  return false;
}

function findPlaywright() {
  if (process.env.PW) return process.env.PW;
  const base = join(homedir(), ".npm/_npx");
  for (const d of existsSync(base) ? readdirSync(base) : []) {
    const p = join(base, d, "node_modules/playwright-core");
    if (existsSync(join(p, "index.mjs"))) return p;
  }
  throw new Error("playwright-core not found: set PW=<dir of playwright-core>");
}
function findShell() {
  if (process.env.SHELL_BIN) return process.env.SHELL_BIN;
  const base = join(homedir(), "Library/Caches/ms-playwright");
  const dirs = (existsSync(base) ? readdirSync(base) : []).filter((d) => d.startsWith("chromium_headless_shell-")).sort().reverse();
  for (const d of dirs) {
    const p = join(base, d, "chrome-headless-shell-mac-arm64/chrome-headless-shell");
    if (existsSync(p)) return p;
  }
  throw new Error("chrome-headless-shell not found: set SHELL_BIN");
}

// ---------------------------------------------------------------- processes and cleanup
const work = mkdtempSync(join(tmpdir(), "lulu-xsolo-"));
const procs = [];
let browser = null, site = null;
function cleanupMac() {
  try { execFileSync("defaults", ["delete", "lulupet." + PROF], { stdio: "ignore" }); } catch { /* none */ }
  rmSync(join(homedir(), `Library/Preferences/lulupet.${PROF}.plist`), { force: true });
  rmSync(join(SUPPORT, PROF), { recursive: true, force: true });
  if (existsSync(LOGS)) for (const f of readdirSync(LOGS)) if (f.includes(PROF)) rmSync(join(LOGS, f), { force: true });
}
async function cleanup() {
  await browser?.close().catch(() => {});
  site?.close();
  for (const p of procs) { try { p.kill("SIGTERM"); } catch { /* gone */ } }
  await sleep(1000);
  for (const p of procs) { try { p.kill("SIGKILL"); } catch { /* gone */ } }
  cleanupMac();
  rmSync(work, { recursive: true, force: true });
}
process.on("SIGINT", async () => { await cleanup(); process.exit(1); });

let baseURL;
async function startBackend() {
  if (BACKEND === "relay") {
    procs.push(spawn("node", ["--disable-warning=ExperimentalWarning", join(ROOT, "relay/node/server.mjs"), "--port", String(PORTS.relay), "--host", "127.0.0.1", "--mode", "hosted", "--metrics-every", "2000", ...(SOCKET === "fallback" ? ["--no-ws"] : []), "--db", join(work, "relay.sqlite")], { stdio: ["ignore", "pipe", "ignore"] }));
    procs.at(-1).stdout.on("data", (d) => { relayOut += d; });
    baseURL = `http://127.0.0.1:${PORTS.relay}`;
  } else {
    procs.push(spawn("python3", [join(ROOT, "tools/fake_firebase.py"), "--port", String(PORTS.fake), "--cors"], { stdio: "ignore" }));
    baseURL = `http://127.0.0.1:${PORTS.fake}`;
  }
  if (!await waitFor(() => fetch(baseURL + (BACKEND === "relay" ? "/" : "/.json")).then(() => true, () => false), { timeout: 10_000 })) throw new Error("backend did not start");
}

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".png": "image/png", ".webp": "image/webp", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav" };
async function startSite() {
  site = http.createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    const bridge = path.startsWith("/desktop-bridge/");   // as windows/main.js serves it (the 客厅 window page)
    const base = bridge ? join(ROOT, "windows/renderer") : join(ROOT, "web");
    const file = normalize(join(base, bridge ? path.slice("/desktop-bridge/".length) : path === "/" ? "index.html" : path));
    if (!file.startsWith(base)) { res.writeHead(403).end(); return; }
    readFile(file).then((b) => { res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" }); res.end(b); }, () => res.writeHead(404).end());
  });
  await new Promise((r) => site.listen(PORTS.site, "127.0.0.1", r));
  site.url = `http://127.0.0.1:${PORTS.site}`;
}

// ---------------------------------------------------------------- the Mac (GroupHooks over a control file)
let ctl, seen = 0;
function startMac() {
  for (const [k, t, v] of [["soundEnabled", "-bool", "false"], ["autoHideFullscreen", "-bool", "false"], ["bgmEnabled", "-bool", "false"]]) {
    execFileSync("defaults", ["write", "lulupet." + PROF, k, t, v]);
  }
  ctl = join(work, PROF + ".ctl");
  writeFileSync(ctl, "");
  const args = ["--profile", PROF, "--offscreen", "--demo-hooks", "--group-control", ctl, "--group-heartbeat", "4", "--group-no-wander", "--fake-idle", "3"];
  if (BACKEND === "relay") args.push("--relay-url", baseURL);
  procs.push(spawn(BIN, args, { stdio: ["ignore", "ignore", "ignore"], cwd: ROOT, env: { ...process.env, LULU_RESOURCES: join(ROOT, "Resources") } }));
}
async function mac(line, timeout = 25_000) {
  appendFileSync(ctl, line + "\n");
  const name = line.split(" ")[0];
  const out = ctl + ".out";
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (existsSync(out)) {
      const lines = readFileSync(out, "utf8").split("\n").filter(Boolean);
      for (let i = seen; i < lines.length; i++) {
        const o = JSON.parse(lines[i]);
        if (o.cmd === name) { seen = i + 1; return o; }
      }
    }
    await sleep(100);
  }
  return { ok: false, error: "timeout " + name };
}
const macState = async () => (await mac("state")).state ?? {};

// ---------------------------------------------------------------- pages that never paired
const pageErrors = [];
async function freshPage(name, { desktop = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 760, height: 900 }, deviceScaleFactor: 2, locale: "zh-CN", serviceWorkers: "block" });
  await ctx.addInitScript(({ relayURL }) => {
    try {
      if (sessionStorage.getItem("seeded")) return;
      sessionStorage.setItem("seeded", "1");
      // NO lulupet.config: this browser has never paired. Only the test knobs (as tools/e2e_groups_cross.mjs).
      if (relayURL) localStorage.setItem("lulupet.devRelayURL", relayURL);
      localStorage.setItem("lulupet.layout", JSON.stringify("panel"));
      localStorage.setItem("lulupet.devGroup", JSON.stringify({ heartbeatMs: 4000, noWander: true }));
    } catch { /* storage blocked */ }
  }, { relayURL: BACKEND === "relay" ? baseURL : null });
  if (BACKEND === "relay" && SOCKET === "mixed" && !desktop) {
    await ctx.addInitScript(() => { window.WebSocket = undefined; });   // a pre-v0.27 page: REST + SSE only
  }
  if (desktop) {
    await ctx.addInitScript(() => {
      window.__lounge = { opened: [], badges: [], fullscreen: false, idle: 1 };
      window.luluDesktop = {
        isDesktop: true, profile: "default", version: "test",
        openLounge: (o) => window.__lounge.opened.push(o), setLoungeBadge: (n) => window.__lounge.badges.push(n),
        setInGroup: (on) => { window.__lounge.inGroup = on; },
        isFullscreen: () => Promise.resolve(false), getSystemIdleSeconds: () => Promise.resolve(window.__lounge.idle),
      };
    });
  }
  const page = await ctx.newPage();
  page.ctx = ctx;
  page.requests = [];
  page.on("request", (r) => page.requests.push(r.url()));
  page.on("pageerror", (e) => pageErrors.push(`${name}: ${e}`));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|WebSocket connection to .* failed/.test(m.text())) pageErrors.push(`${name}: ${m.text()}`); });
  page.on("dialog", (d) => d.accept());
  await page.goto(site.url + "/index.html");
  await page.waitForSelector(".first-choice", { timeout: 20_000 });
  return page;
}
const text = (page, sel) => page.$eval(sel, (e) => e.textContent).catch(() => "");
const shot = async (page, file, opts = {}) => { if (SHOTS) { await sleep(800); await page.screenshot({ path: join(SHOTS, `${BACKEND}-${file}.png`), ...opts }); log("📸", file); } };

/** Everything a solo app must (not) show, checked on a landed page. */
async function checkSoloApp(page, who, character) {
  const cfg = await page.evaluate(() => JSON.parse(localStorage.getItem("lulupet.config")));
  ok(JSON.stringify(cfg) === JSON.stringify({ server: "solo", character }), `${who}: stored config {server:"solo", character:"${character}"}`, JSON.stringify(cfg));
  const tabs = await page.$$eval("[role=tab]", (bs) => bs.filter((b) => !b.hidden).map((b) => b.dataset.tab));
  ok(JSON.stringify(tabs) === JSON.stringify(["lounge", "tools", "settings"]), `${who}: tabs 客厅 · 小工具 · 设置 only`, JSON.stringify(tabs));
  ok((await text(page, "#ta-line")) === "", `${who}: no TA line`, await text(page, "#ta-line"));
  await page.click("#menu-btn");
  await page.waitForSelector(".menu");
  const items = await page.$$eval(".menu .menu-label", (e) => e.map((x) => x.textContent));
  await page.keyboard.press("Escape");
  ok(!items.some((l) => /传话|去找TA|偷看|极简模式/.test(l)) && items.includes("设置…") && items.includes("选择造型"),
    `${who}: 🍊 menu has no 传话 / 去找TA / 偷看 TA / 极简模式`, JSON.stringify(items));
}
// The desktop pet is drawn on a canvas: which idle clip (of which character + outfit) the page loaded says who it is.
const MANIFEST = JSON.parse(readFileSync(join(ROOT, "web/assets/manifest.json"), "utf8"));
const idleClip = (character, outfit) => MANIFEST.characters[character].outfits[outfit].actions.idle;
const loaded = (page, clip) => page.requests.some((u) => u.includes(clip));

// ---------------------------------------------------------------- the run
async function main() {
  if (!existsSync(BIN)) throw new Error("build first: swift build");
  const { chromium } = await import(join(findPlaywright(), "index.mjs"));
  cleanupMac();
  await startBackend();
  await startSite();
  browser = await chromium.launch({ executablePath: findShell(), headless: true, args: ["--mute-audio"] });
  startMac();
  await sleep(4000);

  const r = BACKEND === "relay" ? await mac(`create hosted - 小王 lulu 0 ${TEXT.name}`) : await mac(`create firebase ${baseURL} 小王 lulu 0 ${TEXT.name}`);
  ok(r.ok && /^G1-/.test(r.code ?? ""), "Mac creates the group", r.error);
  const code = r.code;
  const invite = BACKEND === "firebase" ? `来噜噜客厅开黑：${code}　数据库 ${baseURL}（打开噜噜桌宠 → 设置 → 群 → 加入）` : `来噜噜客厅开黑：${code}（打开噜噜桌宠 → 设置 → 群 → 加入）`;
  await mac("open");

  // ---- web, never paired: first run → 一个人用 → 噜妹 + outfit → invite on the same page → 加入并开始
  const web = await freshPage("web 阿杰");
  ok(await web.$eval(".setup", (e) => !e.hidden) && await web.$eval(".solo-setup", (e) => e.hidden), "first run opens on the pairing form (as before), 一个人用 is one click away");
  await shot(web, "01-第一次打开");
  await web.click("text=一个人用 / 只加群");
  await web.click('.solo-setup .segmented[aria-label="角色"] >> text=噜妹');
  const outfits = await web.$$eval('.solo-setup select[aria-label="造型"] option', (os) => os.map((o) => o.value));
  const pick = outfits.find((o) => o !== outfits[0]) ?? outfits[0];
  await web.selectOption('.solo-setup select[aria-label="造型"]', pick);
  await web.fill('.solo-setup textarea[aria-label="群码"]', invite);
  await web.click(".solo-setup >> text=看看这个群");
  await web.waitForSelector(".solo-setup >> text=加入并开始", { timeout: 15_000 });
  ok((await text(web, ".solo-join-result")).includes(TEXT.name) && (await text(web, ".solo-join-result")).includes("小王"), "「看看这个群」 shows the group's name and members", await text(web, ".solo-join-result"));
  await web.fill('.solo-setup input[aria-label="昵称"]', "阿杰");
  await web.click('.solo-setup .lg-swatch[aria-label="蓝"]');
  await shot(web, "02-一个人用-粘贴群邀请");
  await web.click(".solo-setup >> text=加入并开始");
  await web.waitForSelector(".tabbar", { timeout: 20_000 });
  await web.waitForSelector(".lounge .lg-pet", { timeout: 20_000 });
  await checkSoloApp(web, "web", "lumei");
  ok(await waitFor(() => loaded(web, idleClip("lumei", pick))), `web: the desktop pet is my own 噜妹 in ${pick} (its idle clip is loaded)`);
  const g = await web.evaluate(() => JSON.parse(localStorage.getItem("lulupet.group")));
  ok(g?.profile?.nick === "阿杰" && g.profile.character === "lumei" && g.profile.outfit === pick && g.profile.color === 1 && g.server === (BACKEND === "relay" ? "hosted" : "firebase"),
    `web: group joined with 昵称 阿杰, 噜妹, outfit ${pick}, 蓝`, JSON.stringify(g?.profile));
  ok(await web.evaluate(() => JSON.parse(localStorage.getItem("lulupet.outfitCurrent"))?.lumei) === pick, "web: the outfit picked on the first-run page is the pet's outfit");
  ok(await web.$eval('[role=tab][data-tab="lounge"]', (b) => b.getAttribute("aria-selected") === "true"), "web: lands on the 客厅 tab");

  // ---- Windows main renderer, never paired: first run → 一个人用 → 开始 → 设置 →「群」→ 加入一个群
  const win = await freshPage("Windows 小美", { desktop: true });
  await win.click("text=一个人用 / 只加群");
  await win.click(".solo-setup >> text=开始");
  await win.waitForSelector(".tabbar", { timeout: 20_000 });
  await checkSoloApp(win, "Windows", "lulu");
  const lumeiIdles = Object.keys(MANIFEST.characters.lumei.outfits).map((o) => idleClip("lumei", o));
  ok(await waitFor(() => Object.keys(MANIFEST.characters.lulu.outfits).some((o) => loaded(win, idleClip("lulu", o)))) && !lumeiIdles.some((c) => loaded(win, c)),
    "Windows: the desktop pet is my own 噜噜 (a 噜噜 idle clip, no 噜妹 — there is no TA to draw)");
  ok(await waitFor(() => win.evaluate(() => window.__lounge.inGroup === false), { timeout: 5000 }), "Windows solo, no group yet: the tray shows 「群…」");
  await win.click('[role=tab][data-tab="settings"]');
  await win.waitForSelector("section.set-section:has(h3:text-is('群'))", { timeout: 10_000 });
  ok((await text(win, "section.set-section:has(h3:text-is('连接'))")).includes("和 TA 配对…"), "Windows: 设置 → 连接 offers 「和 TA 配对…」");
  await shot(win, "03-一个人用-设置", { fullPage: true });
  await win.click("text=加入一个群");
  await win.fill('textarea[aria-label="群码"]', invite);
  await win.click("text=看看这个群");
  await win.waitForSelector("text=我是新成员，加入", { timeout: 15_000 });
  const sec = await win.$("section.set-section:has(h3:text-is('群'))");
  await sec.$eval('input[aria-label="昵称"]', (el) => { el.value = "小美"; el.dispatchEvent(new Event("input", { bubbles: true })); });
  await (await sec.$('.lg-swatch[aria-label="粉"]')).click();
  await win.click("text=我是新成员，加入");
  await win.waitForSelector("text=复制邀请", { timeout: 15_000 });
  ok(await waitFor(() => win.evaluate(() => window.__lounge.inGroup === true), { timeout: 5000 }), "Windows solo: joined from 设置 →「群」, the tray hears 「在群里」 (「打开客厅」)");
  await win.click('[role=tab][data-tab="lounge"]');

  // ---- three members, messages both ways
  const st = await waitFor(async () => { const s = await macState(); return Object.keys(s.members ?? {}).length === 3 && (s.online ?? []).length === 3 && s; }, { timeout: 30_000 });
  ok(st, "3 members online, seen by the Mac (小王, 阿杰, 小美)", JSON.stringify((await macState()).members));
  ok(await waitFor(async () => (await web.$$(".lounge .lg-pet")).length === 3, { timeout: 20_000 }), "web: three pets in the 客厅");
  await mac(`text all ${TEXT.mac}`);
  ok(await waitFor(async () => (await text(web, ".lg-log")).includes(TEXT.mac), { timeout: 10_000 }), "Mac → solo web: the text is in the 客厅");
  await web.fill(".lg-say", TEXT.web);
  await web.press(".lg-say", "Enter");
  ok(await waitFor(async () => (await macState()).log?.some((m) => m.text === TEXT.web), { timeout: 10_000 }), "solo web → Mac: in the Mac's record");
  // Windows: the 客厅 is its own window (windows/renderer/lounge.html), talking to the main renderer's controller
  const lw = await win.ctx.newPage();
  await lw.setViewportSize({ width: 540, height: 400 });
  lw.on("pageerror", (e) => pageErrors.push(`Windows 客厅 window: ${e}`));
  await lw.goto(site.url + "/desktop-bridge/lounge.html");
  ok(await waitFor(async () => (await lw.$$(".lounge .lg-pet")).length === 3 && (await text(lw, ".lg-log")).includes(TEXT.mac), { timeout: 20_000 }),
    "Windows 客厅 window: three pets, and the Mac's text");
  await lw.fill(".lg-say", TEXT.win);
  await lw.press(".lg-say", "Enter");
  ok(await waitFor(async () => (await macState()).log?.some((m) => m.text === TEXT.win), { timeout: 10_000 }), "solo Windows → Mac: in the Mac's record");
  ok(await waitFor(async () => (await text(web, ".lg-log")).includes(TEXT.win) && (await text(lw, ".lg-log")).includes(TEXT.web), { timeout: 10_000 }),
    "solo web ↔ solo Windows see each other's text");
  await shot(lw, "05-Windows-客厅窗口");

  // no pair traffic from either solo page
  for (const [who, p] of [["web", web], ["Windows", win]]) {
    const pairs = p.requests.filter((u) => u.includes("/pairs/"));
    ok(pairs.length === 0, `${who}: never asks for /pairs/ (no pair channel, no 眼药水 sync, no device activity)`, pairs.slice(0, 3).join(" "));
  }
  await shot(web, "04-一个人用-在群里-客厅");
  ok(pageErrors.length === 0, "no page errors", pageErrors.slice(0, 6).join(" | "));
  await checkSockets();
}


/** v0.27: the relay's last counters line (`--metrics-every 2000`) and the per-mode check. */
async function checkSockets() {
  if (BACKEND !== "relay") return;
  await sleep(2500);
  const lines = relayOut.split("\n").filter((l) => l.startsWith("metrics "));
  const m = lines.length ? JSON.parse(lines.at(-1).slice(8)) : {};
  log(`relay counters (${SOCKET}): http ${m.http} upgrades ${m.upgrades} frames ${m.frames} presenceHeld ${m.presenceHeld} writeStatements ${m.writeStatements}`);
  if (SOCKET === "ws") ok(m.upgrades >= MIN_SOCKETS && m.frames > m.http, "everyone talked over sockets", JSON.stringify(m));
  if (SOCKET === "fallback") ok(m.upgrades === 0 && m.http > 0, "no sockets: everything over REST + SSE", JSON.stringify(m));
  if (SOCKET === "mixed") ok(m.upgrades >= 1 && m.http > 0 && m.frames > 0, "sockets and REST + SSE clients in one group", JSON.stringify(m));
}

if (SHOTS) mkdirSync(SHOTS, { recursive: true });
main().catch((e) => { console.error(e); ok(false, "run", String(e?.stack ?? e).slice(0, 800)); })
  .finally(async () => {
    await cleanup();
    const fails = results.filter((r) => !r.ok);
    console.log(`${results.length - fails.length} passed, ${fails.length} failed`);
    for (const f of fails) console.log("FAIL", f.name, f.detail);
    process.exit(fails.length ? 1 : 0);
  });
