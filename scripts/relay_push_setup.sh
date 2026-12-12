#!/usr/bin/env bash
# 噜噜中转的网页推送（Web Push）密钥（docs/upgrade-compat.md §40）：
#   1. 没有就生成一对 VAPID 密钥（P-256），存到 ~/LuluPet-keys/relay-vapid.json（权限 600）；已经有了就不动它。
#   2. 打印把它装成 Worker 密钥的命令（这个脚本自己不运行 wrangler、不部署、不打印私钥）。
# 装上以后中转才会发推送、/_relay/push/key 才有公钥（网页从那里取，不用改网页代码）。
#
#   scripts/relay_push_setup.sh            生成（如果还没有）并打印命令
#   LULUPET_VAPID_SUBJECT=mailto:… scripts/relay_push_setup.sh   第一次生成时换联系地址（默认 https://app.richzlulupet.com）
#
# 换钥匙（--rotate 不提供：先手动把旧文件挪走再运行）会让所有浏览器下次打开时重新订阅；没打开前收不到推送。
set -euo pipefail

KEYS="${LULUPET_KEYS_DIR:-$HOME/LuluPet-keys}"
FILE="$KEYS/relay-vapid.json"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SUBJECT="${LULUPET_VAPID_SUBJECT:-https://app.richzlulupet.com}"
[[ "$SUBJECT" =~ ^(mailto:|https://)[^[:space:]]+$ ]] || { echo "✗ LULUPET_VAPID_SUBJECT 要以 mailto: 或 https:// 开头" >&2; exit 1; }

umask 077
mkdir -p "$KEYS"
chmod 700 "$KEYS"
if [[ -s "$FILE" ]]; then
  echo "推送密钥已经有了：$FILE（没有改动）"
else
  # WebCrypto (Node ≥ 22): the same key format as web-push ({publicKey: 65-byte point, privateKey: 32-byte d}, base64url)
  SUBJECT="$SUBJECT" node --input-type=module -e '
    const k = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const jwk = await crypto.subtle.exportKey("jwk", k.privateKey);
    const pub = Buffer.from(await crypto.subtle.exportKey("raw", k.publicKey)).toString("base64url");
    process.stdout.write(JSON.stringify({ publicKey: pub, privateKey: jwk.d, subject: process.env.SUBJECT }));
  ' > "$FILE.tmp"
  mv "$FILE.tmp" "$FILE"
  echo "生成了新的推送密钥：$FILE"
fi
chmod 600 "$FILE"
PUBLIC="$(node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).publicKey)' "$FILE")"
[[ "$PUBLIC" =~ ^B[A-Za-z0-9_-]{86}$ ]] || { echo "✗ $FILE 里的公钥格式不对" >&2; exit 1; }

# Each command pipes one field of the file into wrangler: the private key never appears on the screen or in history.
field() { echo "node -e 'process.stdout.write(JSON.parse(require(\"fs\").readFileSync(process.argv[1],\"utf8\")).$1)' \"$FILE\""; }
cat <<EOF

公钥（可以公开，网页从 https://<中转>/_relay/push/key 取）：
  $PUBLIC

装到 Cloudflare（在自己的终端里运行；需要已经 npx wrangler login）：

  cd "$ROOT/relay/worker"
  $(field publicKey) | npx wrangler secret put VAPID_PUBLIC_KEY
  $(field privateKey) | npx wrangler secret put VAPID_PRIVATE_KEY
  $(field subject) | npx wrangler secret put VAPID_SUBJECT

然后部署一次 Worker（npx wrangler deploy）。检查：curl -s https://relay.richzlulupet.com/_relay/push/key 应该返回上面的公钥。

本地 Node 中转试用：node relay/node/server.mjs --vapid-file "$FILE"
EOF
