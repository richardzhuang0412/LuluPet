# 噜噜桌宠 Android 版（实验版，侧载安装）

> **实验版**：只在 Android 16 的模拟器（Pixel 类手机）上完整测过，还没在真机上大量测试；国产手机可能会被清后台，见下面「保持在线」。
> 没上应用商店，APK 直接装：[下载 LuluPet-Android.apk](https://github.com/richardzhuang0412/LuluConnect/releases/latest/download/LuluPet-Android.apk)（每次发版附在 GitHub release 上）。
> 比最早的原型多了：**开机自动启动**、**电池优化白名单提示**、小米 / 华为 / 荣耀 / OPPO / vivo / 三星手机的后台设置说明、新版本提醒。
>
> 角色形象、动图和声音的版权归原作者所有，只供个人、非商业使用，详见 [NOTICE.md](../NOTICE.md)。

它把网页版（`web/`）装进一个 App，再加上手机上才有的东西：**噜噜可以浮在别的 App 上面**（像电脑上的桌宠），App 在后台时也一直在线，
TA 的消息、叫你喝水会弹带按钮的通知。和 Mac、Windows、网页版是同一套协议，可以互相配对、在同一个群里。

## 有什么

- **App 里**：和网页版一样——第一次打开选「和 TA 配对」或「一个人用 / 只加群」；传话、记录、客厅、小工具、设置、帮助都在。
- **悬浮的噜噜**（要给「显示在其他应用上层」权限，见下面）：
  - 站在屏幕边上，用别的 App 时也在；TA 的消息、串门、叫你喝水都在它身上冒泡，泡泡里直接点「收到 ❤️ / 喝了 / 等会儿」。
  - **拖着它**挪地方，松手自己贴到左边或右边。
  - **点一下**：它做个动作。**双击**：打开面板（传话 / 记录 / 客厅 / 小工具 / 设置），返回键收起面板。
  - **长按**：菜单（去找 TA、偷看 TA、勿扰、番茄钟、换造型、大小……，最后是「收起」「打开面板」「收回到 App 里」）。
  - **拖到屏幕底部的「收起」圆圈上**：先藏起来（还在线，消息改成通知）；通知栏「噜噜在线中」→「放出来」再出来。
  - 只有宠物和泡泡那一小块会挡住手指，旁边透明的地方照常能点下面的 App。
- **后台一直在线**：常驻通知「噜噜在线中」让连接一直在（App 划掉了也在）。想完全退出：点那条通知上的「退出」。
- **通知**：悬浮的噜噜收起来、或者不用悬浮窗时，TA 的消息、叫你喝水 / 站立会弹通知；喝水那条直接点「马上 / 等会儿」，点通知本身打开传话。
- **开机自动启动**（v2）：重启手机后不用先打开 App，「噜噜在线中」和悬浮的噜噜自己回来、连上；没开悬浮窗的话就在后台连着，消息照样弹通知。
  App 更新完也会自己回来。设置 → 「📱 Android」→「开机自动启动」随时关（第一次打开悬浮窗时默认打开，像 Windows 托盘的那个开关）。
- **一直在线**（v2）：第一次配好 / 打开悬浮窗后问一次「让噜噜一直在线？」，选「去设置」→ 系统问「允许在后台运行 / 忽略电池优化」→「允许」；
  选「以后再说」也行，设置 → 「📱 Android」里有状态（「电池优化：已关闭 ✓」）和按钮。小米、华为等手机还会多一步（见下面）。

## 安装

1. 在手机浏览器里打开上面的下载链接（或者把 `LuluPet-Android.apk` 用微信 / 网盘 / 数据线发到手机上），点开安装。
2. 手机会说「不允许安装未知来源的应用」：按提示点「设置」→ 允许这个来源（只给你用来打开 APK 的那个 App，例如文件管理），返回继续安装。
   部分手机还会弹「风险提示 / 安全检测」，选「继续安装」（APK 没有上架应用商店，也没有花钱的签名，所以会这样提醒）。
3. 打开「噜噜桌宠」：先问能不能发通知（建议允许），然后和网页版一样配对或选「一个人用」。
4. 配好以后会问「让噜噜浮在屏幕上？」→「好呀」→ 解释页面 →「去打开」→ 在系统设置里找到「噜噜桌宠」，打开「显示在其他应用上层」
   （有的手机叫「悬浮窗」「在其他应用上层显示」），返回。噜噜就跑到桌面上了。以后在 App 的 设置 → 「📱 Android」 里随时开关。

**更新**：有新版本时，App 的 设置 →「📱 Android」顶上会出现「有新版本 vX · 去下载」，也会弹一次通知（每个新版本一次）；点了用浏览器下载
新的 `LuluPet-Android.apk`，点开覆盖安装（Android 会让你确认），配对和聊天记录都在。App 每 6 小时问一次 GitHub 最新的版本号，不会自己下载安装。
（发布版都用同一把签名钥匙；要是装的是自己打的包，签名不同，系统会拒绝覆盖，只能先卸载——卸载会清掉手机上的配对和记录，重新配对就行，TA 那边不受影响。）

**保持在线（省电 / 被系统杀掉 / 开机起不来）**：先在 App 的 设置 → 「📱 Android」 里点「让噜噜不受电池优化」→「允许」。
国产手机和三星还有自己的「自启动 / 后台」管理，不设的话开机自启和后台连接都可能被拦；App 认得出是哪家手机，设置里会多一段说明和
「打开 ×× 的后台设置」按钮（打不开那一页就打开「应用信息」）。各家的步骤：

| 手机 | 要做的 |
|---|---|
| 小米 / 红米（MIUI、澎湃 HyperOS） | ① 手机管家 → 应用管理 → 权限 →「自启动管理」里打开「噜噜桌宠」；② 设置 → 应用设置 → 应用管理 → 噜噜桌宠 →「省电策略」选「无限制」；③ 最近任务里下拉噜噜的卡片加锁 |
| 华为 / 荣耀 | 设置 → 电池 →「应用启动管理」→ 噜噜桌宠：关掉「自动管理」（改成手动管理），弹出来的「允许自启动」「允许关联启动」「允许后台活动」都打开 |
| OPPO / 一加 / realme（ColorOS） | 设置 → 应用 → 自启动（或 应用管理 → 噜噜桌宠）打开「允许自启动」；再到 噜噜桌宠 →「耗电管理」打开「允许后台行为」（老版本叫「允许后台运行」） |
| vivo / iQOO | i 管家 → 应用管理 → 权限管理 →「自启动」打开噜噜桌宠；设置 → 电池 →「后台耗电管理」（老版本「后台高耗电」）里允许噜噜桌宠 |
| 三星 | 设置 → 电池 →「后台使用限制」：噜噜桌宠不要在「休眠应用」「深度休眠应用」里，可以加进「从不休眠的应用」；设置 → 应用 → 噜噜桌宠 → 电池 →「不受限制」 |

连接本身很省：没消息时每 55 秒一个很小的心跳。

**悬浮窗不见了？** 系统的「设置」App、密码 / 支付页面会把所有悬浮窗暂时藏起来，离开那个页面就回来了。

## 还没做（已知限制）

- 开机自启只在解锁以后：没做「直接启动」（LOCKED_BOOT_COMPLETED），解锁前配对和聊天记录还读不到，连不上。
  在系统设置里「强行停止」过的 App，系统在下次手动打开之前不会让它开机自启（Android 的规定）；点通知上的「退出」不算。
- 国产手机的「自启动 / 后台」设置页各家每个版本都会改名，App 按已知的页面名一个个试（`OemGuide.kt`），都打不开就打开「应用信息」；
  这些只在单元测试里测过（模拟器是原生 Android），真机还要试。
- 没有 Web Push / FCM：后台全靠前台服务；被系统强行杀掉就收不到，直到再打开 App。
- 配对里 Android 就是一台「网页」：没有 Mac 的座位上，角色 / 模式 / 城市跟着座位名（噜噜座 = 噜噜），不能在手机上自己设
  （Windows 有这个设置，见 [docs/upgrade-compat.md](../docs/upgrade-compat.md) §21、§36）。
- 声音用的是网页版的那套（没有 Mac 原版音效）。
- 「使用当前位置」（天气）没接 Android 的定位权限，城市请用搜索。
- 内存偏大（WebView 渲染进程约 300 MB）：以后可以考虑悬浮窗里只解码当前要播的帧，或者原生画宠物。
- 只在模拟器上测过；真机（尤其国产系统的悬浮窗 / 后台限制）还要试。

---

## 给维护者

### 结构

```
android/
  app/src/main/java/com/lulupet/android/
    MainActivity.kt   App 的界面：App 里的网页；悬浮窗开着时，网页开出来的面板窗口盖在上面
    Engine.kt         进程里的 WebView：app（完整网页版）、pet（悬浮窗，?window=pet）、panel（pet 用 window.open 开的面板）
    WebAssets.kt      从 APK 出 web/（WebViewAssetLoader）；index.html 插上 android.css + android-early.js；overrides；空的 sw.js
    Bridge.kt         window.LuluAndroid（JS 接口）
    PetOverlay.kt     悬浮窗（TYPE_APPLICATION_OVERLAY）：位置大小听网页的，收紧到宠物那一块，收起 / 放出来，「收起」圆圈
    PetMenu.kt        🍊 菜单（悬浮窗里弹系统对话框列表）
    Notifier.kt       网页的通知 → NotificationCompat（按钮 / 划掉 → 网页）
    LuluService.kt    前台服务「噜噜在线中」
    KeepAlive.kt      一直在线：开机自启开关、BootReceiver（开机 / 更新完叫起前台服务）、电池白名单提示（只问一次）、各家手机的设置页
    OemGuide.kt       认手机牌子（Build.MANUFACTURER / BRAND）→ 那家的设置页（按顺序试，最后是应用信息）+ 步骤说明；纯数据，有单元测试
    UpdateCheck.kt    新版本提醒：每 6 小时问 GitHub latest release，比当前新 → 设置里「有新版本 · 去下载」+ 一次通知（浏览器打开 LuluPet-Android.apk）
    DevConfig.kt      只在 debug 版：adb 传本机中转地址（devRelay）、假装是哪家手机（devOem）、新版本提醒的测试地址（devUpdateUrl）
  app/src/test/…/OemGuideTest.kt、UpdateCheckTest.kt   纯 JVM 的单元测试（打包时一起跑）
  renderer/
    android-early.js  在 web/js/app.js 之前跑：把 LuluAndroid 包成 window.luluDesktop；悬浮窗的窗口几何、拖动贴边、收起、
                      双击 / 长按；App 页面在悬浮窗打开时让位；设置页的「📱 Android」一节
    android.css       悬浮窗透明
  overrides.json      按 URL 换掉的网页模块：/js/ui/menu.js → windows/renderer/desktop-menu.js（和 Windows 共用，菜单走原生）
```

**为什么用 WebView 而不是原生画宠物**：宠物、串门、泡泡、客厅、表情动作全在 `web/js/ui/world/*` 里，Android 直接复用（和 Windows
一样不分叉）；悬浮窗里的就是网页版的「桌宠小窗」（`?window=pet`），网页自己的锁（`web/js/ui/petpopup.js`）保证同一时间只有一份网页在连。
代价是内存：模拟器上（悬浮窗开着）App 进程约 100 MB（PSS），WebView 渲染进程约 300 MB（RSS，宠物动画解码后的帧占大头），
比原生画宠物重；v1 接受，见「还没做」。

**几个要点**

- 三个 WebView 同一个源，渲染进程也是同一个：面板窗口是 pet 页面 `window.open("")` 开出来的（`onCreateWindow`），面板元素整块搬进去
  （`web/js/ui/petmode.js`），所以跨窗口的 DOM 节点要用 `nodeType` 判断（`web/js/ui/dom.js` 的 `isNode`）。
- 悬浮窗收紧：android-early.js 每 250 ms 算一次「宠物 + 正在显示的泡泡」的外框（和 Windows 的穿透区同一份选择器），原生把窗口缩成这一块，
  WebView 还是整页大小、往回挪。网页自己的菜单 / 弹窗 / 面板打开时用整页。
- 面板在前台时悬浮窗先藏起来（不挡键盘），网页那边照旧当「看得见」（`forceVisible`），人在面板里就不弹系统通知。
- `document.hidden`：收起时 = true（网页就改弹通知），和 Windows 托盘「隐藏桌宠」一样。
- 渲染进程优先级 `RENDERER_PRIORITY_IMPORTANT`（看不见也不降级），后台靠前台服务（`specialUse`）。实测：App 划掉、后台 4 分钟以上，
  消息照样实时变成通知；中转重启后 10 秒内自己连回来。
- 设备 id、群里的 `and-` 前缀：docs/upgrade-compat.md §36。
- **开机自启**（v2）：`BootReceiver` 收 `BOOT_COMPLETED`（部分国产系统发 `QUICKBOOT_POWERON`）和 `MY_PACKAGE_REPLACED`，开关开着、而且配过对
  （SharedPreferences `lulu`/`configured`，v1 升级上来的从 `offeredOverlay` / `overlayWanted` 推断）就 `startForegroundService(lulu.boot)`。
  这几个广播是 Android 12+「后台不能启动前台服务」的例外，`specialUse` 也不在 Android 15 禁止开机启动的类型里；实测 targetSdk 36、
  Android 16 模拟器：没在电池白名单时系统日志记 `code:BOOT_COMPLETED`，更新完记 `code:PACKAGE_REPLACED`，都放行。
  服务起来后（`LuluService.restore`）：要悬浮且有权限 → 挂悬浮窗（它的网页拿着连接）；否则在后台开 App 的网页（`Engine.ensureBackground`，
  不挂在界面上，`onPause` 让 `document.hidden = true`，消息就走系统通知），打开 App 时同一个网页挂上去。系统把被杀掉的服务重新拉起来
  （START_STICKY，intent 为空）也走同一条路。
- **电池白名单**（v2）：`REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` 权限 + `ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` 系统弹窗（侧载，不管应用商店的规定）；
  没有这个弹窗的系统退到电池优化列表，再退到应用信息。第一次提示的时机：悬浮窗刚打开、或者用户对「让噜噜浮在屏幕上？」说「先不用」之后；
  从 v1 升级、悬浮窗早就开着的人在打开 App 时问。只问一次（`askedBattery`）。是哪家手机就在系统弹窗之后接着说那家的步骤。

### 打包

```sh
scripts/android_build.sh build            # → dist/android/LuluPet-Android.apk（release，发布签名，versionName = VERSION）+ manifest.txt
scripts/android_build.sh build --debug    # → dist/android/LuluPet-Android-debug.apk（可以用 Chrome DevTools 调 WebView；接受 adb 传来的本机中转地址）
scripts/android_build.sh verify X.Y.Z     # dist/android 里是不是 vX.Y.Z、从提交过的代码打的、sha256 没变（scripts/release.sh 用）
scripts/android_build.sh scan [NEEDLES]   # APK 的隐私检查（Firebase 地址、用户目录、邮箱、NEEDLES 里的真实地址 / 配对码）
```

**发版**：先把 VERSION、changelog 改好并提交，再 `scripts/android_build.sh build`，然后 `scripts/release.sh X.Y.Z`——它看到
`dist/android` 里有这个版本、没被改过的 APK，扫一遍隐私，就把 `LuluPet-Android.apk` 附到 GitHub release 上；没有就不附，并说为什么。
（发版脚本会再提交一次 changelog / 文档，但只要 android/、web/、VERSION 没变，APK 就还是这个版本。）
versionCode = 主版本 × 10000 + 次版本 × 100 + 修订号（次版本 / 修订号到 100 时脚本会拒绝，要换算法）。

需要 JDK 17+ 和 Android SDK（platform 36、build-tools 36）。这台 Mac 上已经装好（都在 `~/Library/Android/`，不碰系统目录）：

| 东西 | 位置 |
|---|---|
| JDK（Temurin 21） | `~/Library/Android/jdk-21.0.13.1+2/Contents/Home` |
| Android SDK（cmdline-tools、platform-tools、emulator、platform 36、build-tools 36.0.0、系统镜像 android-36 google_apis arm64） | `~/Library/Android/sdk` |
| Gradle 9.9.4（只用来生成 wrapper；平时用 `android/gradlew`） | `~/Library/Android/gradle-9.9.4` |
| 模拟器 AVD `LuluPet_Pixel`（pixel_7） | `~/.android/avd/LuluPet_Pixel.avd` |

**签名**：发布签名在仓库外面的 `~/LuluPet-keys/android/`（`keystore.properties` + `lulupet-local.jks`，PKCS12，随机密码），
`LULUPET_ANDROID_KEYSTORE=<目录>` 可以换地方。没有它脚本就停下（不会偷偷生成一把新的）：以后的更新要用同一把钥匙签，不然手机拒绝覆盖安装。
**备份这个文件夹，永远不要提交**；要换电脑打包就把它私下拷过去。全新的 App 才用 `scripts/android_build.sh new-key`。
（v1 / v2 测试时的钥匙在 worktree 的 `android/keystore/`，gitignore 掉的；`~/LuluPet-keys/android/` 就是它的备份，两者一样。）

### 在模拟器上测（和 Mac 互通）

```sh
export ANDROID_HOME=~/Library/Android/sdk
$ANDROID_HOME/emulator/emulator -avd LuluPet_Pixel -no-window -no-audio -no-snapshot-save -gpu swiftshader_indirect -port 5584 &
node relay/node/server.mjs --mode hosted --port 18791 --db /tmp/relay.sqlite &      # 本机中转（不要连线上的）
$ANDROID_HOME/platform-tools/adb -s emulator-5584 reverse tcp:18791 tcp:18791        # 模拟器里的 127.0.0.1:18791 = Mac 上的
scripts/android_build.sh build --debug --skip-tests
$ANDROID_HOME/platform-tools/adb -s emulator-5584 install -r dist/android/LuluPet-Android-debug.apk
$ANDROID_HOME/platform-tools/adb -s emulator-5584 shell am start -n com.lulupet.android/.MainActivity --es devRelay http://127.0.0.1:18791
```

（模拟器访问 Mac 本来是 `10.0.2.2`，但网页版的 CSP 和开发开关只认 `127.0.0.1`，所以用 `adb reverse`。）Mac 那一边用
`.build/debug/LuluPet --offscreen --profile tmp-and-… --relay-url http://127.0.0.1:18791`，`defaults write lulupet.tmp-and-… config -data …`
填同一个 `R1-` 配对码；`--auto-send "text:你好@6,remind:water@12"` 让 Mac 发消息，`--group-control` 建群 / 说话。debug 版的 WebView
可以用 Chrome 的 `chrome://inspect`（或 `adb forward tcp:9333 localabstract:webview_devtools_remote_<pid>`）看和执行脚本。

**测开机自启**：`adb reboot`，等 `sys.boot_completed`，重新 `adb reverse`（重启后会丢），`adb logcat | grep -E 'LuluBoot|LuluService'`
看「BOOT_COMPLETED → start service」「restore: overlay=…」；开关关着时是「→ stay off」。模拟器负载高时开机广播可能晚 1–3 分钟才到。
debug 版加 `--es devOem XIAOMI`（`HUAWEI` / `HONOR` / `OPPO` / `VIVO` / `SAMSUNG`，空字符串取消）可以在模拟器上看那家的说明和「打不开就退到应用信息」。
`cd android && ./gradlew testDebugUnitTest` 跑 `OemGuideTest`（`scripts/android_build.sh` 不带 `--skip-tests` 时也会跑）。

`web/tests/android.test.mjs` 检查：网页这边认得 Android 的桥（群里 `and-`、版本行、客厅在标签里），`overrides.json` 的替身导出不变，
android-early.js 依赖的网页细节（手机的媒体查询、桌宠小窗的频道名）没变。
