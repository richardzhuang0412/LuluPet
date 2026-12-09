# 噜噜桌宠 Windows 桌面端（社区贡献、实验性）

> 这是社区贡献的 Windows 客户端（Electron），还在试用阶段。项目维护者没有 Windows 电脑，只在 Mac 上用自动测试验证过它的同步规则。遇到问题请到 GitHub 提 issue。
>
> 角色形象、动图和声音的版权归原作者所有，只供个人、非商业使用，详见 [NOTICE.md](../NOTICE.md)。

它把仓库里的网页版（`web/`）放进一个透明、无边框、置顶的窗口里，再加上 Mac 版的原版音效（`Resources/Sounds/`）。在同步上它就是网页版，所以能和 Mac、网页版、手机网页互通。

## 有什么

- 透明无边框：噜噜 / 噜妹直接站在桌面上，透明的地方鼠标可以点穿，不挡别的软件。
- 双人功能和网页版一样：传话、表情、串门、叫 TA 喝水 / 站立、勿扰、番茄钟、喝水 / 站立 / 眼药水提醒。
- Windows 上的操作：双击宠物打开传话 / 记录 / 小工具 / 设置面板；右键宠物或托盘 🍊 打开菜单；可以开关原版音效、始终置顶、开机启动。
- 快捷键：`Ctrl + Alt + L` 显示 / 隐藏，`Ctrl + Alt + M` 传话，`Ctrl + Alt + Q` 退出。

## 安装（Windows 10 / 11）

到 [GitHub Releases](https://github.com/richardzhuang0412/LuluPet/releases/latest) 下载安装包，双击安装。不需要 Node.js、命令行或另外装运行库，也不要管理员权限（只装给当前这个 Windows 用户）。

| 你的电脑 | 下载 |
|---|---|
| 大多数电脑（Intel / AMD） | `LuluPet-Windows-Setup-x64.exe` |
| ARM 电脑（骁龙 Snapdragon 的 Surface、Copilot+ PC 等） | `LuluPet-Windows-Setup-arm64.exe` |

不知道是哪种：「设置 → 系统 → 系统信息」里的「系统类型」写着「基于 x64 的处理器」就选 x64，写「基于 ARM 的处理器」就选 arm64（ARM 电脑装 x64 版也能用，只是慢一点、更费电）。

**第一次打开会看到「Windows 已保护你的电脑」**（蓝色窗口）。这是因为安装包没有花钱买微软认可的代码签名证书，不是病毒提示：

1. 点窗口里的「**更多信息**」；
2. 下面会出现「发布者：未知发布者」和「**仍要运行**」按钮，点「仍要运行」。

（只有第一次安装时会问；浏览器下载时如果提示「不常下载」，选「保留」。）

安装向导：「下一步」→ 装好后可以勾选「现在运行噜噜桌宠」和「在桌面上放一个快捷方式」→「完成」。之后从「开始」菜单（或桌面快捷方式）打开「噜噜桌宠」。

**更新**：有新版本时，托盘 🍊 菜单里会出现「⬆️ 有新版本 vX.Y.Z · 去下载」，并弹一次系统通知；点它打开下载页，下载新的安装包直接双击安装即可（覆盖旧版本，配对、聊天记录和设置都保留）。不会自动下载或安装。

**卸载**：「设置 → 应用 → 已安装的应用」里找到「噜噜桌宠」→ 卸载（或「开始」菜单里右键它 → 卸载）。卸载会删掉程序、「开始」菜单和桌面快捷方式、开机启动项，并问你要不要连聊天记录、配对信息和设置一起删除（在 `%APPDATA%\LuluPet-Windows`）；选「否」会保留，以后重新安装还能接着用。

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

连接页第一项是「服务器」，和网页版一样：

- **噜噜中转（推荐）**：作者运行的服务器，不用建 Firebase。一个人点「生成配对码」（`R1-` 开头），复制给 TA，TA 粘贴；各自选座位。消息、表情、城市、造型、心情都在这台电脑上用配对码加密以后才发出去，作者的服务器读不到；它能看到 IP、什么时候在线、什么时候发了消息。设置 → 连接 里可以「删除我们在中转上的数据」。和 Mac 上的噜噜中转是同一个，可以和 Mac 配对。
- **高级：自己的 Firebase**：和以前完全一样，见下面。已经配好的不用改。

本机试中转（开发用）：在仓库根目录跑 `node relay/node/server.mjs --port 18766 --mode hosted`，再用 `--demo-db=http://127.0.0.1:18766 --demo-code=R1-<生成的码> --demo-seat=lulu`（另一只 `lumei`）启动两个 `--profile`。`--demo-code` 是 `R1-` 开头时，`--demo-db` 被当成本地中转地址（只存在 `lulupet.devRelayURL`）。

### 自己的 Firebase

和 Mac 版、网页版用同一个 Firebase：

1. 其中一个人按 [docs/firebase-setup.md](../docs/firebase-setup.md) 建好 Realtime Database，发布规则，复制数据库地址。
2. 第一次打开桌宠时填数据库地址和 24 位配对码（可以在这里生成并复制给对方），再选座位：一个人噜噜座，一个人噜妹座。
3. 如果你在 Mac 上已经用过这个配对，Windows 上选**和 Mac 同一个座位**。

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

## 给维护者：打包安装包

安装包用 [electron-builder](https://www.electron.build/)（版本锁在 `windows/packaging/package-lock.json`，只装在 `windows/packaging/node_modules`，`--ignore-scripts`）做成 NSIS 安装程序，x64 和 arm64 各一个：

```sh
scripts/windows_installers.sh build    # → dist/windows/LuluPet-Windows-Setup-{x64,arm64}.exe + manifest.txt
```

- 在 Mac 上就能打包（electron-builder 会把 Electron、NSIS 下载到它自己的缓存 `~/Library/Caches/electron*`）；Windows 上用 `.github/workflows/windows-installers.yml`（手动触发，产物是 workflow artifact）。
- 打进去的东西：`app.asar` 里是 `main.js`、`preload.js`、`update-check.js`、`overrides.json`、`renderer/`（没有 npm 运行时依赖）；`resources/` 里是 `web/`（去掉 `tests/`、`js/ui/dev/`，和 `scripts/deploy_web.sh` 一样，`version.json` 写成 VERSION）、`Resources/Sounds/`、`VERSION`。`main.js` 在安装版里从 `process.resourcesPath` 找它们，源码运行时从仓库根目录找。
- `appId` 是 `LuluPet.Windows`，和 `main.js` 的 AppUserModelID 一样；安装程序建的「开始」菜单快捷方式带这个 id，所以系统通知照常能弹，`main.js` 启动时看到快捷方式已经对了就不会再改它。
- 安装程序的定制（只装给当前用户、欢迎页、完成页的桌面快捷方式选项、卸载时删开机启动项、问要不要删数据）在 `windows/packaging/installer.nsh`（必须是带 BOM 的 UTF-8）。
- 打包完会检查解开的安装版里没有 Firebase 数据库地址、用户目录路径、邮箱；`scripts/release.sh` 发版时再用真实的数据库地址 / 配对码查一遍，然后把两个安装包附到 GitHub Release（只在 `dist/windows/manifest.txt` 的版本等于这次的 VERSION、而且是从已提交的代码打的时候）。
- 没有代码签名：签名证书（OV 每年约 200–400 美元，或 Azure Trusted Signing 每月约 10 美元但要求公司 / 一定年限的个人身份验证）有了以后，在 `electron-builder.yml` 的 `win` 下配置，SmartScreen 警告会随下载量减少直到消失；那时也可以考虑自动更新（electron-updater）。
