#!/usr/bin/env node
// 噜噜客厅 (groups P1) across platforms: ONE group with two Mac instances, two web browsers and the Windows client
// (its main renderer + the separate 客厅 window page), on the local Node relay or on tools/fake_firebase.py.
//
//   node tools/e2e_groups_cross.mjs relay|firebase [--shots DIR]
//
// Members: 小王 = Mac A (+ a second device: a web tab of 小王 — the seat hand-over), 阿杰 = web, 小美 = Windows,
// 可可 = Mac B. relay: the Mac creates the group and the others join through their own UI; firebase: the web
// creates it in its settings form and the Macs join. Checks: same default spots, the same x for every pet on every
// client after drags (Mac and web), 集合 spots + step-aside, text to 大家 / @one, sticker, poke, emotes (bubble
// everywhere), gather + replies across platforms, the Windows 集合 behind a fullscreen app, rename / profile /
// leave / recode, the seat hand-over between 小王's Mac and 小王's web tab, and a grep of what the server stores.
//
// Needs: `swift build` (.build/debug/LuluPet), Playwright (playwright-core from the npx cache, or PW=<dir>) and a
// Chromium headless shell (SHELL_BIN=<path>, default: the newest in ~/Library/Caches/ms-playwright). Mac instances run
// `--offscreen --profile tmp-xg-*` with sound off and autoHideFullscreen=false; browsers are headless and muted.
// Nothing touches /Applications/LuluPet.app, com.lulupet.app or the default profile; ports are fixed and never 18765;
// processes, profiles and defaults domains are removed on exit.
//
// v0.27 sockets (relay only): LULU_E2E_SOCKET=ws (default: every client on one WebSocket per room), fallback (the relay
// refuses sockets, `--no-ws`: everyone on REST + SSE), mixed (some clients talk like pre-v0.27 ones: Mac B runs `--no-relay-socket`, 阿杰's browser has no WebSocket).
// LULU_E2E_PORT_BASE moves the ports (default 18811, +2, +4). The relay's counters (HTTP requests, socket upgrades,
// frames) are checked at the end.
import { spawn, execFileSync } from "node:child_process";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, normalize, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHmac } from "node:crypto";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BACKEND = process.argv[2] === "firebase" ? "firebase" : "relay";
const SHOTS = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : null;
const SOCKET = process.env.LULU_E2E_SOCKET ?? "ws";   // v0.27: ws | fallback | mixed
const PORT_BASE = Number(process.env.LULU_E2E_PORT_BASE ?? 18811);
const PORTS = { relay: PORT_BASE, fake: PORT_BASE + 2, site: PORT_BASE + 4 };   // never 18765 (VM tooling)
const MIN_SOCKETS = 4;   // Mac A, Mac B, 阿杰, 小美 (Windows)
let relayOut = "";
const BIN = join(ROOT, ".build/debug/LuluPet");
const SUPPORT = join(homedir(), "Library/Application Support/LuluPet");
const LOGS = join(homedir(), "Library/Logs/LuluPet");
const MACS = { A: "tmp-xg-a", B: "tmp-xg-b" };
const ROOM = JSON.parse(readFileSync(join(ROOT, "relay/spec/group-room.json"), "utf8"));
const TEXT = { all: "今晚开黑吗？🎮 暗号 MANGO-5150", at: "可可你来不来 KIWI-2626", near1: "我先上线等你们 PAPAYA-7", near2: "马上来，等我倒杯水 GUAVA-8", name: "周五开黑小分队", rename: "周末开黑" };

const results = [];
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s]`, ...a);
const ok = (cond, name, detail = "") => { results.push({ ok: !!cond, name: `[${BACKEND}] ${name}`, detail: cond ? "" : String(detail).slice(0, 600) }); log(cond ? "PASS" : "FAIL", name, cond ? "" : detail); return !!cond; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred, { timeout = 20_000, step = 300 } = {}) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { last = await pred(); if (last) return last; } catch (e) { last = e; }
    await sleep(step);
  }
  return false;
}
const near = (a, b, tol = 0.02) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tol;

// ---------------------------------------------------------------- tools: playwright, headless shell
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
const work = mkdtempSync(join(tmpdir(), "lulu-xgrp-"));
const procs = [];
let browser = null, site = null;
function cleanupMacs() {
  for (const prof of Object.values(MACS)) {
    try { execFileSync("defaults", ["delete", "lulupet." + prof], { stdio: "ignore" }); } catch { /* none */ }
    rmSync(join(homedir(), `Library/Preferences/lulupet.${prof}.plist`), { force: true });
    rmSync(join(SUPPORT, prof), { recursive: true, force: true });
    if (existsSync(LOGS)) for (const f of readdirSync(LOGS)) if (f.includes(prof)) rmSync(join(LOGS, f), { force: true });
  }
}
async function cleanup() {
  await browser?.close().catch(() => {});
  site?.close();
  for (const p of procs) { try { p.kill("SIGTERM"); } catch { /* gone */ } }
  await sleep(1000);
  for (const p of procs) { try { p.kill("SIGKILL"); } catch { /* gone */ } }
  cleanupMacs();
  rmSync(work, { recursive: true, force: true });
}
process.on("SIGINT", async () => { await cleanup(); process.exit(1); });

// ---------------------------------------------------------------- backend
let baseURL, dbFile;
async function startBackend() {
  if (BACKEND === "relay") {
    dbFile = join(work, "relay.sqlite");
    procs.push(spawn("node", ["--disable-warning=ExperimentalWarning", join(ROOT, "relay/node/server.mjs"), "--port", String(PORTS.relay), "--host", "127.0.0.1", "--mode", "hosted", "--metrics-every", "2000", ...(SOCKET === "fallback" ? ["--no-ws"] : []), "--db", dbFile], { stdio: ["ignore", "pipe", "ignore"] }));
    procs.at(-1).stdout.on("data", (d) => { relayOut += d; });
    baseURL = `http://127.0.0.1:${PORTS.relay}`;
  } else {
    procs.push(spawn("python3", [join(ROOT, "tools/fake_firebase.py"), "--port", String(PORTS.fake), "--cors"], { stdio: "ignore" }));
    baseURL = `http://127.0.0.1:${PORTS.fake}`;
  }
  const up = await waitFor(() => fetch(baseURL + (BACKEND === "relay" ? "/" : "/.json")).then(() => true, () => false), { timeout: 10_000 });
  if (!up) throw new Error("backend did not start");
}

