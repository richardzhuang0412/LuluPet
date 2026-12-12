#!/usr/bin/env bash
# Linux 安装包（噜噜桌宠 .deb + .rpm + AppImage，x64 + arm64）/ Linux packages.
#
#   scripts/linux_installers.sh build              stage + build the six packages into dist/linux/, scan, write the manifest
#   scripts/linux_installers.sh scan [NEEDLES]     privacy scan of the unpacked apps (NEEDLES: file with extra fixed
#                                                  strings, one per line, e.g. the real Firebase host / pair code)
#   scripts/linux_installers.sh verify X.Y.Z       exit 0 and print the package paths if dist/linux/ holds packages
#                                                  built from VERSION X.Y.Z whose sha256 still match the manifest
#
# Same Electron app as Windows (windows/main.js etc., Linux branches in windows/linux.js), same electron-builder pin
# (windows/packaging/package-lock.json, --ignore-scripts) and config file (windows/packaging/electron-builder.yml,
# `linux` / `deb` / `rpm` / `appImage` sections; rpm-after-remove.tpl). Builds on macOS: electron-builder downloads Electron, fpm and the AppImage
# tools (checksummed) into ~/Library/Caches/electron and ~/Library/Caches/electron-builder. The .rpm needs rpmbuild
# (fpm calls it; macOS: `brew install rpm`).
# Shares windows/packaging/build and dist with scripts/windows_installers.sh: run one build at a time.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
PKG="$ROOT/windows/packaging"
STAGE="$PKG/build/stage"
OUT="$ROOT/dist/linux"
MANIFEST="$OUT/manifest.txt"
ARCHES=(x64 arm64)
KINDS=(deb rpm AppImage)

die() { printf '✗ %s\n' "$*" >&2; exit 1; }
ok()  { printf '  ✓ %s\n' "$*"; }
PY="$(command -v python3 || command -v python)" || true
copy_tree() { local src="$1" dst="$2"; shift 2; mkdir -p "$dst"; tar -C "$src" "${@/#/--exclude=}" -cf - . | tar -C "$dst" -xf -; }
sha() { if command -v shasum >/dev/null; then shasum -a 256 "$1" | cut -d' ' -f1; else sha256sum "$1" | cut -d' ' -f1; fi; }
# electron-builder's unpacked dir per arch
unpacked() { [[ "$1" == x64 ]] && echo "$PKG/dist-linux/linux-unpacked" || echo "$PKG/dist-linux/linux-$1-unpacked"; }
# electron-builder names the files the distro way (deb: amd64 / arm64, rpm: x86_64 / aarch64, AppImage: x86_64 / arm64);
# we ship x64 / arm64 like Windows
built_file() {
  local a="$1" k="$2" n
  case "$a/$k" in x64/deb) n=amd64 ;; x64/rpm | x64/AppImage) n=x86_64 ;; arm64/rpm) n=aarch64 ;; *) n="$a" ;; esac
  echo "$PKG/dist-linux/LuluPet-Linux-$n.$k"
}

stage() {
  local ver="$1"
  rm -rf "$PKG/build"
  mkdir -p "$STAGE/app" "$STAGE/extra/Resources" "$STAGE/icons"
  cp windows/main.js windows/preload.js windows/update-check.js windows/update-key.js windows/fullscreen.js windows/notify.js windows/linux.js windows/overrides.json "$STAGE/app/"
  cp -R windows/renderer "$STAGE/app/renderer"
  # desktopName: Electron's app_id / WM_CLASS (= the .desktop file, linux.executableName), so GNOME shows the right icon / name.
  "$PY" - "$STAGE/app/package.json" "$ver" <<'PY'
import json, sys
json.dump({"name": "lulupet", "productName": "噜噜桌宠", "version": sys.argv[2], "description": "噜噜桌宠",
           "author": "LuluPet", "main": "main.js", "private": True, "desktopName": "lulupet.desktop",
           "homepage": "https://github.com/richardzhuang0412/LuluConnect",
           "license": "MIT (code); character art and sounds: personal non-commercial use only, see NOTICE.md"},
          open(sys.argv[1], "w", encoding="utf-8"), ensure_ascii=False, indent=2)
PY
  copy_tree web "$STAGE/extra/web" ./tests .DS_Store ./js/ui/dev
  printf '{"version": "%s"}\n' "$ver" > "$STAGE/extra/web/version.json"
  copy_tree Resources/Sounds "$STAGE/extra/Resources/Sounds" .DS_Store
  printf '%s\n' "$ver" > "$STAGE/extra/VERSION"
  "$PY" - web/icons/icon-512.png "$STAGE/icons" <<'PY'
import sys
from PIL import Image
im = Image.open(sys.argv[1]).convert("RGBA")
for s in (16, 24, 32, 48, 64, 128, 256, 512):
    im.resize((s, s), Image.LANCZOS).save(f"{sys.argv[2]}/{s}x{s}.png")
PY
  ok "staged v$ver ($(du -sh "$STAGE" | cut -f1))"
}

