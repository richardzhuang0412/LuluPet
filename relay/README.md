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
  worker/      Cloudflare Worker + SQLite Durable Object (one object per pair; RelayStats = statistics + feedback); wrangler.toml.template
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
npm test                 # rules, limits, SSE, hosted end to end, web client end to end, Web Push (Node server)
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
Logs and metrics carry counts only — no pair ids, paths or bodies. Sockets: see "Sockets" below. Daily aggregate
statistics and the feedback inbox (off until a token is configured): see 「统计与意见反馈」 below.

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
- 429 风暴留在 Worker 里：房间的请求桶 / 写桶空了时，429 带 `X-Relay-Throttle: room | writes`；Worker 记住它 2 秒，这期间同一房间
  同一类请求由 Worker 直接回同样的 429（`Retry-After: 30`），不再唤醒 Durable Object（老客户端 ≤ 0.25.x 不看 Retry-After，按自己的
  节奏重试）。限额本身不变，只在对象里算；单条消息桶、群的位、流上限的 429 不带这个头，不会挡住房间里别的请求。Durable Object 只把
  还开着的 socket 算进 `maxStreams`（对端没握手就断了的、正在关的不算），`webSocketError` 时也把 socket 关掉。
- 金样本：`spec/ws-frames.json`（`npm run vectors:ws` 重新生成；`test/socket.test.mjs` 逐字节回放，网页和 Mac 的测试用它检查编解码）。
- Node 版：`--no-ws` 拒绝所有升级（像拦 WebSocket 的代理，客户端自动退回 SSE + REST）；`--metrics-every <毫秒>` 统计行的间隔
  （`http` / `upgrades` / `frames` / `presenceHeld` / `writeStatements`）。
- 用量：`node --disable-warning=ExperimentalWarning scripts/measure-sockets.mjs`（真网页客户端、时间加速 100 倍，前后对比每台设备每小时的
  Worker 请求、DO 请求、写入行数）。

## 网页推送（v0.30，§40，`core/push.js`、`core/webpush.js`；兼容说明见 docs/upgrade-compat.md §40）

托管配对里有新消息时，中转自己给收件座位的浏览器发 Web Push（iPhone 主屏幕网页 App、电脑 / 安卓浏览器），规则和
自己的 Firebase 的云函数一样（`functions/src/rules.js` 搬过来，只用明文字段）：

- **推不推**：消息的推送提示 `p`（`m` 消息、`r` 叫你喝水 / 起来动动、`a` 回话；`0` = 不推），只推这次写入新出现的 key；
  `ts` 早于 6 小时不推；群、compat 模式不推；没有眼药水推送。
- **推给哪台**：收件座位的每个订阅单独判断——自己的页面正开着（`devices` 记录 visible、90 秒内）或者它正占着 presence → 不推；
  同座位另一台设备 3 分钟内有人用 → 只有「不管在不在电脑前」（`prefs.onlyWhenAway` 关）时推；其他情况推。勿扰 / 专注（presence 的
  `q`）→ 静音推送，`prefs.dnd == "skip"` 时不推。
- **合并**：同一个订阅 30 秒内只推一条消息 / 回话（提醒每条都推），记在对象内存里。
- **推什么**：`{v, kind: "sealed", key, tag, p, title, body, sealed, silent?}`。`sealed` 是消息信封原样，网页的 `sw.js` 用 IndexedDB 里的
  配对钥匙打开；`title` / `body` 是不含内容的备用文字。整个负载再按 RFC 8291（aes128gcm）用浏览器的公钥加密，带 RFC 8292 VAPID 签名
  （ES256），全部 WebCrypto，Worker 和 Node 共用。
- **订阅**：`PUT push/<seat>/<id>`（网页 `web/js/net/push.js` 写）；hosted 规则只收浏览器推送服务的地址（FCM、Apple、Mozilla、WNS）
  和格式正确的钥匙，每座位 ≤ 8 个。推送服务回 404 / 410 → 中转删掉那条订阅。
- **在哪里发**：Durable Object 在写入的同一轮里读订阅 / presence / 设备记录（SQLite + socket 里攒着的 presence），发送放进
  `ctx.waitUntil`；没有定时器、不写存储（除了删失效的订阅），对象照样能休眠。
- **公钥**：`GET /_relay/push/key` → `{publicKey}`（Worker 直接回答，不唤醒任何对象）；没配 VAPID 时 404，网页就不显示推送开关。

装上（作者，一次）：

```
scripts/relay_push_setup.sh      # 生成 ~/LuluPet-keys/relay-vapid.json（600），打印三条 wrangler secret put（不运行、不打印私钥）
```

装好 `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` 三个密钥再部署一次。`wrangler.toml` 不用改。
Node 版：`node node/server.mjs --vapid-file ~/LuluPet-keys/relay-vapid.json`（或同名环境变量）。
测试用 `PUSH_FAKE_ORIGIN=http://127.0.0.1:<port>`（只认本机地址）把所有推送改发到本地假推送服务（`worker/test`）。

