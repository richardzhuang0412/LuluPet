@echo off
chcp 65001 >nul
setlocal

set "WIN_DIR=%~dp0"
for %%I in ("%WIN_DIR%..") do set "ROOT_DIR=%%~fI"
set "ELECTRON=%WIN_DIR%node_modules\electron\dist\electron.exe"
set "DEMO_CODE=LULUPETDEM23456789ABCDEF"

if not exist "%ELECTRON%" (
  echo [提示] 尚未安装 Electron 依赖，请先双击运行 windows\setup.bat
  pause
  exit /b 1
)

set "PY_CMD="
where python >nul 2>&1 && (
  python -c "import sys; assert sys.version_info >= (3, 8)" >nul 2>&1 && set "PY_CMD=python"
)
if not defined PY_CMD (
  where py >nul 2>&1 && set "PY_CMD=py -3"
)
if not defined PY_CMD (
  for /d %%D in ("%LOCALAPPDATA%\Programs\Python\Python3*") do (
    if exist "%%D\python.exe" set "PY_CMD=%%D\python.exe"
  )
)
if not defined PY_CMD (
  echo [错误] 未检测到 Python 3，本地双宠演示需要 Python 3 来运行 tools\fake_firebase.py
  pause
  exit /b 1
)

echo ==================================================
echo   噜噜桌宠 Windows 透明版 - 本地双宠串门体验
echo ==================================================
echo.
echo [1/3] 正在启动本地模拟服务器 (http://127.0.0.1:18765)...
start "LuluPet-LocalFirebase" /min %PY_CMD% "%ROOT_DIR%\tools\fake_firebase.py" --port 18765 --cors
timeout /t 2 /nobreak >nul

echo [2/3] 正在放出透明桌宠：噜噜（左）...
start "" "%ELECTRON%" "%WIN_DIR%." --profile=lulu --demo-db=http://127.0.0.1:18765 --demo-code=%DEMO_CODE% --demo-seat=lulu --offset-x=-280

echo [3/3] 正在放出透明桌宠：噜妹（右）...
start "" "%ELECTRON%" "%WIN_DIR%." --profile=lumei --demo-db=http://127.0.0.1:18765 --demo-code=%DEMO_CODE% --demo-seat=lumei --offset-x=0

echo.
echo 两只透明水豚已经出现在屏幕右下角！
echo - 左键拖动宠物可放到桌面任意位置（透明区域支持鼠标穿透）
echo - 双击任意一只打开传话面板，发文字/爱心/77个表情/叫TA喝水看它们串门！
echo - 右键宠物或右下角托盘 🍊 图标可换装、调大小、开关原版语音、勿扰、番茄钟
echo.
echo 体验结束后可分别右键宠物选择「退出」，按任意键关闭本窗口及本地模拟服务器...
pause >nul
taskkill /FI "WINDOWTITLE eq LuluPet-LocalFirebase*" /T /F >nul 2>&1
