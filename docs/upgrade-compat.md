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
| | `customReminders`（PR #5，JSON 数组 `[{"id": UUID 字符串, "title", "schedule": {"interval": {"minutes": 45}} 或 {"daily": {"minutes": [600, 960]}}, "anchor"?, "snoozeUntil"?}]`，时间是 Swift `Date` 的默认编码（2001-01-01 起的秒数，**不是** Unix 秒）；缺省 / 坏数据 = 空） | 自定义提醒。没有 `anchor` = 暂停。v0.30 起是「我的设备间同步」的本地缓存，多了可选的 `updatedAt`（`Date`）/ `device`，`anchor` 改成固定的起点。见第 34、41 节 |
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
- 对方的角色按 `presence.character` → 对方最近一条消息的 `character` → 对方座位同名角色推断（`PartnerIdentity.resolve`）；对方的模式取 `presence.mode`，缺省 = 情侣。两边模式不一致时按更严格的来：任意一方是朋友就过滤亲密内容（`ContentPolicy`）。v0.26 起朋友模式也能用亲密表情，只是排在后面、只有自己发的亲密表情才放亲密动画，见第 28 节。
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
- **presence 流**：托管配对每台设备多开一条 SSE `GET presence.json`，流连着的时候不再轮询自己和 TA 的座位（断了就回到轮询）；心跳 PUT 照旧 20 秒（v0.25.1 起 Mac、网页、Windows 都是 55 秒的保活 + 变化时立刻写，见第 26、27 节）。所以一台设备在中转上同时开 **2 条流**（消息 + presence），中转 `maxStreams` = 20 / 配对。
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

## 26. 中转用量：Mac 端少写、会退避（v0.26）

背景：噜噜中转（Cloudflare Free）一天的额度是 10 万次 Worker 请求、10 万次 Durable Object 请求、10 万行写入。之前一台 Mac 不管有没有变化每 20 秒（电池 30 秒）写一次 presence，群每 45 秒一次；中转回 429 以后各个循环照样按原来的节奏重试（一天 20 多万个 429）。线上格式**一个字节不变**（`SelfHostedWire.golden` / `HostedWire.golden` 照样逐字节通过），只改了**什么时候**写、失败以后**多久**再试。

- **配对的 presence（`presence/<座位>`）**：
  - 保活：**55 秒**一次，插电和电池一样（`Presence.heartbeatInterval`，`PowerProfile.ac/battery.heartbeat`）。
  - 有人看得见的变化**马上写**：勿扰、专注、身份（角色 / 模式 / 设备）、城市、App 版本；同一时刻的几个变化合成一次写（两次写至少隔 0.25 秒）。写完保活重新计时。
  - 造型 / 姿势（`outfit` / `pose`，给 TA 的「想 TA」气泡用）：离上一次写满 30 秒才写（以前 5 秒），中间的变化合成一次。
  - 写失败：10 秒后再试，之后翻倍退避，最多等到下一次保活；中转说「等一等」时不发请求（见下）。
  - **为什么 55 秒对老版本安全**：所有客户端（Mac 各版本、网页、Windows、Pixoo）判断「在线」都是 `now − lastSeen ≤ 75 秒`（收的那一端的钟）。`lastSeen` 是开始写的那一刻；最晚的一次保活 = 55 + 3（定时器容差）= 58 秒后开始写，即使这次写用满 10 秒超时也在 75 秒内到达。网页版 / Windows 在同一个座位上「Mac 在线就让位」也用 75 秒，所以让位规则不变。只有一点不同：以前连着丢两次心跳还在线，现在丢一次以后靠 10 秒后的重试补上。
  - 自己的 Firebase（不走中转）也按这个节奏写；TA 的 presence 轮询（插电 15 秒 / 电池 30 秒，只在没有 presence 流时）不变。
  - 退出 / 睡眠时的 `lastSeen: 0` 照旧立刻写。
- **群的 presence（`presence/<位>`）**：这台 Mac **在用**（上次写之后有键鼠输入）时照旧 45 秒一次（`activeAt` 要保持新鲜，几台设备谁写位置的规则（[group-protocol.md §4b](group-protocol.md)，在用 = 60 秒内有输入）不变）；**没在用**时 90 秒一次（`GroupPresence.idleKeepAliveFactor` = 2）。所有版本判断群里在线都是 120 秒，90 + 5（循环粒度）+ 15（超时）= 110 秒，够。状态变化（勿扰、专注、造型、开关客厅）还是马上写，2 秒内的连续变化由心跳循环（≤ 5 秒）合成一次。写失败：10 秒起翻倍退避（以前固定 10 秒）。
- **退避（每一个循环）**：消息流、presence 流（配对和群）、发件箱、presence 写都用带抖动的指数退避（第 n 次等 `[d/2, d]`，`d` 从基数翻倍）：网络错误最多 1 分钟，服务器回了错误（429 / 5xx）最多 5 分钟。连着超过 30 秒的连接才把退避清零（和以前一样）。发件箱从 5 秒起退避；消息流重新连上时马上再试一次，不用等满。群消息 4 次重试遇到 429 不再直接放弃。
- **中转说「等一等」（`RelayGate`，每个服务器一份，配对 / 群 / 小工具共用）**：
  - 429 带 `Retry-After` → 等这么久（1 秒 … 1 小时）；429 不带 → 30 秒；
  - Cloudflare 的额度页面（429 / 503，页面里有错误码 `1027` 或 "daily limit"）→ 至少 10 分钟，没有 `Retry-After` 时 30 分钟，最多 1 小时（额度到 UTC 0 点才恢复；1 小时试一次只花一个请求）；
  - 503 带 `Retry-After`（Durable Object 超额时 Worker 的回答）→ 等这么久（≥ 5 秒，≤ 1 小时）；503 不带、500、502… 只走各循环自己的退避。
  - 等的这段时间里，发往这个服务器的请求**不出本机**，直接当失败（`FirebaseError.throttled`）：消息留在发件箱（不算「没发出去」），presence 下一次保活再试，流按退避重连。
  - 群里 429 不再显示「服务器回了 429」，当作暂时连不上，静静重试。
- **没有新的设置键、配置键或线上字段**；老版本、网页版、Windows 看到的数据和以前一样，只是更新得没那么勤（presence 不变的时候）。

## 27. 中转用量：网页 / Windows 少写、会退避，中转少记账（v0.26）

和第 26 节（Mac）同一套规则、同样的数字，所有客户端表现一致。**线上格式、路径、字段一个都没变。**
实测（本地中转 + 真客户端，空闲配对每台设备每小时）：网页 / Windows 366 → 66 次请求、360 → 66 行写入。

- **写请求不再多一个 CORS 预检**：以前每个 PUT / PATCH 都带 `cache: "no-store"`，Chromium 因此跳过预检缓存，每次写之前都先发一个
  OPTIONS（每台设备每小时 180 个，中转日志里的 204 就是它们）。现在只有读请求 `no-store`；中转的 `Access-Control-Max-Age`
  600 → 86400（Chromium 最多缓存 2 小时）。
- **配对 presence**：保活 **55 秒**（以前 20 秒），自己的计时器，上次写之后正好 55 秒；勿扰 / 专注一变马上写（同一时刻的几个变化
  合成一次，两次写至少隔 0.25 秒）；造型 / 姿势离上一次写满 **30 秒**才写（以前 5 秒），中间的变化合成一次；任何一次写都算保活。
  写失败 10–20 秒后（下一次座位检查）重试。收的一方的 75 秒在线窗口、网页「Mac 在线就让位」的 75 秒都不变（为什么安全见第 26 节）。
- **群 presence**：这台设备在用（上次写之后有输入；Windows 用系统空闲时间）45 秒一次，没在用 90 秒一次（120 秒在线窗口）；
  状态变化照旧马上写。写失败 10 秒起翻倍重试（最多一个保活间隔）。
- **客厅闲逛**：自己宠物闲逛的位置只在**有别的在线成员开着客厅**时才写（以前客厅开着就约 15 秒写一次）；自己屏幕上照样走，拖动永远写。
- **中转说「等一等」**（`web/js/core/retry.js` + `web/js/net/firebase.js` 的 `gateFor()`，每个服务器一份，配对 / 群 / 小工具共用）：
  429 → `Retry-After`，没有就 30 秒；Cloudflare 每日额度（429 / 503，页面里有 `1027` / "daily limit"）→ `Retry-After`，没有就
  30 分钟，至少 10 分钟；503 带 `Retry-After` → 照办（≥ 5 秒）；都不超过 1 小时。这段时间里请求**不出本机**
  （`FirebaseError("throttled")`）；关页面时的「下线」那一下照样发。
- **各循环自己的退避**（消息流、presence 流、轮询、发件箱）：在 `[d/2, d]` 里随机，`d` 从基数翻倍，网络错误最多 1 分钟，
  服务器回了错误（429 / 5xx）以后最多 5 分钟，也不会早于上面的「等一等」结束（再加 1–5 秒）。发件箱从 5 秒起。
  网络恢复 / 页面切回前台时 presence 流立刻重连。