费用估算：每条推送 = 对象里一次出站 fetch + 1–2 ms CPU + 等推送服务回话的 0.1–0.3 s 墙钟时间。每天 1 万条推送约 1.2 万 GB-s / 月
（Workers Paid 含 40 万）；统计开着时每条被推的消息多 1 个 RelayStats 请求。日报里单独列「网页推送」。

## 统计与意见反馈（§38，`core/stats.js`、`core/feedback.js`；兼容说明见 docs/upgrade-compat.md §38）

作者想知道每天有多少人在用、用什么平台和版本、大家主要在做什么、几点最忙、哪里出错 / 被限速，好决定先优化什么。
所以中转只记**汇总数字**；**不记内容**（本来就是端到端加密的）、**不记 IP**、**不存房间 id / 设备 id**。

**默认关闭**：Worker 要同时有 `STATS` 绑定（RelayStats）和 `STATS_TOKEN` 密钥才开始统计、才收反馈；Node 版要
`--stats-token-file <文件>`（或环境变量 `LULU_RELAY_STATS_TOKEN`）。没有令牌就什么都不数，`/_relay/stats`、`/_relay/feedback` 都是
普通的 404。

### 记什么

按**北京时间**的天和小时（UTC+8，中国没有夏令时；中转直接按这个分桶，日报不用拼两天的 UTC）：

| 维度 | 取值 | 从哪来 |
|---|---|---|
| 房间类型 | `pairs` / `groups` / `-` | 路径 |
| 客户端 | `mac b<build>`（URLSession 默认 UA：`LuluPet/<CFBundleVersion> CFNetwork/…`，build = 构建时的 git 提交数，日报换算成版本）、`windows 0.28.1` / `linux 0.28.1`（Electron 默认 UA 里的 `<名字>/<版本> Chrome/… Electron/…`，版本是打包时写进 package.json 的 VERSION）、`android app`（WebView `; wv)`）、`ios app`（WKWebView：iPhone / iPad 而没有 `Safari/`）、`web` / `web mobile`（浏览器）；不是 App 的：`bot`、`script <curl\|node\|python\|…>`、`unknown cfnetwork` / `unknown empty` / `unknown`（v0.29.1 之前都是 `other`）。v0.29.1 起客户端自己报平台 + 版本，有就优先用：Mac 的 `X-LuluPet-Client: mac/0.29.1` 头，网页 / Windows / Linux / 安卓 socket 地址上的 `?c=windows-0.29.1` → `mac 0.29.1`、`windows 0.29.1`、`web 0.29.1`、`android app 0.29.1`… | 客户端标签（只有平台 + 版本），否则 User-Agent；只取这一个标签 |
| 做什么 | `<rest\|sse\|ws>.<r\|w\|sub>.<区>`：区 = messages / presence / read / tools / devices / push / meta / members，另有 `room`（群的 `presence/<位>/room`，客厅位置）、`wipe`（删整个房间）、`root`；还有 `ws.open`、`ws.unsub`、`ws.ping`、`ws.bad`、`preflight`、`health`、`invalid` | 方法 + 路径；socket 帧按 op + path |
| 结果 | `2xx`（101 也算）、`3xx`、`4xx`、`429`、`429room` / `429writes`（房间请求桶 / 写桶，`X-Relay-Throttle`）、`429memo`（Worker 自己重复的 429）、`5xx` | 状态码 |
| 国家 / 地区 | 两个字母（Cloudflare 的 `cf.country`；Node 版没有） | Cloudflare |

一个小时一行：`stats_hours(day, hour, x, cc)`，`x` = `{"<区>|<客户端>|<做什么>|<结果>": 次数}`，`cc` = `{"CN": 次数}`。

**去重（日活设备、活跃房间）**：房间 = 有过请求（且中转认得这个 id）的 `pairs/<id>` / `groups/<id>`；设备 = 成功的 presence 写入里外层的
`device`（这个字段今天就是明文，中转本来就看得到；body 只读这一个字段）。发出去之前先在 Worker / 房间的对象里变成
`SHA-256("lulupet-stats:<r|d>:<id>")` 的前 16 字节，统计对象收到后再算 `HMAC(当天的随机盐, 它)` 取前 8 字节存进 `stats_seen`。
**盐每天一个、随机生成**，当天 D 的盐和哈希在 D + 2 天删掉（只留下数字，进 `stats_days`），所以跨天认不出同一台设备，统计库里也从来
没有原始 id。计数保留 90 天。

### 怎么数（省钱）

- **HTTP 请求**（REST、SSE、升级、预检……）：Worker 每个 isolate 在内存里累加（`StatsCollector`），**最多每分钟**（或攒满 5000 次）用
  `ctx.waitUntil` 给唯一的 `RelayStats` 对象发一次。isolate 被回收时最多丢它最后一分钟的数。同一个房间 / 设备每个 isolate 每天只发一次。
  变量 `STATS_FLUSH_S` 可以改间隔（测试用 0）。
- **socket 帧**只有房间的 Durable Object 看得到：每条 socket 把自己的计数放在附件里（`state.st`，休眠后还在，没有定时器），**socket
  关闭时**、或者攒满 4 个小时（约 2 KB）时发一次。被部署 / 重启打断的 socket 丢掉没发的那部分。
