#!/usr/bin/env bash
# Windows 安装包（噜噜桌宠 Setup .exe，x64 + arm64）/ Windows installers.
#
#   scripts/windows_installers.sh build              stage + build both installers into dist/windows/, scan, write the manifest
#   scripts/windows_installers.sh scan [NEEDLES]     privacy scan of the unpacked apps (NEEDLES: file with extra fixed
#                                                    strings, one per line, e.g. the real Firebase host / pair code)
#   scripts/windows_installers.sh verify X.Y.Z       exit 0 and print the installer paths if dist/windows/ holds installers
#                                                    built from VERSION X.Y.Z whose sha256 still match the manifest
#
# Build runs on macOS (electron-builder cross-builds NSIS; it downloads Electron / NSIS / winCodeSign into its own cache,
# ~/Library/Caches/electron and ~/Library/Caches/electron-builder) or on Windows (.github/workflows/windows-installers.yml).
# electron-builder is pinned in windows/packaging/package-lock.json and installed there with --ignore-scripts.
# No code signing (no certificate): Windows SmartScreen warns on first run, see windows/README.md.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
PKG="$ROOT/windows/packaging"
STAGE="$PKG/build/stage"
OUT="$ROOT/dist/windows"
MANIFEST="$OUT/manifest.txt"
ARCHES=(x64 arm64)

die() { printf '✗ %s\n' "$*" >&2; exit 1; }
ok()  { printf '  ✓ %s\n' "$*"; }
PY="$(command -v python3 || command -v python)" || true
# Copies a tree without rsync (not in Git Bash on Windows): copy_tree SRC DST [tar --exclude patterns...]
copy_tree() { local src="$1" dst="$2"; shift 2; mkdir -p "$dst"; tar -C "$src" "${@/#/--exclude=}" -cf - . | tar -C "$dst" -xf -; }
sha() { if command -v shasum >/dev/null; then shasum -a 256 "$1" | cut -d' ' -f1; else sha256sum "$1" | cut -d' ' -f1; fi; }

stage() {
  local ver="$1"
  rm -rf "$PKG/build"
  mkdir -p "$STAGE/app" "$STAGE/extra/Resources"
  # App code (→ app.asar). The Electron app has no runtime npm dependencies.
  cp windows/main.js windows/preload.js windows/update-check.js windows/update-key.js windows/fullscreen.js windows/notify.js windows/linux.js windows/overrides.json "$STAGE/app/"
  cp -R windows/renderer "$STAGE/app/renderer"
  "$PY" - "$STAGE/app/package.json" "$ver" <<'PY'
import json, sys
json.dump({"name": "lulupet-windows", "productName": "噜噜桌宠", "version": sys.argv[2],
           "description": "噜噜桌宠", "author": "LuluPet", "main": "main.js", "private": True},
          open(sys.argv[1], "w", encoding="utf-8"), ensure_ascii=False, indent=2)
PY
  # What main.js loads from process.resourcesPath: web/ (same exclusions as scripts/deploy_web.sh), the Mac sounds, VERSION.
  copy_tree web "$STAGE/extra/web" ./tests .DS_Store ./js/ui/dev
  printf '{"version": "%s"}\n' "$ver" > "$STAGE/extra/web/version.json"
  copy_tree Resources/Sounds "$STAGE/extra/Resources/Sounds" .DS_Store
  printf '%s\n' "$ver" > "$STAGE/extra/VERSION"
  "$PY" - web/icons/icon-512.png "$STAGE/icon.ico" <<'PY'
import sys
from PIL import Image
Image.open(sys.argv[1]).convert("RGBA").save(sys.argv[2], sizes=[(s, s) for s in (16, 20, 24, 32, 40, 48, 64, 128, 256)])
PY
  ok "staged v$ver ($(du -sh "$STAGE" | cut -f1))"
}

