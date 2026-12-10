// relay/spec/group-vectors.json: the group code, derivations and every sealed record re-derive / re-seal byte for
// byte with the reference implementation (docs/group-protocol.md §2–§3), and are separated from pairs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { derive, open, seal, canonical, unb64url, AAD_PREFIX } from "../spec/e2e.mjs";
import {
  deriveGroup, parseGroupCode, formatGroupCode, isRoomPos, GROUP_ROUTE_INFO, GROUP_KEY_INFO, GROUP_AAD_PREFIX, SLOT, CLAIM_KEY,
  newClaimKey, generateGroupSecret,
} from "../spec/group-e2e.mjs";

const v = JSON.parse(readFileSync(new URL("../spec/group-vectors.json", import.meta.url), "utf8"));

test("group code: parse / format, R1 and old codes are not group codes", () => {
  assert.equal(formatGroupCode(v.secret), v.code);
  for (const c of v.codeForms) assert.equal(parseGroupCode(c.input), c.secret, c.input);
  const s = generateGroupSecret();
  assert.equal(parseGroupCode(formatGroupCode(s)), s);
  assert.match(newClaimKey(), CLAIM_KEY);
});

test("derivations: own info strings and AAD prefix, unrelated to a pair with the same secret", async () => {
  assert.deepEqual([v.routeInfo, v.keyInfo, v.aadPrefix], [GROUP_ROUTE_INFO, GROUP_KEY_INFO, GROUP_AAD_PREFIX]);
  assert.notEqual(GROUP_AAD_PREFIX, AAD_PREFIX);
  const g = await deriveGroup(v.secret);
  assert.equal(g.routingId, v.routingId);
  assert.equal(g.keyHex, v.keyHex);
  assert.match(g.routingId, /^[a-z2-7]{32}$/);
  const p = await derive(v.secret);
  assert.equal(p.routingId, v.pairRoutingIdOfSameSecret);
  assert.notEqual(p.routingId, g.routingId);
  // A group envelope does not open with the pair key of the same secret, nor with the pair AAD prefix.
  const c = v.cases[0];
  await assert.rejects(open(p, c.path, c.envelope));
  await assert.rejects(open({ ...g, aad: AAD_PREFIX }, c.path, c.envelope));
});

test("every case opens, re-seals to the same bytes, and is bound to its path", async () => {
  const g = await deriveGroup(v.secret);
  assert.equal(v.cases.length, 9);
  for (const c of v.cases) {
    assert.deepEqual(await open(g, c.path, c.envelope), c.inner, c.path);
    const { n, c: ct, ...outer } = c.envelope;
    assert.equal(canonical(outer), c.aadOuter);
    const again = await seal(g, c.path, outer, c.inner, unb64url(n));
    assert.equal(again.c, ct, `re-seal ${c.path}`);
    await assert.rejects(open(g, c.path + "x", c.envelope), `moved ${c.path}`);
  }
  // Another member's slot: a member record / presence copied to another slot does not open.
  const m = v.cases.find((c) => c.path === "members/m1");
  await assert.rejects(open(g, "members/m2", m.envelope));
});

test("record shapes: slots, claim key, room position, message to all / to one", async () => {
  const g = await deriveGroup(v.secret);
  const byPath = Object.fromEntries(v.cases.map((c) => [c.path, c]));
  const m = byPath["members/m1"];
  assert.match(m.envelope.k, CLAIM_KEY);
  assert.equal(m.inner.k, m.envelope.k, "inner k = outer k");
  assert.deepEqual(Object.keys(byPath["presence/m2"].envelope).sort(), ["c", "device", "lastSeen", "n"]);
  assert.equal(byPath["presence/m2"].inner.lastSeen, undefined);
  assert.ok(isRoomPos(byPath["presence/m2/room"].inner));
  assert.deepEqual(Object.keys(byPath["presence/m2/room"].envelope).sort(), ["c", "n"]);
  const msgs = v.cases.filter((c) => c.path.startsWith("messages/"));
  for (const c of msgs) {
    assert.match(c.envelope.from, SLOT);
    assert.equal(c.envelope.to, undefined, "`to` is never outside the ciphertext");
    assert.match(c.envelope.p, /^[mra0]$/);
    assert.equal((await open(g, c.path, c.envelope)).from, c.envelope.from);
  }
  assert.equal(msgs.filter((c) => c.inner.to === undefined).length, msgs.length - 1);
  assert.equal(msgs.find((c) => c.inner.to).inner.to, "m1");
  assert.ok(!isRoomPos({ x: 1.5, facing: "l", action: "walk", at: 1 }));
  assert.ok(!isRoomPos({ x: 0.5, facing: "up", action: "walk", at: 1 }));
});
