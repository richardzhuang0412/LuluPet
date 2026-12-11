#!/usr/bin/env bash
# 噜噜桌宠 Android 版（实验版）/ Builds the Android app (android/) into dist/android/.
#
#   scripts/android_build.sh build [--skip-tests]   release APK → dist/android/LuluPet-Android.apk (the release asset;
#                                                   versionName = VERSION) + manifest.txt (version / commit / sha256),
#                                                   signed with the release key, privacy-scanned
#   scripts/android_build.sh build --debug          debug APK → dist/android/LuluPet-Android-debug.apk (WebView debugging,
#                                                   accepts `--es devRelay http://127.0.0.1:<port>`; no manifest)
#   scripts/android_build.sh scan [NEEDLES]         privacy scan of the release APK (NEEDLES: file with extra fixed strings,
#                                                   one per line, e.g. the real Firebase host / pair code — never printed)
#   scripts/android_build.sh verify X.Y.Z           exit 0 and print the APK path if dist/android/ holds a release APK built
#                                                   from VERSION X.Y.Z (committed code) whose sha256 still matches the manifest
#   scripts/android_build.sh new-key                make a release key in $KEY_DIR (only if there is none)
#   (no command but options, e.g. `--debug --skip-tests` = build …, for older notes)
#
# Needs a JDK 17+ and the Android SDK (platform 36, build-tools). Defaults: $JAVA_HOME, else ~/Library/Android/jdk-*
# (Temurin), else /usr/libexec/java_home -v 17+; $ANDROID_HOME, else ~/Library/Android/sdk. See android/README.md.
#
# Signing (release): the key lives OUTSIDE the repo, in $LULUPET_ANDROID_KEYSTORE (default ~/LuluPet-keys/android/):
# keystore.properties (storeFile = file name next to it, passwords, alias) + the .jks. Every update must be signed with
# the same key, or Android refuses to install it over the old app (uninstalling first deletes the pairing on the phone),
# so the build stops if the key is missing instead of making a new one. Back that folder up; never commit it.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$PWD"
OUT_DIR="$ROOT/dist/android"
ASSET="LuluPet-Android.apk"
MANIFEST="$OUT_DIR/manifest.txt"
KEY_DIR="${LULUPET_ANDROID_KEYSTORE:-$HOME/LuluPet-keys/android}"
die() { printf '✗ %s\n' "$*" >&2; exit 1; }
ok()  { printf '  ✓ %s\n' "$*"; }
sha() { shasum -a 256 "$1" | cut -d' ' -f1; }

toolchain() {
  if [[ -z "${JAVA_HOME:-}" ]]; then
    for j in "$HOME"/Library/Android/jdk-*/Contents/Home; do [[ -x "$j/bin/java" ]] && JAVA_HOME="$j"; done
  fi
  if [[ -z "${JAVA_HOME:-}" ]]; then JAVA_HOME="$(/usr/libexec/java_home -v 17+ 2>/dev/null || true)"; fi
  [[ -n "${JAVA_HOME:-}" && -x "$JAVA_HOME/bin/java" ]] || die "no JDK 17+ (set JAVA_HOME; see android/README.md)"
  export JAVA_HOME
  export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
  [[ -d "$ANDROID_HOME/platforms" ]] || die "no Android SDK at $ANDROID_HOME (see android/README.md)"
  BT="$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)"
}

version() {
  local v; v="$(tr -d '[:space:]' < VERSION)"
  [[ "$v" =~ ^[0-9]+\.([0-9]+)\.([0-9]+)$ ]] || die "VERSION looks wrong: $v"
  # versionCode = major*10000 + minor*100 + patch (android/app/build.gradle.kts): monotonic only while minor / patch < 100
  (( BASH_REMATCH[1] < 100 && BASH_REMATCH[2] < 100 )) || die "VERSION $v: minor / patch ≥ 100 breaks the Android versionCode"
  echo "$v"
}

# The release key must exist outside any git checkout's tracked files. Never prints the properties.
check_key() {
  [[ -f "$KEY_DIR/keystore.properties" ]] || die "没有发布签名 / no release key in $KEY_DIR (keystore.properties).
    Every update must be signed with the same key. Restore the backup into $KEY_DIR, or point LULUPET_ANDROID_KEYSTORE at it.
    Only for a brand-new app: scripts/android_build.sh new-key"
  local store; store="$(sed -n 's/^storeFile=//p' "$KEY_DIR/keystore.properties" | head -1)"
  [[ -n "$store" && -f "$KEY_DIR/$(basename "$store")" ]] || die "keystore.properties in $KEY_DIR names a key file that is not there"
  if git -C "$KEY_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    git -C "$KEY_DIR" check-ignore -q "$KEY_DIR/keystore.properties" || die "$KEY_DIR is inside a git checkout and not ignored — refusing to build"
  fi
}

