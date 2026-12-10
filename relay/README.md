# 噜噜中转 (relay) — prototype

A small server that speaks the part of the Firebase Realtime Database REST + SSE protocol LuluPet's clients use,
so a pair can talk without setting up a database. **Prototype**: not deployed anywhere; the apps cannot use it
yet (choosing a server and end-to-end encryption are the next phase).

Two modes:

- `hosted` (default) — the hosted relay. Paths are `/pairs/<routing id>/…` where the routing id is derived from
  the pair code on the devices (HKDF); messages, the look / city part of presence and tool data must be
  end-to-end encrypted envelopes, so the relay stores no readable content. Format: `spec/e2e.mjs`.
- `compat` — today's plaintext clients and 24-character pair codes, with the same rules as
  `docs/firebase-setup.md`: a self-hosted drop-in for Firebase.

Both modes also serve **groups** (噜噜客厅, `docs/group-protocol.md`): `/groups/<routing id>/…` from a `G1-` code,
member slots `m1`…`m8`, always sealed; one Durable Object per group. Firebase-style conditional requests
(`X-Firebase-ETag`, `if-match` / `null_etag` → 412) work everywhere; groups use them to claim a slot.

```
relay/
  core/        protocol + rules + limits over a tiny SQL interface (runs in Node and in Workers)
  node/        single-process server: node:sqlite, no npm dependencies (Node ≥ 22.13)
  worker/      Cloudflare Worker + SQLite Durable Object (one object per pair); wrangler.toml.template
  spec/        reference crypto for hosted pairs (e2e.mjs) and groups (group-e2e.mjs) + test vectors + a CryptoKit check
  test/        relay tests (rules, limits, SSE, hosted end to end, the real web client end to end)
```

## Run

```
node --disable-warning=ExperimentalWarning relay/node/server.mjs --port 8787 --mode compat --db relay.sqlite
```

Then point a client's database address at `http://127.0.0.1:8787` (compat mode; hosted mode needs the next
client version). Behind a public address put TLS in front (e.g. Caddy) and turn proxy buffering off for
`text/event-stream`.

Cloudflare: `cp worker/wrangler.toml.template worker/wrangler.toml`, fill in your own domain, then
`npx wrangler dev --local` (local) or `npx wrangler deploy` (your own account).

## Tests

```
cd relay
npm test                 # rules, limits, SSE, hosted end to end, web client end to end (Node server)
npm run test:clients     # the web/tests network suites (channel, feed, history, Windows) against the relay
npm install && npm run test:worker   # the same client against `wrangler dev --local` (Worker + Durable Object)
npm run check:swift      # the pair and group test vectors with CryptoKit (macOS)
npm run vectors          # regenerate spec/e2e-vectors.json and spec/group-vectors.json
```

`npm install` only installs `wrangler` (pinned, dev only; installed with `--ignore-scripts`). The Node server
itself has no dependencies.

## Limits (per pair, defaults in `core/limits.js`)

600 requests / min, 240 writes / min, 60 messages / min, 10 open streams, 8 devices and 8 push subscriptions per
seat, 20,000 messages, 10 MB; pairs nobody wrote to for 180 days are deleted; messages older than a year are
pruned once both seats' read cursors have passed them. `DELETE /pairs/<id>.json` deletes everything of a pair.
Groups have their own limits (`GROUP_LIMITS`): 48 streams, 1,800 requests / 1,200 writes / 120 messages per
minute, 240 presence writes per member per minute, 40,000 messages, 20 MB; group messages older than a year are
pruned (read or not); idle groups go after 180 days; `DELETE /groups/<id>.json` deletes a group.
Logs and metrics carry counts only — no pair ids, paths or bodies.
