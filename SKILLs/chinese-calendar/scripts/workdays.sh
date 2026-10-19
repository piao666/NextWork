#!/usr/bin/env bash
# Chinese Calendar - 中国法定节假日/工作日计算 CLI 入口
# 支持 macOS / Linux / Windows (Git Bash / WSL)
#
# 与 films-search / seedance 等技能同款三件套（.sh + .ps1 + .js）：
# 本文件只负责「找到 Node 运行时并把参数透传给 workdays.js」，
# 真正的计算全在 workdays.js 里，保证三个平台走同一份逻辑。

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SKILL_DIR="$(dirname "$SCRIPT_DIR")"

# ---- Resolve Node.js runtime ----
# 客户机不一定装了 Node，但产品自带 Electron —— 它带 Node 运行时，
# 置 ELECTRON_RUN_AS_NODE=1 即可当 node 用。两条路都不可用才硬失败。
NODE_BIN=""
NODE_ENV_PREFIX=()

if command -v node > /dev/null 2>&1; then
  NODE_BIN="node"
elif [ -n "${LOBSTERAI_ELECTRON_PATH:-}" ] && [ -x "${LOBSTERAI_ELECTRON_PATH}" ]; then
  NODE_BIN="$LOBSTERAI_ELECTRON_PATH"
  NODE_ENV_PREFIX=("ELECTRON_RUN_AS_NODE=1")
else
  echo '{"success":false,"error":"未找到 Node.js 运行时。请安装 Node.js 或确保 LobsterAI Electron 可用。"}' >&2
  exit 1
fi

# ---- Load .env configuration ----
# 本技能不依赖任何密钥，这里保留只为与其它技能模板一致，
# 并允许通过 .env 覆盖数据源地址（排障时用）。
if [ -f "$SKILL_DIR/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  source "$SKILL_DIR/.env" 2>/dev/null || true
  set +a
fi

# ---- Execute core script ----
if [ ${#NODE_ENV_PREFIX[@]} -gt 0 ]; then
  exec env "${NODE_ENV_PREFIX[@]}" "$NODE_BIN" "$SCRIPT_DIR/workdays.js" "$@"
else
  exec "$NODE_BIN" "$SCRIPT_DIR/workdays.js" "$@"
fi