new_key() {
  toolchain
  [[ ! -e "$KEY_DIR/keystore.properties" ]] || die "$KEY_DIR already has a key — not replacing it"
  mkdir -p "$KEY_DIR"; chmod 700 "$KEY_DIR"
  local pass; pass="$(openssl rand -hex 20)"
  "$JAVA_HOME/bin/keytool" -genkeypair -keystore "$KEY_DIR/lulupet-local.jks" -storetype PKCS12 -alias lulupet \
    -keyalg RSA -keysize 3072 -validity 36500 -storepass "$pass" -keypass "$pass" \
    -dname "CN=LuluPet local build" >/dev/null 2>&1 || die "keytool failed"
  ( umask 077; printf 'storeFile=lulupet-local.jks\nstorePassword=%s\nkeyAlias=lulupet\nkeyPassword=%s\n' "$pass" "$pass" > "$KEY_DIR/keystore.properties" )
  ok "new release key in $KEY_DIR — back this folder up"
}

# Privacy scan of everything inside the APK (web/, dex, resources): real Firebase database hosts, home paths, e-mail
# addresses, and any NEEDLES given. Same checks as scripts/windows_installers.sh / linux_installers.sh.
scan() {
  local needles="${1:-}" apk="${2:-$OUT_DIR/$ASSET}" hits=0 x f
  [[ -f "$apk" ]] || die "no $apk — run build first"
  x="$(mktemp -d "${TMPDIR:-/tmp}/lulupet-andscan.XXXXXX")"
  unzip -q "$apk" -d "$x" || { rm -rf "$x"; die "unzip failed"; }
  f="$(cd "$x" && find . \( -name '*.jks' -o -name '*.keystore' -o -name 'keystore.properties' -o -path '*/tests/*' -o -path '*/js/ui/dev/*' \) -print)"
  if [[ -n "$f" ]]; then echo "    不该打进去的文件 / files that must not ship: $f" >&2; hits=1; fi
  f="$(LC_ALL=C grep -r -l -E '[A-Za-z0-9-]+\.(firebaseio\.com|firebasedatabase\.app)' "$x" || true)"
  if [[ -n "$f" ]]; then echo "    Firebase 数据库地址 / database host in: ${f//$x\//}" >&2; hits=1; fi
  f="$(LC_ALL=C grep -r -a -l -E "/Users/[A-Za-z]|[A-Za-z]:\\\\{1,2}Users\\\\{1,2}[A-Za-z]|/home/[a-z]" "$x" || true)"
  if [[ -n "$f" ]]; then echo "    用户目录路径 / home path in: ${f//$x\//}" >&2; hits=1; fi
  f="$(LC_ALL=C grep -r -I -h -o -E '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}' "$x" | sort -u \
       | grep -v -i -E '@(example\.(com|org|net|invalid)|[a-z0-9.-]+\.(invalid|test))$|^noreply@anthropic\.com$' || true)"
  if [[ -n "$f" ]]; then echo "    邮箱 / e-mail addresses:" >&2; printf '      %s\n' $f >&2; hits=1; fi
  if [[ -n "$needles" && -s "$needles" ]]; then
    f="$(LC_ALL=C grep -r -a -l -F -f "$needles" "$x" || true)"
    if [[ -n "$f" ]]; then echo "    含真实 Firebase 地址 / 配对码 / real host or pair code in: ${f//$x\//}" >&2; hits=1; fi
  fi
  rm -rf "$x"
  [[ $hits == 0 ]] || die "Android APK 隐私检查没通过 / Android APK privacy scan failed"
  ok "Android APK 隐私检查通过 / APK privacy scan clean$([[ -n "$needles" && -s "$needles" ]] && echo " (+$(wc -l < "$needles" | tr -d ' ') secrets, not shown)")"
}

