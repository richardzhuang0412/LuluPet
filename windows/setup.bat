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

echo 正在按 package-lock.json 安装 Electron（版本已固定）...
echo 国内网络下载慢或失败时，请看 README.md「安装」里的镜像说明，自己设置后再运行本脚本。
call npm ci --no-audit --no-fund
set "NPM_FAILED=%errorlevel%"

rem Electron 自带的解压工具需要「Visual C++ 运行库」(vcruntime140.dll)；新装的 Windows 常常没有，
rem 这时 npm ci 已经下载并校验了 Electron 压缩包，却没有解压出 electron.exe。这里用系统自带的 PowerShell 补上。
if not exist "%~dp0node_modules\electron\dist\electron.exe" if exist "%~dp0node_modules\electron\checksums.json" (
  echo.
  echo [提示] Electron 下载好了但没有解压出来（这台电脑多半没装 Visual C++ 运行库，不影响使用）。
  echo        正在用 Windows 自带的 PowerShell 校验并解压，大约需要半分钟...
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-electron.ps1"
)

if exist "%~dp0node_modules\electron\dist\electron.exe" (
  echo.
  echo [完成] 安装成功！
  echo - 日常启动：双击本目录下的「启动噜噜桌宠.vbs」（无黑框常驻托盘）
  echo - 本地体验：双击本目录下的「本地双宠体验.bat」（无需 Firebase 即可体验双宠串门）
) else (
  echo.
  if "%NPM_FAILED%"=="0" (
    echo [失败] 没有得到 Electron 可执行文件，请检查网络后重试（国内网络请先按 README.md 设置镜像）。
  ) else (
    echo [失败] 安装没有成功，请检查网络后重试（国内网络请先按 README.md 设置镜像）。
  )
  pause
  exit /b 1
)
echo.
pause