- `RelayStats`：一个对象（名字 `stats`），自己的 SQLite（`WITHOUT ROWID` 表，一行写入就是一行）。每次收到一批 = 1 个 DO 请求 +
  大约 1 行 `stats_hours` 写入 + 新出现的哈希各 1 行（已有的 `INSERT OR IGNORE` 不写）。闹钟每天北京时间 00:05 清理。

**费用估算**（每天 50 万请求、约 2000 台活跃设备、1000 个房间；Workers Paid）：Worker isolate 按 10 个同时忙算，每天 ≤ 14,400 次发送；
socket 每台设备每天约 5 次（关闭 + 每 4 小时）= 10,000 次；合计 **≤ 约 2.5 万个 DO 请求 / 天（≈ 73 万 / 月，超出部分 $0.15 / 百万 →
≤ $0.11 / 月）**、**约 3 万行写入 / 天（≈ 94 万 / 月，远在含的 5000 万以内）**。Worker 请求不增加（发统计是子请求）；CPU 每个请求只多一次
UA 正则，presence 写入多读一次很小的 body。真的嫌多就把 `STATS_FLUSH_S` 调成 300（Worker 那一半降到约 1/5）。

### 读

```
GET /_relay/stats?day=2026-12-10            Authorization: Bearer <STATS_TOKEN>
→ {"v":1, "tz":"Asia/Shanghai", "day":"2026-12-10",
   "hours":{"20":{"x":{"pairs|windows 0.25.0|rest.w.presence|429memo":190, …}, "cc":{"CN":1234}}, …},
   "distinct":{"rooms":{"pairs":54,"groups":7}, "devices":84, "devicesByClient":{"mac b1234":20, …}, "final":false}}

GET /_relay/stats?days=7[&until=2026-12-10]   → {"v":1, "tz", "until", "days":[{"day", "hours":<有数据的小时数>, "x", "cc", "distinct"}, …]}（旧 → 新）
```

`final: true` = 这天的哈希已经删了，数字是删之前存下的。令牌比对是常数时间（两边先 SHA-256 再逐字节比）；没令牌、令牌不对、方法不对都回和
任何未知路径一样的 404（不暴露这个接口）。`day` 不对 → 400；`days` 1…90。

### 意见反馈（同一个对象 / 同一个库）

```
POST /_relay/feedback   Content-Type: application/json   （任何网页都能发：CORS *，不带凭据）
{"v":1, "category":"bug"|"idea"|"praise"|"other", "text":"…", "contact":"…"|null, "app":{"platform":"mac"|"windows"|"linux"|"web"|"android"|"ios", "version":"x.y.z"}, "lang":"zh"}
→ 201 {"ok":true} · 400 {"error":"bad request"} · 413（body > 8 KB） · 429 {"error":"too many"} + Retry-After
GET    /_relay/feedback?since=<毫秒时间戳，不含>&limit=N（≤ 500，默认 100）   Bearer STATS_TOKEN → {"v":1, "items":[{id, ts, category, text, contact, platform, version, country}]}（旧 → 新）
DELETE /_relay/feedback/<id>                                                 Bearer STATS_TOKEN → {"ok":true, "deleted":0|1}
```

- 校验：`text` 去掉首尾空白和控制字符后 1…2000 字；`contact` 可选，≤ 100 字（空白当没有）；`category` / `platform` 只认上面这些；
  `version` 必须是 x.y.z。
- 限速：同一个发送者每个整点小时 ≤ 5 条（发送者 = `HMAC(当天的盐, SHA-256(IP))`，只存当前和上一个小时，IP 本身不出 Worker）；
  全中转每个北京时间的天 ≤ 500 条。`Retry-After` = 到这个小时结束 / 到明天。
- 存：id（随机）、时间、分类、正文、联系方式、平台、版本、国家（`cf.country`）。**不存 IP、不存 User-Agent**。180 天后删除。

### 装上（作者）

```
scripts/relay_stats_setup.sh          # 生成 ~/LuluPet-keys/relay-stats-token（600），打印下面这条命令；不打印令牌
cd relay/worker && npx wrangler secret put STATS_TOKEN < ~/LuluPet-keys/relay-stats-token
```

线上的 `relay/worker/wrangler.toml`（不进 git）要照模板补上 `STATS` 绑定和 `[[migrations]] tag = "v2"`，然后部署一次。之后每天：
`node scripts/relay_daily_report.mjs`（昨天，北京时间）→ `design/reports/daily/<日期>.md` + 终端摘要；反馈游标在同目录的
`.feedback-cursor.json`，每条反馈只报告一次。示例：`design/reports/daily/SAMPLE.md`（`relay/scripts/make-stats-sample.mjs`，编造的
本地流量走真实的计数代码）。

注意：Worker 主模块（`worker/src/index.js`）只能导出函数和类——workerd 把每个具名导出当入口，导出一个数字就起不来
（「Incorrect type for map entry 'THROTTLE_MEMO_MS'」）。常量和每个 isolate 的状态放在 `worker/src/isolate.js`。