- 眼药水设置的同步读取 10 → 30 分钟一次（页面切回前台时也读）。
- **中转（只加不改）**：429 带 `Retry-After: 30`；Worker 里 Durable Object 抛错时回 **503 + `Retry-After`**（60 秒；像
  「超出每日额度」的错误 1800 秒），以前是 500；Node 版内部错误也是 503。同样大小的心跳只写 **1 行**（以前约 3 行：节点 +
  记账行 `pairs` + 它的 `last_write` 索引）：`last_write` 一个房间最多 1 小时更新一次（只用于 180 天的空闲清理，最多早删 1 小时），
  `bytes` 只在大小变了时更新。Durable Object 每次被唤醒只查一次闹钟；Worker 版 SSE `keep-alive` 25 → 40 秒（客户端 90 秒没动静
  才重连）；Node 版每分钟的统计行多了 `writeStatements`。
- 没有新的 localStorage 键。

## 28. 朋友模式也能用亲密动作，朋友动作优先（v0.26）

规则在 `ContentPolicy`（`Sources/LuluCore/ContentPolicy.swift`）和 `web/js/core/policy.js`，两边由共享向量
`web/tests/vectors/wire.json`（`policy`、`visits.meeting`、`stickerSearch`）对齐。**线上格式没变**：亲密表情还是普通的
`kind: "sticker"` 消息（`stickerId` + 兜底 `text`「[表情] 抱抱」），没有新字段、没有新的设置键 / localStorage 键。

- 「有效模式」不变：一个人 / 任意一方是朋友 = 朋友 / 否则情侣。变的是朋友模式能做什么：
  - `allowsIntimate`：情侣**和朋友**为真（以前只有情侣）；一个人仍然为假（一个人模式的「表情」里没有亲密表情）。
  - 新 `allowsIntimateAutomatically`（JS `allowsIntimateAutomatically`）：只有情侣为真。所有自动 / 随机的选择用它：见面互动池
    （文字、爱心、去找 TA、非亲密表情的池子）、把自己的宠物拖到来访宠物身上、亲密语音（`sounds.json` 的 `intimate` 文件，
    比如「我想你了」）。所以朋友模式的自动选择和 v0.25 完全一样。
  - 新 `prefersFriendActions`（JS 同名）：只有朋友为真。表情面板的顺序：朋友表情在前、亲密表情在后（库里的顺序不变，
    `ContentPolicy.orderedStickers` / `visibleIds(catalog, true, true)`）；快捷栏、「常用」、「更多表情」每组、搜索结果里亲密表情
    都排在后面（`StickerPanel.friendFirst` / `ranked(..., demoted:)`，JS `friendFirst` / `ranked(..., demoted)`）。
    只是显示顺序：存的快捷栏（`stickerQuickBar`）不会被改写；Mac 在朋友模式下改快捷栏时，存下的就是看到的顺序。
    发送次数照样算，自己常发的亲密表情照样会排进「常用」前面。情侣模式顺序和以前一模一样。
  - `Visits.meetingCouple(..., explicitIntimate:)` / JS `meetingCouple({..., explicit})`：消息是**亲密表情**（`stickers.json`
    `intimate: true`，收消息的一方按自己的表情清单判断）时，朋友模式按情侣的规则挑这条表情自己的池子（抱抱 → 各种抱抱）。
    同一个角色（两只噜噜 / 两只噜妹）照旧没有两只一起的动画：各自 `happy` + 爱心，再演 reactions.json 里这个角色的 `visitor`
    小动作（只用当前造型里有的，不换衣服）。打字打「抱抱」「亲亲」不算亲密表情，朋友模式下仍是朋友动作。
- **群（客厅）不变**：群里不出现、不发亲密表情（`ContentPolicy.groupStickers`，网页 / Windows `group-feature.js`、`lounge.js`）。
- **老版本（≤ v0.25）在朋友模式下收到新版本发来的亲密表情**：不会出错。老版本的表情清单里有这些表情（它们从 v0.11 / v0.15 就有），
  气泡照常显示动图；见面时老版本按旧规则把亲密动画过滤掉，池子里没有别的 → 两只一起开心、冒爱心（`bothHappy`），亲亲 / 么么哒
  还会演来访角色自己的小动作；记录里是正常的表情。老版本自己的面板里仍看不到亲密表情（它只是不能发，收到没问题）。
  网页版 / Windows 老版本同理（`world/rules.js` 的旧 `meetingCouple` 同样过滤）。比 v0.15 更老的版本不认识 `mwah` / `mwah2` / `anwei`，
  显示兜底文字「［表情：么么哒］」，和以前收到任何新表情一样。
- 新版本收到老版本发的东西：老版本在朋友模式下发不出亲密表情，所以没有变化。
- 测试：`LuluCoreTests`（v0.26 段：策略真值表、显式 / 自动选择、同角色、面板顺序、默认快捷栏、搜索、客厅），
  `web/tests/friend-intimate.test.mjs`、`misc.test.mjs`、`world.test.mjs` 和共享向量。

## 29. 中转太挤了：说清楚，消息不偷偷晚到（v0.26）

主人的要求：中转真的满了的时候，消息不能先存着、等中转好了再悄悄送到（对方以为是现在发的）。Mac / 网页 / Windows 同一套规则、
同样的字（`Sources/LuluCore/RelayLink.swift` = `web/js/core/link.js`）。**线上格式、路径、字段一个都没变。**

- **为什么连不上**分三种：`offline` 这台设备真的没网（Mac：URLError「没联网」；网页：`navigator.onLine === false`）→
  「未连接：网络断开，正在重试」；`busy` 只对噜噜中转：被中转「等一等」（暂停中）、回了 429 / 5xx / 1027，或者网络是通的却连着
  失败 3 次（真正的 Cloudflare 1027 页没有 CORS 头，网页只看到网络错误）→「噜噜中转现在太挤了，正在等它空出来」；其余
  `unreachable` →「连不上噜噜中转，正在重试」/ 自己的 Firebase「连不上数据库，正在重试」。不是真没网就不说「网络断开」。
- 连不上的时候 TA 的小标签（面板天气卡、Windows 托盘第一行）显示「⚠️ 连不上中转」/「⚠️ 连不上数据库」/「⚠️ 网络断开」，
  不再是旧的「🟢 在线」；客厅「N 人在 · 中转太挤了，等它空出来」。
- **发消息**（配对的文字 / 表情 / 爱心 / 提醒 / 串门，群里的话）：马上发，不行就 2、4、8 秒后再试（共 4 次，约 14 秒）；中转在
  暂停中就当场算失败。还不行 →「没发出去 · 重发」（记录里），**不再自己晚些发出去**。上次退出 / 关页面时还没发出去的，下次打开也是
  「没发出去」，不会自己补发。「重发」= 一条新消息（新的 ts 和 key），旧的那行从记录里拿掉；看起来失败其实到了的（服务器回声），
  标记自己消失。presence / 心跳照旧在后台退避（用户看不到）。
- 每次运行第一次失败时，在那条旁边（Mac 还在宠物旁边弹一次）一行说明：噜噜中转 →「噜噜中转现在太挤了，这条没发出去。可以过一会儿
  点重发；想一直稳定，可以 10 分钟建一个自己的免费数据库 → 怎么建」（帮助页 `#relay-full`；网页新标签页，Windows / Mac 系统浏览器）；
  没网 →「网络断开了，这条没发出去。连上网后点重发」；自己的 Firebase →「连不上数据库，这条没发出去。过一会儿点重发」。之后只有
  「没发出去 · 重发」，Mac 另有一句小提示。
- 本地文件：Mac `outbox.json` 的 `pending` 读进来就变成 `failed`；网页 localStorage `outbox` 多一个 `failedMsgs`（重发要用整条消息）。
  老版本读到这些文件没影响。

## 30. 连接方式升级：噜噜中转改用一条 WebSocket（v0.27）

背景：噜噜中转按 Cloudflare Workers Paid 计费。以前每台设备开 2 条 SSE（Worker 拿着，Worker 和 Durable Object 之间是可休眠的
WebSocket），而**每一次写**（55 秒一次的 presence 保活、消息、已读游标、群心跳、客厅位置）都是一个 HTTP 请求 = 1 个 Worker 请求 +
1 个 Durable Object 请求 + 至少 1 行 SQLite 写入。现在：

- **一个房间一条 WebSocket**：`GET /pairs/<路由 id>/ws`、`GET /groups/<路由 id>/ws`（`Upgrade: websocket`）。Worker 校验路由 id 后把
  升级请求原样交给这个房间的 Durable Object，Durable Object 用 Hibernation API 接住（`acceptWebSocket`，状态放在
  `serializeAttachment` 里，≤ 16 KB，没有任何定时器，所以照样休眠）。之后 Worker 不再参与：连接时 1 个 Worker 请求，客户端发来的每个帧
  = 1/20 个 Durable Object 请求，发给客户端的帧不收费；`{"op":"ping"}` 由运行时自动回 `{"op":"pong"}`（`setWebSocketAutoResponse`，
  不唤醒、不计时长）。
