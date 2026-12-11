// §38 「意见反馈」 inbox (core/feedback.js): validation, per-sender and daily limits, retention, auth of GET / DELETE,
// the Node server end to end and the Worker path (Worker → RelayStats over node:sqlite).
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { sqliteAdapter, startRelay } from "../node/server.mjs";
import { StatsStore, prehash } from "../core/stats.js";
import { FeedbackStore, validateFeedback, FEEDBACK_LIMITS } from "../core/feedback.js";
import worker, { RelayStats } from "../worker/src/index.js";

const NOON = Date.parse("2026-12-10T04:00:00Z");   // 12:00 Asia/Shanghai
const good = (extra = {}) => ({ v: 1, category: "bug", text: "  桌宠有时候不动了  ", contact: null, app: { platform: "windows", version: "0.28.1" }, lang: "zh", ...extra });
const TOKEN = "fb-token-" + "y".repeat(24);
const auth = { authorization: `Bearer ${TOKEN}` };

test("validateFeedback: shape, categories, lengths, junk", () => {
  assert.deepEqual(validateFeedback(good()), { category: "bug", text: "桌宠有时候不动了", contact: null, platform: "windows", version: "0.28.1" });
  assert.equal(validateFeedback(good({ contact: "  wx: lulu  " })).contact, "wx: lulu");
  assert.equal(validateFeedback(good({ contact: "   " })).contact, null, "blank contact = none");
  assert.equal(validateFeedback(good({ contact: undefined })).contact, null);
  assert.equal(validateFeedback(good({ text: "a\r\nb\u0007" })).text, "a\nb", "control characters dropped");
  assert.equal(validateFeedback(good({ text: "字".repeat(2000) })).text.length, 2000);
  for (const bad of [
    null, [], {}, good({ v: 2 }), good({ category: "spam" }), good({ text: "" }), good({ text: " \n\t " }), good({ text: 5 }),
    good({ text: "字".repeat(2001) }), good({ contact: "x".repeat(101) }), good({ contact: 5 }),
    good({ app: { platform: "beos", version: "0.28.1" } }), good({ app: { platform: "mac", version: "latest" } }), good({ app: null }),
    good({ lang: "<script>" }),
  ]) assert.equal(validateFeedback(bad), null, JSON.stringify(bad)?.slice(0, 80));
  assert.ok(validateFeedback(good({ lang: undefined })), "lang is optional");
});

function stores(now) {
  const adapter = sqliteAdapter();
  const stats = new StatsStore(adapter, { now });
  return { adapter, fb: new FeedbackStore(adapter, { now, keyOf: (d) => stats.keyOf(d) }) };
}

