// v0.25 「放个屁」 gas puff: when it is let out (with the fart clip, at the moment its sound plays — only in the prank
// meeting, never for 噜妹's stomp, clicks, pokes, fidgets or the 客厅) and where (behind his bottom, on the other pet's
// side, scaled with the clip). Same numbers as GasPuff in Sources/LuluCore/GasPuff.swift (LuluCoreTests checks the same values).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { createCatalog } from "../js/ui/world/catalog.js";
import { Visits } from "../js/ui/world/visitor.js";
import * as R from "../js/ui/world/rules.js";
import * as GAS from "../js/core/gas.js";

const webRoot = fileURLToPath(new URL("..", import.meta.url));
const manifest = JSON.parse(readFileSync(join(webRoot, "assets/manifest.json"), "utf8"));
const cat = createCatalog(manifest, "/assets/");

/** A pet on a fake stage: records what it plays and when the gas comes, in one shared event log. */
function fakeActor(name, character, outfit, x, log) {
  const clips = cat.outfit(character, outfit);
  return {
    name, clips, liveX: x,
    playNamed(n, onEnd) { if (!clips.named(n)) return false; log.push(`${name} plays ${n}`); this.onEnd = onEnd; return true; },
    playAction(a, onEnd) { log.push(`${name} ${a}`); onEnd?.(); return true; },
    gas(right) { log.push(`${name} gas ${right ? "right" : "left"}`); },
  };
}

/** A prank meeting of 放个屁: `sender` sends, `receiver` is visited (local = I sent it with TA's pet already here). */
function prank({ sender, receiver, local = false, myX = 600, visitorX = 450, senderOutfit, receiverOutfit }) {
  const log = [];
  const outfitOf = (c) => (c === "lulu" ? "classic" : "lace");
  const meChar = local ? sender : receiver, visitorChar = local ? receiver : sender;
  const me = fakeActor("me", meChar, (local ? senderOutfit : receiverOutfit) ?? outfitOf(meChar), myX, log);
  const visitor = fakeActor("visitor", visitorChar, (local ? receiverOutfit : senderOutfit) ?? outfitOf(visitorChar), visitorX, log);
  const timers = { after: (ms, f) => { log.push(`after ${ms}`); return 0; }, cancel() {} };
  const w = { me, timers, myCharacter: meChar, sound: (keys, who) => log.push(`sound ${keys.join(",")} (${who})`), log() {} };
  const v = new Visits(w);
  v.visitor = visitor;
  v.visitorCharacter = visitorChar;
  const reaction = R.reactionFor(cat.reactions, "sticker", "fart");
  v.prank({ reaction, local, seed: 1765000000000 }, () => log.push("done"));
  return log;
}

test("gas puff: 噜噜 sending 放个屁 lets it out with the fart clip, right as 「噗～」 plays, towards the other pet", () => {
  const log = prank({ sender: "lulu", receiver: "lumei" });   // his visitor stands left of my 噜妹 (450 < 600)
  const i = log.indexOf("visitor plays lulu_fart_01");
  assert.ok(i >= 0, log.join(" | "));
  assert.deepEqual(log.slice(i, i + 3), ["visitor plays lulu_fart_01", "sound fart (lulu)", "visitor gas right"]);
  assert.equal(log.filter((x) => x.includes("gas")).length, 1);
  // the other side: he visits from the right
  assert.ok(prank({ sender: "lulu", receiver: "lumei", visitorX: 800 }).includes("visitor gas left"));
  // I send it myself while TA's 噜妹 is here: my own 噜噜 farts, gas towards her
  const mine = prank({ sender: "lulu", receiver: "lumei", local: true, myX: 600, visitorX: 450 });
  assert.ok(mine.includes("me plays lulu_fart_01") && mine.includes("me gas left") && !mine.some((x) => x.startsWith("visitor gas")), mine.join(" | "));
  // any outfit: he farts in the shorts clip, with gas
  for (const o of manifest.characters.lulu.order) assert.ok(prank({ sender: "lulu", receiver: "lumei", senderOutfit: o }).includes("visitor gas right"), o);
});

test("gas puff: never for 噜妹 (she stomps), never from the farted-at pet; two 噜噜 → only the one who farts", () => {
  for (const receiver of ["lulu", "lumei"]) {
    const log = prank({ sender: "lumei", receiver });
    assert.ok(log.includes("visitor plays lumei_stomp_3s"), log.join(" | "));
    assert.ok(!log.some((x) => x.includes("gas")), `噜妹 → ${receiver}: ${log.join(" | ")}`);
  }
  const friends = prank({ sender: "lulu", receiver: "lulu" });
  assert.deepEqual(friends.filter((x) => x.includes("gas")), ["visitor gas right"]);
  assert.ok(friends.includes("me plays lulu_shy_02") || friends.some((x) => x.startsWith("after")), "the answer is scheduled, without gas");
});

