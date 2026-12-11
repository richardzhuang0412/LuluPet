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
Logs and metrics carry counts only — no pair ids, paths or bodies. Sockets: see "Sockets" below.

## Sockets（v0.27「连接方式升级」，`core/socket.js`；兼容说明见 docs/upgrade-compat.md §30）

托管中转上，每台设备每个房间开**一条 WebSocket**，写、读、订阅都走它；SSE + REST 照旧支持（老客户端、拦 WebSocket 的代理）。

```
GET /pairs/<路由 id>/ws     Upgrade: websocket          （群：/groups/<路由 id>/ws）
```

客户端 → 中转（文本帧，JSON；`id` 是客户端自己选的正整数，回答里原样带回；`path` 相对房间，"" = 房间本身，只能 DELETE）：

```
{"op":"get",   "id":1, "path":"presence/lulu", "query":"shallow=true", "etag":true}
{"op":"put",   "id":2, "path":"members/m1", "body":{…}, "ifMatch":"null_etag"}
{"op":"patch" | "post" | "delete", "id":3, "path":"…", "body":…}
{"op":"sub",   "id":4, "path":"messages", "query":"orderBy=%22ts%22&startAt=1765000000001"}
{"op":"unsub", "id":5, "sub":4}
{"op":"ping"}                    （正好这几个字节：Worker 版由运行时自动回 {"op":"pong"}，不唤醒对象）
```

中转 → 客户端：

```
{"id":2, "status":200, "body":<JSON>, "etag":"…", "retryAfter":30}     回答（etag / retryAfter 和 REST 的 ETag / Retry-After 一样，有才带）
{"sub":4, "ev":"put" | "patch", "data":{"path":"/", "data":…}}         订阅的事件（就是 SSE 事件；先回答 sub，再发快照）
{"op":"pong"}
```

- 每个帧都走 REST 的同一段代码（`Relay.fetch` / `prepareStream`）：规则、大小、每房间限速、ETag / 412 完全相同。
- socket 上写的 presence 留在这条 socket 的状态里（Durable Object 的附件，休眠后还在）并立刻广播；新节点、签退（`lastSeen` 0）、
  上次存满 10 分钟、socket 断开时才写 SQLite。所有读都合并内存里的值。
- 限制：每条 socket 帧令牌桶（配对 240 / 分钟，群 720 / 分钟），超了回 429，连续 60 次关闭（1008）；帧 > 约 68 KB 关闭（1009）；每条
  socket ≤ 4 个订阅，每个订阅算一条流（`maxStreams`）。
- 关闭码：1000 房间被删 / 正常；1007 不是帧；1008 帧太多；1009 帧太大；**4000 + HTTP 状态码** = 中转不接这条 socket（4404、4429、
  4503…，原因是 `{"retryAfter": 秒}`）——先接住再关，浏览器才能知道状态码。
- 金样本：`spec/ws-frames.json`（`npm run vectors:ws` 重新生成；`test/socket.test.mjs` 逐字节回放，网页和 Mac 的测试用它检查编解码）。
- Node 版：`--no-ws` 拒绝所有升级（像拦 WebSocket 的代理，客户端自动退回 SSE + REST）；`--metrics-every <毫秒>` 统计行的间隔
  （`http` / `upgrades` / `frames` / `presenceHeld` / `writeStatements`）。
- 用量：`node --disable-warning=ExperimentalWarning scripts/measure-sockets.mjs`（真网页客户端、时间加速 100 倍，前后对比每台设备每小时的
  Worker 请求、DO 请求、写入行数）。
