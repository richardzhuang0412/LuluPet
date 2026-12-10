// What must look the same in every 客厅, on every client: the web / Windows code against relay/spec/group-room.json
// (the Mac checks Sources/LuluCore against the same file in LuluCoreTests). Colours, emotes, default and 集合 spots,
// walk times, away, the one-writer seat rule; then the controller's 集合 choreography and the rest poses.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { GROUP_COLORS, GROUP_COLOR_NAMES, GROUP_SLOTS, AWAY_MS, groupAway, freeColor } from "../js/core/group.js";
import { homeX, gatherX, comingSlots, bubbleLifts, walkDur, MIN_X, MAX_X, DOOR_X, WALK_SPEED, RoomWriter } from "../js/core/room.js";
import { groupShouldWrite, groupDeviceId, GROUP_IN_USE_MS, GROUP_SLACK_MS, isDesktopDevice } from "../js/core/group-seat.js";
import { EMOTES, emoteEmoji, restClip } from "../js/ui/lounge/clips.js";
import { createLoungeController } from "../js/ui/lounge/controller.js";
import { localPair } from "../js/ui/lounge/port.js";

const R = JSON.parse(readFileSync(fileURLToPath(new URL("../../relay/spec/group-room.json", import.meta.url)), "utf8"));
const manifest = JSON.parse(readFileSync(fileURLToPath(new URL("../assets/manifest.json", import.meta.url)), "utf8"));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("parity: colours 0–7 and their names", () => {
  assert.deepEqual([...GROUP_COLORS], R.colors);
  assert.deepEqual([...GROUP_COLOR_NAMES], R.colorNames);
  assert.equal(freeColor({ a: { color: 0 }, b: { color: 1 } }), 2);
  assert.equal(freeColor(Object.fromEntries(GROUP_COLORS.map((_, i) => [i, { color: i }]).concat([["x", { color: 0 }]]))), 1, "all taken: the least used (as the Mac)");
});

test("parity: emote tokens, the bubble over the sender, labels", () => {
  assert.deepEqual(EMOTES.map((e) => ({ ...e })), R.emotes);
  for (const e of R.emotes) assert.equal(emoteEmoji(e.emote), e.emoji);
});

test("parity: floor, door, default spots per slot, walk times", () => {
  assert.deepEqual([MIN_X, MAX_X, DOOR_X], [R.floor.minX, R.floor.maxX, R.floor.doorX]);
  for (const s of GROUP_SLOTS) assert.equal(homeX(s), R.homeX[s], s);
  assert.equal(WALK_SPEED, R.walk.speed);
  for (const e of R.walk.examples) assert.ok(Math.abs(walkDur(e.to - e.from) - e.dur) <= 1, `${e.from} → ${e.to}: ${walkDur(e.to - e.from)} vs ${e.dur}`);
  const w = new RoomWriter({ send: () => {}, random: () => 0.999 });
  for (let i = 0; i < 20; i++) { const { x } = w.nextWander(i / 20); assert.ok(x >= MIN_X && x <= MAX_X, `wander inside the floor: ${x}`); }
});

test("parity: 集合 spots for 1–8 coming members; who is coming", () => {
  for (const [n, spots] of Object.entries(R.gather.spots)) {
    assert.deepEqual(spots.map((_, i) => Math.round(gatherX(i, Number(n)) * 1e9) / 1e9), spots, `${n} coming`);
  }
  assert.deepEqual(comingSlots({ from: "m3", replies: { m1: "in", m2: "later", m5: "in", m4: "out" } }), ["m1", "m3", "m5"]);
  assert.deepEqual(comingSlots(null), []);
});

test("parity: away = no input for 10 minutes", () => {
  assert.equal(AWAY_MS, R.awayMs);
  const now = 1_765_000_000_000;
  assert.equal(groupAway({ activeAt: now - R.awayMs }, now), false);
  assert.equal(groupAway({ activeAt: now - R.awayMs - 1 }, now), true);
  assert.equal(groupAway({}, now), false, "no activeAt: not away");
});

test("parity: the one-writer seat rule, every case", () => {
  assert.equal(GROUP_IN_USE_MS, R.seat.inUseMs);
  assert.equal(GROUP_SLACK_MS, R.seat.slackMs);
  for (const c of R.seat.cases) {
    assert.equal(groupShouldWrite({ holder: c.holder, myDevice: c.myDevice, myActiveAt: c.myActiveAt, now: c.now }), c.write, c.name);
  }
  assert.ok(isDesktopDevice("win-1") && isDesktopDevice("0F3A-MAC") && !isDesktopDevice("web-1"));
  assert.equal(groupDeviceId("web-abc", { isDesktop: true }), "win-abc", "Windows is a desktop in groups");
  assert.equal(groupDeviceId("web-abc", null), "web-abc");
});

