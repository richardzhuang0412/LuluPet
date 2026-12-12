// 噜噜 web service worker (v1 spec §7.4 / §13.4, v2 spec §2.7 / §5).
// - Shell (html / js / css / manifests / version.json / assets/manifest.json): network first with HTTP revalidation,
//   cache when offline. The shell is also pre-cached on install so the installed app opens offline.
// - Everything else under assets/ (sprites, stickers, sounds — manifest v2 file names carry a content hash): cache
//   first, kept forever. Files that a newer assets/manifest.json no longer names are dropped on the next activate.
// - Cross-origin requests (Firebase, Open-Meteo) are never touched.
// - Notification buttons: post {type:"lulupet-notification", action, data} to the open page(s); with no page open,
//   keep the click in Cache Storage and open the page, which takes it (js/ui/notify.js takePending).
//   kinds: message · partner-remind (马上 / 等会儿) · own-remind (喝了 / 好的 · 等会儿) · eyedrops (滴了 / 等会儿) · pomodoro.
//   Dismissing my own reminder (own-remind / eyedrops) is posted as action "close" (= 喝了 for water / stand, the Mac
//   bubble rule; = 等会儿 for eye drops: the nag comes back in 15 minutes).
// - Web Push ('push', bottom of this file): TA's messages and my eye drops while no page of mine is open.

const SHELL = "lulupet-shell-v2";
const ASSETS = "lulupet-assets-v2";
const PENDING = "lulupet-pending";
const PENDING_URL = new URL("pending-action", self.registration.scope).href;
const SHELL_FILES = ["./", "index.html", "css/app.css", "css/pip.css", "css/minimal.css", "css/lounge.css", "js/app.js", "manifest.webmanifest",
  "icons/icon-192.png", "icons/favicon-32.png", "icons/bell-32.png", "icons/bell-192.png"];

const scopePath = new URL(self.registration.scope).pathname;
const isHashed = (path) => path.startsWith(scopePath + "assets/") && path !== scopePath + "assets/manifest.json"
  && path !== scopePath + "assets/README.md";

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    await Promise.all(SHELL_FILES.map((f) => cache.add(new Request(new URL(f, self.registration.scope), { cache: "no-cache" })).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keep = new Set([SHELL, ASSETS, PENDING]);
    for (const k of await caches.keys()) {
      if (!k.startsWith("lulupet-") || keep.has(k)) continue;
      if (k === "lulupet-assets-v1") await migrateAssets(k);
      await caches.delete(k);
    }
    await pruneAssets();
    await self.clients.claim();
  })());
});

/** v1 → v2: hashed sprite / sticker files keep their names, so they move over instead of downloading again. */
async function migrateAssets(old) {
  try {
    const from = await caches.open(old), to = await caches.open(ASSETS);
    for (const req of await from.keys()) { const r = await from.match(req); if (r) await to.put(req, r); }
  } catch { /* best effort */ }
}

/** Drops cached asset files the current manifest no longer references (each asset is downloaded once per device). */
async function pruneAssets() {
  try {
    const r = await fetch(new URL("assets/manifest.json", self.registration.scope), { cache: "no-cache" });
    if (!r.ok) return;
    const text = await r.text();
    const cache = await caches.open(ASSETS);
    for (const req of await cache.keys()) {
      const name = new URL(req.url).pathname.split("/").pop();
      if (name && !text.includes(name)) await cache.delete(req);
    }
  } catch { /* offline: next time */ }
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET" || req.headers.has("range")) return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(scopePath)) return;
  if ((req.headers.get("accept") || "").includes("text/event-stream")) return;
  if (url.pathname === scopePath + "pending-action") return;
  event.respondWith(isHashed(url.pathname) ? cacheFirst(req) : networkFirst(req));
});

async function cacheFirst(req) {
  const cache = await caches.open(ASSETS);
  const hit = await cache.match(req, { ignoreSearch: true });
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok && res.type === "basic") cache.put(req, res.clone());
  return res;
}

