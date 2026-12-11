// The 客厅 pieces without a browser: the controller ↔ view bridge (local pair and the BroadcastChannel used by the
// Windows 客厅 window), the controller against a fake GroupChannel, record lines, and which clips pets play.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { localPair, broadcastEndpoint, LOUNGE_CHANNEL } from "../js/ui/lounge/port.js";
import { createLoungeController, describeGroupMessage } from "../js/ui/lounge/controller.js";
import { clipFor, fidgetsOf, EMOTES } from "../js/ui/lounge/clips.js";
import { isRoomPos } from "../js/core/group.js";
import { groupStateStore } from "../js/net/group-channel.js";
import { loungeRowText } from "../js/ui/minimal/logic.js";

const manifest = JSON.parse(readFileSync(fileURLToPath(new URL("../assets/manifest.json", import.meta.url)), "utf8"));
const tick = () => new Promise((r) => setTimeout(r, 0));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("local pair: async, cloned, both ways, closed ends drop", async () => {
  const [a, b] = localPair();
  const got = [];
  b.onMessage((m) => got.push(m));
  const msg = { type: "state", snap: { n: 1 } };
  a.post(msg);
  msg.snap.n = 2;
  assert.equal(got.length, 0, "async");
  await tick();
  assert.deepEqual(got, [{ type: "state", snap: { n: 1 } }], "cloned");
  b.close();
  a.post({ type: "state" });
  await tick();
  assert.equal(got.length, 1);
});

test("BroadcastChannel bridge: only the other role's message types pass", async () => {
  const name = LOUNGE_CHANNEL + "-test-" + Math.random();
  const ctl = broadcastEndpoint("controller", { name });
  const view = broadcastEndpoint("view", { name });
  const stranger = new BroadcastChannel(name);
  const atCtl = [], atView = [];
  ctl.onMessage((m) => atCtl.push(m));
  view.onMessage((m) => atView.push(m));
  view.post({ type: "drag", x: 0.5, y: 0 });
  view.post({ type: "state", snap: {} });             // a view may not send controller types
  ctl.post({ type: "room", slot: "m1", pos: { x: 0.1 } });
  ctl.post({ type: "text", text: "x" });              // nor the controller view types
  stranger.postMessage({ type: "text", text: "spoofed, no role" });
  stranger.postMessage("junk");
  await wait(50);
  assert.deepEqual(atCtl, [{ type: "drag", x: 0.5, y: 0 }]);
  assert.deepEqual(atView, [{ type: "room", slot: "m1", pos: { x: 0.1 } }]);
  for (const e of [ctl, view]) e.close();
  stranger.close();
});

function fakeChannel() {
  const ch = new EventTarget();
  Object.assign(ch, {
    slot: "m1", state: "connected", reason: null, writing: true, meta: { name: { name: "周五" } },
    members: { m1: { slot: "m1", k: "a".repeat(16), nick: "小王", character: "lulu", color: 0, outfit: "classic" },
      m2: { slot: "m2", k: "b".repeat(16), nick: "阿杰", character: "lulu", color: 1, outfit: "bear" } },
    presence: { m1: { lastSeen: Date.now() }, m2: { lastSeen: Date.now(), room: { x: 0.6, facing: "l", action: "idle", at: 5 }, dnd: { mood: "busy", until: 0 } } },
    rooms: [], sent: [], roomOpen: null,
    me() { return { slot: "m1", k: "a".repeat(16), nick: "小王", character: "lulu", color: 0 }; },
    onlineSlots() { return Object.keys(this.presence).filter((s) => Date.now() - this.presence[s].lastSeen < 120_000); },
    writeRoom(p) { this.rooms.push(p); return Promise.resolve(true); },
    setRoomOpen(v) { this.roomOpen = v; },
    markRead() {},
    sendText(text, o) { this.sent.push(["text", text, o?.to]); return Promise.resolve(); },
    sendSticker(id, o) { this.sent.push(["sticker", id, o?.to]); return Promise.resolve(); },
    poke(o) { this.sent.push(["poke", o?.to]); return Promise.resolve(); },
    emote(e) { this.sent.push(["emote", e]); return Promise.resolve(); },
    gather() { this.sent.push(["gather"]); return Promise.resolve({ id: "g1" }); },
    gatherReply(of, a) { this.sent.push(["gatherReply", of, a]); return Promise.resolve(); },
  });
  ch.fire = (type, detail) => ch.dispatchEvent(new CustomEvent(type, { detail }));
  return ch;
}

