# 升级兼容约定（Upgrade compatibility）

我们会不断发新版本，两个人不一定同时升级。**硬性要求：升级后所有聊天记录必须原样保留。**
下面这些东西一旦改了，老数据就会丢或者新老版本互相看不懂，所以**永远不要改**，只能按规则"加"。

> English summary: the identifiers below are frozen. Data formats are additive-only; an older app must
> tolerate data written by a newer one; a migration never deletes local history or remote data.

## 1. 不能改的标识（Frozen identities）

| 东西 | 值 | 为什么不能改 |
|---|---|---|
| Bundle ID | `com.lulupet.app`（`scripts/build_app.sh`） | macOS 按它认 App：UserDefaults 默认域、"仍要打开"授权都跟它绑定 |
| App 名 / 可执行文件 | `LuluPet.app` / `Contents/MacOS/LuluPet` | 覆盖安装时替换同一个 App |
| UserDefaults 域 | 无 `--profile`：App 的标准域（打包后即 `com.lulupet.app`）；有 `--profile X`：`lulupet.X` | 配置存在这里 |
| UserDefaults 键 | `config`（`AppConfig` 的 JSON：`role` / `pairCode` / `databaseURL`；v0.11 起可选 `mode`（`solo` / `couple` / `friend`，缺省 = `couple`）和 `character`（`lulu` / `lumei`，缺省 = 和 `role` 同名的角色）） | 身份、配对码、数据库地址。`role` 从 v0.11 起的含义是**座位**（A = lulu，B = lumei），取值和 Firebase 路径不变；画哪个角色看 `character`。`mode` / `character` 为 nil 时不写进 JSON；读到不认识的值当作 nil（整个 config 仍可读）。`solo` 模式下 `pairCode` / `databaseURL` 照常保留，切回情侣 / 朋友不用重填；`isComplete`：solo = 永远完整，其余规则不变。老版本忽略这两个字段（照情侣处理） |
| | `lastReadTs`（Int64 毫秒，已读游标） | 改了会重复弹出旧消息或漏掉消息 |
| | `petOrigin`（`NSStringFromPoint`，桌宠窗口位置） | 位置记忆 |
| | `schemaVersion`（Int，缺省 = 1） | 本地数据迁移进度 |
| | `pinnedOutfit`（字典 `{角色 rawValue: 造型名}`，例如 `{"lumei": "lace"}`；缺省 = 没固定） | "固定这套造型"：固定后不自动换装，下次启动还原这套。v0.5：固定的造型已经不存在（v0.4 的 `bow`）时，改成固定该角色的默认造型（`lace`）；固定的节日造型过了季节也照样保留 |
| | `hotkeyToggle`（v0.4，`Shortcut` 的 JSON：`keyCode`（macOS 虚拟键码）/ `modifiers`（位：1=⌃ 2=⌥ 4=⇧ 8=⌘）/ `key`（显示用，如 `"L"`）；缺省 = ⌃⌥L） | 显示 / 隐藏桌宠的全局快捷键 |
| | `hotkeyCompose`（v0.4，同上；缺省 = ⌃⌥M） | 打开传话面板的全局快捷键 |
| | `autoHideFullscreen`（v0.4，Bool；缺省 = true） | 全屏时自动隐藏 |
| | `alwaysOnTopFullscreen`（PR #3，Bool；缺省 = false） | 始终显示在全屏应用上层（见第 21 节）。老版本忽略 |
| | `soundEnabled`（v0.5，Bool；缺省 = 开，即 `SoundDefaults.enabled`） | 声音开 / 关 |
| | `soundVolume`（v0.5，Double 0…1；缺省 = 0.25，菜单"小 / 中 / 大" = 0.25 / 0.5 / 0.8） | 音量 |
| | `bgmEnabled`（v0.5，Bool；缺省 = 关） | 背景音乐（只在启动时放一首，不循环） |
| | `showInDock`（v0.6.3，Bool；缺省 = 关） | 在程序坞中显示图标 |
| | `hotkeyQuit`（v0.7，`Shortcut` 的 JSON，格式同 `hotkeyToggle`；缺省 = ⌃⌥Q） | 退出噜噜桌宠的全局快捷键（和 🍊 → 退出 一样会先通知对方下线） |
| | `petScale`（v0.7，Double；缺省 = 1.0；读写时都限制在 0.6…1.6，写入时保留两位小数） | 桌宠大小（菜单"大小"：小 0.75 / 标准 1.0 / 大 1.3，或拖右下角的小圆点）。本机桌面上的主宠、来串门的 TA、合体动画、特效和站位间距都按它缩放。老版本忽略这个键（显示标准大小） |
| | `dndUntil`（v0.8，Double，Unix 秒；`0` = 直到我关掉；**缺省 = 勿扰关着**） | 勿扰模式结束时间。重启后还开着；已经过了的在启动时自动结束（并记进 `dndLog`）。老版本忽略（不勿扰） |
| | `dndMood`（v0.8，String：`angry` / `busy` / `resting` / `unsaid`；缺省或不认识 = `unsaid` 🤐 不说原因） | 勿扰的心情；关掉勿扰后也保留，是菜单里「心情」的选择 |
| | `dndSince`（v0.8，Double，Unix 秒；只在勿扰开着时存在） | 这次勿扰从什么时候开始（给「记录」里的分隔线用） |
| | `dndLog`（v0.8，JSON 数组 `[{"start": 毫秒, "end": 毫秒, "mood": "angry"}]`，旧的在前，最多 500 条；坏数据 = 空） | 结束了的勿扰时段，「记录」里显示成「😤 勿扰中 14:05–15:10」分隔线 |
| | `outfitHistory`（v0.8，字典 `{角色 rawValue: [造型名]}`，最近的在前，每个角色最多 10 个；缺省 = 空） | 「换回上一个」的造型栈。换个造型 / 定时换装 / 选择造型时把离开的那套压进去，换回上一个时弹出；已经不存在的造型名弹出时跳过 |
| | `toolsSettings`（v0.10，JSON `{"pomodoro": {"focus": 1500, "shortBreak": 300, "longBreak": 900, "roundsPerLong": 4}, "waterEnabled": false, "standEnabled": false, "waterInterval": 3600, "standInterval": 2700}`，单位秒；缺省 / 坏数据 = 这些默认值，提醒默认关） | 小工具设置。缺的键用默认值，不认识的键忽略。老版本忽略这个键 |
| | `pomodoroState`（v0.10，JSON `{"phase": "idle\|focus\|shortBreak\|longBreak", "until": Unix 秒（暂停时没有）, "pausedRemaining": 秒（只在暂停时有）, "completedFocus": 本轮已完成的专注次数}`；缺省 = idle） | 番茄钟进度，重启后从这里恢复（`until` 是 wall clock，睡眠期间照常走，醒来后只推进一步）。老版本忽略 |
| | `waterLog`（v0.10，JSON `{"day": "yyyy-MM-dd"（本地日期）, "cups": 杯数}`；缺省 = 空，跨天读成 0） | 今天喝了几杯 |
| | `reminder.water` / `reminder.stand`（v0.10，JSON `{"interval", "activeSeconds", "lastTick", "snoozeUntil", "showing"}`，秒 / Unix 秒；没存过 = 按设置新建） | 喝水 / 站立提醒的累计活跃时间和「等会儿」状态 |
| | `deviceId`（v0.11，String，UUID；第一次读取时生成并保存，每台机器 / 每个 profile 一个） | 发布在 presence 的 `device` 里，用来分辨两台机器是不是占了同一个座位（`SeatClash`）。老版本忽略这个键 |
| | `upgradeNudgedFor`（v0.11.2，String，如 `"0.12.0"`；缺省 = 没提醒过） | 我已经被"TA 升级了"气泡提醒过的那个对方版本（`UpgradeNudge`）：同一个对方版本只弹一次，对方升到更高版本才再弹。老版本忽略这个键 |
| | `upgradePingSent`（v0.15.5，String，如 `"0.15.5"`；缺省 = 没叫过） | 我上一次点「📣 叫 TA 升级」时自己的版本（`UpgradePing`）：同一个版本只叫一次，自己再升级后才能再叫。老版本忽略这个键 |
| | `whatsNewSeen`（v0.13，String，如 `"0.13.0"`；缺省 = 没看过） | 最近一次看过更新日志的版本。启动时：没有这个键又没有配置 = 新用户，直接记成当前版本、不弹卡片；没有这个键但已有配置 = 从 0.12.2 及以前升级上来的老用户，弹「升级到 vX 啦」卡片（只汇总最新一条）。老版本忽略这个键 |
| | `setupTodoDismissed`（v0.13，字符串数组，如 `["city","reminders"]`；缺省 = 空） | 「待设置」里点了「不用了」的项（`city` / `weatherWidget`（v0.13.3 起不再出现） / `reminders` / `partnerUpgrade`），永远不再出现；欢迎窗走完时会写入 `city` 和 `reminders`。老版本忽略 |
| | `updateLastCheck`（v0.14，Double，Unix 秒；缺省 = 从没检查过） | 一天一次自动检查更新的上次时间（失败的检查也算一次，断网不会连环重试）。读不到就当作该检查了 |
| | `updateSkipped`（v0.14，String，如 `"0.14.0"`；缺省 = 没跳过） | 在新版本卡片上点了「以后再说」的版本。只有自动检查对它保持安静；手动「检查更新」照常提示，更新的版本也照常提示 |
| | `stickerFavorites`（v0.15，**已弃用（v0.15.2 起不再写、也不再用于显示）**：只在 v0.15.2 第一次运行时读一次，用来给 `stickerQuickBar` 打底；键仍可读、不会删。字符串数组，用户自己加入「常用」的表情 id，按加入顺序；缺省 = 没改过 = 用原来的 24 个：`StickerPanel.defaultFavorites`；最多 24 个，读时去重、不认识 / 当前模式隐藏的 id 跳过但**不删**） | 传话面板「常用」那一排（第一次右键加入 / 移出时才写入，起点是默认的 24 个）。老版本忽略这个键 |
| | `stickerRecent`（v0.15，JSON 字典 `{表情 id: 最近一次发送 / 演出的 Unix 毫秒}`，最多 200 条，满了删最旧的；缺省 / 坏数据 = 空） | 「常用」按它排序：用过的在前（最近的最前），没用过的保持加入顺序。只记使用时间，不会因此把表情加进常用。老版本忽略 |
| | `stickerQuickBar`（v0.15.2，字符串数组，快捷栏的表情 id，按用户排的顺序，最多 8 个；缺省 = 还没初始化）| 传话面板最上面那一排。**第一次运行 v0.15.2 时初始化**：`stickerFavorites` 被改过（和默认的 24 个不一样）就取它的前几个，剩下的格子用发得最多的表情补，再按默认顺序补满。读时去重、不认识的 id 跳过但**不删**；朋友模式隐藏的亲密表情留在里面（只是不显示）。老版本忽略这个键 |
| | `stickerSendCounts`（v0.15.2，JSON 字典 `{表情 id: 我发出 / 演出的次数}`；缺省 = 还没建）| 「常用」按它排序（次数多的在前，一样多的按 `stickerRecent` 最近的在前，再按默认顺序）。第一次运行时从 `history.jsonl` 里我自己发的表情消息（`from` = 我的座位、`kind` = sticker）数一遍建出来，之后每发一次 +1，不再重新扫描；一个人模式里「演一个」也算。坏数据 / 缺省 = 重新数。老版本忽略 |
| | `myPlace`（v0.12，`WeatherPlace` 的 JSON：`{"name", "admin"?, "country"?, "latitude", "longitude", "timezone"}`；经纬度保留两位小数，读取时也会取整；缺省 / 坏数据 = 没设城市） | 我的城市。设了才会查天气，也才会发布到 presence 的 `place`。老版本忽略这个键 |
| | `weatherWidget`（v0.12，JSON `{"enabled": Bool, "x": Double?, "y": Double?}`；缺省 / 坏数据 = 关闭、没拖动过） | **已弃用（v0.13.3 起不再使用）**：v0.12 桌面天气小组件的开关和位置。v0.13.3 去掉了小组件（天气改在传话面板里），键仍可读、不会删，也不再写。老版本忽略 |
| | `weatherCache`（v0.12，JSON `{"<纬度两位>,<经度两位>": WeatherSnapshot}`，最多 8 个地点，满了删最旧的；坏数据 = 空） | 每个地点最近一次成功的天气（失败时保留旧数据，显示「x 分钟前」）。老版本忽略 |
| | `myPlaceAuto`（v0.14.1，Bool；缺省 = false；关掉时直接删除这个键） | 「使用我现在的位置」开关：`true` 表示 `myPlace` 是自动定位出来的。手动选 / 清除城市会把它删掉。老版本忽略这个键（`myPlace` 仍是一个普通城市，老版本照常用） |
| | `nwsLookups`（v0.14.1，JSON `{"<纬度两位>,<经度两位>": {"isUS": Bool, "stations": [{"id", "latitude", "longitude"}], "checkedAt": Unix 秒}}`，最多 8 个地点；坏数据 = 空） | 美国气象局 `/points` → 附近气象站的查询结果缓存（7 天；`isUS: false` = 不在美国，同样缓存 7 天）。单独一个键，不改 `weatherCache` 的格式。老版本忽略 |
| （不存） | "隐藏到几点"**故意不保存**：重启 App 一定重新显示 | v0.4 |
| 本地聊天记录 | `~/Library/Application Support/LuluPet/<profile 或 default>/history.jsonl` | 所有历史消息 |
| Firebase 路径 | `/pairs/{pairCode}/messages/{pushId}`、`/pairs/{pairCode}/presence/{lulu\|lumei}/lastSeen` | 两个人共用的数据 |
| presence 字段 | `/pairs/{pairCode}/presence/{role}` = `{"lastSeen": 毫秒, "dnd": {"mood": "angry", "until": 毫秒或 0}}`：`dnd`（v0.8，可选）只在勿扰开着时写，`until` = 0 表示直到手动关掉，`mood` 同 `dndMood`（不认识的心情显示成"TA 勿扰中"，不带原因） | 老版本只读 `presence/{role}/lastSeen`，所以看不到勿扰、照常送达（新版本收到后照样攒着）；老版本心跳 PUT 整个对象时没有 `dnd`，新版本读到就是"没开勿扰"。v0.8 读整个 `presence/{role}` 对象，缺 `dnd` = 没开 。v0.10 再加可选 `focus`：`{"phase": "focus", "until": 毫秒}`，只在番茄钟专注中（没暂停）写，`until` 的单位和 `dnd.until` 一样是 Unix 毫秒；老版本整个对象 PUT 时没有 `focus` = 没在专注，老版本读 presence 时忽略 `focus`；新版本读到已过 `until` 的 `focus` 当作没有，缺 `phase` 当 `"focus"`，`until` 不是数字就整个忽略。清楚下线（`lastSeen: 0`）时不写 `focus`。v0.11 再加可选 `character`（`lulu` / `lumei`：对方画的是哪个角色）、`mode`（`solo` / `couple` / `friend`）、`device`（对方这台机器的 `deviceId`）：缺省 = 老客户端 / 没发布，新版本分别按「对方座位同名角色」「情侣」「不算座位冲突」处理；不认识的值读成缺省；老版本整个对象 PUT 时没有它们，老版本读 presence 时忽略它们。v0.11.2 再加可选 `app`（字符串，对方的 App 版本，如 `"0.11.2"` = `CFBundleShortVersionString`；不在 App 包里运行（`swift run`）时不写）：缺省 = 老客户端 / 未知，不提醒也不被提醒；解析不了的字符串当作未知（`AppVersion`）；心跳和下线（`lastSeen: 0`）都带它；老版本整个对象 PUT 时没有 `app`，读 presence 时忽略它。我方座位的 presence 在线（`lastSeen` 在 75 秒以内）而且 `device` 不是本机 = 座位冲突（`SeatClash.detect`），`device` 缺省不算冲突。v0.14.2 再加可选 `outfit` / `pose`（见第 12 节）。读取方式：只在启动时和之后每约 3 分钟读一次自己的座位（在那一轮心跳 PUT 之前读，否则读到的只是自己刚写的），连续两次读到才报冲突、连续两次读不到才算解除（`SeatClashMonitor`） |
| 消息字段 | `from`（`lulu`/`lumei`）、`kind`（`text`/`sticker`/`poke`/`visit`（v0.2 起）/…）、`text`、`stickerId`、`ts`（Unix 毫秒）、`v`（可选，缺省 = 1）、`outfit`（v0.5，可选字符串：发送时自己桌宠穿的造型名，如 `"bear"`；缺省 = 不知道）、`trip`（v0.6，可选字符串：`"deliver"` = 发送时自己的桌宠真的跑出去送了，`"local"` = 没跑（和来访的 TA 就地见面 / 桌宠已经在外面 / 对方离线跑到边上就回来了）；缺省或不认识的值 = `"deliver"`） | 老消息就是这样存的。`outfit`：v0.4 及更早的版本收到后放进 `extra` 原样保留、界面忽略；v0.5 收到时访客穿这套（本机没有这套就穿对方角色的默认造型）。`trip`：v0.5 及更早的版本收到后放进 `extra` 原样保留、界面忽略；v0.6 用它判断两边是不是同时出门（见 visits-design §12），老版本发来的消息没有 `trip`，按 `"deliver"` 处理 ；`remind`（v0.10，可选字符串，只在 `kind: "remind"` 的消息上：`"water"` / `"stand"`，不认识的值 = 没有这个提醒类型，但原样保留）、`ackOf`（v0.10，可选字符串：这条 remind 是对哪条提醒（push id）的回执「TA 喝啦 / TA 站起来啦」；缺省 = 是一条新的提醒）。老版本（< v0.10）收到时 `remind` / `ackOf` 放进 `extra` 原样保留；`character`（v0.11，可选字符串 `lulu` / `lumei`：发送方的桌宠画的是哪个角色；缺省 = 不知道，按发送方座位同名角色）：v0.10 及更早的版本收到后放进 `extra` 原样保留、界面忽略（会按座位画角色，对方升级后就对了）；v0.11 读到不认识的值时 `Message.character` 为 nil，原始字符串留在 `extra["character"]` 里写历史时原样写回 |
| 本地专用字段 | 历史文件里额外的 `id`（push id）和 `localId`（发送时的本地 id），不会上传 | 去重 |
| 身份取值 | `lulu` / `lumei` | 写在 `config` 和每条消息的 `from` 里 |
| 配对码格式 | 24 位，字符表 `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`（去掉 0/O/1/I） | 也是 Firebase 路径；规则要求长度 ≥ 24 |