// ---------------------------------------------------------------- the web site (web/ + /desktop-bridge/ = windows/renderer)
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".png": "image/png", ".webp": "image/webp", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav" };
async function startSite() {
  site = http.createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    const bridge = path.startsWith("/desktop-bridge/");   // as windows/main.js serves it
    const base = bridge ? join(ROOT, "windows/renderer") : join(ROOT, "web");
    const file = normalize(join(base, bridge ? path.slice("/desktop-bridge/".length) : path === "/" ? "index.html" : path));
    if (!file.startsWith(base)) { res.writeHead(403).end(); return; }
    readFile(file).then((b) => { res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" }); res.end(b); }, () => res.writeHead(404).end());
  });
  await new Promise((r) => site.listen(PORTS.site, "127.0.0.1", r));
  return `http://127.0.0.1:${PORTS.site}`;
}

// ---------------------------------------------------------------- Mac instances (GroupHooks over a control file)
const macs = {};
function startMac(key) {
  const prof = MACS[key];
  for (const [k, t, v] of [["soundEnabled", "-bool", "false"], ["autoHideFullscreen", "-bool", "false"], ["bgmEnabled", "-bool", "false"]]) {
    execFileSync("defaults", ["write", "lulupet." + prof, k, t, v]);
  }
  const ctl = join(work, prof + ".ctl");
  writeFileSync(ctl, "");
  const args = ["--profile", prof, "--offscreen", "--demo-hooks", "--group-control", ctl, "--group-heartbeat", "4", "--group-no-wander", "--fake-idle", "3"];
  if (BACKEND === "relay") args.push("--relay-url", baseURL);
  if (BACKEND === "relay" && SOCKET === "mixed" && key === "B") args.push("--no-relay-socket");   // a pre-v0.27 Mac
  const p = spawn(BIN, args, { stdio: ["ignore", "ignore", "ignore"], cwd: ROOT, env: { ...process.env, LULU_RESOURCES: join(ROOT, "Resources") } });
  procs.push(p);
  macs[key] = { prof, ctl, seen: 0 };
}
async function mac(key, line, timeout = 25_000) {
  const m = macs[key];
  appendFileSync(m.ctl, line + "\n");
  const name = line.split(" ")[0];
  const out = m.ctl + ".out";
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (existsSync(out)) {
      const lines = readFileSync(out, "utf8").split("\n").filter(Boolean);
      for (let i = m.seen; i < lines.length; i++) {
        const o = JSON.parse(lines[i]);
        if (o.cmd === name) { m.seen = i + 1; return o; }
      }
    }
    await sleep(100);
  }
  return { ok: false, error: "timeout " + line.split(" ")[0] };
}
const macState = async (key) => (await mac(key, "state")).state ?? {};

