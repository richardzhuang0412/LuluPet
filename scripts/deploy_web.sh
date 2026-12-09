#!/usr/bin/env bash
# Deploy the web version (web/) to Firebase Hosting of the pair's own Firebase project.
#
#   scripts/deploy_web.sh [--dry-run] [--preview NAME]
#
# --preview NAME deploys to a Firebase Hosting preview channel instead of the live site: a separate URL
# (https://<project>--NAME-<hash>.web.app, printed at the end) that expires after 30 days. Used to let the user try
# web iterations without touching the live version.
#
# The project id is NOT in the repo (it is part of the database host name): it is read from
# ~/.config/lulupet/firebase_project (override: $LULUPET_FIREBASE_PROJECT_FILE). `firebase login` is done once by the
# user. The site is built in a scratch dir (scripts/lib/web_build.sh, shared with deploy_web_public.sh): web/ minus
# tests / dev files, web/version.json = VERSION, and a generated firebase.json with real response headers (CSP,
# noindex, caching).
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/lib/web_build.sh

DRY=0; PREVIEW=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --preview) PREVIEW="${2:-}"; shift; [[ "$PREVIEW" =~ ^[a-z0-9-]{1,20}$ ]] || { echo "✗ --preview needs a short name like v2a" >&2; exit 1; } ;;
    *) echo "✗ unknown option $1" >&2; exit 2 ;;
  esac
  shift
done
PROJECT_FILE="${LULUPET_FIREBASE_PROJECT_FILE:-$HOME/.config/lulupet/firebase_project}"
die() { echo "✗ $*" >&2; exit 1; }
[[ -d web ]] || die "web/ not found"
[[ -s "$PROJECT_FILE" ]] || die "no Firebase project id at $PROJECT_FILE (one line, e.g. my-project-1234)"
PROJECT="$(tr -d '[:space:]' < "$PROJECT_FILE")"
[[ "$PROJECT" =~ ^[a-z0-9-]{4,40}$ ]] || die "project id in $PROJECT_FILE looks wrong"
VER="$(tr -d '[:space:]' < VERSION)"

web_run_tests || exit 1

STAGE="$(mktemp -d "${TMPDIR:-/tmp}/lulupet-web.XXXXXX")"
trap 'rm -rf "$STAGE"' EXIT
web_stage "$STAGE/public" "$VER"

python3 - "$STAGE/firebase.json" "$WEB_CACHE_DEFAULT" "$WEB_CACHE_HASHED" "${WEB_HEADERS[@]}" <<'PY'
import json, sys
path, cache_default, cache_hashed, *kv = sys.argv[1:]
common = [{"key": k, "value": v} for k, v in zip(kv[::2], kv[1::2])]
cfg = {"hosting": {
    "public": "public",
    "cleanUrls": False,
    "headers": [
        {"source": "**", "headers": common + [{"key": "Cache-Control", "value": cache_default}]},
        {"source": "/assets/**", "headers": [{"key": "Cache-Control", "value": cache_hashed}]},
        {"source": "/assets/manifest.json", "headers": [{"key": "Cache-Control", "value": cache_default}]},
    ],
}}
json.dump(cfg, open(path, "w"), indent=1)
PY

web_summary "$STAGE/public" "$VER"
if (( DRY )); then echo "==> dry run：不部署 / not deploying"; exit 0; fi
if [[ -n "$PREVIEW" ]]; then
  ( cd "$STAGE" && npx --yes firebase-tools@latest hosting:channel:deploy "$PREVIEW" --expires 30d --project "$PROJECT" --non-interactive 2>&1 | grep -v "npm warn" ) \
    || die "firebase preview deploy failed（没登录？运行 npx firebase-tools login）"
  echo "✓ 网页版 v$VER 预览版「$PREVIEW」已部署（正式网址不变）/ preview deployed"
else
  ( cd "$STAGE" && npx --yes firebase-tools@latest deploy --only hosting --project "$PROJECT" --non-interactive 2>&1 | grep -v "npm warn" ) \
    || die "firebase deploy failed（没登录？运行 npx firebase-tools login）"
  echo "✓ 网页版 v$VER 已部署 / deployed"
fi
