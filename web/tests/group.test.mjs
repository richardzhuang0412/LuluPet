// web/js/core/group.js against relay/spec/group-vectors.json (the bytes the relay, the Mac and the web share), plus
// record validation (inner k = outer k, room positions, messages) and invite parsing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { derive, open, seal, canonical, unb64url, hkdfBytes } from "../js/core/e2e.js";
import { parseHostedCode } from "../js/core/e2e.js";
import {
  parseGroupCode, formatGroupCode, generateGroupSecret, newClaimKey, deriveGroup, sealMember, sealPresence, sealRoom,
  sealGroupMessage, sealMetaName, openGroup, isRoomPos, memberFrom, groupMessageFrom, metaNameFrom, parseInvite, inviteText,
  maskGroupCode, freeColor, clip, groupOnline, GROUP_ROUTE_INFO, GROUP_KEY_INFO, GROUP_AAD_PREFIX, CLAIM_KEY, SLOT, GROUP_COLORS,
} from "../js/core/group.js";

const v = JSON.parse(readFileSync(fileURLToPath(new URL("../../relay/spec/group-vectors.json", import.meta.url)), "utf8"));
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

test("G1 code forms, generator, claim key; R1 parser rejects G1 and vice versa", () => {
  assert.equal(formatGroupCode(v.secret), v.code);
  for (const c of v.codeForms) assert.equal(parseGroupCode(c.input), c.secret, c.input);
  assert.equal(parseHostedCode(v.code), null);
  for (let i = 0; i < 20; i++) {
    const s = generateGroupSecret();
    assert.equal(parseGroupCode(formatGroupCode(s)), s);
    assert.match(newClaimKey(), CLAIM_KEY);
  }
  assert.equal(maskGroupCode(v.secret).length, v.code.length);
  assert.ok(!maskGroupCode(v.secret).includes(v.secret.slice(6, 20)));
});

test("derivations match the vectors; key is non-extractable; unrelated to the pair of the same secret", async () => {
  assert.deepEqual([v.routeInfo, v.keyInfo, v.aadPrefix], [GROUP_ROUTE_INFO, GROUP_KEY_INFO, GROUP_AAD_PREFIX]);
  const g = await deriveGroup(v.secret);
  assert.equal(g.routingId, v.routingId);
  assert.equal(g.key.extractable, false);
  assert.equal(hex(await hkdfBytes(v.secret, GROUP_KEY_INFO, 32)), v.keyHex);
  const p = await derive(v.secret);
  assert.equal(p.routingId, v.pairRoutingIdOfSameSecret);
  await assert.rejects(open(p, v.cases[0].path, v.cases[0].envelope));
  await assert.rejects(open({ ...g, aad: undefined }, v.cases[0].path, v.cases[0].envelope));
});

test("every vector opens, re-seals byte for byte through the typed helpers, and is bound to its path", async () => {
  const g = await deriveGroup(v.secret);
  assert.equal(v.cases.length, 9);
  for (const c of v.cases) {
    assert.deepEqual(await openGroup(g, c.path, c.envelope), c.inner, c.path);
    const { n, c: ct, ...outer } = c.envelope;
    assert.equal(canonical(outer), c.aadOuter);
    const nonce = unb64url(n);
    const [section, a, b] = c.path.split("/");
    let again;
    if (section === "members") again = await sealMember(g, a, { ...c.inner, at: outer.at }, nonce);
    else if (section === "presence" && b === "room") again = await sealRoom(g, a, c.inner, nonce);
    else if (section === "presence") again = await sealPresence(g, a, { ...c.inner, lastSeen: outer.lastSeen, device: outer.device }, nonce);
    else if (section === "messages") again = await sealGroupMessage(g, a, c.inner, undefined, nonce);
    else again = await sealMetaName(g, c.inner, nonce);
    assert.deepEqual(again, c.envelope, `re-seal ${c.path}`);
    await assert.rejects(openGroup(g, c.path + "x", c.envelope));
  }
  const m = v.cases.find((c) => c.path === "members/m1");
  await assert.rejects(openGroup(g, "members/m2", m.envelope));
  // generic seal with the group AAD = the same bytes
  const c0 = v.cases[0];
  const { n, c: _ct, ...outer } = c0.envelope;
  assert.deepEqual(await seal(g, c0.path, outer, c0.inner, unb64url(n)), c0.envelope);
});

test("member records: inner k must equal outer k; bad fields dropped", async () => {
  const c = v.cases.find((x) => x.path === "members/m1");
  const mem = memberFrom("m1", c.envelope, c.inner);
  assert.equal(mem.nick, "小王");
  assert.equal(mem.color, 3);
  assert.equal(memberFrom("m1", { ...c.envelope, k: "aaaaaaaaaaaaaaaa" }, c.inner), null);
  assert.equal(memberFrom("m9", c.envelope, c.inner), null);
  assert.equal(memberFrom("m1", c.envelope, { ...c.inner, character: "cat" }), null);
  assert.equal(memberFrom("m1", c.envelope, { ...c.inner, nick: "x".repeat(33) }), null);
  assert.equal(memberFrom("m1", c.envelope, { ...c.inner, color: 99 }).color, 0);
});

test("room positions and messages", () => {
  const room = v.cases.find((x) => x.path === "presence/m2/room").inner;
  assert.ok(isRoomPos(room));
  for (const bad of [{ ...room, x: 1.5 }, { ...room, facing: "up" }, { ...room, action: "" }, { ...room, action: "x".repeat(25) },
    { ...room, at: 1.5 }, { ...room, dur: 60_001 }, { ...room, y: -0.1 }, null, []]) assert.ok(!isRoomPos(bad));
  for (const c of v.cases.filter((x) => x.path.startsWith("messages/"))) {
    const m = groupMessageFrom(c.path.slice(9), c.inner);
    assert.ok(m, c.path);
    assert.match(m.from, SLOT);
  }
  assert.equal(groupMessageFrom("k", { from: "m1", ts: 5, kind: "text", text: "" }), null);
  assert.equal(groupMessageFrom("k", { from: "m1", ts: 5, kind: "text", text: "hi", to: "everyone" }), null);
  assert.equal(groupMessageFrom("k", { from: "m1", ts: 5, kind: "gatherReply", of: "x", answer: "maybe" }), null);
  assert.ok(groupMessageFrom("k", { from: "m1", ts: 5, kind: "future-kind", extra: 1 }), "unknown kinds are kept");
  assert.equal(metaNameFrom(v.cases.find((x) => x.path === "meta/name").inner).name, "周五开黑小分队");
});

test("invites: hosted and self-hosted; helpers", () => {
  assert.deepEqual(parseInvite(inviteText(v.secret)), { secret: v.secret });
  assert.deepEqual(parseInvite(inviteText(v.secret, "https://demo-1.firebaseio.com")), { secret: v.secret, databaseURL: "https://demo-1.firebaseio.com" });
  assert.deepEqual(parseInvite("g1 grpvec tqrstu vwxyz2 345678"), { secret: v.secret });
  assert.equal(parseInvite("R1-GRPVEC-TQRSTU-VWXYZ2-345678"), null);
  assert.equal(freeColor({ m1: { color: 0 }, m2: { color: 1 } }), 2);
  assert.equal(freeColor({ m1: { color: 0 } }, 5), 5);
  assert.equal(GROUP_COLORS.length, 8);
  assert.equal(clip("  一二三四五六七八九十 ", 8), "一二三四五六七八");
  assert.ok(groupOnline(1000, 1000 + 119_999));
  assert.ok(!groupOnline(1000, 1000 + 120_000));
});