// ---------------------------------------------------------------- browsers: web members and the Windows client
const pageErrors = [];
async function browserMember(name, { desktop = false, minimal = false, group = null, viewport = { width: 760, height: 900 } } = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, locale: "zh-CN", serviceWorkers: "block" });
  const pairCode = Array.from({ length: 24 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[Math.floor(Math.random() * 32)]).join("");
  const pair = BACKEND === "relay" ? { server: "hosted", pairCode: "R1" + pairCode, seat: "lulu" } : { databaseURL: baseURL, pairCode, seat: "lulu" };
  await ctx.addInitScript(({ relayURL, pair, minimal, group }) => {
    try {
      if (sessionStorage.getItem("seeded")) return;
      sessionStorage.setItem("seeded", "1");
      if (relayURL) localStorage.setItem("lulupet.devRelayURL", relayURL);
      localStorage.setItem("lulupet.config", JSON.stringify(pair));
      localStorage.setItem("lulupet.layout", JSON.stringify("panel"));
      localStorage.setItem("lulupet.minimal", JSON.stringify({ on: minimal }));
      localStorage.setItem("lulupet.panelTab", JSON.stringify("lounge"));
      localStorage.setItem("lulupet.devGroup", JSON.stringify({ heartbeatMs: 4000, noWander: true, logNotes: true }));
      if (group) localStorage.setItem("lulupet.group", JSON.stringify(group));   // a second device of that member
    } catch { /* storage blocked */ }
  }, { relayURL: BACKEND === "relay" ? baseURL : null, pair, minimal, group });
  if (BACKEND === "relay" && SOCKET === "mixed" && name === "阿杰") {
    await ctx.addInitScript(() => { window.WebSocket = undefined; });   // a pre-v0.27 page: REST + SSE only
  }
  if (desktop) {
    // the Windows main renderer's window.luluDesktop (preload.js), as far as groups use it
    await ctx.addInitScript(() => {
      window.__lounge = { opened: [], badges: [], fullscreen: false, idle: 1 };
      window.luluDesktop = {
        isDesktop: true, profile: "default", version: "test",
        openLounge: (o) => window.__lounge.opened.push(o), setLoungeBadge: (n) => window.__lounge.badges.push(n),
        setInGroup: (on) => { window.__lounge.inGroup = on; },
        isFullscreen: () => Promise.resolve(window.__lounge.fullscreen), getSystemIdleSeconds: () => Promise.resolve(window.__lounge.idle),
      };
    });
  }
  // v0.27: the relay socket goes through a proxy here, so a test can make a message write fail on it the way
  // `route(...).abort()` does for REST (the socket drops, like a lost connection).
  const net = { drop: false };
  if (BACKEND === "relay" && !(SOCKET === "mixed" && name === "阿杰")) {   // (Playwright's route would bring WebSocket back)
    await ctx.routeWebSocket(/\/(pairs|groups)\/[a-z2-7]{32}\/ws$/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((m) => {
        if (net.drop && typeof m === "string" && m.includes('"op":"put"') && m.includes('"path":"messages/')) {
          ws.close({ code: 1001, reason: "dropped by the test" });
          server.close();
          return;
        }
        server.send(m);
      });
      server.onMessage((m) => ws.send(m));
    });
  }
  const page = await ctx.newPage();
  page.ctx = ctx;
  page.net = net;
  page.member = name;
  page.on("pageerror", (e) => pageErrors.push(`${name}: ${e}`));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|WebSocket connection to .* failed/.test(m.text())) pageErrors.push(`${name}: ${m.text()}`); });
  page.on("dialog", (d) => d.accept(page.nextPrompt ?? undefined));
  await page.goto(site.url + "/index.html");
  await page.waitForSelector(minimal ? "#minimal-view:not([hidden]) .mi-head" : ".tabbar", { timeout: 20_000 });
  await page.keyboard.press("Escape").catch(() => {});
  return page;
}
async function openSettings(page) {
  await page.click('[role=tab][data-tab="settings"]');
  await page.waitForSelector("section.set-section:has(h3:text-is('群'))", { timeout: 10_000 });
  return page.$("section.set-section:has(h3:text-is('群'))");
}
async function fillProfile(page, { nick, character, color, outfit }) {
  const sec = await page.$("section.set-section:has(h3:text-is('群'))");
  await sec.$eval('input[aria-label="昵称"]', (el, v) => { el.value = v; el.dispatchEvent(new Event("input", { bubbles: true })); }, nick);
  await (await sec.$(`.segmented[aria-label="角色"] >> text=${character === "lumei" ? "噜妹" : "噜噜"}`)).click();
  await (await sec.$(`.lg-swatch[aria-label="${ROOM.colorNames[color]}"]`)).click();
  if (outfit) await sec.$eval('select[aria-label="造型"]', (el, v) => { el.value = v; el.dispatchEvent(new Event("change", { bubbles: true })); }, outfit);
}
/** Join through the settings form, as a person pasting the invite. `as` = a nick (second device) or null (new member). */
async function webJoin(page, code, profile, as = null, { slow = false } = {}) {
  await openSettings(page);
  await page.click("text=加入一个群");
  if (slow) {
    // typed by hand, slowly: the settings tab's background re-renders (heartbeats) must neither drop the text nor the
    // caret; they wait until focus leaves the tab, then run (found in the Windows VM: the invite vanished while typing)
    const sel = 'textarea[aria-label="群码"]';
    await page.click(sel);
    await page.evaluate(() => { window.__renders = 0; new MutationObserver(() => { window.__renders++; }).observe(document.querySelector(".settings"), { childList: true }); });
    await page.keyboard.type(code.slice(0, 12), { delay: 30 });
    await sleep(9000);   // a few 4 s heartbeats
    await page.keyboard.type(code.slice(12), { delay: 30 });
    const typed = await page.$eval(sel, (e) => ({ value: e.value, focused: document.activeElement === e }));
    const during = await page.evaluate(() => window.__renders);
    await page.evaluate(() => document.activeElement.blur());   // as when switching to WeChat to copy the rest
    await sleep(300);
    const after = await page.$eval(sel, (e) => e.value);
    const renders = await page.evaluate(() => window.__renders);
    ok(typed.value === code && typed.focused && during === 0 && after === code && renders > 0,
      "settings 「加入一个群」: slow typing survives the background re-renders (deferred while typing, run on focus out, text kept)",
      JSON.stringify({ kept: typed.value === code, focused: typed.focused, during, afterKept: after === code, renders }));
  } else await page.fill('textarea[aria-label="群码"]', code);
  if (BACKEND === "firebase") await page.fill('input[aria-label="Firebase 数据库地址"]', baseURL);
  await page.click("text=看看这个群");
  await page.waitForSelector(as ? `text=我是 ${as}` : "text=我是新成员，加入", { timeout: 10_000 });
  if (as) await page.click(`text=我是 ${as}`);
  else { await fillProfile(page, profile); await page.click("text=我是新成员，加入"); }
  await page.waitForSelector("text=复制邀请", { timeout: 15_000 });
  await page.click('[role=tab][data-tab="lounge"]');
}
async function webCreate(page, profile, name) {
  await openSettings(page);
  await page.click("text=建一个群");
  await fillProfile(page, profile);
  await page.fill('input[aria-label="群名"]', name);
  if (BACKEND === "firebase") {
    await page.click('.segmented[aria-label="放在哪"] >> text=自己的 Firebase');
    await page.fill('section.set-section:has(h3:text-is("群")) input[aria-label="Firebase 数据库地址"]', baseURL);
  }
  await page.click("text=建好了");
  await page.waitForSelector("text=复制邀请", { timeout: 15_000 });
  const g = await page.evaluate(() => JSON.parse(localStorage.getItem("lulupet.group")));
  await page.click('[role=tab][data-tab="lounge"]');
  return g;
}
/** slot → shown x (0…1) of every pet drawn in a lounge view of `page`. */
const viewXs = (page) => page.$$eval(".lounge .lg-pet", (els) => Object.fromEntries(els.filter((e) => e.style.opacity !== "0").map((e) => [e.dataset.slot, Number(e.dataset.x)])));
const viewText = (page, sel) => page.$eval(sel, (e) => e.textContent).catch(() => "");