test("controller: hello → state + who is in; drag ≤ 2 Hz + drop; messages and 集合 go to the channel; roomOpen", async () => {
  const ch = fakeChannel();
  const gathers = [];
  const ctl = createLoungeController({ channel: ch, onGather: (m) => gathers.push(m), stickerAllowed: (id) => id !== "kiss" });
  const [mine, theirs] = localPair();
  const detach = ctl.attach(mine);
  const got = [];
  theirs.onMessage((m) => got.push(m));
  theirs.post({ type: "hello", view: "v1" });
  await wait(20);
  const snap = got.find((m) => m.type === "state").snap;
  assert.equal(snap.name, "周五");
  assert.deepEqual(snap.members.map((m) => [m.slot, m.online, m.dnd]), [["m1", true, null], ["m2", true, "💼"]]);
  assert.ok(got.some((m) => m.type === "enter" && m.slot === "m2"));
  assert.ok(got.some((m) => m.type === "room" && m.slot === "m2" && m.pos.x === 0.6));
  assert.equal(ch.roomOpen, true, "a view is open → roomOpen");
  assert.equal(ch.rooms.length, 1, "my pet walks in from the door (one sample)");
  assert.equal(ch.rooms[0].action, "walk");

  for (let i = 0; i < 6; i++) { theirs.post({ type: "drag", x: 0.1 + i * 0.05, y: 0.2 }); await wait(40); }
  theirs.post({ type: "drop", x: 0.4 });
  await wait(20);
  const drags = ch.rooms.filter((p) => p.action === "drag");
  assert.ok(drags.length >= 1 && drags.length <= 2, `≤ 2 Hz: ${drags.length} drag samples in ~250 ms`);
  assert.equal(ch.rooms.at(-1).action, "idle");
  assert.equal(ch.rooms.at(-1).x, 0.4);
  for (const p of ch.rooms) assert.ok(isRoomPos(p));

  theirs.post({ type: "text", text: "  hi  ", to: "m2" });
  theirs.post({ type: "sticker", stickerId: "kiss" });   // intimate: never sent to a group
  theirs.post({ type: "sticker", stickerId: "wave" });
  theirs.post({ type: "poke" });
  theirs.post({ type: "emote", emote: "happy" });
  theirs.post({ type: "gather" });
  await wait(20);
  assert.deepEqual(ch.sent, [["text", "hi", "m2"], ["sticker", "wave", undefined], ["poke", undefined], ["emote", "happy"], ["gather"]]);

  // a 集合 from someone else: the app is asked to open the room; replies update the banner
  ch.fire("message", { msg: { id: "g2", kind: "gather", from: "m2", nick: "阿杰", ts: Date.now(), until: Date.now() + 1_800_000 }, backlog: false, own: false });
  assert.equal(gathers.length, 1);
  theirs.post({ type: "gatherReply", of: "g2", answer: "in" });
  await wait(20);
  assert.deepEqual(ch.sent.at(-1), ["gatherReply", "g2", "in"]);
  assert.equal(ch.rooms.at(-1).action, "walk", "来了 → my pet walks to the middle");
  const last = got.filter((m) => m.type === "state").at(-1).snap;
  assert.equal(last.gather.id, "g2");
  assert.equal(last.gather.mine, "in");
  assert.ok(last.log.some((l) => l.kind === "gather"));

  theirs.post({ type: "collapse", view: "v1", collapsed: true });
  await wait(20);
  assert.equal(ch.roomOpen, false, "collapsed → roomOpen false");
  detach();
  ctl.stop();
});