- **帧**（`relay/core/socket.js`，金样本 `relay/spec/ws-frames.json`，Swift 和 JS 两边的测试都用它）：客户端发
  `{"op":"get"|"put"|"patch"|"post"|"delete", "id", "path", "query"?, "body"?, "ifMatch"?, "etag"?}`、`{"op":"sub", "id", "path",
  "query"?}`、`{"op":"unsub", "id", "sub"}`；中转回 `{"id", "status", "body", "etag"?, "retryAfter"?}`（和 REST 的状态码 / ETag /
  Retry-After 一一对应），订阅的事件 `{"sub", "ev": "put"|"patch", "data": {path, data}}`（就是 SSE 的事件）。每个帧都走**和 REST
  完全一样的代码**（`Relay.fetch` / `prepareStream`）：同样的规则、大小限制、每房间限速、412 抢位。
- **presence 不再每次写 SQLite**：通过 socket 写的 `presence/<座位>`（群：`presence/<位>` 和 `presence/<位>/room`）先放在这条 socket
  的状态里并立刻广播；只有这几种时候才写进 SQLite：这个节点第一次出现、签退（`lastSeen` 为 0）、上次存进去已经满 **10 分钟**、这条
  socket 断开时（存它最后的值）。所有读（REST GET、SSE 快照、socket 的 `get` / `sub`）都把内存里的值合进去，所以**老客户端看到的
  presence 和以前一样新**。老客户端（REST）写同一个节点：它的值直接进 SQLite，内存里的旧值作废。
  - 唯一的变旧：Durable Object 被重启（部署、迁移）而 socket 没来得及正常关时，SQLite 里的 presence 最多旧 10 分钟；这时客户端都会重连并
    马上写一次心跳，只是「上次在线」在这几秒里可能早一些。（v0.27.1 起才真是这样：v0.27.0 的 Mac / 网页 / Windows 重连后只按原来的
    55 秒节奏写，对方最多看到这台设备「离线」一个心跳那么久——Windows 虚拟机实测见过 33 秒。现在见下面「断了」。Node 中转正常停下时
    先把 socket 里的 presence 存进库，见 0866e507。）
  - socket 的状态超过约 12 KB（一条 socket 替好几个座位写）时，这次写直接进 SQLite（不会超出 16 KB 的附件上限）。
- **限速 / 防滥用**：每条 socket 自己的帧令牌桶（配对 240 / 分钟、突发 120；群 720 / 分钟、突发 240），超了回 429 + `retryAfter`，
  连续 60 个都被拒就关掉（1008）；帧 > 约 68 KB 关掉（1009）；每条 socket 最多 4 个订阅；**每个订阅算一条流**，和 SSE 一起受
  `maxStreams` 限制（配对 20、群 48），满了就不再接新 socket。中转拒绝 socket（路由 id 不对、太忙、超限、Durable Object 出错）时先接住再
  马上用 **4000 + HTTP 状态码**关掉（4404、4429、4503…，原因里是 `{"retryAfter": 秒}`）——浏览器看不到升级失败的状态码，这样客户端还能
  照 `Retry-After` 办。在 socket 上删除整个房间：先回答，再关这条 socket（其余的马上关）。
- **客户端**（Mac `Sources/LuluSync/RoomSocket.swift`；网页 / Windows `web/js/net/relay-socket.js`）：只对噜噜中转上的房间（托管配对、
  托管群），自己的 Firebase 完全不变（`SelfHostedWire.golden` / `HostedWire.golden` / `net.selfhosted-wire` 照样逐字节通过）。一台设备
  一个房间一条 socket，写、读、两个订阅都在上面。它装在原来的请求 / 流的入口下面：请求变成帧，回答变成同样状态码 / ETag / Retry-After
  的 HTTP 回答；流变成订阅，事件和 SSE 一样，socket 有动静时本地补 `keep-alive`（原来 90 秒的看门狗不用改）。所以 RelayGate / 网页的
  gate、各循环的退避、`RelayLink` / `link.js`、第 29 节的「没发出去 · 重发」规则全部照旧。
  - 保活：60 秒什么都没收到才发一次 ping（Mac 用协议层 ping，不计费；网页发 `{"op":"ping"}`，运行时自动回），15 秒没回就当断了。
    配对的 55 秒心跳自己就有回答，平时不用 ping。
  - 断了：等着回答的请求按「连接断了」失败（和 REST 一样由各循环重试），订阅报错、各自按原来的退避重连；socket 重开有自己的退避
    （1 秒起翻倍到 60 秒，带抖动），这段时间里请求走 REST。socket 3 秒还没打开，这个请求就先走 REST。
  - **重连后马上报到（v0.27.1）**：socket 断过（不是自己因为空闲关的）又打开时，或者 socket 开过的房间改成 SSE + REST 时，配对马上写一次
    `presence/<座位>`、群马上写一次 `presence/<位>` 心跳，不等下一次保活。和别的写合并：已经有一次心跳在路上、或者断开以后已经有一次写
    成功了，就不再写；等着的「样子变了」那次并进这次；这次就算一次保活（下一次照常 55 秒后）。只在自己占着座位 / 位时写（网页让给自己的
    Mac 时不写；群里只有正在用的那台写），第一次读座位之前也不写。平时 socket 不断就一次都不多写。Mac：`RoomSocketPool.watchReconnects`
    → `PairChannel` / `GroupChannel.socketCameBack`；网页 / Windows：`RoomSocket.onBack` → `channel.js` / `group-channel.js` 的
    `socketBack`。测试：`web/tests/net.socket.test.mjs`「reconnect: …」（配对、群各一条：断一次 → 正好多一次写），`LuluCoreTests` 的
    「reconnect: …」（真 Node 中转：删房间把 socket 都关掉 → 重连后正好一次）。中转被拒（太挤，4429）的那段时间 socket 也算断了：等中转
    放行、socket 重新打开时同样马上报到（v0.27.0 在虚拟机里是 34 秒后才有心跳）。
  - **自动退回 SSE + REST**：中转回 404 / 426 / 403（老中转没有 `/ws`），或者 socket 连着两次打不开而 `GET /_relay/health`（Worker
    自己答，不进 Durable Object）是好的（公司代理拦了 WebSocket），这次运行（Mac 这个进程 / 网页这个页面）就一直用 SSE + REST，不再试。
    关页面时的「下线」请求照旧是 REST keepalive。
  - CSP：`connect-src` 加了 `wss://relay.richzlulupet.com`（以及本地开发的 `ws://127.0.0.1:*` / `ws://localhost:*`）。
  - 隐藏的测试开关：Mac 启动参数 `--no-relay-socket`（像 v0.26 一样只用 SSE + REST）；Node 中转 `--no-ws`（像拦 WebSocket 的代理）、
    `--metrics-every <毫秒>`。
- **兼容**：老客户端（SSE + REST）和新客户端（socket）在同一个配对 / 群里完全互通——同一个 Durable Object、同一份数据，谁写的都会推给
  所有订阅者（测试：`relay/test/socket.test.mjs`、`web/tests/net.socket.test.mjs` 的混合用例，`tools/e2e_groups_mac.py` /
  `e2e_groups_cross.mjs` / `e2e_solo_join.mjs` 的 `LULU_E2E_SOCKET=mixed`）。新客户端连老中转：升级失败 → 自动 SSE + REST。线上格式
  （信封、路径、字段）一个都没变；没有新的设置键、配置键、localStorage 键。
- **实测**（本地 Node 中转 + 真网页客户端，时间加速 100 倍跑满「一小时」，`relay/scripts/measure-sockets.mjs`；每台设备每小时；
  Worker 请求 = HTTP + 升级，DO 请求 = HTTP + 升级 + 帧 / 20）：

  | 场景 | Worker 请求 | DO 请求 | 写入行数 |
  |---|---|---|---|
  | 配对空闲 | 65 → 0（+ 重连） | 65 → 3.3 | 65.5 → 6.5 |
  | 配对轻度使用（每小时 20 条消息，对方看了） | 84 → 0（+ 重连） | 84 → 4.2 | 95 → 36 |
  | 群空闲（3 人） | 40 → 0（+ 重连） | 40 → 2.0 | 40.3 → 6.3 |

  轻度使用里剩下的行是消息本身和已读游标（它们必须持久）。

- **每月费用**（Workers Paid：$5 / 月含 1000 万 Worker 请求、100 万 DO 请求、5000 万行写入；超出 $0.30 / 百万、$0.15 / 百万、$1 / 百万；
  DO 时长靠休眠约等于 0）。假设每人 1 台设备、每天在线 10 小时（每月 300 小时）、轻度使用；之后每台设备每天重连 4 次（每小时 0.4 次升级）：

  | 人数 | 以前（REST + SSE） | 现在（WebSocket） |
  |---|---|---|
  | 100 | $5.23 | $5.00 |
  | 300 | $5.98 | $5.00 |
  | 1000 | $13.19 | $5.06 |
  | 3000 | $71.37 | $5.47 |

  超出 $5 的部分：3000 人时 $66.37 → $0.47。要在真实账号上确认的：Worker 原样转交升级之后不再为这条连接计费（文档只说「建立连接需要
  一个请求」）、自动回复的 ping 是否算进 20:1。