// ---------------------------------------------------------------- the run
async function main() {
  if (!existsSync(BIN)) throw new Error("build first: swift build");
  const { chromium } = await import(join(findPlaywright(), "index.mjs"));
  cleanupMacs();
  await startBackend();
  site = await startSite().then((url) => Object.assign(site, { url }));
  browser = await chromium.launch({ executablePath: findShell(), headless: true, args: ["--mute-audio"] });
  startMac("A");
  startMac("B");
  await sleep(4000);

  // ---- create on one platform, join from the others
  const P = { wang: "小王", jie: "阿杰", mei: "小美", keke: "可可" };
  const jie = await browserMember(P.jie);
  const win = await browserMember(P.mei, { desktop: true });
  ok(await waitFor(() => win.evaluate(() => window.__lounge.inGroup === false), { timeout: 5000 }), "Windows, no group yet: the tray shows 「群…」, not an empty 客厅");
  let code;
  const slot = {};
  if (BACKEND === "relay") {
    const r = await mac("A", `create hosted - ${P.wang} lulu 0 ${TEXT.name}`);
    ok(r.ok && /^G1-/.test(r.code ?? ""), "Mac creates the group (G1 code)", r.error);
    code = r.code;
    slot.wang = r.slot;
    await webJoin(jie, code, { nick: P.jie, character: "lulu", color: 1, outfit: "bear" });
    await webJoin(win, code, { nick: P.mei, character: "lumei", color: 2, outfit: "lace" }, null, { slow: true });
    const rb = await mac("B", `join ${code} hosted - ${P.keke} lumei 4`);
    ok(rb.ok, "Mac B joins", rb.error);
  } else {
    const g = await webCreate(jie, { nick: P.jie, character: "lulu", color: 1, outfit: "bear" }, TEXT.name);
    ok(g?.code?.startsWith("G1") && g.server === "firebase", "web creates the group in its settings form (own Firebase)", JSON.stringify(g?.server));
    code = g.code;
    const ra = await mac("A", `join ${code} firebase ${baseURL} ${P.wang} lulu 0`);
    ok(ra.ok, "Mac A joins the web's group", ra.error);
    slot.wang = ra.slot;
    await webJoin(win, code, { nick: P.mei, character: "lumei", color: 2, outfit: "lace" }, null, { slow: true });
    const rb = await mac("B", `join ${code} firebase ${baseURL} ${P.keke} lumei 4`);
    ok(rb.ok, "Mac B joins", rb.error);
  }
  ok(await waitFor(() => win.evaluate(() => window.__lounge.inGroup === true), { timeout: 5000 }), "Windows: the app tells the tray it is in a group (「打开客厅」 instead of 「群…」)");
  for (const k of ["A", "B"]) await mac(k, "open");
  const loungeRequests = [];
  async function openLoungeWindow() {
    const p = await win.ctx.newPage();   // the Windows 客厅 window (no server of its own)
    await p.setViewportSize({ width: 540, height: 400 });
    p.on("request", (r) => loungeRequests.push(r.url()));
    p.on("pageerror", (e) => pageErrors.push(`Windows 客厅 window: ${e}`));
    await p.goto(site.url + "/desktop-bridge/lounge.html");
    return p;
  }
  let lw = await openLoungeWindow();

  const st = await waitFor(async () => { const s = await macState("A"); return Object.keys(s.members ?? {}).length === 4 && (s.online ?? []).length === 4 && s; }, { timeout: 30_000 });
  ok(st, "4 members online, seen by Mac A", JSON.stringify((await macState("A")).members));
  const bySlot = st.members ?? {};
  for (const [k, n] of Object.entries(P)) slot[k] = Object.keys(bySlot).find((s) => bySlot[s] === n);
  log("slots", JSON.stringify(slot));
  ok(new Set(Object.values(slot)).size === 4, "four different slots", JSON.stringify(slot));

  // every client draws every pet
  const views = { "Mac A": () => macState("A").then((s) => s.shown ?? {}), "Mac B": () => macState("B").then((s) => s.shown ?? {}), "web 阿杰": () => viewXs(jie), "Windows 客厅 window": () => viewXs(lw) };
  const allXs = async () => Object.fromEntries(await Promise.all(Object.entries(views).map(async ([k, f]) => [k, await f()])));
  const sameEverywhere = (xs, s, x, tol = 0.02) => Object.values(xs).every((m) => near(m[s], x, tol));
  let xs = await waitFor(async () => { const a = await allXs(); return Object.values(a).every((m) => Object.keys(m).length === 4) && a; }, { timeout: 30_000 });
  ok(xs, "four pets in every room (2 Macs, web, Windows window)", JSON.stringify(await allXs()));

  // default spots (before anybody moved): every client puts slot s at homeX(s)
  xs = await waitFor(async () => { const a = await allXs(); return Object.values(slot).every((s) => sameEverywhere(a, s, ROOM.homeX[s], 0.01)) && a; }, { timeout: 25_000 });
  ok(xs, "same default spot per slot on every client (relay/spec/group-room.json homeX)", JSON.stringify(await allXs()));
  if (SHOTS) await shots("01-默认站位");

  // ---- positions: a drag on a Mac and a drag on the web land in the same place everywhere
  await mac("A", "drag 0.62 1.5 15");
  xs = await waitFor(async () => { const a = await allXs(); return sameEverywhere(a, slot.wang, 0.62) && a; }, { timeout: 8000 });
  ok(xs, "Mac drag → same x everywhere", JSON.stringify(await allXs()));
  const box = await (await jie.$(".lg-pet.mine")).boundingBox();
  await jie.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await jie.mouse.down();
  for (let i = 1; i <= 10; i++) { await jie.mouse.move(box.x + box.width / 2 - i * 18, box.y + box.height / 2 - 10); await sleep(90); }
  await jie.mouse.up();
  await sleep(400);
  const jieX = (await viewXs(jie))[slot.jie];
  xs = await waitFor(async () => { const a = await allXs(); return sameEverywhere(a, slot.jie, jieX) && a; }, { timeout: 8000 });
  ok(Number.isFinite(jieX) && jieX < ROOM.homeX[slot.jie] - 0.1 && xs, `web drag (阿杰 → ${jieX}) → same x on both Macs and the Windows window`, JSON.stringify(await allXs()));

  // ---- messages across platforms
  await jie.fill(".lg-say", TEXT.all);
  await jie.press(".lg-say", "Enter");
  ok(await waitFor(async () => (await macState("A")).log?.some((m) => m.text === TEXT.all) && (await macState("B")).bubbles?.includes(slot.jie)
    && (await viewText(lw, ".lg-log")).includes(TEXT.all), { timeout: 8000 }), "web text to 大家: in the Macs' records, bubble over 阿杰 on Mac B, in the Windows window");
  await lw.selectOption(".lg-to", slot.keke);
  await lw.fill(".lg-say", TEXT.at);
  await lw.press(".lg-say", "Enter");
  ok(await waitFor(async () => { const b = await macState("B"), a = await macState("A"); return b.atMe === true && !a.atMe && b.log?.some((m) => m.text === TEXT.at && m.to === slot.keke); }, { timeout: 8000 }),
    "Windows @可可: 可可's Mac is called, 小王's is not");
  ok(await waitFor(async () => (await viewText(jie, ".lg-log")).includes(`@${P.keke} ${TEXT.at}`), { timeout: 6000 }), "…and the web shows it as @可可 to everyone");
  await mac("A", "sticker all flower");
  ok(await waitFor(async () => (await viewText(jie, ".lg-log")).includes("送你花") && (await viewText(lw, ".lg-log")).includes("送你花"), { timeout: 8000 }), "Mac sticker shows on the web and in the Windows window");
  // ... and as a picture in the bubble over 小王 (the Windows window loads only lounge.css: it needs its own .thumb rule)
  const thumbSize = (page) => page.$eval(`.lg-pet[data-slot="${slot.wang}"] .lg-bubble .thumb`, (e) => { const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }).catch(() => null);
  ok(await waitFor(async () => [await thumbSize(jie), await thumbSize(lw)].every((s) => s && s[0] >= 30 && s[1] >= 30), { timeout: 4000 }),
    "the sticker picture in the bubble has its size on the web and in the Windows window", JSON.stringify([await thumbSize(jie), await thumbSize(lw)]));
  // the Windows window: the card fills the window, the record scrolls inside it (the room never scrolls away)
  ok(await lw.evaluate(() => document.scrollingElement.scrollHeight <= innerHeight + 1 && getComputedStyle(document.querySelector(".lg-log")).overflowY === "auto"),
    "Windows 客厅 window: no page scroll, the record scrolls inside", JSON.stringify(await lw.evaluate(() => [document.scrollingElement.scrollHeight, innerHeight])));
  await mac("B", `poke ${slot.jie}`);
  ok(await waitFor(async () => (await viewText(jie, ".lg-log")).includes("戳了戳 我"), { timeout: 8000 }), "Mac poke @阿杰 arrives on the web (戳了戳 我)");

  // ---- gap 3: the record reads like a chat on the web / Windows too (as the Mac): newest at the bottom, followed while
  // at the bottom, left alone while scrolled up
  const logInfo = (page) => page.$eval(".lg-log", (e) => ({ top: e.scrollTop, max: e.scrollHeight - e.clientHeight, last: e.lastElementChild?.textContent ?? "", n: e.childElementCount }));
  ok(await waitFor(async () => { const i = await logInfo(jie), w = await logInfo(lw); return i.last.includes("戳了戳 我") && w.last.includes("戳了戳") && i.top >= i.max - 2 && w.top >= w.max - 2; }, { timeout: 4000 }),
    "gap 3: newest line at the bottom, scrolled to it (web and Windows window)", JSON.stringify([await logInfo(jie), await logInfo(lw)]));
  await mac("A", "text all 再来一句 FIG-1");
  await mac("A", "text all 再来一句 FIG-2");
  ok(await waitFor(async () => (await logInfo(jie)).max > 20, { timeout: 6000 }), "gap 3: the record overflows its box (setup)", JSON.stringify(await logInfo(jie)));
  await jie.$eval(".lg-log", (e) => { e.scrollTop = 0; });
  await mac("A", "text all 往上翻的时候来的 PLUM-9");
  ok(await waitFor(async () => (await logInfo(jie)).last.includes("PLUM-9"), { timeout: 8000 }) && (await logInfo(jie)).top <= 2 && (await logInfo(lw)).top >= (await logInfo(lw)).max - 2,
    "gap 3: scrolled up to read, a new line does not pull the record down; at the bottom it follows", JSON.stringify([await logInfo(jie), await logInfo(lw)]));
  await jie.$eval(".lg-log", (e) => { e.scrollTop = e.scrollHeight; });

  // ---- gap 1: a web send that does not go out says so (also after a reload), and 重发 sends it
  const dropPuts = (route) => (route.request().method() === "PUT" ? route.abort("internetdisconnected") : route.continue());
  await jie.route(/\/groups\/[a-z2-7]{32}\/messages\/[^/?]+\.json/, dropPuts);
  jie.net.drop = true;
  await jie.fill(".lg-say", "这句没发出去 MELON-4");
  await jie.press(".lg-say", "Enter");
  const failedLine = (page) => page.$eval(".lg-log", (e) => [...e.children].filter((d) => d.textContent.includes("MELON-4")).map((d) => ({ text: d.textContent, retry: !!d.querySelector(".lg-retry") }))).catch(() => []);
  ok(await waitFor(async () => (await failedLine(jie)).some((l) => l.retry && l.text.includes("没发出去 · 重发")), { timeout: 10_000 }),
    "gap 1: web — a failed send stays in the record as 「没发出去 · 重发」", JSON.stringify(await failedLine(jie)));
  await jie.reload();
  await jie.waitForSelector(".tabbar", { timeout: 20_000 });
  await jie.click('[role=tab][data-tab="lounge"]').catch(() => {});
  ok(await waitFor(async () => (await failedLine(jie)).some((l) => l.retry), { timeout: 10_000 }), "gap 1: …still there after a reload (kept in localStorage)", JSON.stringify(await failedLine(jie)));
  ok(!(await macState("A")).log?.some((m) => m.text.includes("MELON-4")), "gap 1: …and it really did not arrive");
  const nickColor = () => jie.$eval(".lg-log", (e) => [...e.children].find((d) => d.textContent.includes("MELON-4"))?.querySelector("b")?.style.color ?? "").catch(() => "");
  ok(await waitFor(async () => /^rgb\(61, 139, 253\)$/.test(await nickColor()), { timeout: 8000 }),
    "gap 4 (web): after the reload my line gets my colour once the members are known, not a former member's grey", await nickColor());
  if (SHOTS) await jie.screenshot({ path: join(SHOTS, `${BACKEND}-06-没发出去-网页.png`), clip: await (await jie.$(".lounge")).boundingBox() });
  await waitFor(async () => Object.keys(await viewXs(jie)).length === 4, { timeout: 15_000 });   // back in the room before going on
  await jie.unroute(/\/groups\/[a-z2-7]{32}\/messages\/[^/?]+\.json/, dropPuts);
  jie.net.drop = false;
  await jie.click(".lg-retry");
  ok(await waitFor(async () => (await macState("A")).log?.some((m) => m.text === "这句没发出去 MELON-4") && (await failedLine(jie)).length === 1 && !(await failedLine(jie))[0].retry, { timeout: 10_000 }),
    "gap 1: 重发 → it arrives on the Mac; one line left on the web, no mark", JSON.stringify(await failedLine(jie)));
  // the same from the Windows 客厅 window (its 「重发」 goes over the BroadcastChannel to the main renderer, which sends)
  await win.route(/\/groups\/[a-z2-7]{32}\/messages\/[^/?]+\.json/, dropPuts);
  win.net.drop = true;
  await lw.fill(".lg-say", "Windows 没发出去 QUINCE-6");
  await lw.press(".lg-say", "Enter");
  const winLine = () => lw.$eval(".lg-log", (e) => [...e.children].filter((d) => d.textContent.includes("QUINCE-6")).map((d) => !!d.querySelector(".lg-retry"))).catch(() => []);
  ok(await waitFor(async () => (await winLine()).includes(true), { timeout: 10_000 }), "gap 1: Windows 客厅 window — 「没发出去 · 重发」", JSON.stringify(await winLine()));
  await win.unroute(/\/groups\/[a-z2-7]{32}\/messages\/[^/?]+\.json/, dropPuts);
  win.net.drop = false;
  await lw.click(".lg-retry");
  ok(await waitFor(async () => (await macState("A")).log?.some((m) => m.text === "Windows 没发出去 QUINCE-6") && JSON.stringify(await winLine()) === "[false]", { timeout: 10_000 }),
    "gap 1: …重发 in the Windows window → it arrives", JSON.stringify(await winLine()));
  // emotes: the same bubble over the sender in every room
  await (await lw.$(".lg-pet.mine")).click();
  await lw.waitForSelector(".lg-emotes:not([hidden])");
  await lw.click('.lg-emotes button[aria-label="开心"]');
  ok(await waitFor(async () => (await macState("A")).bubbles?.includes(slot.mei)
    && (await jie.$eval(`.lg-pet[data-slot="${slot.mei}"] .lg-bubble`, (e) => !e.hidden && e.textContent)) === "🎉", { timeout: 6000 }), "Windows emote 开心: 🎉 over 小美 on the web, a bubble on the Mac",
    JSON.stringify({ mac: (await macState("A")).bubbles, web: await jie.$eval(`.lg-pet[data-slot="${slot.mei}"] .lg-bubble`, (e) => [e.hidden, e.textContent]).catch((e) => String(e).slice(0, 80)), pets: await viewXs(jie) }));
  await mac("A", "emote wave");
  ok(await waitFor(async () => (await jie.$eval(`.lg-pet[data-slot="${slot.wang}"] .lg-bubble`, (e) => !e.hidden && e.textContent)) === "👋"
    && (await lw.$eval(`.lg-pet[data-slot="${slot.wang}"] .lg-bubble`, (e) => !e.hidden && e.textContent)) === "👋", { timeout: 6000 }), "Mac emote wave: 👋 over 小王 on the web and in the Windows window");
  if (SHOTS) await shots("02-消息和表情");

  // ---- 开黑集合: Mac B calls, the web and Windows answer 来了, Mac A 等我 5 分钟
  await mac("B", "gather");
  ok(await waitFor(async () => (await win.evaluate(() => window.__lounge.opened.length)) > 0, { timeout: 8000 })
    && (await win.evaluate(() => window.__lounge.opened[0]?.focus)) === false, "集合 opens the Windows 客厅 window without focus");
  await jie.waitForSelector(".lg-banner:not([hidden]) >> text=来了", { timeout: 8000 });
  ok((await viewText(jie, ".lg-banner")).includes("等我 5 分钟") && (await viewText(jie, ".lg-banner")).includes("这次不了"), "web banner: 来了 / 等我 5 分钟 / 这次不了");
  await jie.click(".lg-banner >> text=来了");
  await lw.click(".lg-banner >> text=来了");
  await mac("A", "reply later");
  const coming = [slot.jie, slot.mei, slot.keke].sort();
  ok(await waitFor(async () => JSON.stringify((await macState("A")).gather?.coming) === JSON.stringify(coming), { timeout: 8000 }), `coming = caller + 来了 = ${coming}`, JSON.stringify((await macState("A")).gather));
  const spots = Object.fromEntries(coming.map((s, i) => [s, ROOM.gather.spots[String(coming.length)][i]]));
  xs = await waitFor(async () => { const a = await allXs(); return coming.every((s) => sameEverywhere(a, s, spots[s])) && sameEverywhere(a, slot.wang, ROOM.gather.asideRight) && a; }, { timeout: 15_000 });
  ok(xs, `集合 spots ${JSON.stringify(spots)} and 小王 steps aside to ${ROOM.gather.asideRight}, the same on every client`, JSON.stringify(await allXs()));
  ok((await macState("A")).banner?.startsWith(`${P.keke}喊大家开黑`), "Mac banner 「可可喊大家开黑！」");
  const pills = async (page) => page.$$eval(".lg-pet", (els) => Object.fromEntries(els.map((e) => [e.dataset.slot, e.querySelector(".lg-tag")?.textContent ?? ""])));
  const marked = (t) => Object.entries(t).filter(([, v]) => v.endsWith(" ✓")).map(([k]) => k).sort();
  ok(await waitFor(async () => [await pills(jie), await pills(lw)].every((t) => JSON.stringify(marked(t)) === JSON.stringify(coming)), { timeout: 6000 }),
    "✓ after the pills of the caller and everyone 来了 (not 等我 5 分钟), on the web and in the Windows window (as the Mac)",
    JSON.stringify([await pills(jie), await pills(lw)]));
  // a tab reloaded (or the Windows app restarted) while the 集合 runs: the banner and the ✓ come back from the local
  // record (the channel resumes after the newest message it had seen; found in the Windows VM after an upgrade)
  await jie.reload();
  await jie.waitForSelector(".tabbar", { timeout: 20_000 });
  await jie.click('[role=tab][data-tab="lounge"]').catch(() => {});
  ok(await waitFor(async () => (await viewText(jie, ".lg-banner")).includes("喊大家开黑") && JSON.stringify(marked(await pills(jie))) === JSON.stringify(coming), { timeout: 15_000 }),
    "web tab reloaded during the 集合: banner and ✓ are back", JSON.stringify([await viewText(jie, ".lg-banner"), await pills(jie)]));
  // two pets side by side in the 集合 both speak: the newer bubble rises above the older one, nothing covers (Mac + web)
  await jie.fill(".lg-say", TEXT.near1);
  await jie.press(".lg-say", "Enter");
  await sleep(500);
  await lw.selectOption(".lg-to", "");
  await lw.fill(".lg-say", TEXT.near2);
  await lw.press(".lg-say", "Enter");
  const rects = (page) => page.$$eval(".lg-pet", (els, want) => els.filter((e) => want.includes(e.dataset.slot)).map((e) => e.querySelector(".lg-bubble"))
    .filter((b) => b && !b.hidden).map((b) => { const r = b.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; }), [slot.jie, slot.mei]);
  const apart = (r) => r.length === 2 && (r[0][2] <= r[1][0] || r[1][2] <= r[0][0] || r[0][3] <= r[1][1] || r[1][3] <= r[0][1]);
  await sleep(700);   // the pop-in animation
  const macFrames = async () => Object.entries((await macState("A")).bubbleFrames ?? {}).filter(([s]) => s === slot.jie || s === slot.mei).map(([, f]) => [f[0], f[1], f[2], f[3]]);
  ok(await waitFor(async () => apart(await rects(jie)) && apart(await rects(lw)) && apart(await macFrames()), { timeout: 6000 }),
    "two pets side by side both speak: their bubbles do not cover each other (web, Windows window, Mac)",
    JSON.stringify({ web: await rects(jie), win: await rects(lw), mac: await macFrames() }));
  if (SHOTS) await shots("03-开黑集合");   // (with the two bubbles of 阿杰 and 小美 stacked)

  // ---- seat hand-over between 小王's Mac and 小王's web tab (same member, same slot)
  const wangWeb = await browserMember(P.wang + "（网页）");
  await webJoin(wangWeb, code, null, P.wang);
  const holder = async () => (await macState("A")).holder ?? "";
  const webWriting = () => wangWeb.$eval(".lounge", (e) => e.dataset.writing).catch(() => "");
  const keepWebBusy = async (ms) => { const end = Date.now() + ms; while (Date.now() < end) { await wangWeb.mouse.move(100 + Math.random() * 200, 100 + Math.random() * 200); await sleep(700); } };
  ok(await waitFor(async () => (await wangWeb.$$(".lounge .lg-pet")).length === 4, { timeout: 15_000 }), "小王's web tab joins as 小王 (no new member, four pets)");
  ok(await waitFor(async () => (await macState("A")).active === true && (await webWriting()) === "0", { timeout: 10_000 }), "both in use: the Mac keeps writing 小王, the web tab watches");
  await mac("A", "idle 120");
  ok(await waitFor(async () => { await keepWebBusy(1500); return (await webWriting()) === "1" && (await holder()).startsWith("web-") && (await macState("A")).active === false; }, { timeout: 25_000 }),
    "the Mac idle for a minute, the web tab in use → the web tab takes over 小王", await holder());
  await wangWeb.mouse.move(10, 10);
  const wBox = await (await wangWeb.$(".lg-pet.mine")).boundingBox();
  await wangWeb.mouse.move(wBox.x + wBox.width / 2, wBox.y + wBox.height / 2);
  await wangWeb.mouse.down();
  for (let i = 1; i <= 10; i++) { await wangWeb.mouse.move(wBox.x + wBox.width / 2 - i * 22, wBox.y + wBox.height / 2 - 10); await sleep(90); }
  await wangWeb.mouse.up();
  await sleep(400);
  const wangX = (await viewXs(wangWeb))[slot.wang];
  ok(await waitFor(async () => { const a = await allXs(); return sameEverywhere(a, slot.wang, wangX); }, { timeout: 8000 }), `a drag on 小王's web tab (→ ${wangX}) moves 小王 everywhere, the Mac included`, JSON.stringify(await allXs()));
  await mac("A", "idle 0");
  await mac("A", "drag 0.84 1.5 12");
  ok(await waitFor(async () => (await macState("A")).active === true && (await holder()) === (await macState("A")).device && (await webWriting()) === "0", { timeout: 10_000 }),
    "a drag on the Mac takes 小王 back at once; the web tab (in use too) does not take it again", await holder());
  ok(await waitFor(async () => sameEverywhere(await allXs(), slot.wang, 0.84), { timeout: 8000 }), "…and 小王 stands at 0.84 everywhere", JSON.stringify(await allXs()));
  // the desktop default: when neither is in use, the Mac writes even after the web tab had it
  await mac("A", "idle 120");
  ok(await waitFor(async () => { await keepWebBusy(1500); return (await webWriting()) === "1"; }, { timeout: 25_000 }), "web tab in use takes over from the idle Mac again");
  log("leaving 小王's web tab alone for ~65 s (it must count as not in use)…");
  await mac("A", "idle 600");
  ok(await waitFor(async () => (await macState("A")).active === true && (await webWriting()) === "0", { timeout: 100_000, step: 2000 }),
    "neither in use: the Mac (a desktop) takes 小王 back from the idle web tab", await holder());
  await mac("A", "idle 0");
  if (SHOTS) { await wangWeb.screenshot({ path: join(SHOTS, `${BACKEND}-04-交接-小王的网页.png`) }); log("📸 04"); }

  // ---- Windows: a 集合 behind a fullscreen app only lights the tray
  await win.evaluate(() => { window.__lounge.fullscreen = true; window.__lounge.opened.length = 0; window.__lounge.badges.length = 0; });
  await mac("A", "gather");
  ok(await waitFor(async () => (await win.evaluate(() => window.__lounge.badges.at(-1) ?? 0)) > 0, { timeout: 8000 })
    && (await win.evaluate(() => window.__lounge.opened.length)) === 0, "Windows behind a fullscreen app: no 客厅 window, a tray badge");

  // ---- gap 2 (Windows): @me / 集合 while the 客厅 window is closed → a (silent) system notification; not behind a
  // fullscreen app, not for a line to 大家
  const notes = () => win.evaluate(() => (window.__groupNotes ?? []).map((n) => `${n.title} | ${n.body}`));
  ok((await notes()).length === 0, "gap 2: Windows — no notification for the 集合 behind a fullscreen app", JSON.stringify(await notes()));
  await lw.close();
  await sleep(800);
  await win.evaluate(() => { window.__lounge.fullscreen = false; });
  await mac("B", `text ${slot.mei} 小美在吗 PEACH-1`);
  await mac("B", "text all 给大家的 PEACH-2");
  ok(await waitFor(async () => (await notes()).some((n) => n.includes(`${P.keke} @了你`) && n.includes("PEACH-1")), { timeout: 8000 }),
    "gap 2: Windows — @小美 with the 客厅 window closed → a system notification 「可可 @了你」", JSON.stringify(await notes()));
  ok(!(await notes()).some((n) => n.includes("PEACH-2")), "gap 2: …none for a line to 大家");
  await win.evaluate(() => { window.__lounge.fullscreen = true; });
  await mac("B", `text ${slot.mei} 全屏的时候 PEACH-3`);
  await sleep(2500);
  ok(!(await notes()).some((n) => n.includes("PEACH-3")), "gap 2: …none behind a fullscreen app", JSON.stringify(await notes()));
  await win.evaluate(() => { window.__lounge.fullscreen = false; });
  lw = await openLoungeWindow();

  // ---- gap 5: 极简模式 has the group too — one plain row 「🏠 客厅 · N 人在」 with the unread count; a click opens the
  // 客厅 (a sheet here: no Document PiP in this browser). A second device of 阿杰 in 极简模式.
  const jieGroup = await jie.evaluate(() => JSON.parse(localStorage.getItem("lulupet.group")));
  const mini = await browserMember(P.jie + "（极简）", { minimal: true, group: jieGroup, viewport: { width: 420, height: 680 } });
  const row = () => mini.$eval(".mi-lounge", (e) => (e.hidden ? null : e.textContent)).catch(() => null);
  ok(await waitFor(async () => /^🏠 客厅 · [34] 人在$/.test((await row()) ?? ""), { timeout: 15_000 }), "gap 5: 极简模式 — the 客厅 row 「🏠 客厅 · N 人在」", await row());
  ok(await mini.$$eval(".mi-lounge canvas, .mi-lounge .lg-pet", (els) => els.length) === 0, "gap 5: …no pets, nothing animated in the row");
  await mac("A", "text all 极简模式也看得到 KIWANO-5");
  ok(await waitFor(async () => (await row())?.endsWith("1 条新消息"), { timeout: 8000 }), "gap 5: a new message → 「1 条新消息」 on the row", await row());
  if (SHOTS) { await mini.screenshot({ path: join(SHOTS, `${BACKEND}-07-极简模式-客厅一行.png`) }); log("📸 07"); }
  await mini.evaluate(() => { Object.defineProperty(window, "documentPictureInPicture", { value: undefined, configurable: true }); });
  await mini.click(".mi-lounge");
  ok(await waitFor(async () => (await mini.$$(".sheet .lounge .lg-pet")).length >= 3 && !(await row())?.includes("新消息"), { timeout: 10_000 }),
    "gap 5: a click opens the 客厅 (pets, record) and the unread count goes", await row());
  ok((await viewText(mini, ".sheet .lg-log")).includes("KIWANO-5"), "gap 5: …with the record");
  if (SHOTS) { await sleep(1200); await mini.screenshot({ path: join(SHOTS, `${BACKEND}-08-极简模式-打开客厅.png`) }); log("📸 08"); }
  await mini.keyboard.press("Escape");
  await sleep(600);
  await mac("A", "text all 关上以后又来一句 KIWANO-6");
  ok(await waitFor(async () => (await row())?.endsWith("1 条新消息"), { timeout: 8000 }), "gap 5: closed again → new messages count again", await row());
  await mini.ctx.close();

  // ---- rename / profile / leave / recode
  win.nextPrompt = TEXT.rename;
  await openSettings(win);
  await win.click("section.set-section:has(h3:text-is('群')) >> text=改名");
  ok(await waitFor(async () => (await macState("A")).name === TEXT.rename && (await viewText(jie, ".lg-name")).includes(TEXT.rename), { timeout: 10_000 }), "Windows renames the group: the Macs and the web show it");
  await win.click('[role=tab][data-tab="lounge"]');
  await mac("B", "profile 可可酱 lumei 5");
  ok(await waitFor(async () => (await jie.$eval(`.lg-pet[data-slot="${slot.keke}"] .lg-tag`, (e) => e.textContent).catch(() => "")) === "可可酱"
    && (await macState("A")).members?.[slot.keke] === "可可酱", { timeout: 10_000 }), "Mac B changes its nick: the web pill and Mac A follow");
  const r = await mac("B", "leave");
  ok(r.ok && await waitFor(async () => !(await viewXs(jie))[slot.keke] && !(await viewXs(lw))[slot.keke] && !(await macState("A")).members?.[slot.keke], { timeout: 15_000 }),
    "Mac B leaves: gone from the web, the Windows window and Mac A", r.error);
  const rc = await mac("A", "recode");
  ok(rc.ok && /^G1-/.test(rc.code ?? "") && rc.code !== code, "Mac A re-codes (new group)", rc.error);
  ok(await waitFor(async () => /新群码/.test(await viewText(jie, ".lg-notice")) && /新群码/.test(await viewText(lw, ".lg-notice")), { timeout: 15_000 }), "the web and the Windows window read the old group as moved");
  if (SHOTS) await lw.screenshot({ path: join(SHOTS, `${BACKEND}-05-换码以后-Windows.png`) });

  // ---- the Windows window never talked to the server; Windows writes as a desktop ("win-…")
  ok(!loungeRequests.some((u) => u.startsWith(baseURL)), "the Windows 客厅 window itself never talks to the server");

  // ---- what the server stores: no plaintext, no code, no key
  const secret = code.replace(/^G1-?/i, "").replace(/-/g, "").toUpperCase();
  const hkdf = (info, n) => {
    const prk = createHmac("sha256", "lulupet-hosted-v1").update(secret).digest();
    let out = Buffer.alloc(0), t = Buffer.alloc(0);
    for (let i = 1; out.length < n; i++) { t = createHmac("sha256", prk).update(Buffer.concat([t, Buffer.from(info), Buffer.from([i])])).digest(); out = Buffer.concat([out, t]); }
    return out.subarray(0, n);
  };
  const key = hkdf("lulupet/group-e2e/v1", 32);
  let dump;
  if (BACKEND === "relay") {
    dump = execFileSync("sqlite3", [dbFile, ".dump"], { maxBuffer: 64 << 20 }).toString();
    for (const f of ["relay.sqlite-wal"]) if (existsSync(join(work, f))) dump += readFileSync(join(work, f)).toString("latin1");
  } else {
    // only the groups subtree: the browsers' own test pairs live under /pairs/ (self-hosted pairs are plaintext by design)
    dump = await (await fetch(baseURL + "/groups.json")).text();
  }
  const needles = [secret, code, key.toString("hex"), key.toString("base64"), key.toString("base64url"), TEXT.all, TEXT.at, TEXT.near1, TEXT.near2, "MANGO", "KIWI", "PAPAYA", "GUAVA",
    TEXT.name, TEXT.rename, ...Object.values(P), "可可酱", "lumei", "classic", "bear", "lace", "flower", "gather", "roomOpen", "facing", "activeAt", "memberAt", "happy", "wave"];
  const hits = needles.filter((n) => dump.includes(n));
  ok(dump.length > 2000 && hits.length === 0, `${BACKEND === "relay" ? "relay SQLite (+WAL)" : "fake Firebase /groups tree"} (${dump.length} bytes) holds no plaintext / code / key`, `hits=${hits}`);
  ok(/"device":"win-[a-z0-9-]+"/i.test(dump) || /win-[0-9a-f]{6,}/i.test(dump), "the Windows client's heartbeats carry a desktop device id (win-…)");
  ok((await macState("A")).dropped === 0, "Mac A opened every envelope");
  ok(pageErrors.length === 0, "no page errors in the browsers", pageErrors.slice(0, 6).join(" | "));
  await checkSockets();

  async function shots(tag) {
    await sleep(1200);
    const name = (who) => join(SHOTS, `${BACKEND}-${tag}-${who}.png`);
    await mac("A", `snapshot ${name("Mac-小王")}`);
    await jie.screenshot({ path: name("网页-阿杰"), clip: await (await jie.$(".lounge")).boundingBox() });
    await lw.screenshot({ path: name("Windows-小美") });
    log("📸", tag);
  }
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
    if (SHOTS) writeFileSync(join(SHOTS, `${BACKEND}-results.json`), JSON.stringify(results, null, 1));
    console.log(`${results.length - fails.length} passed, ${fails.length} failed`);
    for (const f of fails) console.log("FAIL", f.name, f.detail);
    process.exit(fails.length ? 1 : 0);
  });
