// §38 daily aggregate statistics (core/stats.js): User-Agent parsing, what a request is, in-memory batching, the
// store (hourly counters, salted distinct counts, salt rotation and deletion), the bearer-token endpoint (404 unless
// right), the Node server end to end (REST, SSE, WebSocket frames) and the Worker path (isolate collector → RelayStats).
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { RID } from "./helpers.mjs";
import { sqliteAdapter, startRelay } from "../node/server.mjs";
import {
  clientOf, clientOfRequest, clientTag, CLIENT_HEADER, CLIENT_PARAM, platformOf, kindOf, statusClass, dayHour, addDays, StatsCollector, StatsStore, sealBatch, prehash, tokenMatches,
  bearer, tallyFrame, socketBatch, describeRequest, recordRequest, SALT_KEEP_DAYS, KEEP_DAYS, FLUSH_MS,
} from "../core/stats.js";
import { THROTTLE_HEADER } from "../core/relay.js";
import worker, { RelayStats, nextPurgeAt } from "../worker/src/index.js";
import { collector as workerCollector, THROTTLE_MEMO_MS } from "../worker/src/isolate.js";

const UA = {
  mac: "LuluPet/1234 CFNetwork/1568.200.51 Darwin/24.1.0",
  macDev: "LuluPet (unknown version) CFNetwork/1568.200.51 Darwin/24.1.0",
  win: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) lulupet-windows/0.28.1 Chrome/140.0.7339.133 Electron/38.2.0 Safari/537.36",
  winOld: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) lulupet-windows/0.25.0 Chrome/140.0.7339.133 Electron/38.2.0 Safari/537.36",
  linux: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) lulupet/0.28.1 Chrome/140.0.7339.133 Electron/38.2.0 Safari/537.36",
  android: "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240805.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.39 Mobile Safari/537.36",
  iphoneApp: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
  ipadApp: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)",
  safari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  chrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  iphoneSafari: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  androidChrome: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
};
const ENV = { n: "AAAAAAAAAAAAAAAA", c: "Q".repeat(64) };
// 2026-12-10 12:00 Asia/Shanghai = 04:00 UTC
const NOON = Date.parse("2026-12-10T04:00:00Z");

