// Real-browser check (headless Chromium via playwright-core): the page stores the pair key in IndexedDB
// (js/net/push-keys.js), the real sw.js receives a synthetic push (CDP ServiceWorker.deliverPushMessage) carrying a
// sealed message exactly as relay/core/push.js builds it, opens it with the stored non-extractable key and shows the
// notification. pushManager.subscribe is never called (it would contact a real push service). Only 127.0.0.1.
// (docs/upgrade-compat.md §40; not part of `node --test`: it needs a Chromium and playwright-core.)
//
//   CHROME_BIN="<…>/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" \
//     node scripts/web_push_browser_check.mjs "$PWD/web" <path to node_modules/playwright-core>
//
// Use full Chrome (not chrome-headless-shell: it has no notification permission, so showNotification always throws).
import http from "node:http";
import { readFile } from "node:fs/promises";
import { join, extname } from "node:path";
import { createRequire } from "node:module";

const WEB = process.argv[2];
const PW = process.argv[3];   // path to playwright-core
const require = createRequire(import.meta.url);
const { chromium } = require(PW);
const { buildPayload, messagePlan } = await import(join(WEB, "../relay/core/push.js"));

const TYPES = { ".js": "text/javascript", ".html": "text/html", ".json": "application/json", ".css": "text/css", ".png": "image/png", ".webmanifest": "application/manifest+json" };
const PAGE = `<!doctype html><meta charset="utf-8"><title>t</title><script type="module">
window.ready = (async () => {
  const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  await navigator.serviceWorker.ready;
  return reg.scope;
})();
</script>`;
const server = http.createServer(async (req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  if (path === "/__test.html") { res.writeHead(200, { "content-type": "text/html" }); return res.end(PAGE); }
  try {
    const body = await readFile(join(WEB, path === "/" ? "index.html" : path));
    res.writeHead(200, { "content-type": TYPES[extname(path)] ?? "application/octet-stream" });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_BIN, args: ["--disable-background-networking", "--disable-component-update", "--no-pings"] });
let ok = true;
const check = (cond, what) => { console.log(`${cond ? "ok  " : "FAIL"} ${what}`); if (!cond) ok = false; };
try {
  const ctx = await browser.newContext();
  await ctx.grantPermissions(["notifications"]);
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  let regId = null;
  cdp.on("ServiceWorker.workerRegistrationUpdated", (e) => { for (const r of e.registrations) if (!r.isDeleted) regId = r.registrationId; });
  await cdp.send("ServiceWorker.enable");
  await page.goto(`${origin}/__test.html`);
  console.log("scope", await page.evaluate(() => window.ready));
  for (let i = 0; i < 50 && !regId; i++) await new Promise((r) => setTimeout(r, 100));
  check(!!regId, "service worker registered");

  const code = "R1ABCDEFGHJKLMNPQRSTUVWXYZ";
  const sealed = await page.evaluate(async (code) => {
    const { savePairKey, readPairKey } = await import("/js/net/push-keys.js");
    const e2e = await import("/js/core/e2e.js");
    await savePairKey({ server: "hosted", pairCode: code });
    const rec = await readPairKey();
    const k = await e2e.derive(e2e.parseHostedCode(code));
    const msg = { from: "lumei", kind: "text", text: "真浏览器里解开了 🍲", ts: Date.now(), v: 1 };
    const env = await e2e.sealMessage(k, "-OBrowserPush000001", msg, "m");
    const remind = await e2e.sealMessage(k, "-OBrowserPush000002", { from: "lumei", kind: "remind", remind: "stand", ts: Date.now(), v: 1 }, "r");
    // pushManager.subscribe is NOT called: it would register with Google's real push service.
    return { env, remind, stored: !!rec && rec.key instanceof CryptoKey && rec.key.extractable === false, routingId: rec.routingId === k.routingId };
  }, code);
  check(sealed.stored, "pair key stored in IndexedDB as a non-extractable CryptoKey");
  check(sealed.routingId, "stored routing id matches the code");


  const deliver = async (key, env) => {
    const payload = buildPayload(key, env, messagePlan(env, Date.now()));
    await cdp.send("ServiceWorker.deliverPushMessage", { origin: origin + "/", registrationId: regId, data: JSON.stringify(payload) });
  };
  await deliver("-OBrowserPush000001", sealed.env);
  await deliver("-OBrowserPush000002", sealed.remind);
  let notes = [];
  for (let i = 0; i < 50; i++) {
    notes = await page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => ({ title: n.title, body: n.body, tag: n.tag, data: n.data, actions: n.actions?.map((a) => a.title) })));
    if (notes.length >= 2) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  console.log(JSON.stringify(notes, null, 1));
  const m = notes.find((n) => n.tag === "msg--OBrowserPush000001");
  check(m?.title === "噜妹说：" && m?.body === "真浏览器里解开了 🍲", "message opened in the real service worker");
  const r = notes.find((n) => n.tag === "msg--OBrowserPush000002");
  check(r?.body === "噜妹叫你起来动动 🧍" && r?.data?.remind === "stand", "partner reminder opened, remind kind kept");

  // key removed → the fallback line
  await page.evaluate(async () => { const { clearPairKey } = await import("/js/net/push-keys.js"); await clearPairKey(); });
  await deliver("-OBrowserPush000003", sealed.env);
  for (let i = 0; i < 50; i++) {
    notes = await page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => ({ body: n.body, tag: n.tag })));
    if (notes.some((n) => n.tag === "msg--OBrowserPush000003")) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  check(notes.find((n) => n.tag === "msg--OBrowserPush000003")?.body === "TA 给你发了一条消息", "no key → content-free fallback, still shown");
} finally {
  await browser.close();
  server.close();
}
console.log(ok ? "ALL OK" : "FAILED");
process.exit(ok ? 0 : 1);