## 2. 规则（Rules）

1. **字段只增不改（additive only）**：可以给消息 / 配置加新的**可选**字段；不能改名、不能删、不能改类型或单位
   （比如 `ts` 永远是毫秒整数）。新增字段在解码时必须可缺省（`decodeIfPresent` / 有默认值）。
2. **老版本必须能容忍新数据**：
   - 不认识的 `kind`（比如将来的 `voice`）不会被丢掉：解码为 `.unknown("voice")`，原样存进历史，
     气泡里显示"［新版本消息，请升级噜噜桌宠查看］"。
   - 不认识的字段保存在 `Message.extra` 里，写历史时原样写回，界面忽略。
   - 所以新版本加新消息类型时，**老版本也会照常记录**，等升级后就能正常显示。
3. **`v`（schema version）**：发送时写 `v: 1`；没有 `v` 视为 1。只有当旧客户端**必须**区别对待时才升 `v`，
   并且仍然要遵守第 1 条。
4. **本地历史只追加**：`history.jsonl` 永远不重写、不截断、不删除（包括迁移时）。崩溃留下的半行会被跳过。
   启动后第一次连上时，会从 Firebase 拉一次完整消息列表合并进来（按 id 去重），
   所以新装、换电脑、文件丢了都能恢复。
5. **迁移不删远端数据**：`ConfigStore.migrations` 按版本号顺序执行（`schemaVersion` 记录进度），
   迁移只能新增或转换**本地**数据；**绝不**删除或改写 Firebase 上的消息。
6. **Firebase 规则**只要求 `from` / `kind` / `ts`；不要加"禁止未知字段"的校验（见 firebase-setup.md）。

## 3. 发版本（Versioning）

- 版本号只在一个地方：仓库根目录的 `VERSION`（例如 `0.1.0`），`scripts/build_app.sh` 把它写进
  `CFBundleShortVersionString`。每次要发给对方前改一下这个文件。
- `CFBundleVersion`（构建号）= `git rev-list --count HEAD`，自动递增——发版前先提交。
- 升级方法：v0.14 起可以在 App 里点「检查更新…」一键更新（见第 10 节，发布到 GitHub Releases，资产名 `LuluPet.zip`）；也可以把新的 `LuluPet.app` 拖进"应用程序"覆盖旧的。配置和聊天记录都不在 App 包里，不受影响。

## 4. 加新东西时的检查清单（Checklist）

