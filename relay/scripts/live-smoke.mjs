// A short scripted check of a DEPLOYED relay (hosted mode): `node relay/scripts/live-smoke.mjs https://relay.example.com`
// Uses a fresh random pair, two SSE streams per direction (messages, presence), proves that events AFTER the
// initial snapshot arrive (live, not just in a snapshot), that a reply works, measures latency, then deletes the pair.
// No secrets: the pair code is random and thrown away. Exit code 1 on any failure.
import { derive, seal, open, sealMessage, CODE_ALPHABET } from "../spec/e2e.mjs";

const RELAY = (process.argv[2] ?? "").replace(/\/$/, "");
if (!/^https?:\/\//.test(RELAY)) { console.error("usage: live-smoke.mjs <relay url>"); process.exit(2); }
const secret = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => CODE_ALPHABET[b & 31]).join("");
const k = await derive(secret);
const base = `${RELAY}/pairs/${k.routingId}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
const check = (ok, what) => { console.log(ok ? "ok  " : "FAIL", what); if (!ok) failures.push(what); };

/** SSE over fetch: collects {event, data, at}. */
async function stream(path) {
  const ac = new AbortController();
  const res = await fetch(base + path, { headers: { Accept: "text/event-stream" }, signal: ac.signal });
  const events = [];
  if (!res.ok) return { status: res.status, events, close() {} };
  (async () => {
    const dec = new TextDecoder();
    let buf = "";
    try {
      for await (const chunk of res.body) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = /^event: (.*)$/m.exec(block)?.[1], data = /^data: (.*)$/m.exec(block)?.[1];
          if (ev && ev !== "keep-alive") events.push({ event: ev, data: JSON.parse(data), at: Date.now() });
        }
      }
    } catch { /* aborted */ }
  })();
  return { status: res.status, events, close: () => ac.abort() };
}
async function until(fn, ms = 10_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(20); }
  return null;
}
const put = (path, body) => fetch(base + path, { method: "PUT", body: JSON.stringify(body) });

const q = "?orderBy=%22ts%22&startAt=1";
let streams = [];
try {
  // each seat: a message stream and a presence stream, opened BEFORE anything is written
  const [aMsg, bMsg, aPres, bPres] = streams = await Promise.all([stream(`/messages.json${q}`), stream(`/messages.json${q}`), stream("/presence.json"), stream("/presence.json")]);
  check([aMsg, bMsg, aPres, bPres].every((s) => s.status === 200), "four streams open (200)");
  await until(() => [aMsg, bMsg, aPres, bPres].every((s) => s.events.length >= 1));
  check([aMsg, bMsg, aPres, bPres].every((s) => s.events[0]?.event === "put" && s.events[0].data.path === "/"), "every stream starts with the snapshot put");

  // presence: lulu writes, lumei's stream must get a LIVE put after the snapshot
  const t0 = Date.now();
  check((await put("/presence/lulu.json", await seal(k, "presence/lulu", { lastSeen: t0, device: "live-smoke", q: 0 }, { pose: "idle" }))).ok, "PUT presence/lulu");
  const pe = await until(() => bPres.events.slice(1).find((e) => e.data.path === "/lulu"));
  check(!!pe, `live presence event on the other seat's stream${pe ? ` (${pe.at - t0} ms)` : ""}`);
  check(!!pe && (await open(k, "presence/lulu", pe.data.data)).pose === "idle", "presence opens");

  // message lulu → lumei
  const m1 = { from: "lulu", ts: Date.now(), kind: "text", text: "live-smoke ping", v: 1 };
  const t1 = Date.now();
  check((await put("/messages/k1.json", await sealMessage(k, "k1", m1, "m"))).ok, "PUT message lulu → lumei");
  const e1 = await until(() => bMsg.events.slice(1).find((e) => e.data.path === "/k1"));
  check(!!e1, `live message event on the other seat's stream${e1 ? ` (${e1.at - t1} ms)` : ""}`);
  check(!!e1 && (await open(k, "messages/k1", e1.data.data)).text === m1.text, "message opens");

  // reply lumei → lulu
  const m2 = { from: "lumei", ts: Date.now() + 1, kind: "text", text: "live-smoke pong", v: 1 };
  const t2 = Date.now();
  check((await put("/messages/k2.json", await sealMessage(k, "k2", m2, "m"))).ok, "PUT reply lumei → lulu");
  const e2 = await until(() => aMsg.events.slice(1).find((e) => e.data.path === "/k2"));
  check(!!e2, `live reply event${e2 ? ` (${e2.at - t2} ms)` : ""}`);

  // a stream that opens late gets the history in its snapshot
  const late = await stream(`/messages.json${q}`);
  streams.push(late);
  await until(() => late.events.length);
  check(Object.keys(late.events[0]?.data.data ?? {}).length === 2, "a late stream's snapshot holds both messages");
} finally {
  for (const s of streams) s.close();
  const del = await fetch(`${base}.json`, { method: "DELETE" });
  const after = await (await fetch(`${base}/messages.json`)).json();
  check(del.ok && after === null, "test pair deleted");
}
console.log(failures.length ? `\n${failures.length} FAILED` : "\nall ok");
process.exit(failures.length ? 1 : 0);
