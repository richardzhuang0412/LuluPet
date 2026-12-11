// Regenerates spec/ws-frames.json: socket sessions (v0.27, core/socket.js) with the exact frames the relay sends back.
// The relay test (test/socket.test.mjs) replays them byte for byte; the web (web/tests/net.socket.test.mjs) and Mac
// (LuluCoreTests, RoomSocket) clients check that they encode these client frames and decode these answers.
//   node --disable-warning=ExperimentalWarning relay/scripts/make-ws-frames.mjs
import { writeFileSync } from "node:fs";
import { createRelay, SqlStore } from "../core/relay.js";
import { sqliteAdapter } from "../node/server.mjs";
import { newSocketState, onFrame, admitSocket } from "../core/socket.js";

const NOW = 1_765_000_000_000;
const rooms = { pair: "abcdefghijklmnopqrstuvwxyz234567", group: "zyxwvutsrqponmlkjihgfedcba765432" };
const ENV = { n: "AAAAAAAAAAAAAAAA", c: "Q".repeat(44) };
const presence = { lastSeen: NOW, device: "mac-1", ...ENV };
const message = { from: "lulu", ts: NOW + 1, kind: "sealed", v: 2, p: "m", ...ENV };
const member = { k: "abcdefghijklmnop", at: NOW, ...ENV };

const sessions = [
  {
    name: "pair: subscribe, write presence and a message, read back with an ETag, errors, ping",
    room: "pair",
    send: [
      '{"op":"ping"}',
      { op: "sub", id: 1, path: "messages", query: `orderBy=%22ts%22&startAt=${NOW}` },
      { op: "sub", id: 2, path: "presence" },
      { op: "put", id: 3, path: "presence/lulu", body: presence },
      { op: "put", id: 4, path: "messages/-OAAAAAAAAAAAAAAAAAA", body: message },
      { op: "get", id: 5, path: "presence/lulu", etag: true },
      { op: "patch", id: 6, path: "messages", body: { "-OAAAAAAAAAAAAAAAAAA": null } },
      { op: "put", id: 7, path: "messages/plain", body: { from: "lulu", ts: NOW, kind: "text", text: "hi" } },
      { op: "put", id: 8, path: "read/lulu", body: { ts: NOW + 1, device: "mac-1", at: NOW } },
      { op: "unsub", id: 9, sub: 1 },
      { op: "get", id: 10, path: "", query: "shallow=true" },
      { op: "nope", id: 11 },
    ],
  },
  {
    name: "group: claim a slot with if-match null_etag (200, then 412 with the holder), heartbeat PATCH, room position",
    room: "group",
    send: [
      { op: "put", id: 1, path: "members/m1", body: member, ifMatch: "null_etag" },
      { op: "put", id: 2, path: "members/m1", body: { ...member, k: "bbbbbbbbbbbbbbbb" }, ifMatch: "null_etag" },
      { op: "sub", id: 3, path: "presence" },
      { op: "patch", id: 4, path: "presence/m1", body: { lastSeen: NOW, ...ENV } },
      { op: "put", id: 5, path: "presence/m1/room", body: ENV },
      { op: "delete", id: 6, path: "presence/m2" },
    ],
  },
];

const out = { version: 1, note: "v0.27 relay socket frames (core/socket.js). `receive` are the exact texts the relay sends after each `send`.", now: NOW, rooms, sessions: [] };
for (const s of sessions) {
  const relay = createRelay({ store: new SqlStore(sqliteAdapter()), now: () => NOW });
  const root = s.room === "group" ? "groups" : "pairs";
  const { rid } = admitSocket(relay, { root, id: rooms[s.room] });
  const sent = [];
  const h = { state: newSocketState({ root, id: rooms[s.room], now: NOW }), send: (t) => sent.push(t), close() {}, save() {} };
  relay.addSocket(rid, h);
  const steps = [];
  for (const f of s.send) {
    await onFrame(relay, rid, h, typeof f === "string" ? f : JSON.stringify(f));
    steps.push({ send: f, receive: sent.splice(0) });
  }
  out.sessions.push({ name: s.name, room: s.room, steps });
}
writeFileSync(new URL("../spec/ws-frames.json", import.meta.url), JSON.stringify(out, null, 1) + "\n");
console.log("spec/ws-frames.json:", out.sessions.map((s) => s.steps.length).join(" + "), "steps");
