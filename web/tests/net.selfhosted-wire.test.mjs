// Self-hosted pairs must be byte-for-byte unchanged by the 噜噜中转 work: every module now gets its database through
// pair-db.js's createPairDb(config); for a config without `server: "hosted"` that must be exactly the old
// createFirebase() — same method, URL, headers and body for every call — and the channel must still write the plain
// payloads (no envelope fields, no padding). The golden requests below are what the released 0.22.1 client sends.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFirebase } from "../js/net/firebase.js";
import { createPairDb } from "../js/net/pair-db.js";
import { createToolsSync } from "../js/net/tools-sync.js";
import { messagesFetcher } from "../js/net/history-db.js";

const CONFIG = { databaseURL: "https://demo-default-rtdb.firebaseio.com", pairCode: "ABCDEFGHJKLMNPQRSTUVWXYZ", seat: "lulu" };

function recorder() {
  const calls = [];
  const f = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method, body: init.body ?? null, headers: init.headers ?? null, keepalive: !!init.keepalive,
      cache: init.cache, credentials: init.credentials, referrerPolicy: init.referrerPolicy });
    return new Response(init.body ?? "null", { status: 200 });
  };
  f.calls = calls;
  return f;
}
function esRecorder() {
  const urls = [];
  return { urls, ES: class { constructor(u) { urls.push(u); } addEventListener() {} close() {} } };
}

const msg = { from: "lulu", kind: "text", text: "你好", ts: 1765000000000, v: 1, character: "lulu", trip: "local" };
const ops = [
  ["get", "messages", { query: 'orderBy=%22ts%22&startAt=2' }],
  ["get", "presence/lumei"],
  ["put", "messages/-OdQ7AbCdEfGhIjKlMnO", msg],
  ["put", "presence/lulu", { lastSeen: 1, character: "lulu", mode: "couple", device: "web-1", client: "web", pose: "idle", dnd: { mood: "busy", until: 0 } }],
  ["put", "presence/lulu", { lastSeen: 0, character: "lulu" }, { keepalive: true, timeoutMs: 2000 }],
  ["put", "read/lulu", { ts: 5, device: "web-1", at: 6 }],
  ["patch", "messages", { "-A": null }],
  ["put", "tools/lulu/eyedrops/settings", { enabled: true, times: ["08:00"] }],
  ["del", "tools/lulu/eyedrops/days/2026-12-08/0800"],
];

test("self-hosted createPairDb === createFirebase, request for request (method, URL, headers, body, options)", async () => {
  const a = recorder(), b = recorder();
  const ea = esRecorder(), eb = esRecorder();
  const old = createFirebase({ ...CONFIG, fetch: a, EventSource: ea.ES });
  const now = createPairDb(CONFIG, { fetch: b, EventSource: eb.ES });
  assert.equal(now.hosted, undefined, "a plain Firebase client, no hosted wrapper");
  for (const [m, path, x, opts] of ops) {
    const args = m === "get" || m === "del" ? [path, x ?? {}] : [path, x, opts ?? {}];
    assert.deepEqual(await now[m](...args), await old[m](...args), `${m} ${path}`);
  }
  old.openEventSource("messages", "orderBy=%22ts%22&startAt=1");
  now.openEventSource("messages", "orderBy=%22ts%22&startAt=1");
  assert.deepEqual(b.calls, a.calls);
  assert.deepEqual(eb.urls, ea.urls);
  // Golden: what the released client sends for the message PUT.
  const put = b.calls[2];
  assert.equal(put.url, "https://demo-default-rtdb.firebaseio.com/pairs/ABCDEFGHJKLMNPQRSTUVWXYZ/messages/-OdQ7AbCdEfGhIjKlMnO.json");
  assert.equal(put.body, '{"from":"lulu","kind":"text","text":"你好","ts":1765000000000,"v":1,"character":"lulu","trip":"local"}');
  assert.deepEqual(put.headers, { "Content-Type": "application/json" });
});

test("self-hosted tools-sync and the history fetcher: same URLs and bodies as before", async () => {
  const f = recorder();
  const ts = createToolsSync({ config: CONFIG, deviceId: "web-1", fetch: f, now: () => 7 });
  await ts.putSettings({ enabled: true, times: ["08:00"] });
  await ts.putDone("2026-12-08", "08:00", { done: 9 });
  await messagesFetcher(CONFIG, { fetch: f })('orderBy=%22ts%22&limitToLast=300');
  assert.deepEqual(f.calls.map((c) => [c.method, c.url, c.body]), [
    ["PUT", "https://demo-default-rtdb.firebaseio.com/pairs/ABCDEFGHJKLMNPQRSTUVWXYZ/tools/lulu/eyedrops/settings.json", '{"enabled":true,"times":["08:00"],"at":7,"device":"web-1"}'],
    ["PUT", "https://demo-default-rtdb.firebaseio.com/pairs/ABCDEFGHJKLMNPQRSTUVWXYZ/tools/lulu/eyedrops/days/2026-12-08/0800.json", '{"done":9,"device":"web-1"}'],
    ["GET", "https://demo-default-rtdb.firebaseio.com/pairs/ABCDEFGHJKLMNPQRSTUVWXYZ/messages.json?orderBy=%22ts%22&limitToLast=300", null],
  ]);
});