test("record lines: @, former members, system lines (same words as the Mac); emotes are not lines", () => {
  const members = { m1: { k: "a".repeat(16), nick: "小王" }, m2: { k: "b".repeat(16), nick: "阿杰" } };
  const at = describeGroupMessage({ id: "1", ts: 1, kind: "text", from: "m2", k: "b".repeat(16), nick: "阿杰", text: "来吗", to: "m1" }, members, { me: "m1" });
  assert.equal(at.text, "@我 来吗");
  assert.ok(at.toMe);
  const former = describeGroupMessage({ id: "2", ts: 2, kind: "text", from: "m2", k: "c".repeat(16), nick: "老李", text: "hi" }, members);
  assert.ok(former.former, "same slot, another claim key → a former member");
  assert.equal(former.nick, "老李");
  assert.equal(describeGroupMessage({ id: "3", ts: 3, kind: "rename", from: "m1", nick: "小王", name: "新名" }, members).text, "小王 把群名改成了「新名」");
  assert.equal(describeGroupMessage({ id: "4", ts: 4, kind: "emote", from: "m1", emote: "happy" }, members), null);
  assert.equal(describeGroupMessage({ id: "5", ts: 5, kind: "gatherReply", from: "m1" }, members), null);
  assert.equal(describeGroupMessage({ id: "6", ts: 6, kind: "gatherReply", from: "m2", nick: "阿杰", of: "g", answer: "later" }, members).text, "阿杰 等我 5 分钟", "replies are lines, as on the Mac");
  assert.equal(describeGroupMessage({ id: "7", ts: 7, kind: "join", from: "m2", nick: "阿杰" }, members).text, "阿杰 加入了群");
});

test("放个屁 in the 客厅: allowed (not intimate) as a plain sticker bubble; the prank clips never play in the room", () => {
  const s = manifest.stickers.find((x) => x.id === "fart");
  assert.ok(s && !s.intimate, "the group picker lists every non-intimate sticker, 放个屁 included");
  assert.equal(describeGroupMessage({ id: "1", ts: 1, kind: "sticker", from: "m1", nick: "小王", stickerId: "fart" }, { m1: { nick: "小王" } },
    { stickerLabel: (id) => manifest.stickers.find((x) => x.id === id)?.label }).text, "[表情] 放个屁");
  const prank = new Set(["lulu_fart_01", "lumei_stomp_3s"].flatMap((n) => ["lulu", "lumei"].flatMap((c) =>
    Object.values(manifest.characters[c].outfits).map((o) => o.named?.[n]).filter(Boolean))).map((h) => manifest.clips[h]?.file));
  assert.ok(prank.size > 0);
  for (const character of ["lulu", "lumei"]) for (const outfit of manifest.characters[character].order) {
    for (const action of ["idle", "walk", "drag", "happy", "jump", "wave", "react", "sleep", "quiet", "dnd", "focus", "unknown-token", ...EMOTES.map((e) => e.emote)]) {
      assert.ok(!prank.has(clipFor(manifest, character, outfit, action)?.file), `${character}/${outfit}/${action}`);
    }
  }
});

test("clips: every room action resolves to a clip of the member's own outfit; never a couple clip", () => {
  const coupleFiles = new Set();
  for (const c of Object.values(manifest.couples ?? {})) for (const v of Object.values(c ?? {})) if (typeof v === "string") coupleFiles.add(v);
  for (const character of ["lulu", "lumei"]) {
    for (const outfit of manifest.characters[character].order) {
      const o = manifest.characters[character].outfits[outfit];
      const own = new Set([...Object.values(o.actions), ...(o.fidgets ?? []), ...Object.values(o.named ?? {})].map((h) => manifest.clips[h]?.file));
      for (const action of ["idle", "walk", "drag", "happy", "wave", "react", "sleep", "quiet", "focus", "unknown-token", ...EMOTES.map((e) => e.emote)]) {
        const clip = clipFor(manifest, character, outfit, action);
        assert.ok(clip, `${character}/${outfit}/${action}`);
        assert.ok(own.has(clip.file), `${character}/${outfit}/${action} is drawn in that outfit`);
        assert.ok(!coupleFiles.has(clip.file));
      }
      assert.ok(fidgetsOf(manifest, character, outfit).every((c) => own.has(c.file)));
    }
  }
  const focus = clipFor(manifest, "lulu", "classic", "focus");
  assert.equal(focus, manifest.clips[manifest.characters.lulu.outfits.classic.named.tool_F01], "classic 噜噜 reads a book when focusing");
  assert.equal(clipFor(manifest, "lumei", "no-such-outfit", "idle"), clipFor(manifest, "lumei", manifest.characters.lumei.order[0], "idle"));
});