test("FeedbackStore: ≤ 5 per sender per hour, ≤ 500 a day, no IP stored, 180 days kept", async () => {
  let now = NOON;
  const { adapter, fb } = stores(() => now);
  const ip = await prehash("ip", "198.51.100.7");
  const other = await prehash("ip", "198.51.100.8");
  const send = (body = good(), sender = ip) => fb.submit(JSON.stringify(body), { sender, country: "CN", now });
  for (let i = 0; i < 5; i++) assert.equal((await send()).status, 201);
  const r = await send();
  assert.equal(r.status, 429);
  assert.deepEqual(r.body, { error: "too many" });
  assert.equal(r.headers["Retry-After"], String(3600 - (Math.floor(now / 1000) % 3600)), "until the hour is over");
  assert.equal((await send(good(), other)).status, 201, "another sender is not held back");
  assert.equal((await send(good({ text: "" }))).status, 400);
  assert.equal((await fb.submit("not json", { sender: ip, now })).status, 400);
  assert.equal((await fb.submit("x".repeat(FEEDBACK_LIMITS.maxBody + 1), { sender: ip, now })).status, 413);
  now += 3_600_000;
  assert.equal((await send()).status, 201, "a new hour");

  const text = JSON.stringify([adapter.all("SELECT * FROM feedback"), adapter.all("SELECT * FROM feedback_rate")]);
  assert.ok(!text.includes("198.51.100") && !text.includes(ip), "neither the IP nor its plain hash is stored");
  assert.ok(adapter.all("SELECT * FROM feedback").every((r) => r.country === "CN" && r.platform === "windows"));

  // daily cap (Asia/Shanghai day): fill up to 500 from many senders
  const have = adapter.all("SELECT COUNT(*) AS n FROM feedback")[0].n;
  for (let i = have; i < FEEDBACK_LIMITS.perDay; i++) assert.equal((await send(good(), null)).status, 201);
  const capped = await send(good(), await prehash("ip", "203.0.113.1"));
  assert.equal(capped.status, 429);
  assert.ok(Number(capped.headers["Retry-After"]) > 0 && Number(capped.headers["Retry-After"]) <= 86_400);
  now = Date.parse("2026-12-10T16:00:01Z");   // next Shanghai day
  assert.equal((await send(good(), await prehash("ip", "203.0.113.1"))).status, 201);

  // list / delete
  const all = fb.list(new URLSearchParams("limit=500"));
  assert.equal(all.body.items.length, 500);
  const last = fb.list(new URLSearchParams(`since=${NOON + 3_600_000}`)).body.items;
  assert.equal(last.length, 1);
  assert.deepEqual(Object.keys(last[0]).sort(), ["category", "contact", "country", "id", "platform", "text", "ts", "version"]);
  assert.deepEqual(fb.remove(last[0].id).body, { ok: true, deleted: 1 });
  assert.deepEqual(fb.remove(last[0].id).body, { ok: true, deleted: 0 });
  assert.equal(fb.remove("../x").status, 400);
  assert.equal(fb.list(new URLSearchParams("limit=0")).status, 400);

  // retention
  fb.purge(NOON + 180 * 86_400_000);
  assert.ok(adapter.all("SELECT COUNT(*) AS n FROM feedback")[0].n > 0, "not before 180 days");
  now = NOON + 181 * 86_400_000;
  fb.purge(now);
  assert.equal(adapter.all("SELECT COUNT(*) AS n FROM feedback")[0].n, 0);
  assert.equal(adapter.all("SELECT COUNT(*) AS n FROM feedback_rate")[0].n, 0);
  assert.equal(fb.pending(), false);
});