async function networkFirst(req) {
  const cache = await caches.open(SHELL);
  try {
    const res = await fetch(req, { cache: "no-cache" });
    if (res.ok && res.type === "basic") cache.put(req, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(req, { ignoreSearch: req.mode === "navigate" });
    if (hit) return hit;
    if (req.mode === "navigate") {
      const index = await cache.match(scopePath) || await cache.match(scopePath + "index.html");
      if (index) return index;
    }
    throw err;
  }
}

async function windows() {
  const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  return all.filter((c) => new URL(c.url).pathname.startsWith(scopePath));
}

async function deliver(payload, focus) {
  const list = await windows();
  if (list.length) {
    for (const c of list) c.postMessage(payload);
    if (focus) {
      const c = list.find((x) => x.focused) || list[0];
      try { await c.focus(); } catch { /* not allowed */ }
    }
    return;
  }
  if (payload.action !== "open" && payload.action !== "close") {
    const cache = await caches.open(PENDING);
    await cache.put(PENDING_URL, new Response(JSON.stringify({ ...payload, at: Date.now() }), { headers: { "content-type": "application/json" } }));
  }
  if (payload.action !== "close") await self.clients.openWindow(self.registration.scope);
}

self.addEventListener("notificationclick", (event) => {
  const n = event.notification;
  n.close();
  const action = event.action || "open";
  const payload = { type: "lulupet-notification", action, data: n.data || null };
  // A pushed eye drop's 等会儿 needs no page: the server nags again in 15 minutes (tell an open page, don't open one).
  if (n.data?.push && n.data.kind === "eyedrops" && action === "later") {
    event.waitUntil(windows().then((list) => { for (const c of list) c.postMessage(payload); }));
    return;
  }
  event.waitUntil(deliver(payload, action === "open"));
});

self.addEventListener("notificationclose", (event) => {
  const data = event.notification.data || null;
  if (data?.kind !== "own-remind" && data?.kind !== "eyedrops") return;
  event.waitUntil(windows().then((list) => {
    for (const c of list) c.postMessage({ type: "lulupet-notification", action: "close", data });
  }));
});

// ---- Web Push (spec docs/superpowers/specs/2026-10-22-web-push.md): functions/ sends
// {v, kind: "message" | "partner-remind" | "eyedrops", title, body, tag, key?, remind?, slot?, silent?}. Shown like
// js/ui/notify.js does (same tags, so a notification the open page made itself is replaced, not doubled); the click
// goes through notificationclick above with data.push = true. Every push must show a notification (userVisibleOnly).
// Safari on iOS shows no action buttons: a tap opens the app, which shows the reminder bubble itself.
const PUSH_KINDS = ["message", "partner-remind", "eyedrops"];

function pushNotification(p) {
  const kind = PUSH_KINDS.includes(p?.kind) ? p.kind : "message";
  const text = (v, max, fallback) => (typeof v === "string" && v ? v.slice(0, max) : fallback);
  const id = (v) => (typeof v === "string" && v.length <= 64 ? v : null);
  const icon = new URL("icons/icon-192.png", self.registration.scope).href;
  const actions = kind === "partner-remind" ? [{ action: "now", title: "马上" }, { action: "later", title: "等会儿" }]
    : kind === "eyedrops" ? [{ action: "done", title: "滴了" }, { action: "later", title: "等会儿" }] : [];
  const max = typeof self.Notification?.maxActions === "number" ? self.Notification.maxActions : actions.length;
  const tag = text(p?.tag, 80, undefined);
  return {
    title: text(p?.title, 64, "噜噜桌宠"),
    options: {
      body: text(p?.body, 160, "有新消息"), icon, badge: icon, tag, actions: actions.slice(0, max),
      silent: p?.silent === true, renotify: !!tag && kind !== "message",
      requireInteraction: kind !== "message",
      data: { kind, key: id(p?.key), remind: id(p?.remind), slot: id(p?.slot), push: true },
    },
  };
}

self.addEventListener("push", (event) => {
  let p = null;
  try { p = event.data ? event.data.json() : null; } catch { p = null; }
  event.waitUntil((async () => {
    if (p?.kind === "sealed") p = await openSealedPush(p);
    const { title, options } = pushNotification(p);
    await self.registration.showNotification(title, options)
      .catch(() => self.registration.showNotification(title, { body: options.body, icon: options.icon, tag: options.tag, data: options.data }));
  })());
});

// ---- 噜噜中转 pushes (v0.30, docs/upgrade-compat.md §40; relay/core/push.js): the relay cannot read messages, so it
// sends {v, kind: "sealed", key, tag, p, title, body, sealed?, silent?}: `sealed` is the message's end-to-end envelope
// as stored, `title` / `body` a content-free line for when it cannot be opened here. The pair key is the page's
// non-extractable CryptoKey, kept in IndexedDB "lulupet-push" (js/net/push-keys.js) while push is on. The copy below
// is functions/src/rules.js messagePush (web/tests/push.test.mjs checks they agree).
const PUSH_DB = "lulupet-push";
const NAMES = { lulu: "噜噜", lumei: "噜妹" };

function pushKeyRecord() {
  return new Promise((resolve) => {
    try {
      const req = self.indexedDB.open(PUSH_DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore("keys");
      req.onerror = () => resolve(null);
      req.onsuccess = () => {
        const db = req.result;
        try {
          const get = db.transaction("keys", "readonly").objectStore("keys").get("pair");
          get.onsuccess = () => { db.close(); resolve(get.result ?? null); };
          get.onerror = () => { db.close(); resolve(null); };
        } catch { db.close(); resolve(null); }
      };
    } catch { resolve(null); }
  });
}

/** js/core/e2e.js canonical(): sorted keys, no whitespace. */
function canonicalOuter(outer) {
  return "{" + Object.keys(outer).sort().map((k) => `${JSON.stringify(k)}:${JSON.stringify(outer[k])}`).join(",") + "}";
}
function unb64url(s) {
  return Uint8Array.from(atob(String(s).replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
}

/** The relay's payload → the payload pushNotification shows: the real message when it opens, else its fallback. */
async function openSealedPush(p) {
  const fallback = { v: 1, kind: "message", key: p.key, tag: p.tag, title: p.title, body: p.body, silent: p.silent === true };
  try {
    const env = p.sealed;
    const rec = env && typeof p.key === "string" ? await pushKeyRecord() : null;
    if (!rec?.key || typeof rec.routingId !== "string") return fallback;
    const { n, c, ...outer } = env;
    const aad = new TextEncoder().encode(`lulupet/e2e/v1\n${rec.routingId}\nmessages/${p.key}\n${canonicalOuter(outer)}`);
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64url(n), additionalData: aad, tagLength: 128 }, rec.key, unb64url(c));
    const msg = JSON.parse(new TextDecoder().decode(pt));
    if (msg?.from !== outer.from || msg?.ts !== outer.ts) return fallback;
    const copy = sealedCopy(msg);
    return copy ? { ...copy, v: 1, key: p.key, tag: p.tag, silent: p.silent === true } : fallback;
  } catch {
    return fallback;
  }
}

/** Body text: ≤ 80 UTF-16 units (79 + 「…」), never inside a character. */
function clipPushBody(s) {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  if (t.length <= 80) return t;
  let out = "";
  const parts = typeof Intl !== "undefined" && Intl.Segmenter
    ? Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(t), (x) => x.segment) : Array.from(t);
  for (const ch of parts) { if (out.length + ch.length > 79) break; out += ch; }
  return out + "…";
}

/** An opened message → {kind, title, body, remind?} like functions messagePush, or null (nothing to show). */
function sealedCopy(msg) {
  const name = NAMES[msg?.character] ?? NAMES[msg?.from];
  if (!name) return null;
  const said = `${name}说：`;
  const kinds = ["water", "stand"];
  switch (msg.kind) {
    case "text":
      return typeof msg.text === "string" && msg.text ? { kind: "message", title: said, body: clipPushBody(msg.text) } : null;
    case "sticker": {
      const t = typeof msg.text === "string" && msg.text.startsWith("[表情] ") ? msg.text.slice(5).trim() : "";
      return { kind: "message", title: said, body: clipPushBody(`［表情］${t}`) };
    }
    case "poke": return { kind: "message", title: name, body: `${name}给你发了一颗爱心 ❤️` };
    case "visit": return { kind: "message", title: name, body: `${name}跑来找你玩啦` };
    case "remind": {
      if (msg.ackOf == null && kinds.includes(msg.remind)) {
        return { kind: "partner-remind", title: said, body: msg.remind === "water" ? `${name}叫你喝水啦 💧` : `${name}叫你起来动动 🧍`, remind: msg.remind };
      }
      if (msg.ackOf == null || typeof msg.remind !== "string") return null;
      let kind = msg.remind, answer = "now", late = msg.late === true;
      if (kind.endsWith(".later")) { kind = kind.slice(0, -6); answer = "later"; late = false; }
      if (!kinds.includes(kind)) return null;
      const w = kind === "water";
      const body = late ? (w ? "TA 终于喝啦 💧" : "TA 终于起来动啦")
        : answer === "now" ? (w ? "TA 说马上喝 💧" : "TA 说马上起来动动") : (w ? "TA 说等会儿再喝 ⏰" : "TA 说等会儿再动");
      return { kind: "message", title: name, body };
    }
    default:
      return null;
  }
}