test("clientOf: platform + version from the User-Agent", () => {
  assert.equal(clientOf(UA.mac), "mac b1234");
  assert.equal(clientOf(UA.macDev), "mac dev");
  assert.equal(clientOf(UA.win), "windows 0.28.1");
  assert.equal(clientOf(UA.winOld), "windows 0.25.0");
  assert.equal(clientOf(UA.linux), "linux 0.28.1");
  assert.equal(clientOf(UA.android), "android app");
  assert.equal(clientOf(UA.iphoneApp), "ios app");
  assert.equal(clientOf(UA.ipadApp), "ios app");
  assert.equal(clientOf(UA.safari), "web");
  assert.equal(clientOf(UA.chrome), "web");
  assert.equal(clientOf(UA.iphoneSafari), "web mobile");
  assert.equal(clientOf(UA.androidChrome), "web mobile");
  assert.equal(clientOf(null), "unknown empty");
  assert.equal(clientOf(""), "unknown empty");
  assert.equal(clientOf("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) lulupet-windows/0.25.2-beta.1 Chrome/140.0.7339.133 Electron/38.2.0 Safari/537.36"), "windows 0.25.2", "a pre-release suffix");
  assert.equal(clientOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) lulupet-windows/0.28.1 Chrome/140.0.7339.133 Electron/38.2.0 Safari/537.36"), "electron-mac 0.28.1");
  assert.equal(clientOf("Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36 LuluPet-Android/0.29.1"), "android app 0.29.1", "a LuluPet-<platform>/<version> token");
  assert.equal(clientOf("LuluPet/411 CFNetwork/1568.100.1 Darwin/24.0.0"), "mac b411");
  assert.equal(clientOf("SomeOtherApp/12 CFNetwork/1568.100.1 Darwin/24.0.0"), "unknown cfnetwork");
  // not an app: explicit buckets (all of these were "other" before)
  assert.equal(clientOf("curl/8.7.1"), "script curl");
  assert.equal(clientOf("Wget/1.21.4"), "script wget");
  assert.equal(clientOf("node"), "script node");
  assert.equal(clientOf("undici"), "script node");
  assert.equal(clientOf("python-requests/2.32.3"), "script python");
  assert.equal(clientOf("Python-urllib/3.12"), "script python");
  assert.equal(clientOf("Go-http-client/1.1"), "script go");
  assert.equal(clientOf("okhttp/4.12.0"), "script java");
  assert.equal(clientOf("Dalvik/2.1.0 (Linux; U; Android 14; Pixel 8 Build/AP2A)"), "script java");
  assert.equal(clientOf("PostmanRuntime/7.39.0"), "script postman");
  assert.equal(clientOf("Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"), "bot");
  assert.equal(clientOf("Mozilla/5.0 (compatible; CensysInspect/1.1; +https://about.censys.io/)"), "bot");
  assert.equal(clientOf("Mozilla/5.0 zgrab/0.x"), "bot");
  assert.equal(clientOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36"), "bot");
  assert.equal(clientOf("something"), "unknown");
  assert.equal(clientOf("Mozilla/5.0 (Windows NT 10.0) Electron/38.2.0"), "windows", "no version token");
  assert.equal(platformOf("mac b1234"), "mac");
  assert.equal(platformOf("web mobile"), "web");
  assert.equal(platformOf("ios app"), "ios");
  assert.equal(platformOf("electron"), "other");
});

test("clientTag / clientOfRequest: the client's own tag (header, else ?c=) wins over the User-Agent; a bad one is ignored", () => {
  assert.equal(CLIENT_HEADER, "x-lulupet-client");
  assert.equal(CLIENT_PARAM, "c");
  assert.equal(clientTag("mac/0.29.1"), "mac 0.29.1");
  assert.equal(clientTag("windows-0.29.1"), "windows 0.29.1");
  assert.equal(clientTag("linux-0.29.1"), "linux 0.29.1");
  assert.equal(clientTag("android-0.29.1"), "android app 0.29.1");
  assert.equal(clientTag("ios-0.29.1"), "ios app 0.29.1");
  assert.equal(clientTag("web-0.29.1", UA.chrome), "web 0.29.1");
  assert.equal(clientTag("web-0.29.1", UA.iphoneSafari), "web mobile 0.29.1");
  for (const bad of [null, "", "mac", "mac/0.29", "mac/0.29.1.2", "mac/0.29.1 extra", "pixoo/1.0.0", "web-0.29.1-dev", "mac/12345.1.1", "x".repeat(500)]) {
    assert.equal(clientTag(bad), null, `bad tag ${bad}`);
  }
  const H = (o) => new Headers(o);
  const U = (q = "") => new URL(`https://relay.test/pairs/${RID}/ws${q}`);
  assert.equal(clientOfRequest(H({ "user-agent": UA.mac, [CLIENT_HEADER]: "mac/0.29.1" }), U()), "mac 0.29.1");
  assert.equal(clientOfRequest(H({ "user-agent": UA.win }), U("?c=windows-0.29.1")), "windows 0.29.1");
  assert.equal(clientOfRequest(H({ "user-agent": UA.chrome, [CLIENT_HEADER]: "mac/0.29.1" }), U("?c=web-0.29.1")), "mac 0.29.1", "header first");
  assert.equal(clientOfRequest(H({ "user-agent": UA.win }), U("?c=nonsense")), "windows 0.28.1", "bad tag → User-Agent");
  assert.equal(clientOfRequest(H({ "user-agent": UA.mac, [CLIENT_HEADER]: "garbage" }), null), "mac b1234");
  assert.equal(clientOfRequest(H({}), null), "unknown empty");
  assert.equal(clientOfRequest(null, null), "unknown empty");
});

test("kindOf / statusClass: what a request does and how it ended", () => {
  assert.equal(kindOf("rest", "PUT", ["presence", "lulu"]), "rest.w.presence");
  assert.equal(kindOf("rest", "PATCH", ["presence", "m1", "room"], "groups"), "rest.w.room");
  assert.equal(kindOf("ws", "PUT", ["presence", "m1"], "groups"), "ws.w.presence");
  assert.equal(kindOf("rest", "POST", ["messages"]), "rest.w.messages");
  assert.equal(kindOf("rest", "DELETE", []), "rest.w.wipe");
  assert.equal(kindOf("rest", "GET", []), "rest.r.root");
  assert.equal(kindOf("ws", "GET", ["read"]), "ws.r.read");
  assert.equal(kindOf("ws", "SUB", ["messages"]), "ws.sub.messages");
  assert.equal(kindOf("sse", "GET", ["presence"]), "sse.presence");
  assert.equal(kindOf("rest", "PUT", ["nonsense"]), "rest.w.other");
  assert.equal(statusClass(200), "2xx");
  assert.equal(statusClass(101), "2xx");
  assert.equal(statusClass(412), "4xx");
  assert.equal(statusClass(429), "429");
  assert.equal(statusClass(429, "room"), "429room");
  assert.equal(statusClass(429, "writes"), "429writes");
  assert.equal(statusClass(429, "room", true), "429memo");
  assert.equal(statusClass(503), "5xx");
  // Shanghai days: 15:59 UTC is still day D (23 h), 16:00 UTC is D + 1 (0 h)
  assert.deepEqual(dayHour(Date.parse("2026-12-10T15:59:59Z")), { day: "2026-12-10", hour: 23 });
  assert.deepEqual(dayHour(Date.parse("2026-12-10T16:00:00Z")), { day: "2026-12-11", hour: 0 });
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(nextPurgeAt(Date.parse("2026-12-10T15:00:00Z")), Date.parse("2026-12-10T16:05:00Z"));
});

test("describeRequest reads only a presence write's `device`; recordRequest counts rooms the relay knew", async () => {
  const req = (method, path, body, headers = {}) => new Request(`http://relay.test${path}`, { method, body, headers });
  const p = await describeRequest(req("PUT", `/pairs/${RID}/presence/lulu.json`, JSON.stringify({ lastSeen: 1, device: "mac-1", ...ENV }), { "user-agent": UA.mac }));
  assert.deepEqual(p, { section: "pairs", client: "mac b1234", kind: "rest.w.presence", room: `pairs/${RID}`, device: "mac-1" });
  const m = await describeRequest(req("POST", `/groups/${RID}/messages.json`, JSON.stringify({ device: "not-read" })));
  assert.equal(m.device, null, "only presence bodies are looked at");
  assert.equal(m.kind, "rest.w.messages");
  assert.equal((await describeRequest(req("GET", `/pairs/${RID}/messages.json`, undefined, { accept: "text/event-stream" }))).kind, "sse.messages");
  assert.equal((await describeRequest(req("GET", `/pairs/${RID}/ws`))).kind, "ws.open");
  assert.equal((await describeRequest(req("OPTIONS", `/pairs/${RID}/presence.json`))).kind, "preflight");
  assert.equal((await describeRequest(req("GET", "/_relay/health"))).kind, "health");
  assert.equal((await describeRequest(req("GET", "/wp-login.php"))).kind, "invalid");

  const c = new StatsCollector({ now: () => NOON });
  recordRequest(c, p, 200);
  recordRequest(c, { ...p, room: `pairs/${"z".repeat(32)}` }, 404);
  recordRequest(c, { ...p, device: "mac-2" }, 429, { throttle: "writes" });
  const b = c.take();
  assert.deepEqual(b.rooms, { "2026-12-10": [[`pairs/${RID}`, "pairs"]] }, "the 404's room is not a room");
  assert.deepEqual(b.devices, { "2026-12-10": [["mac-1", "mac b1234"]] }, "a refused write's device is not counted");
  assert.deepEqual(b.hours[0].x, { "pairs|mac b1234|rest.w.presence|2xx": 1, "pairs|mac b1234|rest.w.presence|4xx": 1, "pairs|mac b1234|rest.w.presence|429writes": 1 });
});

test("StatsCollector: batches by time or count; each room / device is sent once per day per collector", () => {
  let now = NOON;
  const c = new StatsCollector({ now: () => now, flushMs: 60_000, flushEvents: 5 });
  assert.equal(c.due(), false);
  assert.equal(c.take(), null);
  c.add({ section: "pairs", client: "web", kind: "rest.r.presence", status: "2xx", room: "pairs/a", country: "CN" });
  assert.equal(c.due(), false);
  now += 59_999;
  assert.equal(c.due(), false);
  now += 1;
  assert.equal(c.due(), true, "a minute after the first unsent event");
  const b = c.take();
  assert.equal(c.due(), false);
  assert.deepEqual(b.hours, [{ day: "2026-12-10", hour: 12, x: { "pairs|web|rest.r.presence|2xx": 1 }, cc: { CN: 1 } }]);
  assert.deepEqual(b.rooms, { "2026-12-10": [["pairs/a", "pairs"]] });
  for (let i = 0; i < 5; i++) c.add({ section: "pairs", client: "web", kind: "rest.r.presence", status: "2xx", room: "pairs/a", country: "Zz" });
  assert.equal(c.due(), true, "or after flushEvents events");
  const b2 = c.take();
  assert.deepEqual(b2.rooms, {}, "pairs/a was sent already today");
  assert.deepEqual(b2.hours[0].cc, { XX: 5 }, "odd country codes are folded");
  now += 86_400_000;
  c.add({ section: "pairs", client: "web", kind: "rest.r.presence", status: "2xx", room: "pairs/a" });
  assert.deepEqual(c.take().rooms, { "2026-12-11": [["pairs/a", "pairs"]] }, "…and again the next day");
  assert.equal(FLUSH_MS, 60_000);
});

test("sealBatch: no id leaves in clear", async () => {
  const raw = { v: 1, hours: [], rooms: { "2026-12-10": [[`pairs/${RID}`, "pairs"]] }, devices: { "2026-12-10": [["web-secret-device", "web"]] } };
  const sealed = await sealBatch(raw);
  const text = JSON.stringify(sealed);
  assert.ok(!text.includes(RID) && !text.includes("web-secret-device"));
  assert.equal(sealed.rooms["2026-12-10"][0][0], await prehash("r", `pairs/${RID}`));
  assert.match(sealed.devices["2026-12-10"][0][0], /^[0-9a-f]{32}$/);
  assert.notEqual(await prehash("r", "x"), await prehash("d", "x"), "rooms and devices hash apart");
});

test("tokenMatches / bearer", async () => {
  assert.equal(await tokenMatches("abc", "abc"), true);
  assert.equal(await tokenMatches("abd", "abc"), false);
  assert.equal(await tokenMatches("", "abc"), false);
  assert.equal(await tokenMatches(null, "abc"), false);
  assert.equal(await tokenMatches("abc", ""), false, "no token configured = nobody gets in");
  assert.equal(bearer("Bearer xyz"), "xyz");
  assert.equal(bearer("bearer  xyz "), "xyz");
  assert.equal(bearer("Basic xyz"), null);
  assert.equal(bearer(null), null);
});

/** Every string stored anywhere in the stats tables. */
function dump(adapter) {
  return ["stats_hours", "stats_salts", "stats_seen", "stats_days"].map((t) => JSON.stringify(adapter.all(`SELECT * FROM ${t}`))).join("\n");
}

test("StatsStore: counters merge; distinct rooms / devices by day with a daily salt; deleted two days later", async () => {
  const adapter = sqliteAdapter();
  let now = NOON;
  const store = new StatsStore(adapter, { now: () => now });
  const day = "2026-12-10";
  const batch = (d, rooms, devices, x = { "pairs|web|rest.w.presence|2xx": 2 }) => sealBatch({
    v: 1, hours: [{ day: d, hour: 12, x, cc: { CN: 2 } }],
    rooms: { [d]: rooms }, devices: { [d]: devices },
  });
  await store.ingest(await batch(day, [["pairs/a", "pairs"], ["groups/g", "groups"]], [["dev-1", "web"], ["dev-2", "mac b1234"]]));
  await store.ingest(await batch(day, [["pairs/a", "pairs"], ["pairs/b", "pairs"]], [["dev-1", "web"], ["dev-1", "windows 0.28.1"]]));
  let r = store.day(day);
  assert.equal(r.tz, "Asia/Shanghai");
  assert.deepEqual(r.hours[12].x, { "pairs|web|rest.w.presence|2xx": 4 });
  assert.deepEqual(r.hours[12].cc, { CN: 4 });
  assert.deepEqual(r.distinct, { rooms: { pairs: 2, groups: 1 }, devices: 2, devicesByClient: { web: 1, "mac b1234": 1, "windows 0.28.1": 1 }, final: false });

  const text = dump(adapter);
  for (const id of ["pairs/a", "pairs/b", "groups/g", "dev-1", "dev-2"]) {
    assert.ok(!text.includes(id), `${id} is not stored`);
    assert.ok(!text.includes(await prehash(id.startsWith("dev") ? "d" : "r", id)), `nor its plain hash`);
  }

  // the next day: same ids, a new salt → different stored hashes (days cannot be linked)
  now += 86_400_000;
  await store.ingest(await batch("2026-12-11", [["pairs/a", "pairs"]], [["dev-1", "web"]]));
  const h10 = adapter.all("SELECT h FROM stats_seen WHERE day = ? AND kind = 'd' AND label = 'web'", day)[0].h;
  const h11 = adapter.all("SELECT h FROM stats_seen WHERE day = ? AND kind = 'd' AND label = 'web'", "2026-12-11")[0].h;
  assert.notEqual(h10, h11);
  assert.equal(adapter.all("SELECT COUNT(*) AS n FROM stats_salts")[0].n, 2);
  assert.equal(store.purge(now).length, 0, "yesterday's hashes stay (the daily report needs them)");

  // late ids for a day whose salt is gone are dropped; counters are still taken
  now += 86_400_000;   // 2026-12-12: day 10 is purged
  assert.deepEqual(store.purge(now), [day]);
  assert.equal(adapter.all("SELECT COUNT(*) AS n FROM stats_seen WHERE day = ?", day)[0].n, 0);
  assert.equal(adapter.all("SELECT COUNT(*) AS n FROM stats_salts WHERE day = ?", day)[0].n, 0);
  r = store.day(day);
  assert.deepEqual(r.distinct, { rooms: { pairs: 2, groups: 1 }, devices: 2, devicesByClient: { web: 1, "mac b1234": 1, "windows 0.28.1": 1 }, final: true });
  await store.ingest(await batch(day, [["pairs/z", "pairs"]], [["dev-9", "web"]]));
  assert.equal(adapter.all("SELECT COUNT(*) AS n FROM stats_salts WHERE day = ?", day)[0].n, 0, "no salt is made again for a purged day");
  assert.equal(store.day(day).distinct.devices, 2);
  assert.deepEqual(store.day(day).hours[12].x, { "pairs|web|rest.w.presence|2xx": 6 });
  assert.equal(SALT_KEEP_DAYS, 2);

  // days=N: totals per day, oldest first
  const s = store.days(3, "2026-12-12");
  assert.deepEqual(s.days.map((d) => d.day), ["2026-12-10", "2026-12-11", "2026-12-12"]);
  assert.equal(s.days[0].x["pairs|web|rest.w.presence|2xx"], 6);
  assert.equal(s.days[1].distinct.devices, 1);
  assert.equal(s.days[2].hours, 0);

  // after KEEP_DAYS everything of the day is gone
  now += KEEP_DAYS * 86_400_000;
  store.purge(now);
  assert.equal(adapter.all("SELECT COUNT(*) AS n FROM stats_hours")[0].n, 0);
  assert.equal(adapter.all("SELECT COUNT(*) AS n FROM stats_days")[0].n, 0);
  assert.equal(store.pending(), false);

  assert.equal(store.query(new URLSearchParams("day=nope")).status, 400);
  assert.equal(store.query(new URLSearchParams("days=91")).status, 400);
  assert.equal(store.query(new URLSearchParams("days=7")).status, 200);
  await assert.rejects(store.ingest({ v: 2 }));
});

test("socket counters live in the socket's state and are sent on close or after a few hours", () => {
  const state = { root: "groups", id: RID, st: { c: "web", cc: "CN", h: {}, d: [] } };
  let t = NOON;
  assert.equal(tallyFrame(state, { kind: "ws.w.presence", status: "2xx", device: "web-1" }, t), false);
  assert.equal(tallyFrame(state, { kind: "ws.w.presence", status: "2xx", device: "web-1" }, t), false);
  for (let i = 1; i < 4; i++) assert.equal(tallyFrame(state, { kind: "ws.w.room", status: "2xx" }, t + i * 3_600_000), false);
  assert.equal(tallyFrame(state, { kind: "ws.w.room", status: "2xx" }, t + 4 * 3_600_000), true, "the 5th hour: send");
  const b = socketBatch(state);
  assert.equal(b.hours.length, 5);
  assert.deepEqual(b.hours.find((h) => h.hour === 12), { day: "2026-12-10", hour: 12, x: { "groups|web|ws.w.presence|2xx": 2 }, cc: { CN: 2 } });
  assert.deepEqual(b.rooms, { "2026-12-10": [[`groups/${RID}`, "groups"]] });
  assert.deepEqual(b.devices, { "2026-12-10": [["web-1", "web"]] });
  assert.deepEqual(state.st, { c: "web", cc: "CN", h: {}, d: [] }, "starts over");
  assert.equal(socketBatch(state), null);
  assert.ok(JSON.stringify(state).length < 200);

  // a socket opened before the statistics were on has no label: its frames are "unknown socket" (not lumped into other)
  const old = { root: "pairs", id: RID };
  tallyFrame(old, { kind: "ws.w.presence", status: "2xx", device: "d-1" }, NOON);
  assert.equal(old.st.c, "unknown socket");
});

// ---- the Node server, end to end ----

const TOKEN = "test-token-" + "x".repeat(20);
const auth = { authorization: `Bearer ${TOKEN}` };

test("Node server: GET /_relay/stats is a 404 unless statistics are on and the token matches", async () => {
  const off = await startRelay({ port: 0, log: () => {}, statsToken: null });
  const on = await startRelay({ port: 0, log: () => {}, statsToken: TOKEN });
  try {
    const plain404 = await (await fetch(`${on.url}/nothing/here`)).text();
    for (const [url, headers, method] of [
      [`${off.url}/_relay/stats?days=7`, auth, "GET"],
      [`${on.url}/_relay/stats?days=7`, {}, "GET"],
      [`${on.url}/_relay/stats?days=7`, { authorization: "Bearer wrong" }, "GET"],
      [`${on.url}/_relay/stats?days=7`, { authorization: TOKEN }, "GET"],
      [`${on.url}/_relay/stats?days=7`, auth, "POST"],
    ]) {
      const r = await fetch(url, { method, headers });
      assert.equal(r.status, 404, `${method} ${url} ${JSON.stringify(headers)}`);
      assert.equal(await r.text(), plain404, "the same 404 as any unknown path");
    }
    const ok = await fetch(`${on.url}/_relay/stats?days=7`, { headers: auth });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).days.length, 7);
    assert.equal((await fetch(`${on.url}/_relay/stats?day=bad`, { headers: auth })).status, 400);
    assert.equal(off.stats, null, "no token: nothing is counted at all");
  } finally {
    await off.close();
    await on.close();
  }
});

