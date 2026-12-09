# Fallback for setup.bat: unpack Electron when `npm ci` left node_modules\electron\dist\electron.exe missing.
#
# Why: Electron 45's postinstall unzips with a native module (@electron-internal/extract-zip) that links
# VCRUNTIME140.dll. On a Windows without the Visual C++ runtime the module cannot load (ERR_DLOPEN_FAILED);
# the zip has already been downloaded and checksum-verified into the Electron cache, but nothing is extracted.
#
# What: take electron-v<version>-win32-<arch>.zip from the Electron cache (or download it from ELECTRON_MIRROR /
# GitHub), check its SHA-256 against node_modules\electron\checksums.json, unpack it with Expand-Archive and write
# path.txt the way electron's install.js does. ASCII only on purpose (Windows PowerShell 5.1 reads .ps1 as ANSI).
#
# Exit codes: 0 unpacked, 2 no zip with the right checksum (network), 3 unpack failed, 4 electron package missing.

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"   # the progress bar makes Invoke-WebRequest / Expand-Archive very slow

$electronDir = Join-Path $PSScriptRoot "node_modules\electron"
$dist = Join-Path $electronDir "dist"
if (-not (Test-Path (Join-Path $electronDir "checksums.json"))) { Write-Host "electron package not installed"; exit 4 }

$version = (Get-Content -Raw (Join-Path $electronDir "package.json") | ConvertFrom-Json).version
# Same arch as the postinstall used (process.arch of the Node that ran npm; x64 Node on ARM64 Windows -> x64).
$arch = $env:ELECTRON_INSTALL_ARCH
if (-not $arch) { $arch = (& node -p "process.arch").Trim() }
$name = "electron-v$version-win32-$arch.zip"
$checksums = Get-Content -Raw (Join-Path $electronDir "checksums.json") | ConvertFrom-Json
$want = $checksums.$name
if (-not $want) { Write-Host "no checksum for $name"; exit 2 }

function Test-Zip($file) { (Get-FileHash -Algorithm SHA256 $file).Hash -ieq $want }

# 1. The Electron cache (where the postinstall already put the verified download).
$cacheRoot = $env:electron_config_cache
if (-not $cacheRoot) { $cacheRoot = Join-Path $env:LOCALAPPDATA "electron\Cache" }
$zip = $null
if (Test-Path $cacheRoot) {
  $zip = Get-ChildItem $cacheRoot -Recurse -Filter $name -ErrorAction SilentlyContinue |
    Where-Object { Test-Zip $_.FullName } | Select-Object -First 1 -ExpandProperty FullName
}

# 2. Otherwise download it (same mirror variable as the postinstall), then verify.
$tmpZip = $null
if (-not $zip) {
  $mirror = $env:ELECTRON_MIRROR
  if (-not $mirror) { $mirror = $env:npm_config_electron_mirror }
  if (-not $mirror) { $mirror = "https://github.com/electron/electron/releases/download/" }
  $url = $mirror.TrimEnd("/") + "/v$version/$name"
  $tmpZip = Join-Path ([IO.Path]::GetTempPath()) ("lulupet-" + [guid]::NewGuid() + ".zip")
  Write-Host "downloading $url"
  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $tmpZip
  } catch { Write-Host "download failed: $($_.Exception.Message)"; Remove-Item -Force $tmpZip -ErrorAction SilentlyContinue; exit 2 }
  if (-not (Test-Zip $tmpZip)) { Write-Host "checksum mismatch for the downloaded $name"; Remove-Item -Force $tmpZip; exit 2 }
  $zip = $tmpZip
}

Write-Host "unpacking $name"
$failed = $null
try {
  if (Test-Path $dist) { Remove-Item -Recurse -Force $dist }
  Expand-Archive -Force -LiteralPath $zip -DestinationPath $dist
  Set-Content -NoNewline -Encoding ascii -LiteralPath (Join-Path $electronDir "path.txt") -Value "electron.exe"
} catch { $failed = $_.Exception.Message }
if ($tmpZip) { Remove-Item -Force $tmpZip -ErrorAction SilentlyContinue }
if ($failed) { Write-Host "unpack failed: $failed"; exit 3 }
if (-not (Test-Path (Join-Path $dist "electron.exe"))) { Write-Host "electron.exe missing after unpack"; exit 3 }
exit 0
