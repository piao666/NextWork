#!/usr/bin/env bash
#
# NextWork 首开主题闪动调试脚本（macOS）— 一键：记录快照 → 清缓存 → 启动抓日志 → 截屏
#
# 用法：
#   ./theme-flash-debug.sh [profile]           # profile: prod(默认) | test
#   ./theme-flash-debug.sh prod /Applications/NextWork.app   # 显式指定 app 路径
#
# 产物（输出到 ~/Desktop/nextwork-theme-debug-<时间戳>/）：
#   preflight.txt   启动前后的主题快照（config theme / 系统深浅色 / 注入 query 源）
#   app.log         Electron 主进程 + 渲染进程 console（--enable-logging）
#   shot-*.png      运行期间每 5s 一张全屏截图，用于比对准点闪动（需“屏幕录制”权限）
#   summary.txt     整个脚本的事件时间线（每个 act 的时间戳）
#
# 只清理缓存目录（Local Storage / Session Storage / Cache / Code Cache / GPUCache），
# 保留 nextclaw.sqlite（主题设置）与 skins/ —— 不删用户数据。
# 判断流程见 summary.txt 末尾的建议说明。
#
set -uo pipefail

# ---------------------------------------------------------------------------
# 配置
# ---------------------------------------------------------------------------

PROFILE="${1:-prod}"
APP_ARG="${2:-}"

case "$PROFILE" in
  test)
    APP_NAME="NextWorkTest"
    APP_BUNDLE="NextWork Test"
    APP_ID="com.nextwork.test"
    ;;
  dev|dev-prod)
    echo "ERROR: 该脚本只用于打包环境（prod/test）。dev 请在源码环境里起 vite + electron。"
    exit 1
    ;;
  *)
    PROFILE="prod"
    APP_NAME="NextWork"
    APP_BUNDLE="NextWork"
    APP_ID="com.nextwork.app"
    ;;
esac

HOME_DIR="$HOME"
DATA_DIR="$HOME_DIR/Library/Application Support/$APP_NAME"
OUT_DIR="${OUT_DIR:-"$HOME_DIR/Desktop/nextwork-theme-debug-$(date +%Y%m%d-%H%M%S)"}"

# 缓存目录（Application Support 下 Chromium 数据）—— 清空模拟首开
CACHE_DIRS=(
  "$DATA_DIR/Local Storage"
  "$DATA_DIR/Session Storage"
  "$DATA_DIR/Cache"
  "$DATA_DIR/Code Cache"
  "$DATA_DIR/GPUCache"
)
PRESERVE=("$DATA_DIR" "$DATA_DIR/nextclaw.sqlite" "$DATA_DIR/skins")

SCREENSHOT_INTERVAL=5   # 秒
RUN_SECONDS=45          # 自动停掉的时长（覆盖首开 + 引擎加载窗口）

LOG_PREFIX="[theme-debug]"

# ---------------------------------------------------------------------------
# 辅助
# ---------------------------------------------------------------------------

now_ts() { date '+%Y-%m-%d %H:%M:%S'; }
log()    { printf '%s %s %s\n' "$(now_ts)" "$LOG_PREFIX" "$*" | tee -a "$SUMMARY"; }
log_raw(){ printf '%s' "$*" >> "$SUMMARY"; }

die() {
  log "ERROR: $*"
  exit 1
}

find_bundle() {
  local bundle="$1"
  if [ -n "$APP_ARG" ]; then
    [ -d "$APP_ARG" ] && { printf '%s' "$APP_ARG"; return; }
    die "未找到 app: $APP_ARG"
  fi
  for candidate in \
    "/Applications/$bundle.app" \
    "$HOME_DIR/Applications/$bundle.app"
  do
    if [ -d "$candidate" ]; then
      printf '%s' "$candidate"
      return
    fi
  done
  die "未找到 $bundle.app，请把 app 拖到 /Applications 或用参数指定路径"
}

