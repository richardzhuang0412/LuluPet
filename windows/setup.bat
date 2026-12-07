@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ==================================================
echo   噜噜桌宠 LuluPet - Windows 桌面端依赖安装
echo ==================================================
echo.

where node >nul 2>&1
if errorlevel 1 (
  echo [错误] 未检测到 Node.js，请先安装 Node.js 20+：https://nodejs.org/
  pause
  exit /b 1
)

echo 正在安装 Electron 依赖（如国内下载较慢，可先设置 ELECTRON_MIRROR）...
call npm install --no-audit --no-fund
if errorlevel 1 (
  echo.
  echo [提示] 默认源安装失败，正在尝试使用 npmmirror 镜像重试...
  set "ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/"
  call npm install --no-audit --no-fund
)

if exist "%~dp0node_modules\electron\dist\electron.exe" (
  echo.
  echo [完成] 安装成功！
  echo - 日常启动：双击本目录下的「启动噜噜桌宠.vbs」（无黑框常驻托盘）
  echo - 本地体验：双击本目录下的「本地双宠体验.bat」（无需 Firebase 即可体验双宠串门）
) else (
  echo.
  echo [失败] 未找到 Electron 可执行文件，请检查网络后重试。
)
echo.
pause