test("nickname pills: during a 集合 the caller and everyone answering 来了 get a ✓ (as the Mac); mine counts my own answer", async () => {
  const { tagText } = await import("../js/ui/lounge/view.js");
  const a = { slot: "m1", nick: "小王", me: false }, b = { slot: "m2", nick: "小李", me: true }, c = { slot: "m3", nick: "小张", me: false };
  assert.equal(tagText(a, null, "m2"), "小王");
  assert.equal(tagText(b, null, "m2"), "小李（我）");
  const g = { id: "g1", from: "m1", replies: { m3: "later" }, mine: null };
  assert.equal(tagText(a, g, "m2"), "小王 ✓");          // the caller
  assert.equal(tagText(b, g, "m2"), "小李（我）");
  assert.equal(tagText(c, g, "m2"), "小张");             // 等我 5 分钟: no ✓
  const g2 = { ...g, replies: { m3: "in", m2: "out" }, mine: "in" };   // my answer not echoed back yet
  assert.equal(tagText(b, g2, "m2"), "小李（我） ✓");
  assert.equal(tagText(c, g2, "m2"), "小张 ✓");
  assert.equal(tagText(c, { ...g2, replies: { m3: "out" } }, "m2"), "小张");
});

test("every window that shows the 客厅 or settings 「群」 loads lounge.css (index.html, the pet-mode panel popup, the Windows 客厅 window)", () => {
  const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
  assert.match(read("../index.html"), /href="css\/lounge\.css"/);
  assert.match(read("../js/ui/petmode.js"), /cssLink\(doc, "css\/lounge\.css"\)/, "the panel popup (Windows: the 设置 / 客厅 tab window) had only app.css: member dots, swatches, the room unstyled");
  assert.match(read("../../windows/renderer/lounge.html"), /href="\/css\/lounge\.css"/);
});

test("controller: a 集合 still running when the device (re)starts comes back from the local record (banner, ✓, my place in the middle)", async () => {
  const ch = fakeChannel();
  const opened = [];
  const ctl = createLoungeController({ channel: ch, onGather: (m) => opened.push(m) });
  const [mine, theirs] = localPair();
  ctl.attach(mine);
  const got = [];
  theirs.onMessage((m) => got.push(m));
  theirs.post({ type: "hello", view: "v1" });
  await wait(20);
  const now = Date.now();
  // the channel resumed after these (cursor): they only come from log.recent() → seed(), newest reply wins per member
  ctl.seed([
    { id: "r2", kind: "gatherReply", of: "g9", from: "m1", answer: "in", ts: now - 30_000 },
    { id: "g9", kind: "gather", from: "m2", nick: "阿杰", ts: now - 60_000, until: now + 1_740_000 },
    { id: "r1", kind: "gatherReply", of: "g9", from: "m1", answer: "later", ts: now - 50_000 },
    { id: "t1", kind: "text", from: "m2", nick: "阿杰", text: "来", ts: now - 40_000 },
  ]);
  await wait(20);
  const snap = got.filter((m) => m.type === "state").at(-1).snap;
  assert.equal(snap.gather?.id, "g9", "the banner is back");
  assert.deepEqual(snap.gather.replies, { m1: "in" });
  assert.equal(snap.gather.mine, "in");
  assert.equal(snap.gather.replyTs, undefined, "bookkeeping stays in the controller");
  assert.equal(opened.length, 0, "an old 集合 does not pop the room open again");
  assert.equal(ch.rooms.at(-1).action, "walk", "my pet goes back to its place in the middle");
  // an older reply arriving later (another seed / backlog) does not override the newer answer
  ch.fire("message", { msg: { id: "r0", kind: "gatherReply", of: "g9", from: "m1", answer: "out", ts: now - 55_000 }, backlog: true, own: true });
  await wait(20);
  assert.deepEqual(got.filter((m) => m.type === "state").at(-1).snap.gather.replies, { m1: "in" });
  ctl.stop();
});