# 读 sqlite 的 app_config（失败输出 raw）,theme 是 JSON 里的 theme / themeId 字段
read_config_theme() {
  [ -f "$DATA_DIR/nextclaw.sqlite" ] || { echo "sqlite 不存在"; return; }
  local raw
  raw="$(sqlite3 "$DATA_DIR/nextclaw.sqlite" "SELECT value FROM kv WHERE key='app_config';" 2>/dev/null || true)"
  if [ -z "$raw" ]; then
    echo "(app_config 为空)"
    return
  fi
  printf '%s' "$raw" | python3 -c '
import json,sys
try:
    d=json.load(sys.stdin)
    print(f"theme={d.get(\"theme\")} themeId={d.get(\"themeId\")}")
except Exception as e:
    print(f"(解析失败: {e}) raw={sys.stdin.read()[:200]}")
' 2>/dev/null || echo "raw=$raw"
}

system_appearance() {
  if [ "$(defaults read -g AppleInterfaceStyle 2>/dev/null)" = "Dark" ]; then
    echo "dark"
  else
    echo "light"
  fi
}

# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------

mkdir -p "$OUT_DIR"
SUMMARY="$OUT_DIR/summary.txt"

# Act 0: 找 app + 前置快照
BUNDLE="$(find_bundle "$APP_BUNDLE")"
BIN="$BUNDLE/Contents/MacOS/$APP_BUNDLE"
log "== act0: 启动前置快照 =="
log "profile=$PROFILE bundle=$BUNDLE"
log "system-appearance=$(system_appearance)"
log "config: $(read_config_theme)"
{
  echo "# preflight: $PROFILE @ $(now_ts)"
  echo "system-appearance = $(system_appearance)"
  echo "config = $(read_config_theme)"
  echo "data-dir = $DATA_DIR"
  echo "would-clear = "
  for d in "${CACHE_DIRS[@]}"; do [ -e "$d" ] && echo "  $d"; done
  echo "preserved = nextclaw.sqlite, skins/"
} > "$OUT_DIR/preflight.txt"

# Act 1: 杀旧实例（先优雅 quit，再强杀）
log "== act1: 停止已运行的 app =="
osascript -e "quit app \"$APP_BUNDLE\"" >/dev/null 2>&1
sleep 2
pkill -9 -f "$APP_BUNDLE/Contents/MacOS" 2>/dev/null && log "pkill 残留进程" || log "无残留进程"
sleep 1

# Act 2: 清缓存（模拟首开）
log "== act2: 清理缓存（保留 sqlite/skins）=="
for d in "${CACHE_DIRS[@]}"; do
  if [ -e "$d" ]; then
    rm -rf "$d"
    log "已清除 $d"
  else
    log "不存在(跳过) $d"
  fi
done

# Act 3: 启动 + 抓日志
log "== act3: 启动 $APP_BUNDLE (--enable-logging, $RUN_SECONDS 秒后自动停止) =="
START_TS="$(now_ts)"
ELECTRON_ENABLE_LOGGING=1 "$BIN" --enable-logging > "$OUT_DIR/app.log" 2>&1 &
APP_PID=$!
log "started pid=$APP_PID at $START_TS"

# Act 4: 截屏 + 等待
log "== act4: 观察窗口（每 ${SCREENSHOT_INTERVAL}s 截屏）=="
elapsed=0
while [ "$elapsed" -lt "$RUN_SECONDS" ]; do
  shot="$OUT_DIR/shot-$(date +%H%M%S).png"
  screencapture -x "$shot" 2>/dev/null \
    && log "screenshot -> $shot" \
    || log "screenshot 失败（首次需在系统设置→隐私→屏幕录制中授权终端）"
  sleep "$SCREENSHOT_INTERVAL"
  elapsed=$((elapsed + SCREENSHOT_INTERVAL))
done

# Act 5: 停止 + 收尾
log "== act5: 停止 =="
kill "$APP_PID" 2>/dev/null
pkill -9 -f "$APP_BUNDLE/Contents/MacOS" 2>/dev/null
sleep 2
{
  echo ""
  echo "# post-run @ $(now_ts)"
  echo "system-appearance = $(system_appearance)"
  echo "config(after) = $(read_config_theme)"
} >> "$OUT_DIR/preflight.txt"

log "== 完成 =="
log "产物目录: $OUT_DIR"
log ""
log "第一步看 preflight.txt："
log "  若 config=dark 而 system-appearance=light，就是经典的“首开两帧浅色”根因"
log "  新包含 b6e06b92 修复后，config=dark 时首帧应直接钉深色，不再有浅色帧"
log ""
log "app.log 里搜 CONSOLE：渲染进程的 data-theme 相关 console 会带 [INFO:CONSOLE] 前缀"