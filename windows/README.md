# 噜噜桌宠 Windows 桌面端（社区贡献、实验性）

> 这是社区贡献的 Windows 客户端（Electron），还在试用阶段。项目维护者没有 Windows 电脑，只在 Mac 上用自动测试验证过它的同步规则。遇到问题请到 GitHub 提 issue。
>
> 角色形象、动图和声音的版权归原作者所有，只供个人、非商业使用，详见 [NOTICE.md](../NOTICE.md)。

同一份代码也打 Linux 的 .deb / AppImage（Linux 上的差别在 `linux.js`），见 [linux/README.md](../linux/README.md)。

它把仓库里的网页版（`web/`）放进一个透明、无边框、置顶的窗口里，再加上 Mac 版的原版音效（`Resources/Sounds/`）。在同步上它就是网页版，所以能和 Mac、网页版、手机网页互通。

## 有什么

- 透明无边框：噜噜 / 噜妹直接站在桌面上，透明的地方鼠标可以点穿，不挡别的软件。
- 双人功能和网页版一样：传话、表情、串门、叫 TA 喝水 / 站立、勿扰、番茄钟、喝水 / 站立 / 眼药水提醒。
- Windows 上的操作：双击宠物打开传话 / 记录 / 小工具 / 设置面板；右键宠物或托盘 🍊 打开菜单；可以开关原版音效、始终置顶、开机启动。
- **一个人用 / 只加群**：第一次打开选「一个人用 / 只加群（不用配对）」，挑噜噜或噜妹和造型就能用；有朋友的群邀请可以在那一页直接粘贴加入。没有配对时托盘和右键菜单里没有「传话」「去找 TA」「偷看 TA」，面板只有客厅 / 小工具 / 设置；以后想配对在 设置 → 连接 →「和 TA 配对…」。
- 快捷键：`Ctrl + Alt + L` 显示 / 隐藏，`Ctrl + Alt + M` 传话，`Ctrl + Alt + Q` 退出。
- 群和客厅：和朋友（2–8 人）建一个群，大家的宠物在一个带边框的「客厅」窗口里，位置同步，可以一起「开黑集合」。见下面的[群和客厅](#群和客厅)。

## 安装（Windows 10 / 11）

到 [GitHub Releases](https://github.com/richardzhuang0412/LuluConnect/releases/latest) 下载安装包，双击安装。不需要 Node.js、命令行或另外装运行库，也不要管理员权限（只装给当前这个 Windows 用户）。

| 你的电脑 | 下载 |
|---|---|
| 大多数电脑（Intel / AMD） | `LuluPet-Windows-Setup-x64.exe` |
| ARM 电脑（骁龙 Snapdragon 的 Surface、Copilot+ PC 等） | `LuluPet-Windows-Setup-arm64.exe` |

不知道是哪种：「设置 → 系统 → 系统信息」里的「系统类型」写着「基于 x64 的处理器」就选 x64，写「基于 ARM 的处理器」就选 arm64（ARM 电脑装 x64 版也能用，只是慢一点、更费电）。

**第一次打开会看到「Windows 已保护你的电脑」**（蓝色窗口）。这是因为安装包没有花钱买微软认可的代码签名证书，不是病毒提示：

1. 点窗口里的「**更多信息**」；
2. 下面会出现「发布者：未知发布者」和「**仍要运行**」按钮，点「仍要运行」。

（只有第一次安装时会问；浏览器下载时如果提示「不常下载」，选「保留」。）

安装向导：「下一步」→ **选择安装位置** →「安装」→ 装好后可以勾选「现在运行噜噜桌宠」和「在桌面上放一个快捷方式」→「完成」。之后从「开始」菜单（或桌面快捷方式）打开「噜噜桌宠」。

**安装位置**：默认是 `%LOCALAPPDATA%\Programs\LuluPet`（只属于你这个用户，不用管理员权限）。想装到别处（比如 D 盘）在「选择安装位置」页点「浏览」选一个文件夹，路径里有中文、空格都可以：

- 选的文件夹名字里没有 `LuluPet` 时，会在里面再建一个 `LuluPet` 文件夹（比如选 `D:\Apps\噜噜桌宠` → 装在 `D:\Apps\噜噜桌宠\LuluPet`），卸载时只删它，不会动那个文件夹里你自己的东西。
- 因为不要管理员权限，`C:\Program Files` 这类需要管理员权限的文件夹（还有光驱、只读的位置）装不进去：点「安装」后会弹窗说明，再回到选位置那一页，换一个就行。
- 聊天记录、配对信息和设置不在安装文件夹里（在 `%APPDATA%\LuluPet-Windows`），换位置不影响。「开始」菜单、桌面快捷方式和开机启动都指向你选的位置。
- 没有「为所有用户安装」：那要管理员权限（UAC），而且每个 Windows 用户的数据本来就是分开的；一台电脑几个人用，各自装一次即可。

**更新（一键）**：有新版本时，托盘 🍊 菜单、右键桌宠的菜单和「设置」最下面会出现「⬆️ 更新到 vX.Y.Z（一键）」，并弹一次系统通知。点它 → 确认框「现在更新到 vX.Y.Z？大约 1–2 分钟，会自动重新打开」→「现在更新」：自动下载这台电脑对应的安装包（ARM 电脑上装的是 x64 版的话，换成 arm64 版），检查签名，然后在后台装到**原来的位置**（自己选的文件夹也一样），装好自动重新打开。配对、聊天记录、设置和开机启动都保留。从不自己装：不点就只是提醒。

- 安全：只从 GitHub 的发布页下载，并且安装包必须带作者的签名（和 Mac 版一键更新同一把钥匙）；签名对不上、没有签名，就不运行，提示「这次没能自动更新」，可以点「去下载」手动装。
- 菜单里还有一行「去 GitHub 下载 vX.Y.Z 的安装包」：手动更新也照旧——下载新的安装包双击安装即可（覆盖旧版本，数据保留）；「选择安装位置」页会自动填上你上次装的位置，直接点「安装」。这时换一个位置也行：旧位置的程序会被删掉，开机启动和快捷方式跟着改到新位置。
- v0.28.x 及以前的版本还没有一键更新（只有「去下载」），从它们升级要手动装一次；之后的版本都能一键更新。
- 一键更新会关掉这个安装文件夹里所有正在运行的噜噜桌宠，然后只重新打开默认的那个（带 `--profile` 的测试实例要自己再打开）。

**卸载**：「设置 → 应用 → 已安装的应用」里找到「噜噜桌宠」→ 卸载（或「开始」菜单里右键它 → 卸载）。卸载会删掉程序（装在自己选的位置时，那个文件夹空了也一起删）、「开始」菜单和桌面快捷方式、开机启动项，并问你要不要连聊天记录、配对信息和设置一起删除（在 `%APPDATA%\LuluPet-Windows`）；选「否」会保留，以后重新安装还能接着用。

## 从源码运行（开发者）

需要 [Node.js](https://nodejs.org/) 20 或更新（只在安装时用）。

双击 `setup.bat`，或者在终端里：

```powershell
cd windows
npm ci
```

Electron 的版本固定在 `package.json` / `package-lock.json` 里。

**没装「Visual C++ 运行库」的电脑**（新装的 Windows 常见）：Electron 自带的解压工具需要它（`vcruntime140.dll`），`npm ci` 会显示成功，却没有解压出 `node_modules\electron\dist\electron.exe`。`setup.bat` 会发现这种情况，自动用 Windows 自带的 PowerShell 校验（SHA-256，对照 Electron 包里的 `checksums.json`）并解压已经下载好的 Electron（脚本是 `install-electron.ps1`），不需要另外安装运行库。手动 `npm ci` 的话，之后再运行一次：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\install-electron.ps1
```

**国内网络**下载 Electron 很慢或失败时，先设置镜像再安装（`setup.bat` 不会自动换镜像）：

```powershell
# PowerShell
$env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
npm ci
```

（命令提示符 cmd 里用 `set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`，再运行 `setup.bat`。）

### 从源码启动

- 双击 `启动噜噜桌宠.vbs`（没有黑框；可以发送到桌面快捷方式）。第一次启动后，「开始」菜单里也会有「噜噜桌宠」。
- 或在 `windows/` 里运行 `npm start`。
- 本机体验两只宠物（不用 Firebase，需要 Python 3）：双击 `本地双宠体验.bat`。

桌宠在本机 `127.0.0.1:18760` 开一个只给自己用的小服务（只接受本机、只认这个地址）。配对码、数据库地址和聊天记录都按这个地址保存，所以端口是固定的：如果被别的程序占了，桌宠会弹窗说明并退出，不会换端口（换了就像换了一台新电脑，要重新配对）。

## 通知、开机启动

- 从托盘把桌宠藏起来时，TA 的消息会弹 Windows 系统通知；点通知把桌宠叫回来。Windows 的通知上没有网页版的「马上 / 等会儿」按钮，到桌宠上点。
- Windows 只给「开始」菜单里有快捷方式的程序弹通知，所以桌宠每次启动会建好 / 更新「开始」菜单里的「噜噜桌宠」快捷方式。不想要了可以直接删，下次启动会再建。
- 「开机自动启动」（托盘 🍊 菜单）写在注册表 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 的 `LuluPet.Windows` 一项里；旧版本写的 `electron.app.Electron` 那项会在你下次开 / 关这个开关时清掉。

## 配对

第一次打开选「和 TA 配对」（一个人用时：设置 → 连接 →「和 TA 配对…」），连接页第一项是「服务器」，和网页版一样：

- **噜噜中转（推荐）**：作者运行的服务器，不用建 Firebase。一个人点「生成配对码」（`R1-` 开头），复制给 TA，TA 粘贴；各自选座位。消息、表情、城市、造型、心情都在这台电脑上用配对码加密以后才发出去，作者的服务器读不到；它能看到 IP、什么时候在线、什么时候发了消息。设置 → 连接 里可以「删除我们在中转上的数据」。和 Mac 上的噜噜中转是同一个，可以和 Mac 配对。
- **高级：自己的 Firebase**：和以前完全一样，见下面。已经配好的不用改。

本机试中转（开发用）：在仓库根目录跑 `node relay/node/server.mjs --port 18766 --mode hosted`，再用 `--demo-db=http://127.0.0.1:18766 --demo-code=R1-<生成的码> --demo-seat=lulu`（另一只 `lumei`）启动两个 `--profile`。`--demo-code` 是 `R1-` 开头时，`--demo-db` 被当成本地中转地址（只存在 `lulupet.devRelayURL`）。

### 自己的 Firebase

和 Mac 版、网页版用同一个 Firebase：

1. 其中一个人按[帮助页的图文步骤](https://app.richzlulupet.com/help#firebase)（托盘「📖 双人 Firebase 配置教程」也打开它；文字版 [docs/firebase-setup.md](../docs/firebase-setup.md)）建好 Realtime Database，发布规则，复制数据库地址。
2. 第一次打开桌宠时填数据库地址和 24 位配对码（可以在这里生成并复制给对方），再选座位：一个人噜噜座，一个人噜妹座。
3. 如果你在 Mac 上已经用过这个配对，Windows 上选**和 Mac 同一个座位**。

## 群和客厅

和 Mac、网页版一样（[功能介绍](../docs/features.md#群和客厅)），也能和它们在同一个群里：设置 →「群」里建群或粘贴朋友的 `G1-` 邀请加入，噜噜中转和自己的 Firebase 都行，一台电脑可以同时有配对和一个群。
**不用配对**：第一次打开选「一个人用 / 只加群」就行（见上面「有什么」）。

Windows 上客厅是一个**单独的普通窗口**（带边框、不透明，有自己的墙和地板，不是桌面上的透明浮层）：

- 打开：托盘 🍊 或右键宠物 →「🏠 打开客厅」；面板的「🏠 客厅」标签里也有按钮。窗口的位置和大小会记住，跟着「📌 始终置顶」。
- 有人「🎮 开黑集合」时客厅窗口自己弹出来（不抢你正在打字的窗口的焦点）；勿扰 / 专注时、或者前面是全屏程序（游戏、全屏视频、演示）时不弹，托盘菜单上显示「🏠 打开客厅（N 条新消息）」。
- 关掉客厅窗口不影响桌宠和配对；关着时群消息照收，打开就能看到群记录。
- 在群里 Windows 算「家里的电脑」（和 Mac 一样）：同一个人的网页版和这台电脑都开着时，正在用的那台说了算；都没在用时听这台的。

全屏是问 Windows 自己（和它决定要不要弹通知用的是同一个判断），集合来的时候问一次；问不出来就当不是全屏，照常弹出。

## 角色、模式、城市听谁的

规则只看**你自己这个座位**上有没有 Mac（对方用什么设备不影响你）：

| 你的座位上 | 角色 / 模式（情侣 / 朋友）/ 城市 |
|---|---|
| 有 Mac（现在或以前用过） | 跟着 Mac。Mac 在线时 Windows 让座；Mac 不在线时 Windows 接着用 Mac 的设置。在 Mac 上改。Windows 的「设置 → 我」里不显示这几项 |
| 从来没有 Mac | 在 Windows 的「设置 → 我」里自己设置，保存后同步给 TA |
| 刚启动、还没查到 | 先照抄座位上已有的，几秒内查到后再按上面两行 |

所以这些组合都能互通（两个座位、情侣和朋友模式都一样）：

- **Mac ↔ Windows**：各用各的设置。
- **Windows ↔ Windows**（都没有 Mac）：两边都在 Windows 上设置自己的。
- **Windows + 网页版**（同一座位、没有 Mac）：Windows 的设置为准，网页版照抄。
- **同一座位上既有 Mac 又有 Windows**：Mac 的为准，Windows 跟着，不会来回变。

**限制**：同一个座位、没有 Mac、却有两台 Windows 时，只在其中一台上设置身份；两台设置不同会来回改。

「有没有 Mac」是从 Firebase 里已有的数据看出来的（Mac 写的设备 id 不带 `web-`），不需要你做什么。详见 [docs/upgrade-compat.md](../docs/upgrade-compat.md) 第 21 节。
噜噜中转上也一样：设备 id 是加密信封外面的明文字段，所以照样认得出 Mac；中转上一般没有设备表，Mac 不在线又从没在这台 Windows 上出现过时，会先按「还没查到」照抄（第 23 节）。

## 给维护者：替换了哪些网页文件

本地服务按 URL 换掉了三个网页模块（清单在 `overrides.json`）：

| 网页原文件 | Windows 替身 | 作用 |
|---|---|---|
| `web/js/ui/world/sound.js` | `renderer/desktop-sound.js` | 播放 Mac 版原版音效 |
| `web/js/ui/menu.js` | `renderer/desktop-menu.js` | 用 Windows 原生右键菜单 |
| `web/js/core/seat.js` | `renderer/desktop-seat.js` | 上面的身份规则 |

另外 `index.html` 里加了 `renderer/desktop.css` 和 `renderer/desktop-early.js`，`sw.js` 换成一个空的 Service Worker。
CSP 沿用 `web/index.html` 的（`connect-src` 里有噜噜中转的地址和本机 `127.0.0.1` 测试服务器），Windows 不另外放宽。
`web/tests/windows-hosted.test.mjs` 用 Node 版中转（hosted 模式）跑 Windows 替身：身份规则在加密的 presence 上照样成立。

客厅窗口（`main.js` 的 `createLoungeWindow`）加载 `renderer/lounge.html`：它画网页版的客厅视图（`web/js/ui/lounge/view.js`），
通过 BroadcastChannel（`web/js/ui/lounge/port.js`）和主窗口渲染进程里的客厅控制器说话，自己不连中转 / Firebase（它的 CSP 里
`connect-src` 只有 `'self'`），所以全程只有主窗口一个进程和服务器通信。主窗口通过 preload 的 `openLounge({focus})` /
`setLoungeBadge(n)` 让主进程开窗、更新托盘上的未读数。`web/tests/windows-lounge.test.mjs` 在一个假的 `electron` 模块下加载
`main.js`，检查窗口选项（带边框、不透明、沙盒、没有 preload）、IPC 只收本应用页面的、托盘项和未读数。
一个人用（`lulupet.config` 是 `{"server": "solo", …}`）：`desktop-early.js` 每次 `updateTray` 带上 `solo: true`，`main.js` 的
`trayTemplate()` 就不放传话 / 去找 TA / 偷看 TA、不显示 TA 那一行；设置 →「我」不加 Windows 的角色 / 模式 / 城市框（网页自己管角色）。
`web/tests/windows-solo.test.mjs` 检查托盘的两种样子。

`desktop-early.js` 还：

- 让 `document.hidden` 跟着托盘的「隐藏桌宠」走（窗口开了 `backgroundThrottling: false`，Chromium 自己一直报告「可见」）；
- 把 `registration.showNotification`（Electron 不支持 Service Worker 通知）换成普通的 `Notification`；
- 每次页面加载都把窗口形态（首次设置 / 桌宠 / 极简）告诉主进程。

`--demo-db` / `--demo-code` / `--demo-seat` 只在每次启动的第一次页面加载时写入，按网页版的规则检查（`R1-` 开头 = 噜噜中转配对码，`--demo-db` 要是中转地址；否则是 24 位配对码 + Firebase / 本机数据库地址），不合格（比如配对码里有 I、O、0、1）会弹窗并忽略。

`setup.bat`、`本地双宠体验.bat` 必须是 CRLF 换行（LF 换行的批处理在 cmd 里遇到中文会被拆错行），`.gitattributes` 让 git 原样保存。

改这三个网页文件的导出（名字或参数）时，要同步改替身。`web/tests/windows-overrides.test.mjs` 会在导出不一致时失败，并测试上面的身份规则：

```sh
node --test "web/tests/**/*.test.mjs"
```

## 安全

- 窗口里只能打开本应用自己的页面；别的链接交给系统浏览器（只限 http / https）。
- 只给「通知」和「在不在电脑前」（空闲检测，只在本机算）两种权限，只给本应用的页面。
- 渲染进程开了 sandbox 和 contextIsolation，没有 Node 权限。
- 客厅窗口没有 preload（用不到任何桌面能力），也不连任何服务器；新窗口一律不开。

## 给维护者：打包安装包

安装包用 [electron-builder](https://www.electron.build/)（版本锁在 `windows/packaging/package-lock.json`，只装在 `windows/packaging/node_modules`，`--ignore-scripts`）做成 NSIS 安装程序，x64 和 arm64 各一个：

```sh
scripts/windows_installers.sh build    # → dist/windows/LuluPet-Windows-Setup-{x64,arm64}.exe + manifest.txt
```

- 在 Mac 上就能打包（electron-builder 会把 Electron、NSIS 下载到它自己的缓存 `~/Library/Caches/electron*`）；Windows 上用 `.github/workflows/windows-installers.yml`（手动触发，产物是 workflow artifact）。
- 打进去的东西：`app.asar` 里是 `main.js`、`preload.js`、`update-check.js`、`update-key.js`、`overrides.json`、`renderer/`（没有 npm 运行时依赖）；`resources/` 里是 `web/`（去掉 `tests/`、`js/ui/dev/`，和 `scripts/deploy_web.sh` 一样，`version.json` 写成 VERSION）、`Resources/Sounds/`、`VERSION`。`main.js` 在安装版里从 `process.resourcesPath` 找它们，源码运行时从仓库根目录找。
- `appId` 是 `LuluPet.Windows`，和 `main.js` 的 AppUserModelID 一样；安装程序建的「开始」菜单快捷方式带这个 id，所以系统通知照常能弹，`main.js` 启动时看到快捷方式已经对了就不会再改它。
- 安装程序的定制（只装给当前用户、欢迎页、完成页的桌面快捷方式选项、卸载时删开机启动项、问要不要删数据）在 `windows/packaging/installer.nsh`（必须是带 BOM 的 UTF-8）。
- 选择安装位置（`allowToChangeInstallationDirectory: true`）：electron-builder 自己的目录页，覆盖安装时从 `HKCU\Software\<guid>\InstallLocation` 预填；选的路径里没有 `LuluPet` 就在后面加 `\LuluPet`（它的 `instFilesPre`）。`installer.nsh` 加了：
  - 目录页后面一个空白的检查页（`customPageAfterChangeDir` → `luluCheckInstDir`）：试着建文件夹、写一个临时文件再删掉，写不了就弹窗并退回目录页。不能用目录页自己的 LEAVE 回调——中间 electron-builder 的「安装模式」页会先把 `MUI_PAGE_CUSTOMFUNCTION_LEAVE` 用掉；不查的话，写不进去的文件夹（`C:\Program Files`）要到解压时反复失败，最后弹一个看不懂的「噜噜桌宠 无法关闭」。多了这一页以后 NSIS 把目录页的按钮写成「下一步」，`.onVerifyInstDir` 把它改回「安装」。
  - `customInstall` → `luluFixMovedInstall`：覆盖安装换了位置时，旧版本带 `--updated` 卸载（不删开机启动项和桌面快捷方式），这里把还指着已经不存在的 exe 的 `HKCU\…\Run\LuluPet.Windows*` 和桌面快捷方式改到新位置。
  - `un.onUninstSuccess`：卸载完（不是覆盖安装）把 `$INSTDIR` 的上一层（用户选的那个文件夹）在空的时候删掉，默认位置的 `Programs` 不碰。
  - `web/tests/windows-installer.test.mjs` 固定这些选择；虚拟机实测见 `design/v0271-win-installdir/`。
- 打包完会检查解开的安装版里没有 Firebase 数据库地址、用户目录路径、邮箱；`scripts/release.sh` 发版时再用真实的数据库地址 / 配对码查一遍，然后把两个安装包附到 GitHub Release（只在 `dist/windows/manifest.txt` 的版本等于这次的 VERSION、而且是从已提交的代码打的时候）。
- 没有代码签名：签名证书（OV 每年约 200–400 美元，或 Azure Trusted Signing 每月约 10 美元但要求公司 / 一定年限的个人身份验证）有了以后，在 `electron-builder.yml` 的 `win` 下配置，SmartScreen 警告会随下载量减少直到消失。
- 一键更新（`windows/update-check.js`，v0.29）不靠代码签名，靠和 Mac 版一样的 Ed25519 签名：
  - `scripts/release.sh` 用发版电脑上的私钥（`~/.config/lulupet/update_signing_key`，`scripts/update_signing_key.sh`）给每个附带的安装包签名，多传一个 `<名字>.sig`（例如 `LuluPet-Windows-Setup-x64.exe.sig`，base64 文本）。公钥编在 `windows/update-key.js`（= `Sources/LuluCore/UpdateKey.swift`，`update_signing_key.sh init` 两个一起改，测试检查两边一样）。
  - 客户端：只认 `https://github.com/richardzhuang0412/LuluConnect/releases/download/…` 和 GitHub 的下载服务器（`release-assets.githubusercontent.com`、`objects.githubusercontent.com`），每一跳跳转都检查；签名在内存里验过，把同样的字节写进一个新的临时文件夹再运行。没有 `.sig`、签名不对 → 不运行。
  - 运行：`安装包 /S --updated --force-run /D=<现在的安装文件夹>`（`/D=` 必须在最后、不加引号，所以用 `windowsVerbatimArguments`），然后自己退出；electron-builder 的安装包在静默 + `--force-run` 时装完会重新打开程序（带 `--updated`）。只在安装版里（安装文件夹里有 `Uninstall LuluPet.exe`）才一键，解压版 / 源码运行只「去下载」。
  - 选哪个安装包：`process.arch` 是 arm64 → arm64；x64 时再看注册表 `HKLM\…\Session Manager\Environment` 的 `PROCESSOR_ARCHITECTURE`，是 `ARM64`（x64 版在 ARM 电脑上模拟运行）→ 换成 arm64，别的都 x64（选错 arm64 在 x64 电脑上打不开，所以只在确定时才选）。
  - 测试：`--update-feed=<URL>`（旧名 `--update-check-url`）换掉 GitHub 的地址，http 只认本机；是本机地址时安装包也可以从本机下，`--update-test-key=<base64 公钥>` 换成测试公钥（真的 GitHub 地址永远用编进去的公钥）。重新打开时这些参数都不带。单元测试 `web/tests/windows-update.test.mjs`，虚拟机实测 `design/v029-win-update/`。
