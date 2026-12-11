# Shared by scripts/deploy_web.sh (a pair's own Firebase Hosting) and scripts/deploy_web_public.sh (the author's public
# copy on Cloudflare): the one place that decides what of web/ is deployed and which response headers it gets.
# Source it from the repo root; it defines functions and variables only.

# Same CSP as the <meta> in web/index.html (the header also covers sw.js / workers). The relay host is
# web/js/core/hosted.js RELAY_URL (docs/upgrade-compat.md: change all three together).
WEB_CSP="default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; worker-src 'self'; connect-src 'self' https://*.firebaseio.com https://*.firebasedatabase.app https://api.open-meteo.com https://geocoding-api.open-meteo.com https://relay.richzlulupet.com wss://relay.richzlulupet.com; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

# Sent with every response (name, value).
WEB_HEADERS=(
  "Content-Security-Policy" "$WEB_CSP"
  "X-Robots-Tag" "noindex, nofollow"
  "Referrer-Policy" "no-referrer"
  "X-Content-Type-Options" "nosniff"
  "Permissions-Policy" "camera=(), microphone=(), geolocation=(), payment=()"
)
# Caching: everything revalidates (no-cache) except the content-hashed files under /assets/, which never change
# (immutable for a year); /assets/manifest.json is not hashed and revalidates.
WEB_CACHE_DEFAULT="no-cache"
WEB_CACHE_HASHED="public, max-age=31536000, immutable"

# The web tests (skipped when the checkout has no web/tests or no Node).
web_run_tests() {
  if [[ -d web/tests ]] && command -v node >/dev/null; then
    echo "==> node --test web/tests"
    node --test "web/tests/**/*.test.mjs" >/dev/null || { echo "✗ web tests failed (run: node --test \"web/tests/**/*.test.mjs\")" >&2; return 1; }
  fi
}

# web_stage DEST VERSION: copy what is served into DEST — web/ minus tests, dev harnesses and notes — and write
# version.json. Nothing else (no source maps, no build step: the web app is plain static files).
web_stage() {
  local dest="$1" ver="$2"
  mkdir -p "$dest"
  rsync -a --exclude tests/ --exclude 'js/ui/dev/' --exclude '.DS_Store' --exclude '*.md' web/ "$dest/"
  printf '{"version": "%s"}\n' "$ver" > "$dest/version.json"
  [[ ! -e "$dest/tests" && ! -e "$dest/js/ui/dev" ]] || { echo "✗ dev files in the staged site" >&2; return 1; }
}

# web_summary DEST VERSION: one line about what is going out.
web_summary() {
  echo "==> 网页版 v$2：$(find "$1" -type f | wc -l | tr -d ' ') 个文件，$(du -sh "$1" | cut -f1)"
}
