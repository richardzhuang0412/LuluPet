// v0.26 「朋友动作优先」: friend mode may send intimate stickers (抱抱, 亲亲…); the meeting plays an intimate clip only for
// such a sticker, every automatic choice stays friendly; two pets of the same character never get a couple clip; the
// 客厅 (groups) still never shows intimate stickers. Same rules as ContentPolicy / Visits.meetingCouple (LuluCoreTests).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { createCatalog } from "../js/ui/world/catalog.js";
import { Visits } from "../js/ui/world/visitor.js";
import * as R from "../js/ui/world/rules.js";

const webRoot = fileURLToPath(new URL("..", import.meta.url));
const manifest = JSON.parse(readFileSync(join(webRoot, "assets/manifest.json"), "utf8"));
const cat = createCatalog(manifest, "/assets/");
const seq = (...xs) => { let i = 0; return (n) => Math.min(n - 1, Math.floor((xs[Math.min(i++, xs.length - 1)] ?? 0) * n)); };

const msg = (kind, extra = {}) => ({ kind, from: "lulu", ts: 1765000000000, ...extra });

test("the meeting event marks an intimate sticker the user sent (and nothing else)", () => {
  const v = new Visits({ catalog: cat, log() {} });
  assert.equal(v.event(msg("sticker", { stickerId: "hug" }), { live: true }).intimate, true);
  assert.equal(v.event(msg("sticker", { stickerId: "mwah" }), { live: true }).intimate, true);
  assert.equal(v.event(msg("sticker", { stickerId: "happy" }), { live: true }).intimate, false);
  assert.equal(v.event(msg("sticker", { stickerId: "zzz_future" }), { live: true }).intimate, false, "unknown sticker: not intimate");
  assert.equal(v.event(msg("text", { text: "抱抱" }), { live: true }).intimate, false, "typed words are not an intimate sticker");
  assert.equal(v.event(msg("visit"), { live: true }).intimate, false, "去找 TA is automatic: friend first");
});

test("friend mode: an explicit 抱抱 / 亲亲 plays one of its intimate clips; the automatic pools never do", () => {
  const friend = { allowsCoupleClips: true, allowsIntimate: true, autoIntimate: false };
  const couples = cat.couples;
  const intimate = new Set(Object.keys(couples).filter((n) => couples[n].intimate));
  for (const id of ["hug", "kiss", "mwah", "anwei"]) {
    const pool = R.reactionFor(cat.reactions, "sticker", id)?.couples ?? [];
    for (let i = 0; i < 10; i++) {
      const name = R.meetingCouple({ pool, preferred: "hug", couples, policy: friend, roll: seq(i / 10), explicit: true });
      assert.ok(name && pool.includes(name) && intimate.has(name), `${id} → ${name}`);
    }
  }
  // every reaction pool, chosen automatically (no explicit sticker): never an intimate clip
  for (const key of Object.keys(manifest.reactions ?? {})) {
    const pool = R.reactionFor(cat.reactions, "sticker", key)?.couples ?? [];
    for (let i = 0; i < 5; i++) {
      const name = R.meetingCouple({ pool, preferred: "hug", couples, policy: friend, roll: seq(i / 5) });
      assert.ok(name == null || !intimate.has(name), `${key} (automatic) → ${name}`);
    }
  }
  // couple mode: unchanged (the same picks with or without explicit)
  const couple = { allowsCoupleClips: true, allowsIntimate: true, autoIntimate: true };
  const pool = R.reactionFor(cat.reactions, "sticker", "missyou").couples;
  for (let i = 0; i < 10; i++) {
    assert.equal(R.meetingCouple({ pool, preferred: "hug", couples, policy: couple, roll: seq(i / 10) }),
      R.meetingCouple({ pool, preferred: "hug", couples, policy: couple, roll: seq(i / 10), explicit: true }));
  }
});

test("two friends with the same character: an intimate sticker never gets a couple clip; each pet keeps its own outfit's clips", () => {
  const same = { allowsCoupleClips: false, allowsIntimate: true, autoIntimate: false };
  for (const id of ["hug", "kiss", "nuzzle", "mwah"]) {
    const pool = R.reactionFor(cat.reactions, "sticker", id)?.couples ?? [];
    assert.equal(R.meetingCouple({ pool, preferred: "hug", couples: cat.couples, policy: same, roll: seq(0), explicit: true }), null, id);
  }
  // Instead both pets play their own happy + hearts; a reaction's visitor clip follows only when the visitor's outfit
  // has it (no outfit swap): 亲亲 → 噜噜 classic shy (vid_07) / 噜妹 lace spin; 抱抱 names none (happy + hearts only).
  const usable = (id, c, outfit) => R.visitorClips(R.reactionFor(cat.reactions, "sticker", id), c).filter((n) => cat.outfit(c, outfit).has(n));
  assert.deepEqual(usable("kiss", "lulu", "classic"), ["vid_07"]);
  assert.deepEqual(usable("kiss", "lumei", "lace"), ["lumei_spin_01"], "lumei_shy_03 is not drawn in lace: skipped");
  assert.deepEqual(usable("hug", "lulu", "classic"), []);
  assert.deepEqual(usable("hug", "lumei", "lace"), []);
});

test("groups (客厅) keep intimate stickers out", async () => {
  const src = readFileSync(join(webRoot, "js/ui/lounge/group-feature.js"), "utf8");
  assert.match(src, /stickerList\(\)\.filter\(\(s\) => !s\.intimate\)/);
});
