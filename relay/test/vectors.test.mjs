// The envelopes the other clients sealed (CryptoKit on the Mac, WebCrypto in the web client) open with the reference
// implementation relay/spec/e2e.mjs, byte for byte to the recorded inner value (design/hosted/DESIGN.md §2).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { derive, parseHostedCode, open, canonical } from "../spec/e2e.mjs";

const SPEC = new URL("../spec/", import.meta.url);
const load = (name) => JSON.parse(readFileSync(new URL(name, SPEC), "utf8"));

async function checkSet(code, routingId, cases) {
  const k = await derive(parseHostedCode(code));
  assert.equal(k.routingId, routingId);
  assert.ok(cases.length > 0);
  for (const c of cases) {
    assert.deepEqual(await open(k, c.path, c.envelope), c.inner, c.path);
    // Moved to another path → does not open.
    await assert.rejects(open(k, c.path + "x", c.envelope), c.path);
  }
  return cases.length;
}

test("vectors-swift-extra.json (sealed by LuluCore / CryptoKit) opens with e2e.mjs", async () => {
  const v = load("vectors-swift-extra.json");
  const n = await checkSet(v.code, v.routingId, v.cases);
  assert.equal(n, 6);
  const presence = v.cases.find((c) => c.path.startsWith("presence/"));
  assert.ok(presence, "has a presence case");
  assert.equal(presence.inner.lastSeen, undefined, "inner presence has no lastSeen");
});

test("vectors-web-extra.json (sealed by the web client) opens with e2e.mjs", async () => {
  const v = load("vectors-web-extra.json");
  for (const s of v.sets) {
    await checkSet(s.code, s.routingId, s.cases);
    for (const c of s.cases) {
      if (!c.aadOuter) continue;
      const { n, c: _c, ...outer } = c.envelope;
      assert.equal(canonical(outer), c.aadOuter, c.note);
    }
  }
});

test("message envelopes always carry p", () => {
  const all = [...load("vectors-swift-extra.json").cases, ...load("vectors-web-extra.json").sets.flatMap((s) => s.cases)];
  for (const c of all.filter((c) => c.path.startsWith("messages/"))) assert.match(c.envelope.p, /^[mra0]$/, c.path);
});