## 31. 噜妹两套新造型：草莓蛋糕裙（`strawberry`）、香芋紫背带裙（`lilac`）（v0.28）

- 纯加东西：噜妹的造型名多了 `strawberry` / `lilac`（发出后**永远不能改名 / 复用**），排在 `pinkhood` 后面；噜妹 9 → 11 套，两只一共 20 → 22 套。都不是节日限定（`outfits.json` 只有 `label`）。线上格式、Firebase / 中转规则都不变：造型名本来就是任意的短字符串（≤ 64，不带 `/`、`..`），服务器不认造型名。
- **老版本收到不认识的造型名**（消息的 `outfit`、presence 的 `outfit`、群成员资料 / presence 的 `outfit`）都已有兜底，不会崩、不会空白：
  - 串门：`OutfitRules.visitorOutfit`（网页 `visitorOutfit`）——本机没有这套就穿该角色的默认造型（`lace`）。
  - 「想 TA」泡泡：`ThinkOutfit.pick`——不认识的造型名退回「TA 最近一条消息的造型 → 默认造型」（第 12 节）。
  - 客厅：Mac `GroupController.restyle`、网页 / Windows `lounge/clips.js lookOf`——只用本机有的造型，没有就画默认造型。
  - 固定的造型 / 「换回上一个」：只在本机保存；装了新版本固定了新造型、再装回老版本时 `OutfitRules.resolvePin` 改成固定默认造型，历史栈里不存在的名字弹出时跳过（第 1 节 `pinnedOutfit` / `outfitHistory`）。
- 也就是说：新版本的噜妹穿着草莓蛋糕裙去老版本那边串门，老版本那边看到的是蕾丝帽（默认造型），对方升级以后就对了。
- 两套都只用自己的衣服（tasks/lessons.md 2026-12-01）：缺的动作和片段（`run` / `wave`、番茄钟专注的读书片段、喝水 / 站起来提醒的片段、表情反应片段）按原来的规则退回本造型自己的 idle / happy / react / quiet，不会中途换衣服；合体动画和天气片段照旧（和其他造型一样，是允许的例外）。对照表（预览图和处理细节在本地 `design/outfits-v2/build/README.md`）：

  | 场合 | 草莓蛋糕裙 `strawberry`（`costume_lumei_strawberry_*`，`tools/make_strawberry_sources.py` 从 `lumei_more_07` 切出） | 香芋紫背带裙 `lilac` |
  |---|---|---|
  | idle / 停留姿势 | `idle_01`（第 31–52 帧来回播） | `lumei_clap_01` 第 3–34 帧 |
  | quiet | `idle_01` 第 10 帧 | `lumei_clap_01` 第 9 帧 |
  | react | `react_01`（捧手咯咯笑） | `lumei_dance_01` 第 15–27 帧 |
  | happy | `happy_01`（大笑挥手） | `lumei_dance_02` 第 19–36 帧 |
  | sleep | `fidget_01` 第 22 帧（闭眼）呼吸 | `lumei_dance_01` 第 18 帧（闭眼）呼吸 |
  | 小动作 | `fidget_01`、`fidget_02` | `lumei_dance_01` 第 1–39 帧、`lumei_dance_02` 第 0–18 帧 |
  | run / wave | 自己的 idle + 颠着走 / happy | 同左 |
  | 单击搞笑片段、表情反应片段、喝水 / 站起来 / 休息 / 眼药水 | 没有（都只画了默认造型）→ react / happy | 同左 |
  | 番茄钟专注 | quiet 静止帧 | 同左 |
  | 客厅 | 走 = idle，拖 = react，跳 = happy，挥手 = react，困了 = sleep，嘘 / 专注 = quiet | 同左 |
- `assets/cutout_fixes.json` 新选项 `"padTop": N`（`tools/build_sprites.py`）：抠图裁好以后在上面加 N 行透明，草莓蛋糕裙的原片取景顶满画面，不加的话在 App 里比别的套大一圈（App 把待机画布画成 170 pt 高）。只影响打包时生成的帧。
- 网页 / Windows：`web/assets/manifest.json` 的 `characters.lumei.order` / `outfits` 多了两项，字段不变（第 20 节：manifest 的字段只能加）；老的网页缓存里的旧 manifest 没有这两套，同样走上面的兜底。没有新的本地设置键。

## 32. 试玩造型（`"trial": true`）：只在「选择造型 → 试玩造型」里，不参加自动换装（v0.28 评审分支）

- 25 套待评审的造型（噜妹 5 套：`dotdress` `pinkbear` `knitset` `tutu` `sunhat`；噜噜 20 套：`knitset` `frogcap` `ninja` `redcoat` `leafhood` `nightcap` `crayfish` `stitch` `bunnyhat` `bearwings` `snowscarf` `dino` `hula` `watermelon` `fairy` `robe` `crocbox` `army` `cowboy` `santa`）在 `assets/sprites.json` 里标了 `"trial": true`，原样写进 `Resources/Sprites/<角色>/outfits.json` 和 `web/assets/manifest.json` 的 `characters.<角色>.outfits.<id>.trial`（第 20 节：只加字段）。排在正式造型后面；正式造型还是噜噜 11 + 噜妹 11。
- 新版本的规则（Mac `SpriteCatalog.trials` / `regularOutfits`、`OutfitChoice.list(trials:)`；网页 / Windows / Android `core/outfits.js regularOutfits`、`choices(..., trials)`、`ui/outfits.js outfitMenu`）：
  - 「选择造型」里正式造型照旧，试玩的放在最后一个子菜单「试玩造型」里，随时能选（`santa` 虽然标了 `christmas`，在试玩菜单里不受季节限制）。
  - 启动时的造型、每 30 分钟自动换装、「换个造型」**只从正式造型里挑**，所以用户不会被自动换成试玩造型；圣诞节优先也只给 `xmastree`。手动选了试玩造型、没固定的话，下一次自动换装会换回正式造型；固定了就一直穿着（和固定别的造型一样）。
  - 群设置 / 网页客厅的造型下拉框：试玩的排在最后，名字后面加「（试玩）」。网页「单人设置」里不列试玩造型（和节日限定一样）。
- 老版本：不认识 `trial` 字段（`OutfitIndex` 只读 `season` / `label`），会把试玩造型当普通造型（菜单里混在一起、参加自动换装）——只有装了这个评审分支打包的 App 才有这些造型，所以不影响线上用户。对方是老版本、我穿试玩造型串门：老版本没有这套 → 默认造型（第 31 节的兜底）。
- 正式上线某一套 = 在 `assets/sprites.json` 里去掉它的 `"trial": true` 重新打包；不要的 = 删掉条目（造型名已经发出过就**不能复用**）。
- **发版时（第 33 节）**：评审完，`stitch`、`cowboy` 删掉，其余 23 套都去掉了 `"trial": true`，所以发出去的 App / 网页里**没有试玩造型**；试玩造型的代码留着（没有试玩造型时「试玩造型」子菜单不出现），以后再有待评审的造型照这一节的规则走。

## 33. 23 套新造型转正，删掉星际宝贝和牛仔（v0.28）

- 评审结果（主人定的）：噜噜 `stitch`（星际宝贝连体衣，像迪士尼的史迪奇，有版权风险）和 `cowboy`（牛仔，素材不完整）**删掉**——`assets/sprites.json` 条目、只有它们用的源 GIF（`costume_lulu_stitch_idle_01`、`costume_lulu_cowboy_01` / `_02`）、`SOURCES.txt` 行、`cutout_fixes.json` 条目、生成的 `Resources/` 片段和网页精灵图都没了。这两个名字**永远不要复用**（评审分支打包的 App 发出过）。
- 其余 23 套去掉 `"trial": true`，成了普通造型：进「选择造型」的普通列表、启动时的造型、每 30 分钟自动换装和「换个造型」，和别的造型一样。排在原来的造型后面，大致按评审分数从好到差：
  - 噜噜（11 → 29）：`frogcap` `leafhood` `bearwings` `robe` `knitset` `redcoat` `nightcap` `dino` `hula` `crayfish` `fairy` `ninja` `bunnyhat` `snowscarf` `watermelon` `crocbox` `army` `santa`
  - 噜妹（11 → 16）：`dotdress` `pinkbear` `knitset` `tutu` `sunhat`
  - 一共 45 套（第 31 节的 `strawberry` / `lilac` 算在噜妹的 11 套里）。
- `santa`（圣诞老人）保留 `"season": "christmas"`：现在和圣诞树一样是「节日限定」，只在 12 月能选、参加自动换装（当季权重 4，和圣诞树一样）；12 月启动时的造型还是圣诞树（排在前面的当季造型优先）。
- 线上格式、Firebase / 中转规则都不变（造型名是任意短字符串，服务器不认造型名）；`outfits.json` / manifest 只是多了条目、少了 `trial` 字段。
- **老版本收到不认识的造型名**（我穿着 `frogcap` 串门、发消息、群里的 presence）：第 31 节的兜底照旧——串门 `OutfitRules.visitorOutfit` / 网页 `visitorOutfit` 退回该角色的默认造型，「想 TA」泡泡 `ThinkOutfit.pick` 退回最近一条消息的造型 → 默认造型，客厅 Mac `GroupController.restyle`、网页 / Windows `lounge/clips.js lookOf` 只用本机有的造型。不会崩、不会空白，对方升级以后就对了。
- 装过评审分支（有试玩造型）的 App 再装正式版：固定的是 `stitch` / `cowboy` 的话，`OutfitRules.resolvePin` 改成固定第一套能穿的造型；「换回上一个」历史里的这两个名字弹出时跳过（第 1 节）。