test("Node server: REST, SSE and WebSocket frames are counted by client, kind and status; devices and rooms distinct", async () => {
  const srv = await startRelay({ port: 0, log: () => {}, statsToken: TOKEN, statsFlushMs: 3_600_000 });
  try {
    const P = (path) => `${srv.url}/pairs/${RID}/${path}.json`;
    const put = (path, body, ua) => fetch(P(path), { method: "PUT", body: JSON.stringify(body), headers: { "user-agent": ua } });
    assert.equal((await put("presence/lulu", { lastSeen: Date.now(), device: "mac-A", ...ENV }, UA.mac)).status, 200);
    assert.equal((await put("presence/lumei", { lastSeen: Date.now(), device: "win-B", ...ENV }, UA.winOld)).status, 200);
    assert.equal((await put("presence/lumei", { lastSeen: Date.now(), device: "win-B", ...ENV }, UA.winOld)).status, 200);
    assert.equal((await fetch(P("presence"), { headers: { "user-agent": UA.winOld } })).status, 200);
    assert.equal((await fetch(`${srv.url}/pairs/short/presence.json`, { headers: { "user-agent": UA.chrome } })).status, 404);
    const sseRes = await fetch(P("messages"), { headers: { accept: "text/event-stream", "user-agent": UA.safari } });
    assert.equal(sseRes.status, 200);
    await sseRes.body.cancel();

    // a socket from the Android app: open, a presence write, a read, a sub; counted when it closes
    const ws = new WebSocket(srv.url.replace("http", "ws") + `/pairs/${RID}/ws`, { headers: { "user-agent": UA.android } });
    const got = [];
    ws.onmessage = (e) => got.push(JSON.parse(e.data));
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    ws.send(JSON.stringify({ op: "put", id: 1, path: "presence/lulu", body: { lastSeen: Date.now(), device: "and-C", ...ENV } }));
    ws.send(JSON.stringify({ op: "get", id: 2, path: "presence" }));
    ws.send(JSON.stringify({ op: "sub", id: 3, path: "messages" }));
    for (let i = 0; i < 100 && got.length < 4; i++) await new Promise((r) => setTimeout(r, 20));
    const closed = new Promise((r) => { ws.onclose = r; });
    ws.close();
    await closed;
    for (let i = 0; i < 50 && srv.relay.socketCount(RID); i++) await new Promise((r) => setTimeout(r, 10));

    const today = dayHour(Date.now()).day;
    const r = await (await fetch(`${srv.url}/_relay/stats?day=${today}`, { headers: auth })).json();
    const x = {};
    for (const h of Object.values(r.hours)) for (const [k, n] of Object.entries(h.x)) x[k] = (x[k] ?? 0) + n;
    assert.deepEqual(x, {
      "pairs|mac b1234|rest.w.presence|2xx": 1,
      "pairs|windows 0.25.0|rest.w.presence|2xx": 2,
      "pairs|windows 0.25.0|rest.r.presence|2xx": 1,
      "pairs|web|rest.r.presence|4xx": 1,
      "pairs|web|sse.messages|2xx": 1,
      "pairs|android app|ws.open|2xx": 1,
      "pairs|android app|ws.w.presence|2xx": 1,
      "pairs|android app|ws.r.presence|2xx": 1,
      "pairs|android app|ws.sub.messages|2xx": 1,
    });
    assert.deepEqual(r.distinct, {
      rooms: { pairs: 1, groups: 0 }, devices: 3,
      devicesByClient: { "mac b1234": 1, "windows 0.25.0": 1, "android app": 1 }, final: false,
    });
    const text = dump(srv.relay.store.db);
    for (const id of [RID, "mac-A", "win-B", "and-C"]) assert.ok(!text.includes(id), `${id} not stored`);
  } finally {
    await srv.close();
  }
});