# Privacy scan of what ships (resources/: app.asar, web/, sounds, VERSION — not Electron's own binaries / licences):
# real Firebase database hosts, home paths, e-mail addresses, and any NEEDLES given. Same checks as the Windows script.
scan() {
  local needles="${1:-}" hits=0 a d res
  for a in "${ARCHES[@]}"; do
    d="$(unpacked "$a")"
    [[ -d "$d" ]] || die "no unpacked app at $d — run build first"
    res="$d/resources"
    local x; x="$(mktemp -d "${TMPDIR:-/tmp}/lulupet-linscan.XXXXXX")"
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
  [[ $hits == 0 ]] || die "Linux 安装包隐私检查没通过 / Linux package privacy scan failed"
  ok "Linux 安装包隐私检查通过 / package privacy scan clean$([[ -n "$needles" && -s "$needles" ]] && echo " (+$(wc -l < "$needles" | tr -d ' ') secrets, not shown)")"
}

build() {
  local ver; ver="$(tr -d '[:space:]' < VERSION)"
  [[ "$ver" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "VERSION looks wrong: $ver"
  printf '==> 噜噜桌宠 Linux 安装包 v%s\n' "$ver"
  command -v rpmbuild >/dev/null || die "no rpmbuild (the .rpm needs it): brew install rpm"
  (cd "$PKG" && npm ci --ignore-scripts --no-audit --no-fund >/dev/null) || die "npm ci in windows/packaging failed"
  stage "$ver"
  rm -rf "$PKG/dist-linux" "$OUT"
  mkdir -p "$OUT"
  local a k f
  for a in "${ARCHES[@]}"; do
    (cd "$PKG" && nice -n 10 npx --no-install electron-builder --linux deb rpm AppImage "--$a" --publish never -c.directories.output=dist-linux -c.productName=LuluPet -c.toolsets.appimage=1.0.3) \
      > "$PKG/build/electron-builder-linux-$a.log" 2>&1 || { tail -40 "$PKG/build/electron-builder-linux-$a.log" >&2; die "electron-builder (linux $a) failed"; }
    for k in "${KINDS[@]}"; do
      f="LuluPet-Linux-$a.$k"
      [[ -f "$(built_file "$a" "$k")" ]] || die "electron-builder made no $(basename "$(built_file "$a" "$k")")"
      cp "$(built_file "$a" "$k")" "$OUT/$f"
      ok "$f ($(du -h "$OUT/$f" | cut -f1))"
    done
  done
  scan "${LULUPET_PRIVACY_NEEDLES:-}"
  {
    echo "version $ver"
    echo "commit $(git rev-parse --short HEAD)$(git diff --quiet HEAD -- windows web Resources/Sounds VERSION || echo '-dirty')"
    for a in "${ARCHES[@]}"; do for k in "${KINDS[@]}"; do echo "sha256 $(sha "$OUT/LuluPet-Linux-$a.$k") LuluPet-Linux-$a.$k"; done; done
  } > "$MANIFEST"
  sed 's/^/    /' "$MANIFEST"
}

verify() {
  local ver="$1" want name
  [[ -s "$MANIFEST" ]] || { echo "no $MANIFEST" >&2; return 1; }
  [[ "$(sed -n 's/^version //p' "$MANIFEST")" == "$ver" ]] || { echo "dist/linux was built for v$(sed -n 's/^version //p' "$MANIFEST"), not v$ver" >&2; return 1; }
  grep -q -- '-dirty$' "$MANIFEST" && { echo "dist/linux was built from uncommitted changes" >&2; return 1; }
  while read -r _ want name; do
    [[ -f "$OUT/$name" && "$(sha "$OUT/$name")" == "$want" ]] || { echo "$name missing or changed since the build" >&2; return 1; }
    echo "$OUT/$name"
  done < <(grep '^sha256 ' "$MANIFEST")
}

case "${1:-}" in
  build) build ;;
  scan) scan "${2:-}" ;;
  verify) [[ -n "${2:-}" ]] || die "usage: $0 verify X.Y.Z"; verify "$2" ;;
  *) sed -n '2,15p' "$0"; exit 2 ;;
esac