- [ ] 新字段是可选的吗？老版本收到它会怎样？（应该：忽略但保留）
- [ ] 新 `kind`：老版本会显示"请升级"的提示，这可以接受吗？
- [ ] 没有改动第 1 节表格里的任何名字、路径、键
- [ ] 需要迁移本地数据？往 `ConfigStore.migrations` 追加一条，版本号 +1，写测试
- [ ] `swift run LuluCoreTests` 里"today's payloads decode"之类的兼容测试仍然通过（不要改 fixture 去迁就新代码）

## 5. 资源清单字段（assets/*.json → Resources，v0.9）

这些是随 App 打包的清单，不是用户数据，但同样**只增不改**：老字段含义不变，新字段都是可选的，缺省 = 以前的行为。

| 清单 | 新字段（v0.9） | 说明 |
|---|---|---|
| `sounds.json` | 列表项可以是对象 `{"file": "v4/S01.m4a", "visitor": "lulu"}`（也可单个对象当值） | 只在"这件事说的是噜噜 / 噜妹"时才放这个文件：arrive = 来访的那只，goVisit / goBack = 自己的桌宠。纯字符串仍表示中性（谁都放）。`visitor` 不是 `lulu` / `lumei` 时当中性。老版本解析时会跳过对象项（只丢这几条声音，其余照常） |
| `couples.json` | `"sound": "<sounds.json 的键>"` | 绑定到这个合体动画的声音：播这个动画时替换 `SoundEvent.forCouple` 的类别声音（顺序：reactions.json 的 `sound` → 动画绑定声音 → 贴纸内置声音 → 类别声音；该键没有声音文件就落到下一个） |
| | `"heightFactor": 0.7` | 半身动画画得小一点（占桌宠高度的比例，0.3…1.5，缺省 1）。写进 `Couples/<name>/meta.json` |
| `reactions.json` 的访客动画条目 / `sprites.json` 的 fidgets / stay | `"sound": "<sounds.json 的键>"` | 动画开始时放的声音（写进造型的 `clips.json` / `fidgets.json` 条目），配音和画面对齐 |
| `reactions.json` | 伪条目 `"click"`：`{"visitor": {"lulu": [...]}}` | 单击桌宠时有 `ReactionTable.clickChance`（20%）的概率播这里的搞笑动画，代替普通 react |
| `sounds.json` | 新的自定义键（`hug_missyou` / `comfort_missyou` / `angry_hmph` / `sleep_snore` / `lulu_comein`） | 只被上面的 `"sound"` 引用，不是事件。当时还有一个 `dance_lalala`（`dance` 合体动画的“啦啦啦”），2026-12 声音审听后删掉了：`dance` 不再绑定声音，改放类别声音 `happy`。声音文件随 App 打包、两边各放各的，删掉一个键不影响和旧版本互通 |
| `changelog.json`（v0.13） | `[{"version": "0.12.2", "date": "2026-10-07", "items": ["…"]}]` | 只读资源，构建时从 `assets/changelog.json` 复制成 `Resources/changelog.json`；字段只增不改，读不出来 = 空日志，不弹卡片 |

新增 / 改动的 `couples.json` 键名（`sleep` / `cuddle_bed` / `coldwar` / `makeup` / `comfort` / `hug_bed` / `sniff` / `bite` / `shout` / `lean`）只增不删；`reactions.json` 里引用了不存在的合体动画时，构建会警告、运行时从池里跳过。

## 6. 个人小工具（v0.10）

- **新消息类型 `kind: "remind"`**（「叫 TA 喝水 / 起来动动」）。老版本（< v0.10）不认识这个 kind，按第 2 节规则解码成 `.unknown("remind")`，实际行为（读代码得出）：
  - 照常存进本地历史（`remind` / `ackOf` 在 `extra` 里原样写回）；「记录」里显示成灰色的「［新版本消息］」；
  - 桌面上：来访的 TA 照样跑过来（走默认的串门动画，因为 `reactions.json` 没有 `remind` 这个键就落到 `default`），气泡显示「［新版本消息，请升级噜噜桌宠查看］」，要点掉才离开；
  - 「离开期间」汇总里算作"其它消息"（v0.10 起 `.remind` 暂时同样算进 `unknown`）；
  - **回执（带 `ackOf` 的 remind）对老版本也是一条这样的未知消息**：会再来一次访客 + 升级提示。可以接受，升级后就正常。
  - 所以老版本不会丢消息也不会崩，只是看不懂提醒内容、也不会有"喝了 / 等会儿"按钮。
- **v0.14.4 回话（马上 / 等会儿 / 终于做到了）**：`Message` 新增可选字段 `answer`（`"now"` / `"later"`）和 `late`（布尔，只在 `now` 上）。三种编码（`RemindReply`）：
  - 马上：`{kind:"remind", remind:"water", ackOf:<id>, answer:"now"}`，就是 v0.10 的回执加一个字段；老版本（v0.10–v0.14.3）照常显示「TA 喝啦」，这是对的。缺 `answer` 的回执 = `now`。
  - 等会儿：`{kind:"remind", remind:"water.later", ackOf:<id>, answer:"later"}`。`remind` 的值**故意不是** `ReminderKind`（`water` / `stand` 之外），老版本的规则是 `isRemindAck(m) && m.remind != nil` 才冒「TA 喝啦」（读 v0.10 `55a7f90` 到 v0.14.3 的 `receive`），`m.remind` 为 nil 所以不会冒；不会再被当成"新提醒"弹按钮（`bubbleItem` 在 `ackOf != nil` 时返回 nil）。残留的老版本表现：和别的回执一样会有一次没有气泡的访客串门，「记录」里显示成「［新版本消息］」，「离开期间」汇总算「新版本消息」。可以接受，升级后正常。没有选新的 `kind`：新 kind 在老版本会弹「请升级」气泡，更吵。
  - 终于做到了：`now` 回执 + `late: true`，老版本显示「TA 喝啦」，也是对的。
  - `remind` 的取值规则补充：`<kind>.later` 只用在回话上，`water` / `stand` 本身的含义不变；新版本读到 `<不认识的 kind>.later` = 不是回话（沿用「新版本消息」）。
  - 本地键 `remindSnooze.water` / `remindSnooze.stand`（JSON `{"ackOf", "at"}`，`at` 是 Unix 秒；缺省 = 没有）：记住当前「等会儿」是回应 TA 的哪条提醒，用于 2 小时内在本地再次提醒上点「喝了 / 好的」时发「终于做到了」。纯加，老版本忽略。隐藏测试参数 `--demo-snooze-delay S`。
  - 「离开期间」汇总：`later` 回话单独一行「⏰ TA 说等会儿」，`now` / 终于做到了算「TA 回应了提醒」。
- `Message.Kind.remind` 的 `rawValue` 永远是 `"remind"`；`remind` 字段的取值只增不改（现有 `water` / `stand`）。
- 对方在专注（`presence.focus` 有效）时，发送方把东西"先放在 TA 那儿"；消息本身照常写进 Firebase，不影响老版本。
- 新的 `HousekeepingTask`（`pomodoro` wall clock，`water` / `stand` monotonic）只是 app 内部的计时挂点，不涉及数据格式。
- **v0.10 partner（Task 3）：** `reactions.json` 新增 `remind_water` / `remind_stand` 两个键（只增）；v0.10 收到 remind 时按它们挑访客片段。回执（`ackOf`）不串门，只在自家宠物冒小气泡。对方专注（`presence.focus` 有效且在线）时，发送方的消息照发但宠物只跑出去再回来（同勿扰）；接收方自己专注时，来访先攒着，专注结束后用「你专注的时候，TA来过～」卡片汇总（remind 在卡片里是「💧 叫你喝水 ×N」等行，不再算「新版本消息」）。没有新的 UserDefaults 键。

## 7. 三种模式（v0.11）

- 规格：docs/superpowers/specs/2026-10-05-modes-design.md。`Role`（lulu / lumei）从此是**座位**，线上的值、Firebase 路径、`message.from`、`presence/<role>` 一律不变；`PetCharacter` 表示画哪个角色，raw 值和 Role 相同。
- 新的键 / 字段（全部可选，缺省 = 以前的行为）：`config.mode` / `config.character`、`deviceId`、`presence.character` / `mode` / `device`、`message.character`（具体见第 1 节表格）。
- 对方的角色按 `presence.character` → 对方最近一条消息的 `character` → 对方座位同名角色推断（`PartnerIdentity.resolve`）；对方的模式取 `presence.mode`，缺省 = 情侣。两边模式不一致时按更严格的来：任意一方是朋友就过滤亲密内容（`ContentPolicy`）。
- 清单里的 `intimate`（只增，缺省 = false，老版本 / 老 Resources 全都当非亲密）：
  - `couples.json` 条目 `"intimate": true`，写进 `Couples/<name>/meta.json`（`CoupleClip.intimate`）。已标：`hug` `hug_slow` `hug_soft` `hug_sit` `hug_stand` `hug_kneel` `hug_bed` `kiss` `kiss_2` `kiss_sit` `nuzzle` `cuddle_bed` `comfort` `lean` `sniff`。
  - `stickers.json` 条目 `"intimate": true`，写进 `Stickers/stickers.json`（`Sticker.intimate`）。已标：`hug` `kiss` `nuzzle` `sleeptogether` `holdhands` `wink`。
  - `sounds.json` 的对象条目 `{"file": ..., "intimate": true}`（可以和 `visitor` 同时出现）：`v4/S02`（arrive / goBack）、`v4/S06`（hug / hug_missyou / comfort_missyou）。`SoundManifest.files(for:visitor:allowIntimate:)` 在 `allowIntimate == false` 时跳过它们；整个事件的文件都被跳过时，调用方改用分类音效。老版本解析时跳过对象条目（只丢这几条声音）。

## 8. App 版本互相提醒（v0.11.2）

- `presence/<seat>/app`（可选字符串）见第 1 节表格；本地键 `upgradeNudgedFor` 同。纯加字段，老版本忽略，没有迁移。
- 规则 `UpgradeNudge`：双方版本都能解析才比较；任一方未知（老客户端 / 没发布）→ 什么都不提示。对方更新 → 首页气泡（每个对方版本一次，「知道啦」）+ 🍊 菜单常驻一行，直到我升级；对方更旧 → 菜单一行"TA 还在用 vX"，不弹气泡。只在情侣 / 朋友模式、对方在线时显示；一个人模式什么都没有。
- 隐藏测试参数 `--fake-app-version X` 只改本次运行报告的版本。

## 9. 天气（v0.12）