test("controller: my sends are in the record at once; a failed one says 「没发出去」 and 重发 goes to the channel; the outbox survives a restart", async () => {
  const ch = fakeChannel();
  const now = Date.now();
  const mine = (id, text, ts) => ({ id, kind: "text", from: "m1", k: "a".repeat(16), nick: "小王", color: 0, text, ts });
  ch.outbox = [mine("old1", "昨天没发出去的", now - 60_000)];
  const resent = [];
  ch.resend = (id) => { resent.push(id); return Promise.resolve({ id: "new1" }); };
  const ctl = createLoungeController({ channel: ch });
  const [a, b] = localPair();
  ctl.attach(a);
  const got = [];
  b.onMessage((m) => got.push(m));
  b.post({ type: "hello", view: "v1" });
  await wait(20);
  const lines = () => got.filter((m) => m.type === "state").at(-1).snap.log;
  assert.deepEqual(lines().map((l) => [l.id, !!l.failed]), [["old1", true]], "an unsent line from before the restart");

  ch.fire("sent", { msg: mine("t1", "在吗", now) });
  await wait(10);
  assert.deepEqual(lines().map((l) => [l.id, !!l.failed]), [["old1", true], ["t1", false]], "my line shows at once");
  ch.fire("sendFailed", { msg: mine("t1", "在吗", now) });
  await wait(10);
  assert.equal(lines().find((l) => l.id === "t1").failed, true);
  ch.fire("message", { msg: mine("t1", "在吗", now), backlog: false, own: true });   // its echo: it went out after all
  await wait(10);
  assert.equal(lines().find((l) => l.id === "t1").failed, undefined);
  assert.equal(lines().filter((l) => l.id === "t1").length, 1, "no double line");

  b.post({ type: "resend", id: "old1" });
  await wait(10);
  assert.deepEqual(resent, ["old1"]);
  ch.fire("unsent", { id: "old1" });
  await wait(10);
  assert.deepEqual(lines().map((l) => l.id), ["t1"], "the old line goes; the fresh copy comes with its own 'sent'");

  // v0.26: the first line that did not go out because 噜噜中转 is too full carries the helper — once per page session
  ch.fire("sent", { msg: mine("t2", "人呢", now + 1) });
  ch.fire("sendFailed", { msg: mine("t2", "人呢", now + 1), trouble: "busy" });
  ch.fire("sent", { msg: mine("t3", "喂", now + 2) });
  ch.fire("sendFailed", { msg: mine("t3", "喂", now + 2), trouble: "busy" });
  await wait(10);
  assert.deepEqual(lines().find((l) => l.id === "t2").help, { id: "t2", trouble: "busy", hosted: true });
  assert.equal(lines().find((l) => l.id === "t3").help, undefined, "only once");
  ctl.stop();
});

test("group state in localStorage belongs to one group: another routing id starts clean", () => {
  const mem = new Map();
  const storage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  const s1 = groupStateStore(storage, "a".repeat(32));
  s1.set("cursorTs", 123); s1.set("outbox", [{ id: "x" }]); s1.set("cleanedAt", 5);
  assert.equal(groupStateStore(storage, "a".repeat(32)).get("cursorTs"), 123, "same group: kept");
  const s2 = groupStateStore(storage, "b".repeat(32));
  assert.equal(s2.get("cursorTs"), null);
  assert.equal(s2.get("outbox"), null);
  assert.equal(s2.get("cleanedAt"), null);
});

