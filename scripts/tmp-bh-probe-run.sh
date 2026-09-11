#!/usr/bin/env bash
# 探针场：起带 pst-call 计数的 gateway，输出 run-bh7.log
cd /d/tmp/gw-exp || exit 1
unset DEEPSEEK_API_KEY OPENAI_API_KEY ANTHROPIC_API_KEY XAI_API_KEY GEMINI_API_KEY GROQ_API_KEY 2>/dev/null || true
TOKEN=$(cat home/state/gateway-token | tr -d '[:space:]')
export ELECTRON_RUN_AS_NODE=1
export NODE_COMPILE_CACHE=/d/tmp/gw-exp/home/state/.compile-cache
export OPENCLAW_PACKAGED_COMPILE_CACHE_RESPAWNED=1
export OPENCLAW_HOME=/d/tmp/gw-exp/home
export OPENCLAW_STATE_DIR=/d/tmp/gw-exp/home/state
export OPENCLAW_CONFIG_PATH=/d/tmp/gw-exp/home/state/openclaw.json
export OPENCLAW_GATEWAY_TOKEN=$TOKEN
export OPENCLAW_NO_RESPAWN=1
export OPENCLAW_SUPERVISOR_MODE=external
export OPENCLAW_GATEWAY_STARTUP_TRACE=1
export OPENCLAW_BUNDLED_PLUGINS_DIR="D:/Development/项目/zoeclaw/newElectron1/vendor/openclaw-runtime/win-x64/dist/extensions"
export OPENCLAW_DISABLE_BONJOUR=1
export OPENCLAW_SKIP_CHANNELS=1
export OPENCLAW_SKIP_PROVIDERS=1
export OPENCLAW_SKIP_STARTUP_MODEL_PREWARM=1
"D:/Development/项目/zoeclaw/newElectron1/node_modules/electron/dist/electron.exe" \
  "D:/Development/项目/zoeclaw/newElectron1/vendor/openclaw-runtime/win-x64/gateway-bundle.mjs" \
  gateway --bind loopback --port 48877 --token "$TOKEN" > run-bh7.log 2>&1 &
echo "spawned pid=$!"
