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

需要 [Node.js](https://nodejs.org/) 20 或更新（只在安装时用）。

双击 `setup.bat`，或者在终端里：

```powershell
cd windows
npm ci
```

Electron 的版本固定在 `package.json` / `package-lock.json` 里。

**国内网络**下载 Electron 很慢或失败时，先设置镜像再安装（`setup.bat` 不会自动换镜像）：

```powershell
# PowerShell
$env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
npm ci
```

（命令提示符 cmd 里用 `set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`，再运行 `setup.bat`。）

## 启动

- 双击 `启动噜噜桌宠.vbs`（没有黑框；可以发送到桌面快捷方式）。
- 或在 `windows/` 里运行 `npm start`。
- 本机体验两只宠物（不用 Firebase，需要 Python 3）：双击 `本地双宠体验.bat`。

桌宠在本机 `127.0.0.1:18760` 开一个只给自己用的小服务（只接受本机、只认这个地址）。配对码、数据库地址和聊天记录都按这个地址保存，所以端口是固定的：如果被别的程序占了，桌宠会弹窗说明并退出，不会换端口（换了就像换了一台新电脑，要重新配对）。

## 配对（Firebase）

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

## 给维护者：替换了哪些网页文件

本地服务按 URL 换掉了三个网页模块（清单在 `overrides.json`）：

| 网页原文件 | Windows 替身 | 作用 |
|---|---|---|
| `web/js/ui/world/sound.js` | `renderer/desktop-sound.js` | 播放 Mac 版原版音效 |
| `web/js/ui/menu.js` | `renderer/desktop-menu.js` | 用 Windows 原生右键菜单 |
| `web/js/core/seat.js` | `renderer/desktop-seat.js` | 上面的身份规则 |

另外 `index.html` 里加了 `renderer/desktop.css` 和 `renderer/desktop-early.js`，`sw.js` 换成一个空的 Service Worker。

改这三个网页文件的导出（名字或参数）时，要同步改替身。`web/tests/windows-overrides.test.mjs` 会在导出不一致时失败，并测试上面的身份规则：

```sh
node --test "web/tests/**/*.test.mjs"
```

## 安全

- 窗口里只能打开本应用自己的页面；别的链接交给系统浏览器（只限 http / https）。
- 只给「通知」权限，只给本应用的页面。
- 渲染进程开了 sandbox 和 contextIsolation，没有 Node 权限。