- 规格：docs/superpowers/specs/2026-10-06-weather-design.md。纯加字段，没有迁移，老版本忽略全部新东西。
- **presence 新字段 `place`**（可选对象，`WeatherPlace` 的 JSON：`name` / `latitude` / `longitude` / `timezone` 必填，`admin` / `country` 可选；经纬度只有两位小数）。心跳和下线（`lastSeen: 0`）都带它，所以对方离线时也能查到我这边的天气。缺省 = 没设城市 / 老客户端；读到缺必填项或类型不对的 `place` 当作没有；老版本整个对象 PUT 时没有 `place`，读 presence 时忽略它。
- 本地键 `myPlace` / `weatherWidget` / `weatherCache` 见第 1 节表格。
- 新的 `HousekeepingTask.weather`（wall clock）只是 app 内部的计时挂点，不涉及数据格式。网络：只访问 Open-Meteo（`api.open-meteo.com`、`geocoding-api.open-meteo.com`），不用 key；每 30 分钟最多 2 个请求。
- 资源清单：`assets/sprites.json` 里每个角色可选的 `"weather": {"rain" | "snow" | "hot" | "cold" | "windy": [clip 规格]}`（和 `fidgets` 的规格一样，不是造型）。`tools/build_sprites.py` 写出 `Resources/Sprites/<角色>/weather.json`（`{look: [{"name", "dir", "sound"?}]}`）和 `_weather/<look>_<i>/`；没有片段 / 空列表就什么都不写，运行时没有片段 = 不变（`SpriteCatalog.weatherClips`）。老版本不读这些文件；`_weather` 目录不含 `idle`，不会被当成造型。
- 隐藏测试参数 `--fake-weather`（Task 2 / 3 接线）：用固定数据（`FakeWeather`），不联网；双人模式下对方没有公布城市时用「上海」顶上（只为截图）。
- 桌面小组件（Task 3）：只用已有的本地键 `weatherWidget`（`enabled` / 左上角坐标 `x`、`y`），没有新键。小组件窗口层级在桌面图标层 +1，跟着全屏自动隐藏一起隐藏；关闭时窗口和每分钟的时钟都不存在。天气刷新只有 `HousekeepingTask.weather` 一个挂点（设了城市且（小组件开 ∨ 面板开 ∨ 角色有天气片段）才存在，失败的尝试也算一次，所以断网不会连环重试）；唤醒后过期就立刻补一次。

- v0.13.3：天气卡片在传话面板里（TA 一行、我一行；单人只有我），不再有桌面小组件；`weatherWidget` 键已弃用（见第 1 节）。天气刷新的条件改为「设了城市 ∧（配对且 TA 有城市 ∨ 面板开 ∨ 角色有天气片段）」。「想 TA」气泡不存任何新键、不上传任何新字段（只读已有的对方 `place` 和天气）。

## 10. 一键更新（v0.14）

- 纯加：两个本地键 `updateLastCheck` / `updateSkipped`（第 1 节表格），没有新的远端字段，没有迁移，老版本忽略。
- 来源：GitHub Releases `richardzhuang0412/LuluConnect` 的 `releases/latest`（不带 token，`User-Agent: LuluPet/<版本>`），按名字找资产 `LuluPet.zip`；`tag_name` 写成 `v0.14.0` 或 `0.14.0` 都行；草稿 / 预发布 / 没有该资产 = 当作没有新版本。**发版时资产名必须是 `LuluPet.zip`（`scripts/build_app.sh` 的产物，原样上传）。**
- **签名（prelaunch D）**：每个 release 还有第二个资产 **`LuluPet.zip.sig`**（`LuluPet.zip` 的原始字节的 Ed25519 签名，base64 文本，由 `scripts/release.sh` 用 `scripts/update_signing_key.sh sign` 生成并上传）。App 内置对应的公钥（`Sources/LuluCore/UpdateKey.swift`），下载后**先验签、再解压**；没有 `.sig`、签名不对、或这个 build 里的公钥还是占位符 → 一律拒绝（「更新包签名不对，已取消（为了安全）」）。**v0.15.6 及以前的老 App 不认识 `.sig`**，照旧只按名字找 `LuluPet.zip`，所以第一个带签名的版本老 App 仍然能一键更新上去；从那一版起新 App 要求签名（所有以后的 release 都必须带 `.sig`）。资产名 `LuluPet.zip.sig` 和公钥一样是冻结的约定；换密钥见 README「开发者 → 发布签名」。
- **下载地址白名单**：资产 / 页面 URL 必须是 `https`，主机只能是 `github.com`、`objects.githubusercontent.com`、`release-assets.githubusercontent.com`（GitHub 目前把 release 下载 302 到最后一个），重定向的每一跳也检查；发布页只在 `https://github.com` 时才会被打开。`--update-feed` 只接受 `https` 或指向本机（`127.0.0.1` / `localhost` / `::1`）的 `http`；重启时所有 `--update-*` 参数都会被去掉。更新脚本如果等了约 2 分钟旧进程还没退出，就放弃、不替换、保留旧 App。
- 检查：一天一次（`HousekeepingTask.updateCheck`，挂在已有的 housekeeping 一次性计时器上，没有新的重复计时器；启动后至少 20 秒才查），另有菜单「检查更新…」和更新日志窗口里的按钮。找到新版本：我自己的桌宠冒卡片「有新版本 vX · 更新」（「更新」/「以后再说」），菜单多一行「有新版本 vX」，TA 升级提醒气泡多一个「一键更新」。
- 更新：下载到临时目录 → `ditto -x -k` → 校验（bundle id = `com.lulupet.app`、版本 > 当前、`codesign --verify --deep --strict`）→ 写一个 `/bin/sh` 小脚本并脱离启动：等本进程退出，`ditto` 到 `<App>.new`，旧的改名 `<App>.old`、新的换上去（失败就还原）、`xattr -dr com.apple.quarantine`、`open` 重新打开（带原来的启动参数，`--demo-update*` 除外）。App 随后走正常退出（presence 下线）。只在 App 直接位于 `/Applications` 或 `~/Applications` 时自动更新，其余情况提示「请手动更新」+ 发布页。
- 用户数据（UserDefaults、Application Support、日志）都在 App 包外，脚本从不碰；确认框里写明「聊天记录和设置不会丢」。更新后的更新日志卡片走 v0.13 已有的 `whatsNewSeen` 逻辑。
- 隐藏测试参数：`--update-feed <url>`（整个替换 releases/latest 的地址）、`--update-auto-confirm`（跳过确认框）、`--update-allow-dir <dir>`（把该文件夹也当作可自动更新的位置）、`--demo-update-check S`（S 秒后手动检查）、`--demo-update-now S`（S 秒后一键更新）。`--offscreen` 的测试实例没有 `--update-feed` 时不做每日自动检查（测试不碰 GitHub）。

## 11. 天气更准 + 使用当前位置（v0.14.1）

- 研究：docs/research/weather-accuracy.md。纯加字段 / 加键，没有迁移，老版本忽略全部新东西；presence 的 `place` 格式不变（自动定位出来的城市也只是一个取整到两位小数的 `WeatherPlace`，TA 看不出区别，也不会收到精确位置）。
- 新的本地键：`myPlaceAuto`、`nwsLookups`（见第 1 节表格）。`weatherCache`（`WeatherSnapshot`）格式不变。
- 网络：除 Open-Meteo 外，**美国坐标**还会访问 `api.weather.gov`（`/points`、`/gridpoints/…/stations`、`/stations/<id>/observations?limit=3`；`User-Agent: LuluPet/<版本> (github.com/richardzhuang0412/LuluConnect)`，无 key）。点到站的查询每个地点缓存 7 天，平时每次刷新只多 1 个观测请求（最多 3 个：最近的站没有可用读数时依次试下一个）；中国等明显不在美国的坐标从不请求；`/points` 返回 404 = 不在美国，同样缓存 7 天，服务器报错不缓存。读数要求有温度、不超过 90 分钟、站点在 25 公里内，不满足就退回 Open-Meteo；温度站没有天气描述 / 云层时，再多请求 1 次最近的机场站（K 开头、25 公里内、90 分钟内）借它的天气，都没有才用 Open-Meteo 的；最高 / 最低温一直来自 Open-Meteo。Open-Meteo 的 `current` 多请求一个 `cloud_cover`，WMO 3 只有云量 ≥ 85 才算「阴」，否则是「多云」。
- 定位（默认关，用户在设置里打开）：`NSLocationUsageDescription` / `NSLocationWhenInUseUsageDescription` 写进 Info.plist（`scripts/build_app.sh`）；`CLLocationManager.requestLocation()` 一次性、公里级精度；授权弹窗只会在用户点「使用我现在的位置」时出现，后台刷新遇到没决定的授权当作没授权，不弹窗。反查城市名：macOS 26 用 `MKReverseGeocodingRequest`，更早用 `CLGeocoder`，都用 zh_CN。刷新时机：启动、唤醒（至少隔 5 分钟）、距上次 3 小时（新的 `HousekeepingTask.location`，挂在已有的 housekeeping 一次性计时器上，没有新计时器；只在 `myPlaceAuto` 为 true 时才有）；位置移动超过 3 公里才重新反查城市名。手动选 / 清除城市会把 `myPlaceAuto` 关掉。精确坐标不落盘、不上传，只有取整后的城市存进 `myPlace`。
- 隐藏测试参数（不碰真实定位权限）：`--fake-location ok|denied|fail`、`--demo-my-place-auto`、`--demo-location-status denied|failed|locating`。

## 12. 「想 TA」泡泡里的 TA 和桌面上一样（v0.14.2）

- 纯加字段，没有迁移，老版本忽略全部新东西。
- **presence 新字段 `outfit`**（可选字符串：对方宠物现在穿的造型名，如 `"pinkhood"`）和 **`pose`**（可选字符串，取值之一：`idle` / `doze` / `quiet` / `focus` / `dnd` / `hidden` / `weather:<look>`，`<look>` 同天气造型的名字，如 `weather:rain`）。每个新客户端每次心跳都带；变化时立刻补一次心跳（至少间隔 5 秒，更密的变化合成一次）。清楚下线（`lastSeen: 0`）只带 `outfit`，不带 `pose`（宠物已经不在桌面上了）。
- 读取：缺省 = 老客户端 / 没发布（泡泡退回「TA 最近一条消息的造型 → 该角色的默认造型」和普通待机）；不认识的 `pose`（新版本加的状态、不认识的天气）读成 `idle`；`outfit` 为空、超过 64 个字符或带 `/`、`..` 当作没有；泡泡只用「我们这边有的该角色的造型」，不认识的造型名退回上面的顺序。TA 不在线（`lastSeen` 过期）时只用 `outfit`，`pose` 当作 `idle`。
- `pose` 由现有状态推出，优先级：隐藏 → 勿扰 → 番茄钟专注 → 打盹 → 省电静止 → 当前有片段的天气造型 → 待机。勿扰的心情不另发，泡泡直接读已有的 `presence.dnd.mood`。
- 串门：消息自带的 `outfit` 优先；消息没带时用 TA 现在发布的 `outfit`。
- 老版本整个对象 PUT 时没有这两个字段 = 没发布；新版本读到就是缺省。