test("Node server: a client's own tag — the Mac's X-LuluPet-Client header, a page's ?c= on its socket — names the client", async () => {
  const srv = await startRelay({ port: 0, log: () => {}, statsToken: TOKEN, statsFlushMs: 3_600_000 });
  try {
    const P = (path, q = "") => `${srv.url}/pairs/${RID}/${path}.json${q}`;
    const headers = { "user-agent": UA.mac, "x-lulupet-client": "mac/0.29.1" };
    assert.equal((await fetch(P("presence/lulu"), { method: "PUT", body: JSON.stringify({ lastSeen: Date.now(), device: "mac-A", ...ENV }), headers })).status, 200);
    assert.equal((await fetch(P("presence", "?c=windows-0.29.1"), { headers: { "user-agent": UA.winOld } })).status, 200, "a REST query parameter is fine too (ignored by the rules)");
    const ws = new WebSocket(srv.url.replace("http", "ws") + `/pairs/${RID}/ws?c=web-0.29.1`, { headers: { "user-agent": UA.iphoneSafari } });
    const got = [];
    ws.onmessage = (e) => got.push(JSON.parse(e.data));
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    ws.send(JSON.stringify({ op: "put", id: 1, path: "presence/lumei", body: { lastSeen: Date.now(), device: "web-B", ...ENV } }));
    for (let i = 0; i < 100 && got.length < 1; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(got[0]?.status, 200);
    const closed = new Promise((r) => { ws.onclose = r; });
    ws.close();
    await closed;
    for (let i = 0; i < 50 && srv.relay.socketCount(RID); i++) await new Promise((r) => setTimeout(r, 10));
    const r = await (await fetch(`${srv.url}/_relay/stats?day=${dayHour(Date.now()).day}`, { headers: auth })).json();
    const x = {};
    for (const h of Object.values(r.hours)) for (const [k, n] of Object.entries(h.x)) x[k] = (x[k] ?? 0) + n;
    assert.deepEqual(x, {
      "pairs|mac 0.29.1|rest.w.presence|2xx": 1,
      "pairs|windows 0.29.1|rest.r.presence|2xx": 1,
      "pairs|web mobile 0.29.1|ws.open|2xx": 1,
      "pairs|web mobile 0.29.1|ws.w.presence|2xx": 1,
    });
    assert.deepEqual(r.distinct.devicesByClient, { "mac 0.29.1": 1, "web mobile 0.29.1": 1 });
  } finally {
    await srv.close();
  }
});

// ---- the Worker path (in Node: fake room objects, a real RelayStats over node:sqlite) ----

/** A Durable Object ctx over node:sqlite (just what RelayStats uses). */
function fakeCtx() {
  const db = new DatabaseSync(":memory:");
  let alarm = null;
  return {
    db,
    alarm: () => alarm,
    storage: {
      sql: { exec: (q, ...args) => { const st = db.prepare(q); const rows = /^\s*(SELECT|WITH)/i.test(q) ? st.all(...args) : (st.run(...args), []); return { toArray: () => rows }; } },
      transactionSync: (fn) => { db.exec("BEGIN"); try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; } },
      getAlarm: async () => alarm,
      setAlarm: async (t) => { alarm = t; },
    },
  };
}