test("rest poses: 勿扰 = quiet still, 专注 = the reading clip or quiet still, away = sleep or quiet still", () => {
  const classic = manifest.characters.lulu.outfits.classic, bear = manifest.characters.lulu.outfits.bear;
  const clip = (o, a) => manifest.clips[o.actions[a]];
  assert.deepEqual(restClip(manifest, "lulu", "classic", "dnd"), { clip: clip(classic, "quiet"), still: true });
  assert.deepEqual(restClip(manifest, "lulu", "classic", "focus"), { clip: manifest.clips[classic.named.tool_F01], still: false });
  assert.deepEqual(restClip(manifest, "lulu", "bear", "focus"), { clip: clip(bear, "quiet"), still: true });
  assert.deepEqual(restClip(manifest, "lulu", "classic", "away"), { clip: clip(classic, "sleep"), still: false });
  assert.deepEqual(restClip(manifest, "lulu", "bear", "away"), { clip: clip(bear, "quiet"), still: true });
});

function fakeChannel(slot = "m1") {
  const ch = new EventTarget();
  const k = (c) => c.repeat(16);
  const now = Date.now();
  Object.assign(ch, {
    slot, state: "connected", reason: null, writing: true, canWrite: true, meta: { name: null },
    members: Object.fromEntries(["m1", "m2", "m3"].map((s, i) => [s, { slot: s, k: k("abc"[i]), nick: s, character: "lulu", color: i }])),
    presence: { m1: { lastSeen: now }, m2: { lastSeen: now, activeAt: now - 11 * 60_000 }, m3: { lastSeen: now, activeAt: now } },
    rooms: [], sent: [], inputs: 0,
    me() { return { slot, k: k("a"), nick: slot, character: "lulu", color: 0 }; },
    onlineSlots() { return ["m1", "m2", "m3"]; },
    writeRoom(p, o) { this.rooms.push({ ...p, takeOver: !!o?.takeOver }); return Promise.resolve(true); },
    setRoomOpen() {}, markRead() {}, noteInput() { this.inputs++; },
    gatherReply(of, a) { this.sent.push(["gatherReply", of, a]); return Promise.resolve(); },
    gather() { return Promise.resolve({ id: "g0" }); },
  });
  ch.fire = (type, detail) => ch.dispatchEvent(new CustomEvent(type, { detail }));
  return ch;
}

test("controller: 集合 — coming pets go to gatherX by slot, a 'later' pet steps aside, away from activeAt, drags take over", async () => {
  const ch = fakeChannel("m1");
  const ctl = createLoungeController({ channel: ch });
  const [mine, theirs] = localPair();
  ctl.attach(mine);
  const got = [];
  theirs.onMessage((m) => got.push(m));
  theirs.post({ type: "hello", view: "v" });
  await wait(20);
  const snap = got.filter((m) => m.type === "state").at(-1).snap;
  assert.deepEqual(snap.members.map((m) => [m.slot, m.away]), [["m1", false], ["m2", true], ["m3", false]], "away = activeAt older than 10 min");

  const now = Date.now();
  ch.fire("message", { msg: { id: "g1", kind: "gather", from: "m3", nick: "m3", ts: now, until: now + 1_800_000 }, backlog: false, own: false });
  ch.fire("message", { msg: { id: "r1", kind: "gatherReply", from: "m2", of: "g1", answer: "in", ts: now + 1 }, backlog: false, own: false });
  theirs.post({ type: "gatherReply", of: "g1", answer: "in" });
  await wait(20);
  // coming = m1, m2, m3 (the caller counts) → I am index 0 of 3
  assert.equal(ch.rooms.at(-1).action, "walk");
  assert.equal(ch.rooms.at(-1).x, Math.round(gatherX(0, 3) * 1000) / 1000);
  assert.equal(ch.inputs > 0, true, "answering is input on this device");

  // I change my mind: 等我 5 分钟 → the others close up (m2, m3 = 0.36 / 0.56) and I step aside
  theirs.post({ type: "gatherReply", of: "g1", answer: "later" });
  await wait(20);
  assert.equal(ch.rooms.at(-1).x, R.gather.asideLeft, "steps aside to the left (it stood left of the middle)");

  theirs.post({ type: "drag", x: 0.7, y: 0 });
  theirs.post({ type: "drop", x: 0.72 });
  await wait(20);
  assert.ok(ch.rooms.filter((p) => p.action === "drag" || p.x === 0.72).every((p) => p.takeOver), "drag / drop samples take my slot over");
  ctl.stop();
});

test("parity: bubbles of pets standing close stack, the newer one higher", () => {
  for (const c of R.bubbles.cases) {
    const got = bubbleLifts(c.boxes.map(([minX, maxX, bottom, height]) => ({ minX, maxX, bottom, height })), R.bubbles.gap);
    assert.deepEqual(got, c.lifts, c.name);
  }
});