## 13. 53 个新表情 + 常用 / 更多表情（v0.15）

- 纯加东西，没有迁移，不改 Firebase 数据格式。
- **`stickers.json` 新增可选字段 `group`**（`love` / `happy` / `sad` / `wow` / `daily` / `reply` / `season`，对应「更多表情」里的分组）；缺省或不认识 = 归到「其他」。只是资源清单，随 App 打包。新表情的 `id` 一旦发出就**永远不能改名 / 复用**（它写在消息的 `stickerId` 里）：`mwah` `mwah2` `sajiao` `sajiao2` `baituo` `xindong` `aini` `xingfu` `anwei` `haha` `haha2` `xiaosi` `heihei` `heihei2` `biye` `ye` `deyi` `jiayou` `chongya` `weiqu` `heng` `heng2` `lengzhan` `xinsui` `xiongni` `wuyu` `wow` `xiasi` `ah` `chigua` `kunle` `kunkun` `wanan` `ganfan` `e` `shangban` `xiaban` `daojia` `leitan` `aqi` `haode` `shoudao` `duibuqi` `buma` `xiexie` `dengni` `baibai` `huilai` `wowowo` `xiayu` `haore` `facai` `shengdan`。亲密（朋友模式隐藏）的新表情：`mwah` `mwah2` `anwei`。
- **老版本收到不认识的 `stickerId`（实测读代码）**：不会崩、不会丢。气泡显示文字「［表情：<id>］」（例如「［表情：mwah］」）、历史记录里是一个 🧸 加「表情」、「你不在的时候」卡片里是「🧸 表情」；消息照常存进历史，TA 升级后重新打开记录就能看到动图。老版本会忽略消息里的 `text`，所以对已发布的老版本没法改善这个提示。
- **兜底 `text`（v0.15 起）**：发表情时消息多带一个 `text`：「[表情] 么么哒」（`Message.stickerFallbackLabel`）。所有认识这个表情的客户端对 sticker 消息都忽略 `text`（新版本优先显示动图）；v0.15 及以后的版本收到自己不认识的表情 id 时，气泡改显示「［表情：么么哒］」而不是拼音 id。老版本忽略 `text`，所以对它们没有变化、也没有副作用。
- **本地新键** `stickerFavorites`（v0.15.2 起弃用，只读一次做迁移）/ `stickerRecent` / `stickerQuickBar` / `stickerSendCounts`：见第 1 节。

## 14. 叫 TA 升级（v0.15.5）

- 待设置里「TA 的版本比你旧」多一个「📣 叫 TA 升级」按钮（菜单里「TA 还在用 vX」那一行也能点）：发一条**普通文字消息**（`kind: "text"`），`text` =「我升级到 v<我的版本> 啦，你也点 🍊 →「检查更新…」升级一下吧～」，外加**可选字段 `upgradeTo`**（字符串，发送者的版本，如 `"0.15.5"`）。纯加，没有迁移。
- **老版本**：照常当文字消息显示（气泡 + 来访），`upgradeTo` 留在 `Message.extra` 里原样写回，界面忽略。
- **新版本（≥ v0.15.5）**：`upgradeTo` 比自己的版本新 → 气泡多一个「一键更新」（走 v0.14 的 `UpdateController`）；不比自己新（已经升过了）/ 解析不了 → 普通文字。
- 本地键 `upgradePingSent`（第 1 节）：每个自己的版本只叫一次；只在配对模式、对方版本已知且更旧时显示；对方不在线时和普通文字一样排队。

## 15. 同步加固（pre-launch A）

全部是**收紧接收方 / 加本地文件**，线上字段一个没改，老版本照常收发。

- **发送改成幂等 PUT**：发消息不再 `POST /messages`，而是客户端自己生成一个 Firebase push 风格的 key（20 位，时间在前，字符表 `-0-9A-Z_a-z`，`PushKey`），`PUT /messages/<key>`。重试（超时 / 断网）只会重写同一个子节点，不会产生重复消息。老版本读取用 `orderBy="ts"` + 流，只认子节点的 key 当 id，**任何合法 key 都一样**，所以看到的和 `POST` 完全一样。消息 JSON 不变。请求超时 20 秒。
- **发出的消息发送时就写进历史**（`history.jsonl`，id = 这个 key），回声 / 回填按 id 去重；不再有「送达后才写、换成服务器 id + `localId`」的流程（`localId` 字段仍然读得懂，老历史照旧）。
- **`outbox.json`（新的本地文件，和 `history.jsonl` 同目录，0600）**：`{"pairCode", "role", "messages": [Message…], "failed": [id…]}`，还没送达的消息。启动 / 改配置后用同一个配对码 + 同一个座位的 `PairChannel` 会读回来继续发；配对码或座位不一样就丢掉；坏文件 = 空。全部送完就删掉文件。**从不**写进 Firebase，老版本不看它。
- **服务器永久拒绝的消息（HTTP 400 / 413 / 422，或流是通的时候 401 / 403）被「停放」**：从发件箱拿出来、留在历史里、id 记进 `outbox.json` 的 `failed`，弹一次「有一条消息没发出去」，后面的照常发。网络错误 / 5xx / 流没通时的 401 / 403（多半是规则还没配好）一直重试。
- **接收限制（只对 Firebase 来的消息 / presence，本地历史不动）**：`ts` 比现在晚一天以上的消息忽略（也不会推进 `lastReadTs`；`markRead` 的游标最多到「现在 + 1 天」；启动时发现 `lastReadTs` 已经在一天以后就重置成现在，修复被坏消息卡住的老用户）；整条超过 4 KB 的丢掉；`text` 截到 500 个 UTF-16 单位（不切断字符），`stickerId` / `outfit` / `trip` / `remind` / `ackOf` / `answer` 超过 64 当作没有；presence 的 `app` / `device` / `outfit` / `pose` / `dnd.mood` / 城市名 / `admin` / `country` / `timezone` 截到 64。发送端的 500 字限制也改成 UTF-16 单位，和规则的 `.length` 一致（`Message.maxTextLength`）。
- **长积压折叠**：一次收到超过 50 条对方消息时只有最新 50 条逐条送进 `onMessage`，更旧的写进历史并算已读（`QueueFold`，`PairChannel.onMessagesFolded`）。
- **Firebase 规则收紧（docs/firebase-setup.md，只对新粘贴的人生效）**：配对码 `^[A-HJ-NP-Z2-9]{24}$`、`ts` 是数字且 `<= now + 86400000`、`text` ≤ 500、`stickerId` / `outfit` / `remind` / `answer` 存在时 ≤ 64。现有客户端写的所有字段都满足；仍然**没有**「禁止未知字段」。
- `history.jsonl` 新建 / 打开时权限 0600。
- SSE 按字节只在 `\n` / `\r` 处分行（不再用 `AsyncBytes.lines`，它会在 U+2028 / U+2029 / U+0085 处断开 JSON）；重连等待只有在连接撑过 30 秒后才重置为 1 秒。

## 16. 网页版共用我的座位（v0.17，docs/superpowers/specs/2026-10-06-web-design.md §4 / §5）

全部是**纯加**：Firebase 规则不变，消息格式不变，没有新的本地键，没有迁移。0.16.0 及以前的 App 不读、不写下面任何新东西，照常工作。

- **新路径 `/pairs/{code}/read/{seat}`（共享已读游标）**：`{"ts": <毫秒>, "device": "<deviceId>", "at": <写入时的毫秒>}`。`ts` = 这个座位的设备（我的 Mac、我的网页版）读到的最新消息时间；`device` 是写入者（Mac 的 `deviceId` 或网页的 `web-…`），`at` 是写入时间，都只做排查用。**只有本座位的设备读写，TA 从不读它。**
  - 读：`null` / 不是对象 / `ts` 不是数字 / 负数 = 没有共享游标；多出来的字段忽略；`device` 截到 64。
  - Mac 0.17：**每次开消息流之前**（启动、断线重连、睡眠醒来后重连）GET 一次（5 秒超时，失败就只用本地的），从 `max(本地 lastReadTs, 共享 ts)` 开始；共享值比现在晚一天以上（别的设备时钟坏了）就忽略；本地值仍按 0.16 的规则（晚一天以上重置成现在）。所以在网页上看过的消息，Mac 启动 / 醒来时不会再作为「你不在的时候」重播。
  - 写：`markRead` 让本地游标前进后写回，**最多每 10 秒一次**（先 GET，只有我的比服务器上的大才 PUT —— 游标只进不退；两台设备同时写偶尔覆盖成较小值，后果只是少量重播，不会丢消息）；退出 / 睡眠 / 换座位时的签退（`signOffBlocking`）顺便补写一次，和 `lastSeen: 0` 共用同一个 1.5 秒预算。写失败不自动重试，下一次 `markRead` / 重连 / 签退再试。
  - 本地 `lastReadTs` 的格式和含义不变（共享游标只会让它变大）。
- **presence 新的可选字段 `client`**（字符串；网页版写 `"web"`，Mac 从来不写）：Mac 0.17 读进 `PresenceInfo.client`（截到 64，不认识的值原样保留），目前只用于判断「这是网页版」，界面不显示；0.16.0 按键取值，自然忽略它。Mac 整对象 PUT 时没有它（网页写的 `client` 会被 Mac 的下一次心跳覆盖掉，这是对的：那时写的人就是 Mac）。
- **`device` 以 `web-` 开头 = 网页版**（`"web-" + UUID`，网页第一次打开时生成）。Mac 的 `deviceId` 是不带前缀的 UUID，永远不会以 `web-` 开头；这个前缀是冻结的约定。
  - 撞座检测（`SeatClash.detect`）：我自己座位上在线的 `web-…` **永远不算冲突**（网页版按「让座」规则在我的 Mac 在线时不写 presence；就算读到它也不报「配对冲突」）。别的 Mac（不带前缀的另一个 `device`）照旧报。
  - 我的座位上有在线的网页设备时，Mac **照常心跳**（不让、不退），网页读到 Mac 在线后自己停写。