test("gas puff: only the fart sound; only lulu_fart_01 has it; only the prank meeting asks (no click / poke / fidget / 客厅)", () => {
  assert.ok(GAS.emits("fart") && !GAS.emits(null) && !GAS.emits(undefined) && !GAS.emits("") && !GAS.emits("lulu_comein"));
  const gassy = [];
  let farts = 0;
  for (const [c, ch] of Object.entries(manifest.characters)) {
    for (const o of ch.order) {
      const out = cat.outfit(c, o);
      for (const n of Object.keys(ch.outfits[o].named ?? {})) {   // every named clip: fidgets, stay poses, extras
        if (!GAS.emits(out.named(n)?.sound)) continue;
        if (n === "lulu_fart_01" && c === "lulu") farts++;
        else gassy.push(`${c}/${o}/${n}`);
      }
    }
  }
  assert.deepEqual(gassy, []);
  assert.equal(farts, manifest.characters.lulu.order.length);
  assert.ok(![...R.clickClips(cat.reactions, "lulu"), ...R.clickClips(cat.reactions, "lumei")].includes("lulu_fart_01"));
  // the only caller of Actor.gas is the prank meeting (visitor.js), next to the clip's sound; the 客厅 never uses it
  const files = [];
  const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); statSync(p).isDirectory() ? walk(p) : p.endsWith(".js") && files.push(p); } };
  walk(join(webRoot, "js"));
  const callers = files.filter((f) => /\.gas\(/.test(readFileSync(f, "utf8"))).map((f) => f.slice(webRoot.length));
  assert.deepEqual(callers, ["js/ui/world/visitor.js"]);
  const src = readFileSync(join(webRoot, "js/ui/world/visitor.js"), "utf8");
  const body = src.slice(src.indexOf("  prank({"), src.indexOf("  bothHappy("));
  assert.equal(src.split(".gas(").length, 2);
  assert.ok(body.includes("actor.gas(") && body.indexOf("this.w.sound([key]") < body.indexOf("actor.gas("));
  assert.ok(!files.filter((f) => f.includes("/lounge/")).some((f) => readFileSync(f, "utf8").includes("core/gas.js")), "客厅 has no gas");
});

test("gas puff geometry: at his seat behind him on the other pet's side, scaled with the clip (same values as the Mac)", () => {
  const sprite = { x: 100, y: 20, w: 200, h: 250 };
  assert.deepEqual(GAS.anchor(sprite, true), { x: 268, y: 47.5 });
  assert.deepEqual(GAS.anchor(sprite, false), { x: 132, y: 47.5 });
  assert.deepEqual(GAS.anchor({ x: 0, y: 0, w: 100, h: 125 }, true), { x: 84, y: 13.75 });
  const r = GAS.puffs(200, true), l = GAS.puffs(200, false);
  assert.ok(r.length >= 3 && r.length === l.length);
  r.forEach((p, i) => {
    assert.equal(p.end.x, -l[i].end.x);
    assert.equal(p.wobble, -l[i].wobble);
    assert.ok(p.end.x > 0 && p.end.y > p.start.y && p.endSize > p.startSize, "grows, drifts up towards the other pet");
    assert.ok(p.duration >= 1.2 && p.duration <= 1.8 && p.delay < 0.55);
  });
  assert.equal(r[0].delay, 0);
  assert.ok(Math.abs(r[0].endSize - 110) < 1e-9 && Math.abs(GAS.puffs(100, true)[0].endSize - 55) < 1e-9, "1.45× the v1 size, scaled by the pet");
  assert.ok(r.every((p) => p.startSize >= 30) && r[0].startSize >= 40, "visible from the first frame");
  assert.equal(GAS.stinkLines(200, true).length, 2);
  assert.ok(GAS.TOTAL < 2.2 && GAS.OPACITY.values.every((v) => v < 0.95) && Math.max(...GAS.OPACITY.values) >= 0.9 && GAS.OPACITY.times[1] <= 0.1);
});

test("gas 💨: with the first puff at his rear, pointing towards the other pet, grows fast, drifts and fades with the gas", () => {
  const dr = GAS.dash(200, true), dl = GAS.dash(200, false);
  assert.equal(dr.delay, 0);
  assert.ok(dr.start.x > 0 && dl.start.x === -dr.start.x && dr.end.x > dr.start.x && dl.end.x < dl.start.x && dr.end.y > dr.start.y);
  assert.ok(dr.endSize > dr.startSize && dr.duration >= 1.2 && dr.duration <= 1.8 && dr.duration <= GAS.TOTAL);
  const k = GAS.dashScale(dr.startSize / dr.endSize);
  assert.ok(k.values[0] < 0.5 && k.values[1] === 1 && k.times[1] <= 0.2);
  assert.ok(GAS.DASH_OPACITY.values[0] === 0 && GAS.DASH_OPACITY.values.at(-1) === 0);
  // Apple's glyph blows right: mirrored only towards the left; a platform whose glyph blows left: the other way round
  assert.equal(GAS.mirrorDash(true), false);
  assert.equal(GAS.mirrorDash(false), true);
  assert.equal(GAS.mirrorDash(true, false), true);
  assert.equal(GAS.mirrorDash(false, false), false);
  // which way a rendered glyph blows: the heavy (cloud) end; thin trails on the other side
  const w = 10, img = (heavyRight) => {
    const d = new Uint8Array(w * 4 * 4);
    for (let y = 0; y < 4; y++) for (let x = 0; x < w; x++) {
      const cloud = heavyRight ? x >= 6 : x <= 3, trail = y === 1 && (heavyRight ? x < 6 : x > 3);
      d[(y * w + x) * 4 + 3] = cloud ? 255 : trail ? 120 : 0;
    }
    return d;
  };
  assert.equal(GAS.glyphPointsRight(img(true), w), true);
  assert.equal(GAS.glyphPointsRight(img(false), w), false);
  assert.equal(GAS.glyphPointsRight(new Uint8Array(w * 4), w), true);
});