# Privacy scan of what ships (resources/: app.asar, web/, sounds, VERSION — not Electron's own binaries/licences):
# real Firebase database hosts, home paths, e-mail addresses, and any NEEDLES given.
scan() {
  local needles="${1:-}" hits=0 d res
  for d in "$PKG"/dist/win-unpacked "$PKG"/dist/win-arm64-unpacked; do
    [[ -d "$d" ]] || die "no unpacked app at $d — run build first"
    res="$d/resources"
    # app.asar unpacked next to the rest, so the text checks can skip binary files (sprites, sounds) with grep -I.
    local x; x="$(mktemp -d "${TMPDIR:-/tmp}/lulupet-winscan.XXXXXX")"
    node "$PKG/node_modules/@electron/asar/bin/asar.js" extract "$res/app.asar" "$x/app.asar" || { rm -rf "$x"; die "asar extract failed"; }
    copy_tree "$res" "$x" ./app.asar
    local f
    f="$(LC_ALL=C grep -r -l -E '[A-Za-z0-9-]+\.(firebaseio\.com|firebasedatabase\.app)' "$x" || true)"
    if [[ -n "$f" ]]; then echo "    Firebase 数据库地址 / database host in: $f" >&2; hits=1; fi
    f="$(LC_ALL=C grep -r -I -l -E '/Users/[A-Za-z]|[A-Za-z]:\\{1,2}Users\\{1,2}[A-Za-z]|/home/[a-z]' "$x" || true)"
    if [[ -n "$f" ]]; then echo "    用户目录路径 / home path in: $f" >&2; hits=1; fi
    f="$(LC_ALL=C grep -r -I -h -o -E '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}' "$x" | sort -u \
         | grep -v -i -E '@(example\.(com|org|net|invalid)|[a-z0-9.-]+\.(invalid|test))$|^noreply@anthropic\.com$' || true)"
    if [[ -n "$f" ]]; then echo "    邮箱 / e-mail addresses:" >&2; printf '      %s\n' $f >&2; hits=1; fi
    if [[ -n "$needles" && -s "$needles" ]]; then
      f="$(LC_ALL=C grep -r -l -F -f "$needles" "$x" || true)"
      if [[ -n "$f" ]]; then echo "    含真实 Firebase 地址 / 配对码 / real host or pair code in: ${f//$x\//}" >&2; hits=1; fi
    fi
    rm -rf "$x"
    [[ ! -d "$res/app.asar.unpacked" ]] || { echo "    unexpected app.asar.unpacked in $res" >&2; hits=1; }
  done
  [[ $hits == 0 ]] || die "Windows 安装包隐私检查没通过 / installer privacy scan failed"
  ok "Windows 安装包隐私检查通过 / installer privacy scan clean$([[ -n "$needles" && -s "$needles" ]] && echo " (+$(wc -l < "$needles" | tr -d ' ') secrets, not shown)")"
}

build() {
  local ver; ver="$(tr -d '[:space:]' < VERSION)"
  [[ "$ver" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "VERSION looks wrong: $ver"
  printf '==> 噜噜桌宠 Windows 安装包 v%s\n' "$ver"
  (cd "$PKG" && npm ci --ignore-scripts --no-audit --no-fund >/dev/null) || die "npm ci in windows/packaging failed"
  stage "$ver"
  rm -rf "$PKG/dist" "$OUT"
  mkdir -p "$OUT"
  local a
  for a in "${ARCHES[@]}"; do
    (cd "$PKG" && nice -n 10 npx --no-install electron-builder --win nsis "--$a" --publish never) \
      > "$PKG/build/electron-builder-$a.log" 2>&1 || { tail -40 "$PKG/build/electron-builder-$a.log" >&2; die "electron-builder ($a) failed"; }
    cp "$PKG/dist/LuluPet-Windows-Setup-$a.exe" "$OUT/"
    ok "LuluPet-Windows-Setup-$a.exe ($(du -h "$OUT/LuluPet-Windows-Setup-$a.exe" | cut -f1))"
  done
  scan "${LULUPET_PRIVACY_NEEDLES:-}"
  {
    echo "version $ver"
    echo "commit $(git rev-parse --short HEAD)$(git diff --quiet HEAD -- windows web Resources/Sounds VERSION || echo '-dirty')"
    for a in "${ARCHES[@]}"; do echo "sha256 $(sha "$OUT/LuluPet-Windows-Setup-$a.exe") LuluPet-Windows-Setup-$a.exe"; done
  } > "$MANIFEST"
  sed 's/^/    /' "$MANIFEST"
}

verify() {
  local ver="$1" line want name
  [[ -s "$MANIFEST" ]] || { echo "no $MANIFEST" >&2; return 1; }
  [[ "$(sed -n 's/^version //p' "$MANIFEST")" == "$ver" ]] || { echo "dist/windows was built for v$(sed -n 's/^version //p' "$MANIFEST"), not v$ver" >&2; return 1; }
  grep -q -- '-dirty$' "$MANIFEST" && { echo "dist/windows was built from uncommitted changes" >&2; return 1; }
  while read -r _ want name; do
    [[ -f "$OUT/$name" && "$(sha "$OUT/$name")" == "$want" ]] || { echo "$name missing or changed since the build" >&2; return 1; }
    echo "$OUT/$name"
  done < <(grep '^sha256 ' "$MANIFEST")
}

case "${1:-}" in
  build) build ;;
  scan) scan "${2:-}" ;;
  verify) [[ -n "${2:-}" ]] || die "usage: $0 verify X.Y.Z"; verify "$2" ;;
  *) sed -n '2,13p' "$0"; exit 2 ;;
esac