- 顺带修复（v0.17）：睡眠时的签退会结束 presence 循环，醒来后原来只调用一次被签退挡住的 `heartbeatNow()`，结果 Mac 醒来后一直不再心跳（TA 看到我离线、网页版也会一直接管座位）。现在醒来调用 `resumeAfterSignOff()`：重新开始心跳 / 轮询 / 撞座读取。没有格式变化。

## 17. 网页推送（Web Push，Cloud Functions，docs/superpowers/specs/2026-10-22-web-push.md）

全部是**纯加**：消息格式不变，Firebase 规则不变（新路径都在 `pairs/$code` 下，规则本来就允许读写；只有 `messages` 有校验），Mac App **不读、不写、不需要改**，0.16 / 0.17 / 0.18 的 Mac 照常工作。没开推送（没部署 functions/、没人订阅）时，下面的路径都不存在。

- **新路径 `/pairs/{code}/push/{seat}/{subId}`（网页写，服务器读）**：一个浏览器的推送订阅。`subId` = SHA-256(endpoint) 的前 20 个十六进制字符（同一个浏览器重新订阅会覆盖同一格）。
  `{"endpoint": "https://…", "keys": {"p256dh", "auth"}, "device": "web-…", "phone": bool, "tz": "Asia/Shanghai", "ua": "Safari · iOS", "at": 毫秒, "key": "<VAPID 公钥前 16 位>", "prefs": {"messages", "reminders", "eyedrops", "onlyWhenAway": bool, "dnd": "silent" | "skip"}, "vis"?: {"hidden": bool, "at": 毫秒}}`。
  读的时候宽容：缺 `prefs` 字段按默认（消息 / 提醒 / 只在不在电脑前 = 开，眼药水 = 关，`dnd` = `silent`）；`endpoint` 不是 `https://` 或缺 `keys` 的整条忽略；`key` 和服务器当前公钥对不上的跳过（换过 VAPID 密钥，浏览器下次打开时重新订阅）。`vis` 只有手机写（页面切到后台 / 回来时），让服务器在 iOS 冻结页面、心跳还没过期的那 75 秒里也推。推送服务回 404 / 410 时服务器删掉这一格。**只有我的座位的设备写；服务器（Admin SDK）读。** TA 的客户端从不读它。
- **新叶子 `/pairs/{code}/tools/{seat}/eyedrops/pushed/{day}/{HHmm}`（只有服务器写）**：`{"shown": 1…3, "next": 毫秒, "at": 毫秒}`，服务器自己的眼药水催促记录（和设备本地的 `eyedropsNag` 一样：最多 3 遍、隔 15 分钟）。服务器顺手删掉比昨天更早的日子。Mac 0.18 / 网页版的 ToolsSync 只读写 `settings` 和 `days/…`，不受影响；以后的客户端可以忽略它。
- **新的根路径 `/pushIndex/{code}/{seat} = true`（只有服务器读写）**：哪些座位有想要眼药水推送的订阅，定时任务只看这一小格，不扫描 `/pairs`。根规则 `".read": false, ".write": false` 让客户端读不到也写不进（Admin SDK 不受规则限制）。
- **推送内容**（发给苹果 / 谷歌 / Mozilla 的推送服务，端到端加密，只有订阅的浏览器能解开）：`{"v": 1, "kind": "message" | "partner-remind" | "eyedrops", "title", "body"（≤ 80 字）, "tag", "key"?（消息 id）, "remind"?, "slot"?（"2026-10-12/1400"）, "silent"?}`。**从不**带配对码或数据库地址。网页 `sw.js` 不认识的 `kind` 当普通消息显示；不认识的字段忽略。
- **网页本地键 `lulupet.push`**：`{subId, endpoint, key, prefs}`（这台浏览器订阅了没有）。
- 冻结的约定：路径名 `push` / `pushIndex` / `pushed`、`prefs` 的字段名、Secret Manager 里的密钥名 `LULUPET_VAPID`（JSON `{publicKey, privateKey, subject}`）。

## 18. 每台设备的使用记录（推送发给正在用的设备，docs/superpowers/specs/2026-10-22-web-push.md §2.1）

全部是**纯加**：消息格式、presence 格式不变，Firebase 规则不变（在 `pairs/$code` 下）。0.18 及以前的 Mac **不读不写**，照常工作（没有记录的设备从不挡推送：最多多收几条，不会漏）。

- **新路径 `/pairs/{code}/devices/{seat}/{deviceId}`（我的座位的每台设备自己写，服务器读）**：
  `{"kind": "mac" | "web" | "phone", "activeAt": 毫秒（最近一次真正的键盘 / 鼠标 / 触摸输入，0 = 还没有）, "at": 毫秒（这次写入的时间）, "vis"?: "visible" | "hidden"}`，整条 PUT。
  - `deviceId` = 已有的设备 id：网页 `web-…`（`lulupet.deviceId`），Mac 的 `deviceId`（不带前缀的 UUID）。
  - 网页（`web/js/net/devices.js`）：有输入时最多每 60 秒写一次（停下后再补一次，让 `activeAt` 跟上），`visibilitychange` 立刻写（切到后台时用 `keepalive`），页面开着时每 5 分钟心跳一次。手机（iOS 主屏幕 App，或粗指针 + 小屏幕）写 `"phone"`，电脑浏览器写 `"web"`。有 IdleDetector 权限时，电脑上任何地方的输入都算（标签页在后台也算「在用」）。
  - Mac（≥ 0.19，另行实现）：`kind: "mac"`，`activeAt` 来自系统的 HID 空闲时间；`vis` 可以不写。
  - 读的时候宽容：不是对象 / 没有数字 `at` 的忽略（不删，可能是以后的格式）；不认识的 `kind` 保留为文字；`at` 早于 7 天的忽略，服务器读到时顺手删掉；`activeAt` 比服务器时间晚 5 分钟以上（时钟坏了）不算。
  - 含义（`web/js/core/devices.js`，服务器用它的 vendored 拷贝）：「在用」= `activeAt` 在 3 分钟内（`ACTIVE_WINDOW_MS = 180000`）；「页面正开着」= `vis == "visible"` 且 `at` 在 90 秒内。
  - **只有本座位的设备写；服务器（Admin SDK）读。TA 的客户端从不读它。**
- 冻结的约定：路径名 `devices`、字段名 `kind` / `activeAt` / `at` / `vis` 和取值 `mac` / `web` / `phone` / `visible` / `hidden`、单位毫秒。

## 19. 设备活跃记录（v0.19，Mac 写，推送函数读）

全部是**纯加**：消息 / presence 格式不变，规则不变（在 `pairs/$code` 下），老版本不读不写，没有新的本地键。

- **新路径 `/pairs/{code}/devices/{seat}/{deviceId}`**：`{"kind": "mac", "activeAt": 毫秒, "at": 毫秒}`，整条 PUT。`deviceId` = presence 里的 `device`（Mac 的 `deviceId`）；`activeAt` = 这台 Mac 最后一次真实键鼠输入（现在 − HID 空闲秒数，和喝水 / 站立 / 眼药水同一个读数，只进不退）；`at` = 写入时间。
- 节奏：跟着 presence 心跳（没有新计时器）；`activeAt` 比上次写的前进 ≥ 60 秒，或上次写入已 ≥ 5 分钟，才顺带写（`DeviceActivity`）。睡眠 / 退出 / 换座位签退时再写最后一条（`at` = 现在，`activeAt` 不往前推）。写失败不管，下次心跳再试。只有配对模式写，一个人模式从不写。
- 读的时候宽容：缺字段 / 不是数字 = 不知道。冻结：路径名 `devices`、字段名、`kind` 值 `"mac"`（别的设备以后用别的值）。

## 20. Pixoo-64 小屏幕是只读客户端（tools/pixoo-bridge）

纯加的可选工具，不改任何格式、规则或路径。它是**第三种读者**，以后改格式时要照顾到它：

- 只读：`GET /pairs/{code}/messages?orderBy="ts"&startAt=…`（SSE 流 + 轮询，和网页版同一个 `MessageFeed`）、`GET /pairs/{code}/presence/{seat}`（每 15 秒）。**从不写** Firebase：不写 `presence`、`read`、`devices`、`push`，也不出现在撞座 / 推送路由里（它没有 `deviceId`）。它自己的已读游标是树莓派本地的 JSON 文件。
- 它直接 import `web/js/core/message.js`（`decodeChildren`）、`presence.js`（`decodePresence` / `dndActive` / `focusActive` / `isOnline`）、`remind.js`（`decodeReply` / `replyLine` / `reminderKind`）、`visits.js`（`VISIT_GREETING`）、`paircode.js` 和 `web/js/net/firebase.js`（`createFirebase` / `MessageFeed`）。这些导出改名或改签名时，跑 `cd tools/pixoo-bridge && npm test`。
- 读 `web/assets/manifest.json` v2 的 `clips`（`file` / `cells` / `cols` / `w` / `h` / `src` / `delays` / `seq`）、`characters.<c>.order` / `outfits.<o>.actions`（`idle` / `happy` / `react` / `sleep` / `quiet`）/ `named`、`toolClips`、`stickers`（`id` / `label` / `file`）。这些字段只能加，不能改名或改含义。
- 新的消息 `kind`：它显示成「有新消息～」，不会出错；新的 presence 字段：忽略。

## 21. Windows 桌面端（windows/，社区贡献、实验性）

不改任何格式、规则或路径。它就是网页版（`web/` 原样由本机 `http://127.0.0.1:<端口>` 提供），在 Firebase 里和网页版完全一样：设备 id 是 `web-…`，presence 写 `client: "web"`，`devices/{seat}/{deviceId}` 写 `kind: "web"`，遇到在线的 Mac 照样让座（§4.2 `seatYield`）。

唯一不同是**谁决定这个座位的角色 / 模式 / 城市**（`windows/renderer/desktop-seat.js`，替换 `web/js/core/seat.js` 的 `adoptIdentity`）：

- **这个座位上有 Mac** → 和网页版一样，从 presence 照抄，Windows 自己从不改这三项（Mac 说了算，Mac 不在线时 Windows 接着用 Mac 的身份发心跳，不会来回翻）。
- **这个座位上从来没有 Mac** → Windows 用自己设置里的角色 / 模式 / 城市（本地键 `lulupet.winIdentity`）。同一座位上的网页版照抄它（网页版规则本来就是「照抄座位上最后写的」）。
- **还不知道**（刚启动、设备列表没读到、断网）→ 先按网页版照抄。

