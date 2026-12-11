#!/usr/bin/env bash
# 噜噜中转统计 / 意见反馈的读取令牌（docs/upgrade-compat.md §38）：
#   1. 没有就生成一个随机令牌，存到 ~/LuluPet-keys/relay-stats-token（权限 600）；已经有了就不动它。
#   2. 打印把它装成 Worker 密钥的命令（这个脚本自己不运行 wrangler、不部署、不打印令牌）。
# 令牌装上以后中转才开始统计、才收反馈；scripts/relay_daily_report.mjs 用同一个文件读统计。
set -euo pipefail

KEYS="${LULUPET_KEYS_DIR:-$HOME/LuluPet-keys}"
FILE="$KEYS/relay-stats-token"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

umask 077
mkdir -p "$KEYS"
chmod 700 "$KEYS"
if [[ -s "$FILE" ]]; then
  echo "令牌已经有了：$FILE（没有改动）"
else
  # 32 字节随机数，base64url，没有换行
  openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n' > "$FILE"
  echo "生成了新令牌：$FILE"
fi
chmod 600 "$FILE"

cat <<EOF

装到 Cloudflare（在自己的终端里运行；需要已经 npx wrangler login；wrangler.toml 里要有 STATS 绑定和 v2 迁移，
见 relay/worker/wrangler.toml.template）：

  cd "$ROOT/relay/worker" && npx wrangler secret put STATS_TOKEN < "$FILE"

然后部署一次 Worker（迁移 v2 会建 RelayStats）。之后每天：

  node "$ROOT/scripts/relay_daily_report.mjs"

本地 Node 中转试用：node relay/node/server.mjs --stats-token-file "$FILE"
EOF
