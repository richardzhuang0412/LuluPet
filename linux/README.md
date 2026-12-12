# 噜噜桌宠 Linux 版

> 和 [Windows 版](../windows/README.md)是同一个 Electron 程序（代码都在 `windows/`，Linux 的分支在 `windows/linux.js`）：
> 透明桌宠、托盘 🍊、系统通知、开机自启、配对、群和客厅都一样，也能和 Mac、Windows、网页版互通。
> 在 Ubuntu 26.04 LTS（GNOME，Wayland）和 Fedora 45（KDE Plasma 6，Wayland）的 arm64 虚拟机上从安装到卸载走过一遍；
> 别的发行版 / 桌面应该也能用，遇到问题欢迎提 issue。
>
> 角色形象、动图和声音的版权归原作者所有，只供个人、非商业使用，详见 [NOTICE.md](../NOTICE.md)。

## 安装

到 [GitHub Releases](https://github.com/richardzhuang0412/LuluConnect/releases/latest) 下载：

| 你的电脑 | .deb（Ubuntu / Debian / Linux Mint / Deepin 等） | .rpm（Fedora / openSUSE / RHEL 系） | .AppImage（别的发行版，不用安装） |
|---|---|---|---|
| 一般的电脑（Intel / AMD） | `LuluPet-Linux-x64.deb` | `LuluPet-Linux-x64.rpm` | `LuluPet-Linux-x64.AppImage` |
| ARM 电脑（树莓派 5、骁龙笔记本、Mac 上的虚拟机） | `LuluPet-Linux-arm64.deb` | `LuluPet-Linux-arm64.rpm` | `LuluPet-Linux-arm64.AppImage` |

不知道是哪种：终端里运行 `uname -m`，`x86_64` 选 x64，`aarch64` 选 arm64。

**.deb**：

```sh
sudo apt install ./LuluPet-Linux-x64.deb
```

装好后在「显示应用」里打开 **噜噜桌宠**（终端里是 `lulupet`）。程序在 `/opt/LuluPet`，安装时会顺便装一个 AppArmor 配置
（`/etc/apparmor.d/lulupet`，Ubuntu 24.04 起不装它 Chromium 的沙盒起不来）。

**.rpm**（Fedora、openSUSE 等）：

```sh
sudo dnf install ./LuluPet-Linux-x64.rpm        # openSUSE：sudo zypper install ./LuluPet-Linux-x64.rpm
```

和 .deb 一样装在 `/opt/LuluPet`，应用列表里是 **噜噜桌宠**（KDE 的开始菜单里搜 `lulu` 也行），终端里是 `lulupet`。安装包没有
GPG 签名，dnf 会提示跳过了 OpenPGP 检查，这是正常的（下载的文件是不是作者发的，看 GitHub Release 页面）。Fedora 用 SELinux，
不需要 AppArmor 配置；Chromium 沙盒照常开着。

**.AppImage**：`chmod +x LuluPet-Linux-x64.AppImage`（KDE 的 Dolphin 里：右键 → 属性 → 权限 → 可执行），再双击或在终端里运行它；
KDE 第一次会问「您想要启动此文件吗？」，点「启动」。AppImage 不往系统里装东西，所以应用列表里没有它
（想要的话用 AppImageLauncher 之类的工具）；在 Ubuntu 24.04 以后它会关掉 Chromium 的沙盒运行（AppImage 普遍这样），能用 .deb 就用 .deb。

## 第一次打开

和 Windows 一样：选「一个人用 / 只加群（不用配对）」或「和 TA 配对」，挑角色和造型就能开始。宠物在桌面右下角，
菜单在**顶栏右上角的 🍊 托盘图标**里（右键宠物也有同样的菜单），双击宠物打开传话 / 记录 / 客厅 / 小工具 / 设置。

- **托盘**：Ubuntu 自带 AppIndicator 扩展，图标直接出现在顶栏。KDE Plasma（右下角的系统托盘）、Xfce、Cinnamon 自带托盘。
  Fedora 默认的 GNOME（Fedora Workstation）**没有**托盘，要先装「AppIndicator and KStatusNotifierItem Support」扩展；
  不装也能用：右键宠物是同样的菜单。
- **通知**：TA 的消息在桌宠藏起来时弹系统通知，点通知把桌宠叫回来（和 Windows 一样没有「马上 / 等会儿」按钮，到桌宠上点）。
- **开机自启**：托盘 🍊 →「🚀 开机自动启动」，写在 `~/.config/autostart/lulupet.desktop`。卸载以后登录时会自动跳过它，不会报错。
- **快捷键**：Wayland 会话（Ubuntu、Fedora、KDE Plasma 6 的默认）里没有 `Ctrl + Alt + L / M / Q`，见下面；纯 X11 会话里和 Windows 一样。
- 数据（配对、聊天记录、设置）在 `~/.config/lulupet`。

## Wayland 和 X11

现在的 Ubuntu（26.04 起只有 Wayland 会话）、Fedora、KDE Plasma 6 默认都是 Wayland。Wayland 不让程序自己摆窗口位置、也没有「置顶」，
桌宠就拖不动、放不回右下角。所以桌宠**默认走 XWayland**（`--ozone-platform=x11`，安装包的启动项和开机自启项都带着；
从终端直接敲 `lulupet`、双击 AppImage 时程序会带上它自己重新启动一次）。在 Ubuntu 26.04 / GNOME 和 Fedora 45 / KDE Plasma 6
的虚拟机里实测（KDE 和 GNOME 一样）：

| | XWayland（默认） | 原生 Wayland（`LULUPET_OZONE=wayland lulupet`） |
|---|---|---|
| 透明、无边框 | ✅ | ✅ |
| 摆在右下角、拖动、放回右下角、串门时变宽 | ✅ | ❌ GNOME 把窗口摆在屏幕中间，程序挪不动 |
| 始终置顶 | ✅（盖在普通窗口上面） | ❌ |
| 透明的地方点穿到下面的程序 | ✅（窗口形状，见下面） | 没测 |
| 托盘、右键菜单、通知、点通知 | ✅ | — |
| 不出现在任务栏 / 程序坞里 | ✅（KDE 实测；见下面） | — |
| 在不在电脑前（喝水 / 站立提醒、在线状态） | ✅（GNOME 问 Mutter，KDE 问合成器的 ext-idle-notify） | — |
| 全屏程序在前面时不弹客厅 | 只认得 X11 / XWayland 的全屏程序（大多数游戏）；原生 Wayland 程序的全屏看不到，照常弹 | — |
| 全局快捷键 | ❌ 不注册（见下面） | — |

几处和 Windows 不一样的做法（都在 `windows/linux.js`，为什么都写在那里）：

- **点穿**：Windows 每 33 ms 问一次鼠标在哪；XWayland 只知道鼠标在 X11 窗口上时的位置（鼠标挪到宠物上，问到的还是上一次的），
  宠物就点不到。Linux 上改成**窗口形状**：窗口只有宠物、气泡、按钮、特效那几块属于它，其余地方点下去直接到下面的程序。
- **空闲时间**：XWayland 没有 X11 的屏保扩展，Chromium 的 `IdleDetector` / `powerMonitor` 算不出来；GNOME 上问
  Mutter 的 IdleMonitor（`gdbus`，Ubuntu 自带）；KDE Plasma（以及 Sway、Hyprland、COSMIC 等）没有 Mutter，KDE 的
  `org.freedesktop.ScreenSaver.GetSessionIdleTime` 也回「not supported」，就用 Wayland 协议 `ext-idle-notify-v1`：
  主进程自己连一条 Wayland socket（没有窗口），合成器在 10 秒没输入时告诉它、有输入时再告诉它（`linux.js`
  `createWaylandIdleMonitor`，不用装任何库）。网页的 `IdleDetector` 换成用这个数的版本（`renderer/linux-idle.js`）。
  都没有时退回 `powerMonitor`（纯 X11 会话里准）。
- **任务栏**：`BrowserWindow` 的 `skipTaskbar` 在 XWayland 上没起作用（Fedora KDE 实测：任务栏里一直有一个桌宠，之后再调
  `setSkipTaskbar` 也一样），同样的 EWMH 消息由别的程序发 KWin 就照办。所以每次显示后用 `python3`（ctypes 调 libX11，
  桌面发行版都有）发一次 `_NET_WM_STATE_SKIP_TASKBAR`（`linux.js` `keepOffTaskbar`）；没有 python3 就还是会出现在任务栏里。
- **重新启动自己**（补 `--ozone-platform`、AppImage 一键更新）：先用 bash 关掉继承来的文件描述符再启动（`detachedCommand`）。
  不然新进程拿着旧 AppImage 挂载点里的 `app.asar` 等文件，旧的 AppImage 运行时卸不掉挂载，一直挂在后台到注销。
- **全局快捷键**：Wayland 里要走 GNOME 的「全局快捷键」门户：第一次打开先弹一个英文的「Add Keyboard Shortcuts」确认框，
  而且虚拟机里每次启动只响应第一次按键。所以 Wayland 会话里不注册，托盘菜单上也不写快捷键。
- **纯 X11 会话**（老的 Ubuntu「Ubuntu on Xorg」、Xfce、Cinnamon 等）用的是同一套做法，应该更顺；没在真机上测过。

## 更新、卸载

- **更新**：有新版本时托盘 🍊 菜单里出现提示，并弹一次通知。
  - AppImage（放在你自己能写的文件夹里）：「⬆️ 更新到 vX.Y.Z（一键）」→ 确认 → 下载新的 AppImage、检查作者的签名（和 Windows / Mac 同一把钥匙），
    在原来的位置换掉旧文件，重新打开。签名不对就不换。（Fedora 45 KDE 虚拟机里用本机的假发布源 + 临时测试钥匙实测过。）
  - .deb / .rpm：「⬆️ 有新版本 vX.Y.Z · 去下载」，下载新的包再装一次（`sudo apt install ./LuluPet-Linux-x64.deb` /
    `sudo dnf install ./LuluPet-Linux-x64.rpm`，要管理员密码，所以不能一键）。
  - 配对、聊天记录和设置都保留。从不自己装：不点就只是提醒。
- **卸载**：`sudo apt remove lulupet` / `sudo dnf remove lulupet`（AppImage 直接删掉文件）。程序、应用列表里的图标、`/usr/bin/lulupet`、AppArmor 配置都会删掉；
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
scripts/linux_installers.sh build    # → dist/linux/LuluPet-Linux-{x64,arm64}.{deb,rpm,AppImage} + manifest.txt
scripts/linux_installers.sh scan     # 解开的安装版的隐私检查（Firebase 地址、用户目录、邮箱）
scripts/linux_installers.sh verify X.Y.Z
```

- 在 Mac 上就能打（electron-builder 自己下载 Electron、fpm、AppImage 工具到 `~/Library/Caches/electron*`，都带校验和；
  .rpm 还要 `rpmbuild`：`brew install rpm`，没有的话脚本一开始就停下说明）；
  electron-builder 的版本、`windows/packaging/` 目录、`build/`、`dist/` 都和 Windows 安装包共用，一次只跑一个。
- 配置在 `windows/packaging/electron-builder.yml` 的 `linux` / `deb` / `rpm` / `appImage` 几节（rpm 的卸载脚本是
  `windows/packaging/rpm-after-remove.tpl`：rpm 升级时先跑新包的 %post、再跑旧包的 %postun，electron-builder 自带的脚本
  会把新版本刚注册的 `/usr/bin/lulupet` 删掉，Fedora 虚拟机实测；这里升级时什么都不删）；脚本另外传
  `-c.productName=LuluPet`（安装目录 `/opt/LuluPet` 和 AppArmor 配置用 ASCII 路径）和 `-c.toolsets.appimage=1.0.3`
  （新的静态 AppImage 运行时：旧的要 `libfuse2` 和 `libz.so`，Ubuntu 26.04 上都没有，双击没反应）。
- 名字：可执行文件、`.desktop`、图标、窗口的 WM_CLASS 都是 `lulupet`（`windows/linux.js` 的 `DESKTOP_ID`，打包时
  `package.json` 的 `desktopName`）；菜单里显示「噜噜桌宠」。
- `scripts/release.sh` 发版时，`dist/linux/` 里有这个版本、从已提交代码打的包，就用真实的数据库地址 / 配对码再扫一遍，
  把六个文件（和各自的 `.sig`）附到 GitHub Release（和 Windows 安装包一样）。
- 测试：`web/tests/linux-desktop.test.mjs`（假的 `electron` 模块下用 `process.platform = "linux"` 加载 `main.js`：
  开机自启文件、数据目录、空闲 / 全屏探测（含假的 Wayland 合成器）、窗口形状、任务栏、重启时关文件描述符、`linux-idle.js`、
  rpm 的卸载脚本、两份打包脚本都带上 `main.js` 用到的每个文件）。
