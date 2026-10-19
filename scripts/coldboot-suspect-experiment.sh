#!/usr/bin/env bash
# 0911 冷启动嫌疑甄别实验：绕开 app，直连拉两次 gateway。
# 嫌疑1：崩溃循环把启动迁移检查点打失效 → 引擎每场全量预检（第二次仍慢）
# 嫌疑2：app config-sync 每次启动改写 openclaw.json → 触发全量预检（第二次快）
# 判定法：state 复制到隔离目录（含当时的 openclaw.json），连拉两场，
# 第二场不快 → 嫌疑1（引擎侧修）；第二场快 → 嫌疑2（app 侧修）。
set -u

REPO="D:/Development/项目/zoeclaw/newElectron1"
SRC_STATE="C:/Users/cy599/AppData/Roaming/NextWorkDev/openclaw-8.1/state"
RUNTIME="$REPO/vendor/openclaw-runtime/win-x64"
ENTRY="$RUNTIME/gateway-bundle.mjs"
ELECTRON_NODE="$REPO/node_modules/electron/dist/electron.exe"
EXP="/d/tmp/gw-exp"
HOME_DIR="$EXP/home"
STATE_COPY="$HOME_DIR/state"
PORT=48877
TOKEN=$(cat "$SRC_STATE/gateway-token" | tr -d '[:space:]')

run_boot() {
  local tag="$1"
  shift
  local log="$EXP/$tag.log"
  : > "$log"
  local t0=$(date +%s%3N)
  ELECTRON_RUN_AS_NODE=1 \
  NODE_COMPILE_CACHE="$STATE_COPY/.compile-cache" \
  OPENCLAW_PACKAGED_COMPILE_CACHE_RESPAWNED=1 \
  OPENCLAW_HOME="$HOME_DIR" \
  OPENCLAW_STATE_DIR="$STATE_COPY" \
  OPENCLAW_CONFIG_PATH="$STATE_COPY/openclaw.json" \
  OPENCLAW_GATEWAY_TOKEN="$TOKEN" \
  OPENCLAW_GATEWAY_PORT="$PORT" \
  OPENCLAW_NO_RESPAWN=1 \
  OPENCLAW_LOG_LEVEL=debug \
  OPENCLAW_GATEWAY_STARTUP_TRACE=1 \
  OPENCLAW_BUNDLED_PLUGINS_DIR="$RUNTIME/dist/extensions" \
  OPENCLAW_DISABLE_BONJOUR=1 \
  OPENCLAW_SKIP_CHANNELS=1 \
  OPENCLAW_SKIP_PROVIDERS=1 \
  OPENCLAW_SKIP_STARTUP_MODEL_PREWARM=1 \
  "$ELECTRON_NODE" "$ENTRY" gateway --bind loopback --port "$PORT" --token "$TOKEN" \
    >> "$log" 2>&1 &
  local pid=$!
  # 等探针翻绿（引擎可用判定点）或进程退出，最多 120s
  local probe_line=""
  for i in $(seq 1 240); do
    if probe_line=$(grep -m1 "probe-flipped-before-plugins" "$log" 2>/dev/null); then break; fi
    if ! kill -0 $pid 2>/dev/null; then break; fi
    sleep 0.5
  done
  local t_probe=$(date +%s%3N)
  # 再给 5s 让 trace 落盘，然后杀进程树
  sleep 5
  kill $pid 2>/dev/null
  sleep 1
  taskkill //PID $pid //T //F >/dev/null 2>&1 || true
  # 首行时间戳（进程 stdout 第一行）与探针时间戳相减
  local first_ts=$(grep -m1 -oE "2026-09-[0-9]+T[0-9:.]+\+08:00" "$log" || true)
  local probe_ts=$(grep -m1 "probe-flipped-before-plugins" "$log" | grep -oE "2026-09-[0-9]+T[0-9:.]+\+08:00" || true)
  echo "=== [$tag] pid=$pid probe_wall=$((t_probe - t0))ms first_ts=$first_ts probe_ts=$probe_ts"
  grep -m1 -E "cli\.main\.gateway-run-bootstrap|config-snapshot" "$log" | head -1 || true
  grep -c "config-snapshot" "$log" 2>/dev/null || true
}

# 0. 隔离环境
rm -rf "$EXP"
mkdir -p "$HOME_DIR"
cp -r "$SRC_STATE" "$STATE_COPY"
# 复制后把 openclaw.json 内容 hash 存档（后面比对引擎有没有改它）
sha256sum "$STATE_COPY/openclaw.json" | awk '{print $1}' > "$EXP/config-hash-run0.txt"

echo "########## RUN 1（复制态首启，等同 23:57 场景）##########"
run_boot run1

echo "########## 两次之间什么都不动（模拟无 config-sync）##########"
sha256sum "$STATE_COPY/openclaw.json" | awk '{print $1}' > "$EXP/config-hash-after-run1.txt"

echo "########## RUN 2（无任何改写的第二连发）##########"
run_boot run2
sha256sum "$STATE_COPY/openclaw.json" | awk '{print $1}' > "$EXP/config-hash-after-run2.txt"

echo "########## 判定 ##########"
echo "run2 的 probe_wall 显著小于 run1（如 <8s） → 嫌疑2（app config-sync 触发全量）"
echo "run2 仍然 ~20s → 嫌疑1（引擎检查点失效，全量重跑）"
echo "config hash: run0=$(cat "$EXP/config-hash-run0.txt" | cut -c1-12) after-run1=$(cat "$EXP/config-hash-after-run1.txt" | cut -c1-12) after-run2=$(cat "$EXP/config-hash-after-run2.txt" | cut -c1-12)"
echo "（hash 若在 run1 后变化 → 引擎自己启动时也改写 openclaw.json，注意甄别）"