## 34. 自定义提醒（PR #5，Mac）

> v0.30 起不再「只在这台 Mac」：配对时在我的几台设备间同步，规则也改了一处（按间隔改成固定节拍）。见第 41 节；下面是 v0.29 的原样记录。

- **新本地键 `customReminders`**（第 1 节表格）：只存在这台 Mac 的这个 profile 里，**不写 Firebase / 中转，不同步到网页版、Windows、我的其他设备**。老版本不认识这个键、不读不写，降级再升级后提醒还在。
- 解码是整个数组一起：以后给 `schedule` 加新的方式（新的 case）时，老版本会把整个数组读成空——但它不会写这个键，所以数据不会丢；新版本自己要能读老的两种。
- 新的 `HousekeepingTask.customReminders`（wall clock）只是 app 内部的计时挂点，不涉及数据格式。
- 规则（`CustomReminder`，LuluCore）：按间隔 = 从启用 / 上次提醒起每 N 分钟（1…10080）；每天定时 = 本机当前时区的几个时间点（最多 24 个），夏令时跳过的时间在跳过后的第一刻提醒，重复的一小时只提醒一次。漏掉的合成一次；最近一次漏掉的超过 2 小时（`catchUp`，和眼药水一样）就不补，安静地接着排。「等会儿」= 10 分钟后再提醒（`--demo-snooze-delay S` 改成 S 秒，测试用）。名称最多 40 个字，最多 20 条。
- 和喝水 / 站立 / 眼药水一样：勿扰、专注时照常提醒；桌宠藏起来或全屏时等它回来。

## 36. Android 版（android/，v1 原型，侧载 APK）

不改任何线上格式、规则或路径。它和 Windows 一样就是网页版：APK 里带着 `web/`（`WebViewAssetLoader` 从
`https://appassets.androidplatform.net/` 提供，源固定，所以 localStorage / IndexedDB 一直在），和网页版走同一套 E2E、同一条中转
WebSocket（v0.27 §30，55 秒保活和退避都是网页版自己的代码）、自己的 Firebase 也一样。

- **配对**：设备 id 照旧 `web-…`（`web/js/ui/store.js`），presence / 设备表 / 让座规则和网页版完全一样。故意不用 `and-`：Mac 的
  「座位冲突」只放过 `web-` 开头的设备（`SeatClash`，`LuluCoreTests`「only the exact web- prefix is exempt」），网页版 `seat.js` 也只
  认 `web-`；换前缀会让 Mac 以为座位上来了另一台 Mac。所以 Android 在配对里就是一台「网页」：遇到在线的 Mac 让座，角色 / 模式 / 城市
  照抄座位上的（v1 没有 Windows 那样「没有 Mac 时自己设置身份」的替身，见 android/README.md 的「还没做」）。
- **群**：设备 id 是 `and-…`（`groupDeviceId`，桥上的 `groupDevicePrefix`；Windows 是 `win-`）。群的「谁来写我的位置」规则只看是不是
  `web-` 开头（`isDesktopDevice`，Mac `GroupSeat` 同一条），所以 **Android 在群里算桌面端**，和 Mac / Windows 一样：正在用的那台说了算；
  都没在用时，Android 会从一个没在用的网页标签手里接过来（它常驻后台，像家里的电脑）。理由：前台服务让它一直在线、有悬浮的宠物；
  手机网页标签则常被系统冻结。`web/tests/android.test.mjs` 钉住这几条。
- **悬浮窗**里跑的是 `index.html?window=pet`（网页版的「桌宠小窗」，`web/js/ui/petpopup.js` 的锁 `lulupet-petwindow`）：它开着时 App 里的页面停在
  parked 页，所以同一台手机上永远只有一份网页在连。
- **通知**走原生（`luluDesktop.notify`，字段和 Windows 一样）；按钮和点击照样回到网页的 `notify.onAction`。划掉自己的提醒 =
  `close`（和浏览器的 Service Worker 一样）。
- 没有 Web Push（没有 FCM）：后台靠前台服务「噜噜在线中」一直连着。
- **v2（开机自启、电池白名单）**：线上格式、规则都不变，只多了 App 自己的 SharedPreferences `lulu` 键：`autostart`（没写过 = 跟着
  `overlayWanted`，第一次打开悬浮窗时写成 true）、`configured`（开机时网页还没跑，靠它判断配没配过；v1 没有这个键，升级上来时从
  `offeredOverlay` / `overlayWanted` 推断）、`askedBattery`（电池白名单的提示只问一次）。装回 v1：这些键没人读，v1 照旧（没有开机自启）。
  从 v1 覆盖安装（同一把签名钥匙）：配对、聊天记录、悬浮窗设置都在，`MY_PACKAGE_REPLACED` 让悬浮窗当场回来（实测，见 design/android-v2）。
- **实验版发布（v0.29）**：GitHub release 附 `LuluPet-Android.apk`（固定的名字，`scripts/android_build.sh`；versionCode = 主×10000 + 次×100 + 修订，
  只增不减）。发布签名就是 v1 / v2 测试版用的那一把（备份在仓库外 `~/LuluPet-keys/android/`），所以测试版能直接覆盖安装。
  新版本提醒（`UpdateCheck.kt`）只多了 SharedPreferences `lulu` 的 `updateLatest`（查到的最新版本；不比装着的新就不显示）、`updateNotified`
  （弹过通知的版本）；只读 GitHub 的 `releases/latest`，不碰中转、Firebase 和线上格式。装回老版本：这两个键没人读。

## 37. Windows / Linux 一键更新（v0.29）

（编号跳过 35：iOS 分支已经占了 §35；§36 是 Android。）

- **新的 release 资产（发版约定，冻结）**：每个附带的 Windows 安装包 / Linux 包旁边多一个 **`<文件名>.sig`**（`LuluPet-Windows-Setup-x64.exe.sig`、`LuluPet-Windows-Setup-arm64.exe.sig`、`LuluPet-Linux-{x64,arm64}.{AppImage,deb,rpm}.sig`，.rpm 是 v0.29.0 之后加的）：该文件原始字节的 Ed25519 签名，base64 文本，和 `LuluPet.zip.sig` 同一把钥匙、同一个 `scripts/update_signing_key.sh sign`（`scripts/release.sh` 的 `sign_installers`）。安装包的文件名也冻结：客户端按名字找 `LuluPet-Windows-Setup-<arch>.exe` / `LuluPet-Linux-<arch>.AppImage`。
- 客户端（`windows/update-check.js`，公钥 `windows/update-key.js` = `UpdateKey.swift`）：没有 `.sig`、签名不对 → 不运行，提示后留「去下载」。下载地址白名单、`--update-feed` 只认 https / 本机 http，和 §10 的 Mac 规则一样。
- **v0.28.x 及以前的 Windows / Linux 客户端没有一键更新**（只有「去下载」），也不认识 `.sig`：它们照旧只看 `tag_name`，多出来的资产不影响。从它们升级要手动装一次 v0.29+。
- 数据：没有新的远端字段。`desktop-prefs.json` 里沿用 v0.2x 的 `updateNotified`（已经提醒过的版本）。安装包只换安装文件夹里的程序，`%APPDATA%\LuluPet-Windows`（Linux：`~/.config/lulupet`）不动；开机启动项指着同一个 exe，不变。
- 静默安装用 electron-builder 的 `--updated`：旧版本的卸载程序带 `--updated` 运行（不问删数据、不删开机启动项和桌面快捷方式，`installer.nsh` customUnInstall 的 `${isUpdated}`），和手动覆盖安装一样。

## 38. 噜噜中转的每日汇总统计和「意见反馈」收件箱（中转，§38）

- **只改中转**（`relay/core/stats.js`、`relay/core/feedback.js`、Worker、Node 版）；客户端一个字节都没变，线上格式（路径、信封、帧）
  没变，老客户端、新客户端、自己的 Firebase 都不受影响。反馈的客户端界面另做，按这里的接口。
- **默认关闭**：Worker 要有 `STATS` 绑定 + `STATS_TOKEN` 密钥，Node 版要 `--stats-token-file`。没装令牌时和以前完全一样
  （`/_relay/stats`、`/_relay/feedback` 是普通 404）。
- **Cloudflare 迁移**：`wrangler.toml` 新增 Durable Object 绑定 `STATS`（类 `RelayStats`）和迁移 `tag = "v2"`、
  `new_sqlite_classes = ["RelayStats"]`。只是新增一个类，`PairRelay`（v1）和所有房间的数据不动；回滚到老代码时 v2 的类还在配置里
  会报错——回滚要用同一份带 v2 的 wrangler.toml，并保留 `RelayStats` 的导出（或者加一条 `deleted_classes` 迁移，那会删掉统计和反馈）。