build() {
  local debug=0 tests=1 a
  for a in "$@"; do
    case "$a" in
      --debug) debug=1 ;;
      --skip-tests) tests=0 ;;
      *) die "unknown option $a" ;;
    esac
  done
  local ver; ver="$(version)"
  toolchain
  printf 'sdk.dir=%s\n' "$ANDROID_HOME" > android/local.properties
  (( debug )) || check_key

  if (( tests )); then
    source scripts/lib/web_build.sh
    web_run_tests || exit 1
  fi

  local task src out
  task=$([[ $debug == 1 ]] && echo assembleDebug || echo assembleRelease)
  # app/src/test：纯 JVM 的单元测试（OemGuideTest、UpdateCheckTest）。AGP 9 只给 debug 建单元测试任务，release 打包也跑这一个。
  local tasks=("$task"); (( tests )) && tasks=(testDebugUnitTest "$task")
  echo "==> gradle ${tasks[*]} (Android v$ver$([[ $debug == 1 ]] && echo ", debug"))"
  ( cd android && nice -n 10 ./gradlew --no-daemon -q "-PluluKeystoreDir=$KEY_DIR" "${tasks[@]}" )
  src=$([[ $debug == 1 ]] && echo android/app/build/outputs/apk/debug/app-debug.apk || echo android/app/build/outputs/apk/release/app-release.apk)
  [[ -f "$src" ]] || die "no APK at $src"
  mkdir -p "$OUT_DIR"

  # version inside the APK = VERSION
  local badging; badging="$("$BT/aapt2" dump badging "$src")" || die "aapt2 dump badging failed"; badging="${badging%%$'\n'*}"
  [[ "$badging" == *"versionName='$ver'"* ]] || die "APK versionName is not $ver: $badging"

  if (( debug )); then
    out="$OUT_DIR/LuluPet-Android-debug.apk"
    cp "$src" "$out"
    "$BT/apksigner" verify "$out" >/dev/null || die "apksigner verify failed"
    echo "==> $out ($(du -h "$out" | cut -f1 | tr -d ' '))"
    return
  fi

  rm -f "$MANIFEST" "$OUT_DIR/$ASSET" "$OUT_DIR"/LuluPet-Android-[0-9]*.apk
  out="$OUT_DIR/$ASSET"
  cp "$src" "$out"
  # signed with the release key (not Android's debug key)
  local certs; certs="$("$BT/apksigner" verify --print-certs "$out")" || die "apksigner verify failed"
  grep -q "CN=Android Debug" <<<"$certs" && die "APK is signed with the debug key — release key not picked up"
  local signer; signer="$(sed -n 's/^Signer #1 certificate SHA-256 digest: //p' <<<"$certs" | head -1)"
  [[ -n "$signer" ]] || die "no signer certificate in the APK"
  ok "signed (cert sha256 ${signer:0:16}…)"
  scan "${LULUPET_PRIVACY_NEEDLES:-}" "$out"
  {
    echo "version $ver"
    echo "versionCode $(sed -n "s/.*versionCode='\([0-9]*\)'.*/\1/p" <<<"$badging")"
    echo "commit $(git rev-parse --short HEAD)$(git diff --quiet HEAD -- android web windows/renderer VERSION && [[ -z "$(git ls-files --others --exclude-standard -- android web)" ]] || echo '-dirty')"
    echo "signer $signer"
    echo "sha256 $(sha "$out") $ASSET"
  } > "$MANIFEST"
  sed 's/^/    /' "$MANIFEST"
  echo "==> $out ($(du -h "$out" | cut -f1 | tr -d ' '))"
  echo "    装到手机：adb install -r \"$out\"（或把 APK 发到手机上点开安装）"
}

verify() {
  local ver="$1" want name
  [[ -s "$MANIFEST" ]] || { echo "no $MANIFEST" >&2; return 1; }
  [[ "$(sed -n 's/^version //p' "$MANIFEST")" == "$ver" ]] || { echo "dist/android was built for v$(sed -n 's/^version //p' "$MANIFEST"), not v$ver" >&2; return 1; }
  grep -q -- '-dirty$' "$MANIFEST" && { echo "dist/android was built from uncommitted changes" >&2; return 1; }
  grep -q '^sha256 ' "$MANIFEST" || { echo "no sha256 in $MANIFEST" >&2; return 1; }
  while read -r _ want name; do
    [[ -f "$OUT_DIR/$name" && "$(sha "$OUT_DIR/$name")" == "$want" ]] || { echo "$name missing or changed since the build" >&2; return 1; }
    echo "$OUT_DIR/$name"
  done < <(grep '^sha256 ' "$MANIFEST")
}

case "${1:-}" in
  build) shift; build "$@" ;;
  --*) build "$@" ;;
  scan) scan "${2:-}" ;;
  verify) [[ -n "${2:-}" ]] || die "usage: $0 verify X.Y.Z"; verify "$2" ;;
  new-key) new_key ;;
  *) sed -n '2,16p' "$0"; exit 2 ;;
esac