「有 Mac」只用线上已有的数据判断：presence 的 `device` 不是 `web-` 开头；或 `/pairs/{code}/devices/{seat}` 下有 `kind == "mac"` 的记录 / 不带 `web-` 的设备 id（Mac ≥ 0.19 会写；Windows 只读**自己座位**的这一格）；或这台 Windows 以前在同一配对 + 座位上见过 Mac（本地键 `lulupet.winSeatMac` = `{key: "<seat>@<配对码>@<数据库地址>"}`，只记「有」，换配对或座位就失效）。「没有」不记，每次启动重新读。

已知限制：同一个座位上**两台 Windows（或 Windows + 别的网页）且没有 Mac** 时，只有 Windows 会发自己的设置；两台 Windows 设置不同就会来回改。一个座位只在一台 Windows 上设置身份即可。

`web/tests/windows-overrides.test.mjs` 检查：被替换的三个 web 模块（`windows/overrides.json`）导出名和函数签名没变；上面的规则在 Mac↔Windows、Windows↔Windows、Windows + 网页、Mac + Windows 同座位（两个座位、情侣 / 朋友）下成立。改 `web/js/core/seat.js`、`web/js/ui/menu.js`、`web/js/ui/world/sound.js` 的导出时要同步改 `windows/renderer/` 里的替身。

## 22. 气泡里直接回复 / 全屏置顶 / 存储页（PR #3，@1rubbishyuan）

全部是**纯加**：没有新的 `kind`，Firebase 规则不变，没有迁移。

- **消息新可选字段 `replyTo` / `replyPreview`**（只在 `kind: "text"` 上）：`replyTo` = 被回复的那条消息的 push id，`replyPreview` = 那条消息的一行摘要（发送时最多 24 个字 +「…」，上限 64 个 UTF-16 单位）。
  - 发送：`replyTo` 超过 64 **不截断、直接不带**（id 截断了就指错了），`replyPreview` 截到 64。
  - 接收（`Message.decode`）：两个字段超过 64 或不是字符串 = 没有（消息本身照常显示）。
  - 老版本（≤ 0.21.3）和网页版、Pixoo：不认识这两个键，按第 2 节放进 `extra` 原样保留、写回；界面上就是一条普通文字消息（没有「…回复说」和引用）。`web/tests/vectors/wire.json` 有一条解码 / 回写向量（网页核心把它们放在 `extra`）。
  - 新版本：气泡标题「<TA>回复说：」，正文上方一行「↩ 引用」；「记录」里文字上方一行引用。没有 `replyPreview` 时在本地最近 200 条里按 `replyTo` 找原文。
- **本地新键 `alwaysOnTopFullscreen`**（Bool，缺省 = 关）：「始终显示在全屏应用上层」。打开时把 `autoHideFullscreen` 写成 false，桌宠 / 气泡 / 面板的窗口层级从 `.floating` 提到 `.statusBar`。老版本忽略这个键（但 `autoHideFullscreen` 已经被改成 false，降级后全屏时不再自动隐藏，可以在设置里再打开）。
- **云端清理（设置 → 存储）只删回执**：删除的只有 `/pairs/{code}/messages/` 下 `kind: "remind"` 且带非空 `ackOf` 的子节点（「TA 喝啦」「TA 说等会儿」「终于做到了」这类提醒回执），并且要同时满足：`ts` 早于 30 天前；`read/lulu` 和 `read/lumei` 两个共享已读游标**都存在**且都 ≥ 这条的 `ts`。只按服务器返回的 key 删（`PATCH` 置 null），从不删别的路径。文字、表情、爱心、串门、提醒本身、不认识的 kind 一律不删。本机 `history.jsonl` 不受影响；网页版 / 新装的电脑从云端拉记录时会少掉这些回执行。这是第 2 节第 5 条（「不删远端数据」只针对迁移）之外唯一一处删除远端消息的地方，必须由用户点按钮并确认。
- **本地清理（设置 → 存储）**：「清理 90 天前记录」会**重写** `history.jsonl`（第 2 节第 4 条「只追加」的唯一例外，用户确认后才做），被删的 id 记进同目录的 `pruned.json`（`{"ids": [...]}`，0600），之后从云端回填时跳过这些 id，所以不会再回来。坏文件 = 空。老版本不看这个文件（降级后回填会把云端还有的那部分补回来，不丢数据）。

## 23. 噜噜中转 + 端到端加密（v0.23，design/hosted/DESIGN.md）

托管配对是**新配对**，不改任何已有配对：自己的 Firebase 上的线上格式一个字节不变（Mac：`Sources/LuluCoreTests/SelfHostedWire.golden` 是在加中转之前的提交 2dd6d0e 上录下来的全部写请求，`LuluCoreTests` 每次比对；网页：`web/tests/net.selfhosted-wire.test.mjs` 逐个请求比对，另外用 v0.22.1 的 `web/` 跑同一段固定时钟的会话，35 个请求逐字节相同）。现有用户不迁移、不弹窗。

### 两端共同的约定

- **中转地址**：`https://relay.richzlulupet.com`（作者在 Cloudflare 上的中转，只跑 hosted 模式）。Mac = `HostedRelay.defaultURL`，网页 / Windows = `web/js/core/hosted.js` 的 `RELAY_URL`（要换的话改这一处 + `web/index.html` 和 `scripts/lib/web_build.sh` 里的 CSP，后者给 deploy_web.sh 和 deploy_web_public.sh 共用）。
- **冻结的东西（改了就和已经配好的人对不上）**：前缀 `R1`、字符表、salt `lulupet-hosted-v1`、info `lulupet/route/v1` / `lulupet/e2e/v1`、AAD 格式 `"lulupet/e2e/v1\n" + 路由 id + "\n" + 路径 + "\n" + canonical(外层)`、补齐桶 128 / 256 / 512 / 1024 / 2048 / 4096、信封外层 `{from, ts, kind: "sealed", v: 2, p, n, c}`。要改只能出 `R2-` / `v: 3` 并保留读老格式。向量：`relay/spec/e2e-vectors.json`（WebCrypto 生成）、`relay/spec/vectors-swift-extra.json`（CryptoKit 生成：提醒 / 回话 / 爱心 / 带 `q` 和 Mac 设备 id 的 presence / 眼药水打卡叶子）、`relay/spec/vectors-web-extra.json`（网页生成：`p` = `r` / `a` / `0`、presence `q` 和拆分、tools 叶子）。三份在 Mac（`LuluCoreTests`）、网页（`node --test`）和中转（`relay/spec/e2e.mjs`）都要逐字节通过。
- **线上格式**（路径 `/pairs/<路由 id>/…`）：
  - `messages/<key>` = `{from, ts, kind: "sealed", v: 2, p, n, c}`。内层就是自托管时的那个消息 JSON，解开后交给原来的解码器，第 2 节的规则（未知字段进 `extra` 等）照旧。
  - `p`（推送提示）**两端总是写**，算法同 `functions/src/rules.js` 的 `messagePush`：文字（非空）/ 表情 / 戳 / 串门 = `m`，新提醒（没有 `ackOf`）= `r`，对提醒的回话（`decodeReply` / `RemindReply.decode` 认得）= `a`，其余 = `0`。
  - `presence/<座位>` = `{lastSeen, device?, q?, n, c}`。内层 = 心跳对象去掉 `lastSeen` / `device`（内层不重复这两个）。`q`：明文 presence 里有 `dnd` → 它的 `until`（0 = 直到手动关）；有 `focus` → 它的 `until`；两个都有取较晚的，有 0 就是 0；都没有就不写 `q`。`q` 只是给中转的提示（P2 推送静音用），一个已经过去的时间和没有 `q` 一样（Mac 不写已经过期的勿扰 / 专注，网页照抄 body，两种都对）。
  - `tools/<座位>/…` 每个写入的叶子 = `{n, c}`，绑定到自己的路径。
  - `read/<座位>`、`devices/<座位>/<id>`、`push/<座位>` 明文、格式不变。
  - 读：解不开的信封一律丢掉并计数（日志只写种类和个数），不推进已读、不抛给界面；presence 解不开 = 只有 `lastSeen` / `device`。
- **presence 流**：托管配对每台设备多开一条 SSE `GET presence.json`，流连着的时候不再轮询自己和 TA 的座位（断了就回到轮询）；心跳 PUT 照旧 20 秒。所以一台设备在中转上同时开 **2 条流**（消息 + presence），中转 `maxStreams` = 20 / 配对。
- **推送**：中转还**不发**推送（DESIGN §2.4，P2）。托管配对里网页不显示推送设置、不写 `push/{座位}` 和 `devices/{座位}`；Mac 只有在这个座位有推送订阅（`push/<座位>` 非空，每 10 分钟查一次）时才写设备活跃记录，所以现在实际上不写。
- **版本门槛**：`HOSTED_MIN_APP` / `HostedRelay.minimumAppVersion` = `"0.23.0"`（第一个支持中转的版本）。TA 解开的 presence 里 `app` 比它旧 → 提示「TA 需要升级…才能继续用噜噜中转」。网页 / Windows 自己不写 `app`，所以不会被判成太旧。
- **「删除我们在中转上的数据」**：`DELETE /pairs/<路由 id>.json`（整个房间）。这是第 2 节第 5 条、第 22 节之外删除远端数据的地方，必须用户点按钮并确认。

### Mac

- **配置（`config` JSON）新可选键**：`server`（`"hosted"` / `"firebase"`；缺省 = 配对码以 `R1` 开头就是中转，否则是 Firebase——所以老配置原样就是 Firebase，保存时也不会多出这个键）、`relayURL`（自己跑 hosted 模式中转的人用；缺省 = 内置地址）。托管配置的 `databaseURL` 是 `""`（为了降级时老版本还能解码，照样写出来）；解码时 `databaseURL` 缺失 = `""`，不认识的 `server` = 缺省。
- **降级**：老版本读托管配置 → `R1-` 码不是 24 位合法码 → 配置不完整 → 打开设置 / 欢迎窗；聊天记录不受影响。老版本拿到 `R1-` 码也填不进去（含 `1` 和 `-`）。
- **隐藏的本地开关**：启动参数 `--relay-url <url>` 和这个 profile 的偏好键 `relayURL`（String）覆盖内置中转地址（只接受 https，或 `http://127.0.0.1` / `localhost`）。优先级：参数 > 偏好键 > 配置里的 `relayURL` > 内置。
- **设备 id**：presence 的 `device` 只有是短 token（ASCII 字母数字和 `.:_-`，≤ 64）时放外层，否则留在密文里。
- **删除数据之后**：本机删掉 `config` 和 `lastReadTs`、重新启动到欢迎窗；`history.jsonl` 默认保留，用户在确认框里勾了才清空。
- **版本提示**：菜单和桌宠旁边，按钮就是「叫 TA 升级」。