- **记什么**（详见 relay/README.md「统计与意见反馈」）：北京时间每天每小时的请求 / 帧次数，按房间类型、客户端（User-Agent 里的平台
  + 版本）、做什么（读 / 写 / 订阅 × 哪一区）、结果（2xx / 4xx / 429 各类 / 5xx）、国家（两个字母）。日活设备、活跃房间用
  「当天随机盐的 HMAC」去重：盐和哈希两天后删，只留数字；计数留 90 天。不记内容、不记 IP、统计库里没有任何原始 id。
- **socket 附件多了 `st`**（客户端标签、国家、按小时的帧计数、最多 4 个设备 id；≤ 约 2 KB，攒满就发掉）。老对象里已经开着的 socket
  没有 `st`：照常工作，只是第一帧时才建（客户端标签记为 `other`）。presence 留在附件里的上限（`MAX_HELD_STATE` 12 KB）照旧，`st`
  占用的那点空间可能让极少数替很多座位写的 socket 更早改为直接写 SQLite（行为本来就允许）。
- **反馈**：`POST /_relay/feedback`（CORS 任何来源）→ 201 / 400 / 413 / 429；同一发送者每小时 ≤ 5 条（发送者 = HMAC(当天盐, IP 的
  哈希)，只留两个小时），全中转每天 ≤ 500 条；存正文、可选的联系方式、平台、版本、国家，180 天删；`GET` / `DELETE` 要统计令牌。
- **费用**：每天 50 万请求时约 ≤ 2.5 万个额外 DO 请求、约 3 万行写入（Workers Paid：≤ $0.11 / 月，行数在含量以内），Worker
  请求不增加。
- **修了**（来自 fix-relay-429 分支）：`worker/src/index.js` 导出了常量 `THROTTLE_MEMO_MS`，workerd 拒绝启动（本地 `wrangler dev`
  直接失败，部署也会失败）。常量和每个 isolate 的状态挪到 `worker/src/isolate.js`；主模块只导出函数和类。
- 测试：`relay/test/stats.test.mjs`、`feedback.test.mjs`、`report.test.mjs`；`npm run test:worker` 在 `wrangler dev --local` 上跑统计和
  反馈的一条完整路径。
- **v0.29.1 补充：客户端自己报平台 + 版本（只为统计）**。第一天的统计里有 10 台设备是 `other`、Mac 只有 build 号，所以：
  - Mac 发往噜噜中转（有 socket 池的房间）的 REST、SSE 和 WebSocket 升级请求带一个头 `X-LuluPet-Client: mac/0.29.1`
    （`Sources/LuluSync/RelayClientTag.swift`；不是浏览器，不会多出预检）。发往自己的 Firebase 的请求不带。
  - 网页 / Windows / Linux / 安卓打开 WebSocket 时在地址后面加 `?c=<平台>-<版本>`（`web/js/net/relay-socket.js` `withClientTag`：
    windows / linux / android / ios 来自 `window.luluDesktop`，网页来自 version.json，还不知道版本时不加）。**REST 请求不加任何东西**：
    浏览器里自定义头会让每个请求多一个 CORS 预检，查询参数也不必（现在几乎所有请求都走 socket）。
  - 只有平台和版本（`^(mac|windows|linux|android|ios|web)[-/]\d+\.\d+\.\d+$`，别的一律不认），不是设备、配对或人的标识。
  - 中转（`clientOfRequest`）：有合法的标签就用它（「mac 0.29.1」「web mobile 0.29.1」…），否则照旧看 User-Agent；以前的 `other`
    细分成 `bot`、`script <curl|node|python|…>`、`unknown cfnetwork`、`unknown empty`、`unknown`。**兼容**：中转本来就不认识的查询参数
    一律忽略（`parseQuery`），所以新客户端连还没部署这次改动的中转、老客户端连新中转都和以前一样；Firebase 不受影响（不带）。
  - 同一版本的 Mac 小工具同步（眼药水 `tools/<座位>/eyedrops`）改走房间的 `exchange`：在噜噜中转上就是走 socket（以前每次都是
    REST：每台 Mac 每小时约 6 个 Worker + 6 个 DO 请求 → 6 个帧 = 0.3 个 DO 请求）。路径、封装、内容一个字节都没变。
  - Worker 把它认出来的客户端标签放进转给 Durable Object 的升级请求（`x-relay-client`，和 `x-relay-ip` 一样会覆盖客户端自己发的），
    socket 的帧按它记；没有标签的 socket（统计开启前就连着的）记为 `unknown socket`（以前混在 `other` 里）。

## 39. 造型衣橱：outfits.json 的 `since`、`outfitRotationExclude`、`Resources/OutfitThumbs`（Mac v0.30）

- **outfits.json 多一个字段 `since`**（这套造型是哪个版本加的，比如 `"0.28"`）：`assets/sprites.json` 里写，`tools/build_sprites.py`
  原样抄进 `Resources/Sprites/<角色>/outfits.json`（只加字段，第 20 节）。现在 v0.28 加的 25 套（噜噜 18、噜妹 7）标了 `"0.28"`。
  造型衣橱给「`since` 最新的那一批」打「新」（`Wardrobe.newestSince`，按版本号比，不按字符串）；下次加造型标新的版本号，「新」自动挪过去。
  老版本的 `OutfitIndex` 只读 `season` / `label` / `trial`，不受影响。网页的 `tools/build_web_assets.py` 也把 `since` 抄进
  `web/assets/manifest.json` 的 `characters.<c>.outfits.<o>.since`（没有就不写；只加字段，别的素材一个字节都不变），网页衣橱用同样的
  「`since` 最新的那一批 = 新」（`web/js/core/wardrobe.js` `newestSince`，按版本号比）。网页第一版衣橱按「上次打开衣橱以后新加的」
  打「新」，记在本机 `lulupet.outfitSeen`；现在不用了，启动时删掉这个键。
- **新的偏好键 `outfitRotationExclude`**（每个 profile 一份，`{角色: [造型名]}`，排好序；空了就删掉这个角色）：造型衣橱里「不想自动换到它」。
  自动换装、「换个造型」/「随机换一套」、启动时（没固定时）的造型都从 `OutfitRules.rotationPool(regularOutfits, excluding:)` 里挑；
  全部都排除 = 不排除。手动点、固定、TA 来串门穿的造型都不受影响。已经不存在的造型名留在里面也没事。老版本不认这个键，照旧全部轮换。
  网页 / Windows / Linux / 安卓也一样：本机 `lulupet.outfitRotationExclude`（同样的 `{角色: [造型名]}`、排好序、空了删掉这个角色，
  一个角色都没有了就删掉整个键），`web/js/ui/outfits.js` 的自动换装、「换个造型」/「随机换一套」和打开时的造型都从
  `rotationPool`（`web/js/core/outfits.js`）里挑；试玩造型不能标。家里的 Mac 占着座位时网页衣橱只能看，这个也改不了（造型听 Mac 的）。
  不跨设备同步（Mac 的偏好也是每台 Mac 各自的）。
- **「自动换装（每 30 分钟）」开关没有新键**：开 = 没有固定（`pinnedOutfit` 里没有这个角色），关 = 固定现在穿的这套。所以和 🍊「固定这套造型」
  永远一致。
- **缩略图 `Resources/OutfitThumbs/<角色>/<造型>.png`** + `thumbs.json`（`{造型: {"w", "h"}}`）：`tools/build_outfit_thumbs.py` 从已经打好的
  idle 片段第一帧做（裁到不透明的部分，160 px 高、最宽 200 px，透明底，256 色 PNG，共约 340 KB）；`build_sprites.py` 最后会调用它，
  单独跑也行（只读 Resources，不碰 GIF，`Resources/Clips` 一个字节都不变）。缺了某张缩略图时 App 退回到解 idle 第一帧。
- 🍊 →「选择造型」子菜单最上面多了「打开造型衣橱…」和一条分隔线，下面的造型列表和「试玩造型」子菜单不变（日志里的
  `outfit menu: 选择造型: …` 只列造型行，格式不变）。

## 40. 噜噜中转发网页推送（Web Push，v0.30）

- **新东西都是"加"的**：线上格式（信封、presence、socket 帧、`push/<seat>/<id>`、`devices/<seat>/<id>` 的路径和字段）没有改名、
  没有删字段。自己的 Firebase 的推送路径（`functions/`、`web/js/net/vapid.js` 的公钥）一个字节都没变。
- **中转**（`relay/core/push.js`、`relay/core/webpush.js`）：一条**新**消息（这次写入才出现的 key；同一条重发不算）写进托管配对后，
  按明文的推送提示 `p`（`m` / `r` / `a`；`0` 或没有 = 不推）、收件座位的 `push` / `presence`（`lastSeen` / `device` / `q`）/
  `devices` 判断推给哪些订阅——规则就是 `functions/src/rules.js` 的 `whereIs` / `shouldSend` / `messageTargets`（§18 的路由矩阵），
  勿扰 / 专注改看 `q`（有 `q` 且 `q == 0` 或 `q > 现在` = 安静 → 静音推送，`prefs.dnd == "skip"` 时不推）。群和 compat 模式不推；
  没有眼药水推送（眼药水的时间表是密文）。`ts` 早于 6 小时不推。