test("Worker: isolate counters reach RelayStats (memo 429s too); the endpoint is a 404 without the right token", async (t) => {
  let now = NOON;
  t.mock.method(Date, "now", () => now);
  const ctx = fakeCtx();
  const statsObj = new RelayStats(ctx);
  let statsRequests = 0;
  let throttleScope = null;
  const env = {
    RELAY_MODE: "hosted",
    STATS_TOKEN: TOKEN,
    STATS_FLUSH_S: "60",
    PAIRS: {
      idFromName: (n) => n,
      get: () => ({ fetch: async () => (throttleScope
        ? new Response('{"error":"Too many requests"}', { status: 429, headers: { "Retry-After": "30", [THROTTLE_HEADER]: throttleScope } })
        : new Response("null", { status: 200 })) }),
    },
    STATS: { idFromName: (n) => n, get: () => ({ fetch: async (url, init) => { statsRequests++; return statsObj.fetch(new Request(url, init)); } }) },
  };
  const waits = [];
  const ectx = { waitUntil: (p) => waits.push(p) };
  const go = (method, path, ua, body) => worker.fetch(new Request(`https://relay.test${path}`, {
    method, body, headers: { "user-agent": ua },
  }), env, ectx);
  workerCollector.take();   // a clean isolate

  const P = `/pairs/${RID}/presence/lulu.json`;
  assert.equal((await go("PUT", P, UA.win, JSON.stringify({ lastSeen: 1, device: "win-1", ...ENV }))).status, 200);
  assert.equal((await go("GET", `/pairs/${RID}/presence.json`, UA.iphoneApp)).status, 200);
  assert.equal(statsRequests, 0, "nothing sent before a minute has passed");
  throttleScope = "writes";
  assert.equal((await go("PUT", P, UA.winOld, "{}")).status, 429);
  assert.equal((await go("PUT", P, UA.winOld, "{}")).status, 429, "repeated by the isolate");
  now += 60_000;
  throttleScope = null;
  now += THROTTLE_MEMO_MS;
  assert.equal((await go("OPTIONS", P, UA.chrome)).status, 204);
  await Promise.all(waits);
  assert.equal(statsRequests, 1, "one stats request for the whole minute");
  assert.ok(ctx.alarm() > now, "the stats object keeps a purge alarm");

  // the endpoint: 404 like any unknown path, unless GET with the right token
  const plain = await (await go("GET", "/nothing", UA.chrome)).text();
  for (const headers of [{}, { authorization: "Bearer nope" }]) {
    const r = await worker.fetch(new Request("https://relay.test/_relay/stats?days=7", { headers }), env, ectx);
    assert.equal(r.status, 404);
    assert.equal(await r.text(), plain);
  }
  const offEnv = { ...env, STATS_TOKEN: undefined };
  assert.equal((await worker.fetch(new Request("https://relay.test/_relay/stats?days=7", { headers: auth }), offEnv, ectx)).status, 404);
  const r = await worker.fetch(new Request("https://relay.test/_relay/stats?day=2026-12-10", { headers: auth }), env, ectx);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("access-control-allow-origin"), null, "not readable by other pages");
  const body = await r.json();
  assert.deepEqual(body.hours[12].x, {
    "pairs|windows 0.28.1|rest.w.presence|2xx": 1,
    "pairs|ios app|rest.r.presence|2xx": 1,
    "pairs|windows 0.25.0|rest.w.presence|429writes": 1,
    "pairs|windows 0.25.0|rest.w.presence|429memo": 1,
    "-|web|preflight|2xx": 1,
    "-|web|invalid|4xx": 1,
  });
  assert.deepEqual(body.distinct, { rooms: { pairs: 1, groups: 0 }, devices: 1, devicesByClient: { "windows 0.28.1": 1 }, final: false });
  const text = ["stats_hours", "stats_seen", "stats_salts"].map((tb) => JSON.stringify(ctx.db.prepare(`SELECT * FROM ${tb}`).all())).join();
  assert.ok(!text.includes(RID) && !text.includes("win-1"));

  // no token configured: the Worker counts nothing and sends nothing
  const before = statsRequests;
  workerCollector.take();
  await worker.fetch(new Request(`https://relay.test${P}`, { method: "PUT", body: "{}" }), offEnv, ectx);
  assert.equal(workerCollector.take(), null);
  assert.equal(statsRequests, before);

  // the alarm purges two days later and stops when nothing is left
  now += 2 * 86_400_000;
  await statsObj.alarm();
  assert.equal(ctx.db.prepare("SELECT COUNT(*) AS n FROM stats_salts").get().n, 0);
  assert.equal(ctx.db.prepare("SELECT COUNT(*) AS n FROM stats_days").get().n, 1);
  assert.equal(addDays("2026-12-10", 0), "2026-12-10");
});
