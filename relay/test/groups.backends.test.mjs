// Group slot claiming and group streams over real HTTP, on both backends a group can live on
// (docs/group-protocol.md §4): the relay's Node server and tools/fake_firebase.py (the stand-in for self-hosted
// Firebase, whose REST API has the same conditional requests: X-Firebase-ETag / if-match / null_etag → 412).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startRelay } from "../node/server.mjs";
import { freePort, waitFor } from "../../web/tests/net.helpers.mjs";
import { claimSlot, newClaimKey, deriveGroup, sealMember, sealPresence, sealRoom, openGroup, GROUP_SLOTS } from "../spec/group-e2e.mjs";
import { rid, sse } from "./helpers.mjs";

const FAKE = fileURLToPath(new URL("../../tools/fake_firebase.py", import.meta.url));
const backends = {};
let fakeProc, relayServer;

before(async () => {
  relayServer = await startRelay({ port: 0, log: () => {}, limits: { newPairsPerHourPerIp: 10_000 } });
  backends.relay = relayServer.url;
  const port = await freePort();
  fakeProc = spawn("python3", [FAKE, "--port", String(port)], { stdio: ["ignore", "pipe", "pipe"] });
  backends.firebase = `http://127.0.0.1:${port}`;
  await waitFor(async () => { try { return (await fetch(`${backends.firebase}/x.json`)).ok; } catch { return false; } },
    { timeout: 10_000, step: 100, what: "fake_firebase" });
});
after(async () => {
  fakeProc?.kill("SIGKILL");
  await relayServer?.close();
});

const g = await deriveGroup("GRPVECTQRSTUVWXYZ2345678");
/** A real sealed member record for `slot` of group `id` (the envelope is bound to its slot path). */
const record = (id, k) => (slot) => sealMember({ ...g, routingId: id }, slot, { k, at: Date.now(), nick: k.slice(0, 4), character: "lulu", color: 1 });

for (const name of ["relay", "firebase"]) {
  test(`${name}: two members claim at the same moment → one gets m1, the other m2 (50 rounds)`, async () => {
    for (let round = 0; round < 50; round++) {
      const id = rid();
      const base = `${backends[name]}/groups/${id}`;
      const [a, b] = await Promise.all([claimSlot(fetch, base, record(id, newClaimKey())), claimSlot(fetch, base, record(id, newClaimKey()))]);
      assert.deepEqual([a, b].sort(), ["m1", "m2"], `round ${round}`);
      const members = await (await fetch(`${base}/members.json`)).json();
      assert.deepEqual(Object.keys(members).sort(), ["m1", "m2"]);
      assert.notEqual(members.m1.k, members.m2.k, "neither overwrote the other");
    }
  });

  test(`${name}: ten at once → eight distinct slots, two find the group full`, async () => {
    const id = rid();
    const base = `${backends[name]}/groups/${id}`;
    const keys = Array.from({ length: 10 }, () => newClaimKey());
    const got = await Promise.all(keys.map((k) => claimSlot(fetch, base, record(id, k))));
    assert.deepEqual(got.filter(Boolean).sort(), GROUP_SLOTS);
    assert.equal(got.filter((x) => x === null).length, 2);
    const members = await (await fetch(`${base}/members.json`)).json();
    for (const [i, slot] of got.entries()) if (slot) assert.equal(members[slot].k, keys[i], `${slot} holds its claimer's record`);
    for (const slot of GROUP_SLOTS) {
      const inner = await openGroup({ ...g, routingId: id }, `members/${slot}`, members[slot]);
      assert.equal(inner.k, members[slot].k);
    }
  });

  test(`${name}: ETag round trip and 412 on a stale tag`, async () => {
    const id = rid();
    const url = `${backends[name]}/groups/${id}/members/m4.json`;
    const body = JSON.stringify(await record(id, newClaimKey())("m4"));
    assert.equal((await fetch(url, { method: "PUT", headers: { "if-match": "null_etag" }, body })).status, 200);
    const tag = (await fetch(url, { headers: { "X-Firebase-ETag": "true" } })).headers.get("etag");
    assert.ok(tag);
    const again = JSON.stringify({ ...JSON.parse(body), at: 7 });
    assert.equal((await fetch(url, { method: "PUT", headers: { "if-match": tag }, body: again })).status, 200);
    const stale = await fetch(url, { method: "PUT", headers: { "if-match": tag }, body });
    assert.equal(stale.status, 412);
    assert.equal((await stale.json()).at, 7, "412 returns the current value");
    assert.ok(stale.headers.get("etag"));
    assert.equal((await fetch(url, { method: "PATCH", headers: { "if-match": "null_etag" }, body: '{"at":1}' })).status, 400);
    assert.equal((await fetch(url, { method: "DELETE", headers: { "if-match": stale.headers.get("etag") } })).status, 200);
  });

  test(`${name}: a presence stream sees heartbeats, room positions and a member leaving`, async () => {
    const id = rid();
    const base = `${backends[name]}/groups/${id}`;
    const k = { ...g, routingId: id };
    await fetch(`${base}/members/m2.json`, { method: "PUT", body: JSON.stringify(await record(id, newClaimKey())("m2")) });
    const s = sse(await fetch(`${base}/presence.json`, { headers: { Accept: "text/event-stream" } }));
    assert.deepEqual((await s.next(5000)).data, { path: "/", data: null });
    const hb = await sealPresence(k, "m2", { lastSeen: 10, device: "mac-1", roomOpen: true });
    await fetch(`${base}/presence/m2.json`, { method: "PATCH", body: JSON.stringify(hb) });
    const next = async () => { let e; do e = await s.next(5000); while (e.event === "keep-alive"); return e; };
    assert.deepEqual(await next(), { event: "patch", data: { path: "/m2", data: hb } });
    const pos = { x: 0.4, facing: "l", action: "drag", at: 11, dur: 500 };
    await fetch(`${base}/presence/m2/room.json`, { method: "PUT", body: JSON.stringify(await sealRoom(k, "m2", pos)) });
    const ev = await next();
    assert.equal(ev.data.path, "/m2/room");
    assert.deepEqual(await openGroup(k, "presence/m2/room", ev.data.data), pos);
    await fetch(`${base}/presence/m2.json`, { method: "DELETE" });
    assert.deepEqual(await next(), { event: "put", data: { path: "/m2", data: null } });
    s.close();
  });
}
