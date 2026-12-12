// 自定义提醒 over the network: tools/{seat}/reminders on the fake Firebase (plain JSON, the same leaves the Mac writes)
// and on the Node relay in hosted mode (every leaf sealed to its own path; the relay's tools rules accept them).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCustomRemindersSync } from "../js/net/custom-reminders-sync.js";
import * as C from "../js/core/custom-reminders.js";
import { generateHostedCode, parseHostedCode, derive } from "../js/core/e2e.js";
import { validateConfig } from "../js/core/config.js";
import { startFake, startRelay, testPairCode, rest } from "./net.helpers.mjs";

let fake, relay, dir;
before(async () => { fake = await startFake(); dir = mkdtempSync(join(tmpdir(), "lulupet-custom-")); relay = await startRelay(dir); });
after(async () => { await fake?.stop(); await relay?.stop(); if (dir) rmSync(dir, { recursive: true, force: true }); });

const ID = "0b0e6c4e-8f37-4d0a-9a7b-1f2e3d4c5b6a";
const rem = C.edit(null, { id: ID, title: "休息一下", schedule: { kind: "daily", minutes: [600, 960] }, enabled: true }, 1_765_440_000_000, "web-a");

test("self-hosted: items / occ leaves at tools/{seat}/reminders, plain JSON", async () => {
  const code = testPairCode();
  const r = rest(fake.url, code);
  const s = createCustomRemindersSync({ config: { databaseURL: fake.url, pairCode: code, seat: "lumei" } });
  assert.equal(s.path, "tools/lumei/reminders");
  assert.deepEqual(await s.getAll(), { items: {}, occ: {} });
  await s.putItem(ID, C.encodeItem(rem));
  assert.deepEqual(await r.get(`tools/lumei/reminders/items/${ID}`), {
    v: 1, title: "休息一下", schedule: { kind: "daily", times: ["10:00", "16:00"] }, enabled: true, anchor: 1_765_440_000_000, updatedAt: 1_765_440_000_000, device: "web-a",
  });
  const leaf = C.occLeaf({ occ: 1_765_441_000_000, state: "shown", device: "web-a", at: 1_765_441_000_500 });
  await s.putOcc(ID, leaf);
  assert.deepEqual(await s.getOcc(ID), leaf);
  const all = await s.getAll();
  assert.deepEqual(C.decodeItems(all.items)[ID], rem);
  assert.deepEqual(all.occ[ID], leaf);
  // a leaf written by the Mac (same format) reads the same
  await r.put("tools/lumei/reminders/items/1c1f7d5f-9048-4e1b-8b8c-2031425364a7", { v: 1, title: "Mac 上建的", schedule: { kind: "interval", minutes: 45 }, enabled: true, anchor: 5, updatedAt: 6, device: "4F1C-MAC" });
  assert.equal(C.visible(C.decodeItems((await s.getAll()).items)).length, 2);
  await s.deleteItem(ID);
  assert.equal(await r.get(`tools/lumei/reminders/items/${ID}`), null);
  assert.equal(await r.get(`tools/lumei/reminders/occ/${ID}`), null);
  assert.equal(await r.get("tools/lulu"), null, "TA's seat untouched");
  await assert.rejects(s.putItem("NOT-A-UUID", {}), TypeError);
});

test("hosted relay: every leaf sealed to its path; the relay stores no plaintext", async () => {
  const code = generateHostedCode();
  const v = validateConfig({ server: "hosted", pairCode: code, seat: "lulu" }, { relayURL: () => relay.url });
  assert.ok(v.ok);
  const s = createCustomRemindersSync({ config: v.config });
  await s.putItem(ID, C.encodeItem(rem));
  await s.putOcc(ID, C.occLeaf({ occ: 10, state: "done", device: "web-a", at: 11 }));
  const got = await s.getAll();
  assert.deepEqual(C.decodeItems(got.items)[ID], rem);
  assert.equal(got.occ[ID].state, "done");
  const { routingId } = await derive(parseHostedCode(code));
  const stored = await (await fetch(`${relay.url}/pairs/${routingId}/tools/lulu/reminders.json`)).json();
  assert.deepEqual(Object.keys(stored.items[ID]).sort(), ["c", "n"]);
  assert.deepEqual(Object.keys(stored.occ[ID]).sort(), ["c", "n"]);
  assert.ok(!JSON.stringify(stored).includes("休息"), "no plaintext title on the relay");
  // A leaf sealed for another path does not open there (moved by a malicious server → reads as absent).
  await fetch(`${relay.url}/pairs/${routingId}/tools/lulu/reminders/items/1c1f7d5f-9048-4e1b-8b8c-2031425364a7.json`, { method: "PUT", body: JSON.stringify(stored.items[ID]) });
  assert.deepEqual(Object.keys(C.decodeItems((await s.getAll()).items)), [ID]);
});