- **推送内容**（`sw.js` 读）：`{v: 1, kind: "sealed", key, tag: "msg-<key>", p, title, body, sealed?, silent?}`。`sealed` = 消息信封
  原样（中转读不了）；`title` / `body` 是不含内容的备用文字（`m`「TA 给你发了一条消息」、`r`「TA 给你发了一个提醒」、
  `a`「TA 回复了你的提醒」）。整个负载超过一条推送能装的 3993 字节时去掉 `sealed`。不带路由 id、配对码。
  老的 `sw.js`（没更新的网页）收到 `kind: "sealed"` 会当成 `message` 显示备用文字——不会崩、不会漏通知。
- **网页**：`sw.js` 从 IndexedDB `lulupet-push` / `keys` / `pair` = `{routingId, key}` 取**不可导出的** AES-GCM `CryptoKey`
  （`web/js/net/push-keys.js`，开推送 / 每次启动 `refresh()` 时写，关推送或订阅丢了时删），按 §23 的 AAD 解开，再用和
  `functions/src/rules.js` `messagePush` 一样的文案显示（`web/tests/push.test.mjs` 对照）。解不开 → 备用文字。
  订阅记录在托管配对里**不写** `ua`、`tz`，`prefs.eyedrops` 恒为 false。中转的 VAPID 公钥从 `GET <中转>/_relay/push/key`
  取（`{publicKey}`，网页缓存一天；404 = 这个中转不发推送，设置里显示「推送服务还没开通」）——不是 `vapid.js` 里自己 Firebase 那把，
  所以同一个浏览器从自己的 Firebase 换到中转时 `enable()` 会按新公钥重新订阅（已有的「公钥不同就退订重订」逻辑）。
- **中转的订阅规则（hosted 模式，更严）**：`push/<seat>/<id>` 只能有 `endpoint` / `keys{p256dh, auth}` / `device` / `phone` / `tz` /
  `at` / `key` / `prefs` / `vis`；`p256dh` 87 个 base64url 字符、`auth` 22 个；**`endpoint` 只能是浏览器推送服务的 https 地址**
  （`fcm.googleapis.com`、`*.push.apple.com`、`*.push.services.mozilla.com`、`*.notify.windows.com`，不带端口和用户名）——中转会向这个地址
  发请求，别的地址一律 403。每座位 ≤ 8 个订阅（没变）。中转上以前没有任何客户端写过订阅（托管版之前不推送），所以不影响已有数据。
- **设备使用记录**：托管配对里网页现在也写 `devices/<seat>/<deviceId>`，但**只在这个座位有推送订阅时**（10 分钟查一次
  `push/<seat>?shallow=true`，开 / 关推送时马上再查）；Mac 的托管配对从一开始就是这个规则（`PairChannel.activityDeviceAllowed`）。
- **退订**：推送服务回 404 / 410 → 中转用一次内部 `PATCH push/<seat>` 删掉那条订阅（流 / socket 会看到删除）。其他错误只计数。
- **合并**：同一个订阅 30 秒内只推一条 `m` / `a`（`r` 每条都推）。记在房间对象的内存里（对象被回收就忘了：最多多推一条），没有定时器、
  不写存储。
- **统计**（§38 开着时）：每条推出去的消息一批计数，`pairs|relay|push.<fcm|apple|mozilla|wns|other>|<2xx|gone|429|4xx|5xx>` 和
  `push.coalesced|skip`；`scripts/relay_daily_report.mjs` 单独列「网页推送」，不算进请求数和计费估算。
- **部署**（作者）：`scripts/relay_push_setup.sh` 生成 `~/LuluPet-keys/relay-vapid.json`（600）并打印三条
  `wrangler secret put VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT`；装上、部署后中转才推送。没装 = 和以前一样
  （`/_relay/push/key` 404，网页不显示开关）。`wrangler.toml` 不用改（没有新绑定、没有迁移）。回滚到老代码：订阅记录留在中转上
  但没人用，无害；新网页拿不到公钥时不提供开关。
- **费用（Workers Paid）**：每条推送 = 房间对象里一次出站 `fetch`（不是 Worker / DO 请求）+ 约 1–2 ms CPU（ECDH + HKDF + AES-GCM；
  VAPID 签名每个推送服务每 11 小时一次）+ 等推送服务回话的墙钟时间（约 0.1–0.3 s，对象本来就因为这次写入醒着）。按每天 1 万条推送：
  约 30 万条 / 月 × 0.128 GB × 0.3 s ≈ 1.2 万 GB-s（含量 40 万 GB-s 以内），统计开着时另加约 30 万个 RelayStats DO 请求（含量
  100 万以内）。超出含量时上限约 $0.2 / 月。另外开了推送的座位多了设备使用记录的写入（每台在用的设备最多每分钟 1 次、空闲时每 5 分钟
  1 次），都在行写入含量以内。
- **不在这次范围**：Windows / Linux / 安卓 App（Electron、WebView 没有 Web Push，它们开着时自己提醒）；iPhone 原生 App（分支
  `worktree-agent-a4b7c36e6b9ec557f`，WKWebView 里没有 Web Push，以后要推送得走 APNs）。
- 测试：`relay/test/push.test.mjs`（RFC 8291 测试向量、VAPID JWT 校验、订阅增删、路由矩阵、合并、404 / 410、勿扰、统计、Node 版对着
  本地假推送服务）、`npm run test:worker`（`wrangler dev --local`：Durable Object 发到本地假推送服务 `PUSH_FAKE_ORIGIN`，解密后用配对钥匙
  打开信封）、`web/tests/push.test.mjs`（托管订阅记录、钥匙存取、`sw.js` 解开 / 退回备用文字、文案和云函数对照、设备记录的开关）。

## 41. 自定义提醒：所有平台 + 在我的设备间同步（v0.30）

网页版 / Windows / Linux / 安卓（都用 `web/`）有了和 Mac 一样的「⏰ 自定义提醒」；配对时同一个人的几台设备共用一份列表，同一次提醒只在一台上出现。
规则在 `web/js/core/custom-reminders.js` 和 LuluCore `CustomReminderRules`（逐条对应），共用向量 `web/tests/vectors/custom-reminders.json`
（`node web/tests/vectors/make-custom-reminders.mjs` 重新生成；`node --test` 和 `LuluCoreTests` 都对它检查）。

- **新路径 `/pairs/{code}/tools/{seat}/reminders`**（只有我的座位的设备读写，TA 的客户端从不读；在 `pairs/$code` 下，Firebase 规则不用改；
  中转的 `tools` 规则本来就接受任意深度的封口叶子）。**线上的时间一律是 Unix 毫秒。**
  - `items/{id}`：一条提醒。`{"v": 1, "title", "schedule": {"kind": "interval", "minutes": 1…10080} | {"kind": "daily", "times": ["HH:mm", …]}（≤ 24 个）,
    "enabled": bool, "anchor": 毫秒, "updatedAt": 毫秒, "device": "<最后改它的设备 id>"}`。删除 = 墓碑 `{"v": 1, "deleted": true, "updatedAt", "device"}`，
    30 天后谁先看到谁删掉（`DELETE items/{id}` 和 `occ/{id}`）。
  - `id` = **小写** UUID（Mac 的 `UUID` 写出去时 `lowercased()`，读的时候 key 一律转小写；不是 UUID 的 key 忽略）。
  - **合并**：每条提醒单独比，`updatedAt` 大的赢；一样大时 `device` 字符串大的赢（确定、两边一致）。墓碑也一样参加。
  - `occ/{id}`：这条提醒**最近一次**的状态（只留一格，覆盖写）。`{"v": 1, "occ": 毫秒（这一次的计划时刻）, "state": "shown" | "done" | "snoozed",
    "device", "at": 毫秒, "until"?: 毫秒（只有 snoozed）}`。
  - 读的时候宽容：标题去空格、超过 40 个字截断；没有 `anchor` = `updatedAt`；`times` 里坏的去掉；**不认识的 `schedule.kind`（以后的新方式）
    整条原样保留、不提醒、不改写，只能删除**（列表里写「新版本的提醒」）；`occ` 里不认识的 `state` = 没有记录。`v` 只是提示，按字段解码。
  - 噜噜中转：每个叶子是封口的 `{n, c}`，绑定在自己的路径上（和眼药水一样，`tools/<座位>/…`），中转看不到标题和时间；挪到别的路径就打不开，读成没有。
    中转 `tools` 节点的上限（原来 64 KB，§42 起 256 KB）：20 条提醒 + 20 格 `occ` 约 13 KB。
- **时间表（两边一样算）**：按间隔 = `anchor + k × N 分钟`（k ≥ 1），`anchor` 在打开 / 改了时间表时设成当时，**晚提醒了一次不会把后面的往后推**
  （v0.29 Mac 是「从上次提醒起再过 N 分钟」；改成固定节拍是为了每台设备算出同一个时刻）。每天定时 = `anchor` 之后各台设备**自己时区**的这些时刻
  （夏令时：跳过的时刻在跳过后的第一刻、重复的一小时只算第一次，`js/core/tz.js` / `LocalClock`）。漏掉的合成最近一次；最近一次已经晚了 2 小时以上就不补。
  「等会儿」= 这一次 10 分钟后再来；新的一次先到就不等了。
