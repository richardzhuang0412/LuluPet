# 噜噜桌宠 Linux 版

> 和 [Windows 版](../windows/README.md)是同一个 Electron 程序（代码都在 `windows/`，Linux 的分支在 `windows/linux.js`）：
> 透明桌宠、托盘 🍊、系统通知、开机自启、配对、群和客厅都一样，也能和 Mac、Windows、网页版互通。
> 在 Ubuntu 26.04 LTS（GNOME，Wayland，arm64 虚拟机）上从安装到卸载走过一遍；别的发行版 / 桌面应该也能用，遇到问题欢迎提 issue。
>
> 角色形象、动图和声音的版权归原作者所有，只供个人、非商业使用，详见 [NOTICE.md](../NOTICE.md)。

## 安装

到 [GitHub Releases](https://github.com/richardzhuang0412/LuluConnect/releases/latest) 下载：

| 你的电脑 | .deb（Ubuntu / Debian / Linux Mint / Deepin 等，推荐） | .AppImage（别的发行版，不用安装） |
|---|---|---|
| 一般的电脑（Intel / AMD） | `LuluPet-Linux-x64.deb` | `LuluPet-Linux-x64.AppImage` |
| ARM 电脑（树莓派 5、骁龙笔记本、Mac 上的虚拟机） | `LuluPet-Linux-arm64.deb` | `LuluPet-Linux-arm64.AppImage` |

不知道是哪种：终端里运行 `uname -m`，`x86_64` 选 x64，`aarch64` 选 arm64。

**.deb**：

```sh
sudo apt install ./LuluPet-Linux-x64.deb
```

装好后在「显示应用」里打开 **噜噜桌宠**（终端里是 `lulupet`）。程序在 `/opt/LuluPet`，安装时会顺便装一个 AppArmor 配置
（`/etc/apparmor.d/lulupet`，Ubuntu 24.04 起不装它 Chromium 的沙盒起不来）。

**.AppImage**：`chmod +x LuluPet-Linux-x64.AppImage`，再双击或在终端里运行它。AppImage 不往系统里装东西，所以应用列表里没有它
（想要的话用 AppImageLauncher 之类的工具）；在 Ubuntu 24.04 以后它会关掉 Chromium 的沙盒运行（AppImage 普遍这样），能用 .deb 就用 .deb。

## 第一次打开

和 Windows 一样：选「一个人用 / 只加群（不用配对）」或「和 TA 配对」，挑角色和造型就能开始。宠物在桌面右下角，
菜单在**顶栏右上角的 🍊 托盘图标**里（右键宠物也有同样的菜单），双击宠物打开传话 / 记录 / 客厅 / 小工具 / 设置。

- **托盘**：Ubuntu 自带 AppIndicator 扩展，图标直接出现在顶栏。别的 GNOME（比如 Fedora）要先装
  「AppIndicator and KStatusNotifierItem Support」扩展；KDE、Xfce、Cinnamon 自带托盘。
- **通知**：TA 的消息在桌宠藏起来时弹系统通知，点通知把桌宠叫回来（和 Windows 一样没有「马上 / 等会儿」按钮，到桌宠上点）。
- **开机自启**：托盘 🍊 →「🚀 开机自动启动」，写在 `~/.config/autostart/lulupet.desktop`。卸载以后登录时会自动跳过它，不会报错。
- **快捷键**：Wayland 会话（Ubuntu、Fedora 的默认）里没有 `Ctrl + Alt + L / M / Q`，见下面；纯 X11 会话里和 Windows 一样。
- 数据（配对、聊天记录、设置）在 `~/.config/lulupet`。

## Wayland 和 X11

现在的 Ubuntu（26.04 起只有 Wayland 会话）、Fedora 默认都是 Wayland。Wayland 不让程序自己摆窗口位置、也没有「置顶」，
桌宠就拖不动、放不回右下角。所以桌宠**默认走 XWayland**（`--ozone-platform=x11`，安装包的启动项和开机自启项都带着；
从终端直接敲 `lulupet` 时程序会带上它自己重新启动一次）。在 Ubuntu 26.04 / GNOME 的虚拟机里实测：

| | XWayland（默认） | 原生 Wayland（`LULUPET_OZONE=wayland lulupet`） |
|---|---|---|
| 透明、无边框 | ✅ | ✅ |
| 摆在右下角、拖动、放回右下角、串门时变宽 | ✅ | ❌ GNOME 把窗口摆在屏幕中间，程序挪不动 |
| 始终置顶 | ✅（盖在普通窗口上面） | ❌ |
| 透明的地方点穿到下面的程序 | ✅（窗口形状，见下面） | 没测 |
| 托盘、右键菜单、通知、点通知 | ✅ | — |
| 在不在电脑前（喝水 / 站立提醒、在线状态） | ✅（问 GNOME 的空闲时间） | — |
| 全屏程序在前面时不弹客厅 | 只认得 X11 / XWayland 的全屏程序（大多数游戏）；原生 Wayland 程序的全屏看不到，照常弹 | — |
| 全局快捷键 | ❌ 不注册（见下面） | — |

几处和 Windows 不一样的做法（都在 `windows/linux.js`，为什么都写在那里）：

- **点穿**：Windows 每 33 ms 问一次鼠标在哪；XWayland 只知道鼠标在 X11 窗口上时的位置（鼠标挪到宠物上，问到的还是上一次的），
  宠物就点不到。Linux 上改成**窗口形状**：窗口只有宠物、气泡、按钮、特效那几块属于它，其余地方点下去直接到下面的程序。
- **空闲时间**：XWayland 没有 X11 的屏保扩展，Chromium 的 `IdleDetector` / `powerMonitor` 算不出来；GNOME 上问
  Mutter 的 IdleMonitor（`gdbus`，Ubuntu 自带），网页的 `IdleDetector` 换成用这个数的版本（`renderer/linux-idle.js`）。
  不是 GNOME 时退回 `powerMonitor`（纯 X11 会话里准）。
- **全局快捷键**：Wayland 里要走 GNOME 的「全局快捷键」门户：第一次打开先弹一个英文的「Add Keyboard Shortcuts」确认框，
  而且虚拟机里每次启动只响应第一次按键。所以 Wayland 会话里不注册，托盘菜单上也不写快捷键。
- **纯 X11 会话**（老的 Ubuntu「Ubuntu on Xorg」、Xfce、Cinnamon 等）用的是同一套做法，应该更顺；没在真机上测过。

## 更新、卸载

- **更新**：有新版本时托盘 🍊 菜单里出现提示，并弹一次通知。
  - AppImage（放在你自己能写的文件夹里）：「⬆️ 更新到 vX.Y.Z（一键）」→ 确认 → 下载新的 AppImage、检查作者的签名（和 Windows / Mac 同一把钥匙），
    在原来的位置换掉旧文件，重新打开。签名不对就不换。（只做了单元测试，还没在 Linux 虚拟机里实测。）
  - .deb：「⬆️ 有新版本 vX.Y.Z · 去下载」，下载新的包再装一次（`sudo apt install ./LuluPet-Linux-x64.deb`，要管理员密码，所以不能一键）。
  - 配对、聊天记录和设置都保留。从不自己装：不点就只是提醒。
- **卸载**：`sudo apt remove lulupet`（AppImage 直接删掉文件）。程序、应用列表里的图标、`/usr/bin/lulupet`、AppArmor 配置都会删掉；
  `~/.config/lulupet`（配对、聊天记录、设置）留着，以后重装还能接着用，不要了就自己删：`rm -rf ~/.config/lulupet ~/.config/autostart/lulupet.desktop`。

## 从源码运行（开发者）

和 Windows 一样，需要 Node.js 20+：

```sh
cd windows
npm ci
npm start            # 等于 electron .；Wayland 会话里程序会带上 --ozone-platform=x11 自己重启一次
```

本机两只宠物、本地中转的参数（`--profile`、`--demo-db`、`--demo-code`、`--demo-seat`）和 Windows 一样，见
[windows/README.md](../windows/README.md#配对)。`--lulu-debug` 把网页的日志打到终端。

## 给维护者：打包

```sh
scripts/linux_installers.sh build    # → dist/linux/LuluPet-Linux-{x64,arm64}.{deb,AppImage} + manifest.txt
scripts/linux_installers.sh scan     # 解开的安装版的隐私检查（Firebase 地址、用户目录、邮箱）
scripts/linux_installers.sh verify X.Y.Z
```

- 在 Mac 上就能打（electron-builder 自己下载 Electron、fpm、AppImage 工具到 `~/Library/Caches/electron*`，都带校验和）；
  electron-builder 的版本、`windows/packaging/` 目录、`build/`、`dist/` 都和 Windows 安装包共用，一次只跑一个。
- 配置在 `windows/packaging/electron-builder.yml` 的 `linux` / `deb` / `appImage` 几节；脚本另外传
  `-c.productName=LuluPet`（安装目录 `/opt/LuluPet` 和 AppArmor 配置用 ASCII 路径）和 `-c.toolsets.appimage=1.0.3`
  （新的静态 AppImage 运行时：旧的要 `libfuse2` 和 `libz.so`，Ubuntu 26.04 上都没有，双击没反应）。
- 名字：可执行文件、`.desktop`、图标、窗口的 WM_CLASS 都是 `lulupet`（`windows/linux.js` 的 `DESKTOP_ID`，打包时
  `package.json` 的 `desktopName`）；菜单里显示「噜噜桌宠」。
- `scripts/release.sh` 发版时，`dist/linux/` 里有这个版本、从已提交代码打的包，就用真实的数据库地址 / 配对码再扫一遍，
  把四个文件附到 GitHub Release（和 Windows 安装包一样）。
- 测试：`web/tests/linux-desktop.test.mjs`（假的 `electron` 模块下用 `process.platform = "linux"` 加载 `main.js`：
  开机自启文件、数据目录、空闲 / 全屏探测、窗口形状、`linux-idle.js`、两份打包脚本都带上 `main.js` 用到的每个文件）。
