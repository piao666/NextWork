#!/usr/bin/env bash
# 极简两连发：起 gateway → 等 probe-flipped → 杀 → 再来一次
# 关键：剥掉 shell 里泄漏的 provider key（app spawn 时会剥，裸跑不剥会
# 触发 deepseek 插件自动配置 → npm view 网络超时 → 拒绝启动，0911 实测踩过）
cd /d/tmp/gw-exp
unset DEEPSEEK_API_KEY OPENAI_API_KEY ANTHROPIC_API_KEY XAI_API_KEY GEMINI_API_KEY GROQ_API_KEY 2>/dev/null || true
TOKEN=$(cat home/state/gateway-token | tr -d '[:space:]')
RUNTIME="D:/Development/项目/zoeclaw/newElectron1/vendor/openclaw-runtime/win-x64"
export ELECTRON_RUN_AS_NODE=1
export NODE_COMPILE_CACHE=/d/tmp/gw-exp/home/state/.compile-cache
export OPENCLAW_PACKAGED_COMPILE_CACHE_RESPAWNED=1
export OPENCLAW_HOME=/d/tmp/gw-exp/home
export OPENCLAW_STATE_DIR=/d/tmp/gw-exp/home/state
export OPENCLAW_CONFIG_PATH=/d/tmp/gw-exp/home/state/openclaw.json
export OPENCLAW_GATEWAY_TOKEN=$TOKEN
export OPENCLAW_GATEWAY_PORT=48877
export OPENCLAW_NO_RESPAWN=1
export OPENCLAW_LOG_LEVEL=debug
export OPENCLAW_GATEWAY_STARTUP_TRACE=1
export OPENCLAW_BUNDLED_PLUGINS_DIR="$RUNTIME/dist/extensions"
export OPENCLAW_DISABLE_BONJOUR=1
export OPENCLAW_SKIP_CHANNELS=1
export OPENCLAW_SKIP_PROVIDERS=1
export OPENCLAW_SKIP_STARTUP_MODEL_PREWARM=1
NODE="D:/Development/项目/zoeclaw/newElectron1/node_modules/electron/dist/electron.exe"

sha256sum home/state/openclaw.json | cut -c1-12 > hash-before.txt

for tag in run1 run2; do
  t0=$(date +%s%3N)
  "$NODE" "$RUNTIME/gateway-bundle.mjs" gateway --bind loopback --port 48877 --token "$TOKEN" > "$tag.log" 2>&1 &
  pid=$!
  for i in $(seq 1 300); do
    grep -q "probe-flipped-before-plugins" "$tag.log" 2>/dev/null && break
    kill -0 $pid 2>/dev/null || break
    sleep 0.5
  done
  t1=$(date +%s%3N)
  sleep 6
  taskkill //F //T //PID $pid >/dev/null 2>&1
  sleep 1
  echo "=== $tag: spawn→probe-flipped = $((t1 - t0))ms"
  grep -c "cli.bootstrap.config-snapshot" "$tag.log" || true
done

sha256sum home/state/openclaw.json | cut -c1-12 > hash-after.txt
echo "hash-before=$(cat hash-before.txt) hash-after=$(cat hash-after.txt)"
echo "--- run1 config-snapshot lines:"
grep "cli.bootstrap.config-snapshot" run1.log
echo "--- run2 config-snapshot lines:"
grep "cli.bootstrap.config-snapshot" run2.log