### 网页版 / Windows

- **配置**：`localStorage["lulupet.config"]` 多了一种形状 `{server: "hosted", pairCode: "R1<24 位>", seat}`（不存地址）。自托管配置 `{databaseURL, pairCode, seat}` 一个字节不变；没有 `server` 键 = 自托管。老版本网页 / Windows 读到托管配置时校验不过（没有数据库地址、配对码不是 24 位）→ 当作「还没设置」，回到连接页，不会连到一半出错。
- **开发 / 测试地址**：`localStorage["lulupet.devRelayURL"]`（只认 `http://127.0.0.1:<端口>` / `localhost` 或别的 https 源），从不读网址参数。
- **加密层**在 `web/js/net/pair-db.js`，自托管时它就是原来的 `createFirebase()`。解不开的消息计入 `channel.undecryptable`。
- **Windows**：`windows/renderer/desktop-seat.js` 的身份规则不变：`device` 是明文外层字段，规则 1（presence 是 Mac 写的）照样成立；读设备表走 pair-db（中转上一般没有，结果就是「还不知道」→ 先照抄）。导出接口没变，`windows/overrides.json` 不用改。`desktop-early.js`：`--demo-code=R1-…` 时写托管配置，并把 `--demo-db` 当本地中转地址写进 `lulupet.devRelayURL`。
- **版本提示**：选座位时一行红字、连上以后提示一次。
- **删除数据之后**：这个标签页先停掉同步（不再心跳、关页面时也不写下线），再删掉 `lulupet.config`、回到连接页（要重新配对）——否则它会马上把自己的 presence 写回刚清空的房间。本机的聊天记录（IndexedDB）不动。

## 24. 群（噜噜客厅）的线上格式（P0：协议 + 服务器；P1：Mac / 网页 / Windows 客户端）

完整规格：[group-protocol.md](group-protocol.md)。全部是**新增**：新的顶层路径 `/groups/<路由 id>/`，配对的路径、规则、限额、格式一个字节不变；中转和 Firebase 上都是**同一种**线上格式，所有记录都用群钥匙端到端加密。

- **冻结的东西**（改了就和已经建好的群对不上，要改只能出 `G2-` 并保留读老格式）：前缀 `G1`、字符表（同 `R1`）、salt `lulupet-hosted-v1`、info `lulupet/group-route/v1` / `lulupet/group-e2e/v1`、AAD 格式 `"lulupet/group-e2e/v1\n" + 路由 id + "\n" + 路径 + "\n" + canonical(外层)`、补齐桶、成员位 `m1`…`m8`（位 = 线上的成员 id，8 个位 = 人数上限）、认领键 `k`（16 个 `[a-z2-7]`）、各路径和外层字段（`members/<位>` = `{k, at, n, c}`；`presence/<位>` = `{lastSeen, device?, n, c, room?}`，`room` = `{n, c}`；`messages/<key>` = `{from: <位>, ts, kind: "sealed", v: 2, p, n, c}`；`read/<位>` 明文 `{ts, device?, at?}`；`meta/name` = `{at, n, c}`；`meta/closed` 明文 `{at}`）。向量：`relay/spec/group-vectors.json`（`relay/test/group-vectors.test.mjs`、`swift relay/spec/check_vectors.swift relay/spec/group-vectors.json` 都逐字节通过）。
- **`to`（发给谁）在密文里**：服务器看不到一条群消息是发给谁的。
- **认领位置**：`PUT members/<位>.json` + `if-match: null_etag`（Firebase REST 的条件写入），`412` = 被别人先拿了，换下一个位。外加规则：已有人的位只能用同一个 `k` 改。中转和 `tools/fake_firebase.py` 都实现了 ETag（`X-Firebase-ETag: true` → `ETag` 头；PUT / DELETE 的 `if-match`；PATCH / POST 带 `if-match` = 400）。老客户端从来不发这两个头，所以对它们没有任何变化。
- **老版本**：`G1-` 码 30 位、含 `1` 和 `-`，老版本粘不进去；`R1` 解析器不认 `G1`，`G1` 解析器不认 `R1`。老中转对 `/groups/…` 回 404；没贴群规则的自建 Firebase 对 `/groups/…` 回「没有权限」（根默认锁着）——新客户端各自给提示，不会连到一半出错。
- **自己的 Firebase**：群规则是 `firebase-setup.md` 里**另加**的一段 `groups`，`pairs` 那段不变；不贴就只是不能用群。
- **中转**：每个群一个 Durable Object（名字 `g:<路由 id>`，和配对的对象永远分开）；Node 版里群的行存在 `g:<路由 id>` 下。群消息超过 **1 年**就清（不看已读游标），180 天没人写的群整个删除。限额是群自己的（48 条流、每分钟 120 条消息……），配对的限额不变。CORS 多允许了 `If-Match` / `X-Firebase-ETag` 请求头、多暴露了 `ETag`。
- **`fake_firebase.py`**：`/groups/` 下面的流按 Firebase 的行为也推更深一层的改动和删除；别的路径的流和以前完全一样。监听队列从 5 调到 128（并发请求不再被重置）。
- **客户端（P1 实施时遵守）**：群的配置**单独存**——Mac 新的 UserDefaults 键 `groupConfig`，网页 / Windows `localStorage["lulupet.group"]`——**不能**放进 `config` / `lulupet.config`（老版本保存配置时会丢掉不认识的键，降级再升级群就没了）。群消息不进 `Message`（它的 `from` 只认 `lulu` / `lumei`），用新的 `GroupMessage`，记录存单独的文件 / IndexedDB store，`history.jsonl` 不变。
- **P1（Mac / 网页 / Windows 客户端）也固定下来的**（改了不同版本的人看到的客厅就不一样；都在 `relay/spec/group-room.json`，两边的测试都对着它）：8 种颜色的色值、表情 token 和气泡（`happy` 🎉 / `wave` 👋 / `react` 😆 / `quiet` 🤫 / `sleep` 💤）、没有位置时按位置号的默认站位、集合站位公式、门的位置 0.93、走路速度、离开电脑 = `activeAt` 超过 10 分钟。心跳内层多了 `activeAt`（这台设备最后一次键鼠输入，毫秒，加密），用来决定一个人的几台设备里谁写位置（[group-protocol.md §4b](group-protocol.md)）；没有 `activeAt` 的心跳按「不知道在不在用」处理（谁都可以接手），所以老 P1 预览版不会卡住。Windows 在群里的设备 id 是 `win-…`（配对里还是 `web-…`）。
- **没发出去的群消息 / 自建 Firebase 的清理（v0.24 之后，只加不改）**：线上格式不变。本地新增：Mac 在群记录旁边多一个
  `groups/<路由 id>/unsent.json`（没确认送到的消息 id）、UserDefaults 键 `groupHousekeptAt`；网页 / Windows 在
  `lulupet.groupState.*` 下多了 `outbox`、`cleanedAt`、`rid`（这些小状态属于哪个群；换了群就清空，老版本不认识也不读）。
  「重发」发的是一条**新**消息（新 ts、新 key），不会改写旧 key。自建 Firebase 上一年以前的群消息由在线成员删除（规则不变）；
  流里会出现 `null` 子节点（删除）：新客户端跳过；v0.24 的 Mac 会把它多计一个「解不开的信封」（只是计数，什么都不显示）。

## 25. 表情「放个屁」（`fart`）

- 纯加东西：一个新的表情 id `fart`（发出后**永远不能改名 / 复用**），走原来的 `sticker` 消息，Firebase / 中转的数据格式、规则都不变。表情总数 77 → 78。
- **老版本 / 没有这个表情的客户端收到它**：和第 13 节的新表情一样，不会崩、不会丢。v0.15 及以后显示气泡「［表情：放个屁］」（消息里带兜底 `text`「[表情] 放个屁」），更老的显示「［表情：fart］」；见面按普通表情演（抱一下 / 开心 + 爱心），没有放屁动画。还没更新的网页版：气泡「放个屁～」和一行「网页版还没有这个表情」。老版本的发送方发不出这个表情（面板里没有）。
- **群（客厅）**：群里只能发非亲密表情，`fart` 不是亲密表情，所以群的表情面板里有它；在客厅里它只是普通的表情气泡 / 记录行「[表情] 放个屁」，没有放屁动画，群的线上格式不变。老版本的群成员收到同样显示文字。
- **`reactions.json` 新增两个可选字段**（只是随 App 打包的资源，老版本的解析器忽略不认识的字段）：`"host": {"lulu": …, "lumei": …}` = 被串门的那只宠物演的动画，有它这次见面就是「恶作剧」（不演合体动画、不冒爱心，来的那只演 `visitor` 动画，主人晚 0.9 秒演 `host` 动画）；`"toast": "…"` = 发的人的宠物回家时说的话（「放完就跑 💨」），代替「送到啦 ❤️」。网页版同样读这两个字段（`web/js/core/reactions.js`）。
- **池子里选哪一段由消息决定**：`host` / `visitor` 池先筛掉这个造型没有的片段，再按消息的 `ts` 取模选（Mac `Reaction.prankPick`、网页 `prankPick`，两边算法一样）：被放屁的噜噜 `ts` 偶数捂脸（`lulu_shy_02`）、奇数抱着手生气（`lulu_angry_01`）。这两段只画了经典造型，别的造型演自己的 `react`，不换衣服。改池子的顺序会改变「哪条消息演哪段」，但不影响兼容。
- 动画片段的 spec 新增 `"allOutfits": true`（只有 `lulu_fart_01` 用）：这段动画进噜噜的每一套造型，和合体动画一样是「可以穿着别的衣服」的唯一例外（穿别的造型时放屁那 3 秒是蓝短裤）；它只被 `fart` 这个表情引用，测试钉死了它不在单击 / 戳一戳 / 小动作 / 停留姿势 / 工具 / 客厅 / 任何别的池子里。
- spec 的 `"name"` 现在可以给同一个 GIF 的另一种剪法起名（`tools/build_sprites.py` 按名字去重，以前按 GIF）：`lumei_stomp_3s` = `lumei_stomp_01` 的前 29 帧（0.8 倍速，3.0 秒），只给 `fart` 用；`生气` 等表情还是完整的 6.3 秒 `lumei_stomp_01`。新片段只进噜妹的 lace 造型（和完整的跺脚一样）。
- 新声音键 `fart`（sounds.json，自定义键，绑在 `lulu_fart_01` 上）= `v7/fart_02.m4a`（合成的「噗～」，`tools/make_fart_sounds.py`）；网页版不放录音，这个键按规则响统一的「啵」。没有新的本地设置键。