test("Node server: POST /_relay/feedback (CORS, 201 / 400 / 413 / 429); GET and DELETE only with the token", async () => {
  const srv = await startRelay({ port: 0, log: () => {}, statsToken: TOKEN });
  const off = await startRelay({ port: 0, log: () => {}, statsToken: null });
  try {
    const post = (body, base = srv.url, headers = {}) => fetch(`${base}/_relay/feedback`, {
      method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "192.0.2.44", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    const pre = await fetch(`${srv.url}/_relay/feedback`, { method: "OPTIONS", headers: { origin: "https://app.example", "access-control-request-method": "POST" } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get("access-control-allow-origin"), "*");
    assert.match(pre.headers.get("access-control-allow-headers"), /Content-Type/i);
    const ok = await post(good({ contact: "lulu@example.com" }));
    assert.equal(ok.status, 201);
    assert.deepEqual(await ok.json(), { ok: true });
    assert.equal(ok.headers.get("access-control-allow-origin"), "*");
    assert.equal(ok.headers.get("access-control-allow-credentials"), null);
    const bad = await post(good({ category: "x" }));
    assert.equal(bad.status, 400);
    assert.deepEqual(await bad.json(), { error: "bad request" });
    assert.equal((await post("x".repeat(9000))).status, 413);
    for (let i = 0; i < 4; i++) assert.equal((await post(good())).status, 201);
    const limited = await post(good());
    assert.equal(limited.status, 429);
    assert.deepEqual(await limited.json(), { error: "too many" });
    assert.ok(Number(limited.headers.get("retry-after")) > 0);
    assert.equal(limited.headers.get("access-control-expose-headers"), "Retry-After");
    assert.equal((await post(good(), srv.url, { "x-forwarded-for": "192.0.2.45" })).status, 201, "another address");
    assert.equal((await post(good(), off.url)).status, 404, "no token configured: no inbox");

    const plain404 = await (await fetch(`${srv.url}/nothing`)).text();
    for (const [method, path, headers] of [
      ["GET", "/_relay/feedback", {}], ["GET", "/_relay/feedback", { authorization: "Bearer nope" }],
      ["DELETE", "/_relay/feedback/0123456789abcdef", {}], ["PUT", "/_relay/feedback", auth],
    ]) {
      const r = await fetch(srv.url + path, { method, headers });
      assert.equal(r.status, 404, `${method} ${path}`);
      assert.equal(await r.text(), plain404);
    }
    const list = await (await fetch(`${srv.url}/_relay/feedback?since=0&limit=10`, { headers: auth })).json();
    assert.equal(list.items.length, 6);
    assert.equal(list.items[0].contact, "lulu@example.com");
    assert.equal(list.items[0].country, null);
    const del = await fetch(`${srv.url}/_relay/feedback/${list.items[0].id}`, { method: "DELETE", headers: auth });
    assert.deepEqual(await del.json(), { ok: true, deleted: 1 });
    const after = await (await fetch(`${srv.url}/_relay/feedback?since=${list.items[0].ts - 1}`, { headers: auth })).json();
    assert.equal(after.items.length, 5);
  } finally {
    await srv.close();
    await off.close();
  }
});

test("Worker: feedback goes to RelayStats with a hashed sender and the country; GET / DELETE need the token", async (t) => {
  t.mock.method(Date, "now", () => NOON);
  const db = new DatabaseSync(":memory:");
  let alarm = null;
  const ctx = {
    storage: {
      sql: { exec: (q, ...args) => { const st = db.prepare(q); const rows = /^\s*(SELECT|WITH)/i.test(q) ? st.all(...args) : (st.run(...args), []); return { toArray: () => rows }; } },
      transactionSync: (fn) => { db.exec("BEGIN"); try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; } },
      getAlarm: async () => alarm, setAlarm: async (x) => { alarm = x; },
    },
  };
  const obj = new RelayStats(ctx);
  const env = { RELAY_MODE: "hosted", STATS_TOKEN: TOKEN, PAIRS: {}, STATS: { idFromName: (n) => n, get: () => ({ fetch: (url, init) => obj.fetch(new Request(url, init)) }) } };
  const post = (body, ip = "203.0.113.9") => {
    const req = new Request("https://relay.test/_relay/feedback", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify(body) });
    Object.defineProperty(req, "cf", { value: { country: "JP" } });
    return worker.fetch(req, env, { waitUntil() {} });
  };
  for (let i = 0; i < 5; i++) assert.equal((await post(good())).status, 201);
  const r = await post(good());
  assert.equal(r.status, 429);
  assert.ok(Number(r.headers.get("retry-after")) > 0);
  assert.equal(r.headers.get("access-control-allow-origin"), "*");
  assert.equal((await post(good(), "203.0.113.10")).status, 201);
  assert.equal((await post(good({ text: " " }))).status, 400);
  assert.ok(alarm, "retention runs from the object's alarm");
  const rows = db.prepare("SELECT * FROM feedback").all();
  assert.equal(rows.length, 6);
  assert.ok(rows.every((x) => x.country === "JP"));
  const text = JSON.stringify([rows, db.prepare("SELECT * FROM feedback_rate").all()]);
  assert.ok(!text.includes("203.0.113") && !text.includes(await prehash("ip", "203.0.113.9")));
  assert.equal((await worker.fetch(new Request("https://relay.test/_relay/feedback"), env, {})).status, 404);
  assert.equal((await worker.fetch(new Request("https://relay.test/_relay/feedback", { method: "POST", body: "{}" }), { ...env, STATS_TOKEN: undefined }, {})).status, 404);
  const list = await (await worker.fetch(new Request("https://relay.test/_relay/feedback?limit=3", { headers: auth }), env, {})).json();
  assert.equal(list.items.length, 3);
  const del = await worker.fetch(new Request(`https://relay.test/_relay/feedback/${list.items[0].id}`, { method: "DELETE", headers: auth }), env, {});
  assert.deepEqual(await del.json(), { ok: true, deleted: 1 });
});