test("极简模式 客厅 row: 「🏠 客厅 · N 人在」, unread only while the room is closed", () => {
  assert.deepEqual(loungeRowText({ online: 3, unread: 0 }), { main: "🏠 客厅 · 3 人在", unread: "" });
  assert.deepEqual(loungeRowText({ online: 1, unread: 2 }), { main: "🏠 客厅 · 1 人在", unread: "2 条新消息" });
  assert.equal(loungeRowText({ online: 1, unread: 120 }).unread, "99+ 条新消息");
  assert.equal(loungeRowText({ online: 2, unread: 4, open: true }).unread, "");
});

test("controller: lines written before the member list knew their sender get the colour once it does (a new member's 「加入了群」)", async () => {
  const ch = fakeChannel();
  const ctl = createLoungeController({ channel: ch });
  const [a, b] = localPair();
  ctl.attach(a);
  const got = [];
  b.onMessage((m) => got.push(m));
  b.post({ type: "hello", view: "v1" });
  const k3 = "c".repeat(16);
  ch.fire("message", { msg: { id: "j3", kind: "join", from: "m3", k: k3, nick: "小美", color: 2, ts: Date.now() }, backlog: false, own: false });
  ch.fire("message", { msg: { id: "t3", kind: "text", from: "m3", k: k3, nick: "小美", color: 2, text: "大家好", ts: Date.now() + 1 }, backlog: false, own: false });
  await wait(20);
  const lines = () => got.filter((m) => m.type === "state").at(-1).snap.log;
  assert.deepEqual(lines().map((l) => l.former), [true, true], "not a member yet → grey");
  ch.members.m3 = { slot: "m3", k: k3, nick: "小美", character: "lumei", color: 2 };
  ch.fire("members", { members: ch.members });
  await wait(20);
  assert.deepEqual(lines().map((l) => [l.id, l.former, l.color]), [["j3", false, 2], ["t3", false, 2]]);
  ctl.stop();
});

test("every message type the view posts passes the Windows BroadcastChannel bridge (「重发」 from the 客厅 window included)", async () => {
  const { VIEW_TO_CONTROLLER } = await import("../js/ui/lounge/port.js");
  const src = readFileSync(fileURLToPath(new URL("../js/ui/lounge/view.js", import.meta.url)), "utf8");
  const posted = [...new Set([...src.matchAll(/port\.post\(\{ type: "([a-zA-Z]+)"/g)].map((m) => m[1]))];
  assert.ok(posted.includes("resend") && posted.length >= 10, JSON.stringify(posted));
  assert.deepEqual(posted.filter((t) => !VIEW_TO_CONTROLLER.includes(t)), []);
});

test("controller (v0.25.1): idle walks are written only while another online member has the 客厅 open", async () => {
  const ch = fakeChannel();
  const timers = [];
  const sched = { setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: (h) => { if (timers[h - 1]) timers[h - 1].fn = null; } };
  const ctl = createLoungeController({ channel: ch, sched });
  const [mine, theirs] = localPair();
  ctl.attach(mine);
  const seen = [];
  theirs.onMessage((m) => { if (m.type === "room" && m.slot === "m1") seen.push(m.pos); });
  theirs.post({ type: "hello", view: "v1" });
  await wait(20);
  const walkOnce = async () => {
    const t = [...timers].reverse().find((x) => x.fn && x.ms >= 1000);   // the pending wander timer
    const fn = t.fn;
    t.fn = null;
    fn();
    await wait(10);
  };
  const written = ch.rooms.length, shown = seen.length;
  await walkOnce();
  assert.equal(ch.rooms.length, written, "alone in the room: the walk is not written");
  assert.equal(seen.length, shown + 1, "…but my own view still sees it");
  ch.presence.m2.roomOpen = true;
  await walkOnce();
  assert.equal(ch.rooms.length, written + 1, "阿杰 has the room open: the walk goes out");
  ch.presence.m2.lastSeen = Date.now() - 300_000;
  await walkOnce();
  assert.equal(ch.rooms.length, written + 1, "阿杰 offline: local only again");
});