- **一台设备提醒（「正在用的那台」）**：到点的设备先读 `occ/{id}`：
  - 已经 `done` → 这次不提醒；`snoozed` 且 `until` 还没到 → 等到那时；
  - 别的设备 `shown` 且 `at` 在 5 分钟内（`CLAIM_MS`）→ 这台不提醒，等那个认领过期再看；
  - 都没有：这台**正在用**（网页：页面在前台或 5 分钟内有输入 / IdleDetector；Mac：键鼠空闲 < 300 秒且桌宠在屏幕上）就写 `shown` 认领并冒泡，
    不在用就 1 分钟后再看。
  - 气泡开着时每分钟读一次：别的设备 `done` / `snoozed` → 收起；记录换成了别的设备（它接手了）→ 收起；这台 3 分钟内有真实输入
    （`devices.js` 的 `ACTIVE_WINDOW_MS`，和推送选设备同一个「在用」）→ 每 4 分钟续一次认领。没人用了就不续，5 分钟后正在用的那台接手。
  - 读失败（断网 / 3 秒超时）→ 按本机显示。两台同时认领时，后写的那条留下，另一台下一分钟收起。
  - 「完成了」/ 关掉气泡 → `done`；「等会儿」→ `snoozed` + `until`。写失败排队重试（30 秒起、最多 5 分钟）。认领写失败不重试。
  - 推送：中转 / 云函数看不到提醒内容，**不推送自定义提醒**；手机要开着噜噜（安卓前台服务一直在）才会响。
- **一个人用（没配对）**：只在本机，不读写网络，到点就提醒（不看在不在用），和 v0.29 Mac 一样。
- **Mac 本地**（第 1 节）：`customReminders` 还是本地缓存（Swift `Date` = 2001 起的秒，写线上时换成 Unix 毫秒）。新增：
  - `customRemindersRun`：`{"<小写 id>": {"handled": 毫秒（这台已经处理过的最近一次）, "snooze"?: {"occ", "until"}}}`；
  - `customRemindersSync`：`{"target"?: "<server>|<数据库地址>|<配对码>|<座位>", "tombstones": {id: {"updatedAt", "device"}}, "unknown": {id: <原样的叶子>},
    "pendingOcc": {id: <occ 叶子>}}`。坏数据 = 空。
  - **迁移**：v0.29 留下的提醒没有 `updatedAt`，读进来时补成现在 + 这台 Mac；第一次和某个配对同步时，本地赢的整条上传（所以老提醒会出现在网页上）。
    换配对 / 座位：本地列表和新的那边重新合并。
  - 降级回 v0.29：老版本照读 `customReminders`（多的键忽略），`anchor` 是很早的起点 → 到点补一次或安静跳过后接着按老规则走；它不同步，也不写
    新的键；再升级回来时按 `updatedAt` 合并，不丢。
- **网页本地键**：`lulupet.customReminders` = `{items: {id: 线上叶子}}`（含墓碑）、`lulupet.customRemindersRun`（同 Mac）、
  `lulupet.customRemindersPending` = `{items: [id], occ: {id: 叶子}}`。
- **通知**：网页 / Windows / 安卓用已有的 `own-remind` 种类，`remind` = `"custom:<id>"`，tag `own-custom:<id>`，按钮 `done`（完成了）/ `later`；
  所以 `sw.js`、`windows/notify.js`、安卓 `Notifier` 都不用改（划掉通知 = 完成了，和 Mac 关掉气泡一样）。
- 测试：`web/tests/custom-reminders.test.mjs`（向量 + 两台设备的控制器）、`custom-reminders.net.test.mjs`（假 Firebase + 中转封口）、
  `LuluCoreTests`（`CustomReminderVectors.swift`、迁移、老格式）；e2e `design/v030-custom-reminders/scripts/e2e.mjs`（Mac 离屏实例 + 网页同一座位，
  中转和假 Firebase 各一遍；`--custom-test-timing` 把 5 分钟 / 4 分钟 / 1 分钟缩成 20 / 16 / 4 秒）。

## 42. 眼药水的旧打卡记录：客户端每天清 30 天前的，中转兜底清 90 天前的、`tools` 上限 256 KB（v0.30）

**问题**：`/pairs/{code}/tools/{seat}/eyedrops/days/<yyyy-MM-dd>/<HHmm>` 从 v0.18 起只增不删（本地镜像只留 14 天，线上从来不删）。
噜噜中转按整个 `tools/{seat}` 节点算大小，原来上限 64 KB；封口后每格打卡约 150 字节，一天 4–8 次 ≈ 0.6–1.2 KB，
两个月左右就满了，之后这个座位在 `tools/{seat}` 下的**每一次**写（眼药水打卡、设置，§41 的自定义提醒）都回 413。
中转 2026-12-08 上线，最早的用户大约 2027 年 2 月初碰到。自己的 Firebase 没有这个上限，但也一直在长。

- **日期 key 是明文**：封口的只是 `days/<日期>/<HHmm>` 下面的叶子 `{n, c}`，`<日期>` 本身是路径上的明文（DESIGN §2.3），
  所以中转不用解密就能按日期删。
- **客户端（Mac、网页 / Windows / Linux / 安卓）**：每天一次（Mac：启动后第一次 step，之后每 24 小时，跟着 10 分钟一次的设置刷新走；
  网页：页面第一次拉设置时，之后 30 分钟一次的拉取里满 24 小时才做，记在 `lulupet.eyedropsPrunedAt`，重新打开页面不会重复），
  先 `GET …/eyedrops/days.json?shallow=true`（只要 key，不下载打卡），再把**本地日期 30 天前那天之前**的日子用一个
  `PATCH …/eyedrops/days.json {"<日期>": null, …}`（每次最多 100 个）删掉。规则 `EyeDrops.staleDays` / `staleDays`（js/core/eyedrops.js），
  共用向量 `web/tests/vectors/eyedrops-prune.json`。我的几台设备谁先跑谁删，重复删无害。本地 14 天的镜像不动；没有任何界面读 14 天以前的日子。
  - 写眼药水时收到 **413**：马上清一次（每小时最多一次），没写成的那条留在 `eyedropsPending`，按原来的退避再试
    （Mac 30 秒起、最多 5 分钟；网页下一次 30 分钟的拉取），不会连着重试；界面写「同步失败，稍后重试」。
  - 噜噜中转上的 shallow 读：网页 `pair-db` 的 `get` 带 `shallow=true` 时不再去开封（返回的只是 key）；Mac 的 `ToolsSync.listDays` 本来就不开封。
- **中转兜底（老客户端不用升级）**：
  - `tools` 每个座位的上限 64 KB → **256 KB**（`relay/core/rules.js` `SIZE.tools`）。
  - 每次写 `tools/{seat}`，中转先把 `eyedrops/days` 下**比中转的 UTC 日期早 90 天以上**的日子删掉，再检查大小（`pruneToolsDays`，
    hosted 和 compat 模式都做；群没有 `tools`）。90 天 × 8 次 × 150 字节 ≈ 110 KB + 提醒 13 KB，离 256 KB 还远，
    所以从不清理的老客户端也一直能写。存储：每对最多两个座位 × 256 KB，跟每对 10 MB 的总上限比可以忽略。
  - **要重新部署中转才对老客户端生效**（`relay/worker` 里 `npx wrangler deploy`）；不部署的话，只有升级到 v0.30 的客户端自己会清。
- **自定义提醒**（§41）：墓碑 30 天后删（`DELETE items/{id}` + `occ/{id}`，Mac `CustomRemindersController.refresh`、网页 `custom-reminders.js`），
  `occ` 每条只有一格、跟着提醒一起删，所以不会一直长；写失败的退避最长 5 分钟，没有紧密重试。
- **降级**：v0.30 及更早的客户端不认识这些，照常只读写当天 / 前一天的 `days/<日期>`；被删的都是它们不会再读的旧日子。
- **自己的 Firebase**：规则不用改（`pairs/$code` 下随便读写），客户端照样每天清；Firebase 没有 64 KB 的上限，清理只是让数据库别一直长。
  云函数（functions/）只读当天和前一天的 `days`，不受影响。
- 测试：`relay/test/rules.test.mjs`（老客户端一年每天 8 次打卡 + 20 条提醒一直 200，节点留约 90 天；shallow 列出 + PATCH null 删除），
  `web/tests/eyedrops.test.mjs`（向量）、`ui.eyedrops.test.mjs`（每天一次、413 马上清且不连着重试）、`net.v2.test.mjs`（假 Firebase 上的线上格式）、
  `eyedrops-prune.net.test.mjs`（Node 中转 hosted：封口树的 key 能列、能删，剩下的照样能开）；`LuluCoreTests` 的 `EyeDropsPruneTests.swift`
  （向量、`listDays` / `deleteDays` 的请求，自己的 Firebase 和中转各一遍）。
