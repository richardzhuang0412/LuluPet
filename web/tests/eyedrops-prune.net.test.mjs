// upgrade-compat §42: old eye-drop days on 噜噜中转 (hosted, sealed leaves) — the shallow list and the PATCH of nulls
// the clients use to prune, through the sealed pair-db, against the Node relay.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createToolsSync } from "../js/net/tools-sync.js";
import { generateHostedCode, parseHostedCode, derive } from "../js/core/e2e.js";
import { validateConfig } from "../js/core/config.js";
import { startRelay } from "./net.helpers.mjs";

let relay, dir;
before(async () => { dir = mkdtempSync(join(tmpdir(), "lulupet-prune-")); relay = await startRelay(dir); });
after(async () => { await relay?.stop(); if (dir) rmSync(dir, { recursive: true, force: true }); });

test("hosted: listDays sees the day keys (plaintext path segments), deleteDays drops them; settings stay", async () => {
  const code = generateHostedCode();
  const v = validateConfig({ server: "hosted", pairCode: code, seat: "lumei" }, { relayURL: () => relay.url });
  assert.ok(v.ok);
  const ts = createToolsSync({ config: v.config, deviceId: "web-a" });
  // relative to now: the relay itself drops days older than 90 (§42), which is tested in relay/test/rules.test.mjs
  const day = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
  const days = [day(60), day(59), day(1), day(0)].sort();
  for (const d of days) await ts.putDone(d, "0800", { done: 1, device: "web-a" });
  await ts.putSettings({ enabled: true, times: ["08:00"], notify: false });
  assert.deepEqual((await ts.listDays()).sort(), days, "keys of a sealed tree, nothing opened");
  await ts.deleteDays(days.slice(0, 2));
  assert.deepEqual((await ts.listDays()).sort(), days.slice(2));
  assert.equal((await ts.getDay(days[3]))["0800"].device, "web-a", "the rest still opens");
  assert.equal((await ts.getSettings()).enabled, true);
  const { routingId } = await derive(parseHostedCode(code));
  const stored = await (await fetch(`${relay.url}/pairs/${routingId}/tools/lumei/eyedrops.json`)).json();
  assert.deepEqual(Object.keys(stored.days).sort(), days.slice(2));
  assert.deepEqual(Object.keys(stored.days[days[3]]["0800"]).sort(), ["c", "n"], "still sealed");
});
