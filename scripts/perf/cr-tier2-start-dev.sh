#!/bin/sh
# Step 3 真机验证：引擎侧路由（sessions.patch 通道）。COWORK_ENGINE_ROUTE_TIER=1
# 开引擎侧分类+升档；direct 通道 flag 全关（隔离验证对象）。
# 引擎 running 时 UI 发消息即走引擎链路（runTurn），观察：
#   [CoworkEngineRoute] classify session=... result=.../... tier=strong
#   sessions.patch ... model g-5.5
# COWORK_DIRECT_CLASSIFY_TIMEOUT_MS=9000：验证期放宽分类窗口（生产 2500ms
# 下冷态/长思考轮必 null——台账 §二 #10，null 兜底是设计内行为；路由逻辑
# 验证需要非 null 结果）。
cd "d:/Development/项目/zoeclaw/newElectron1"
COWORK_ENGINE_ROUTE_TIER=1 CR_CLASSIFY_DIAG=1 COWORK_DIRECT_CLASSIFY_TIMEOUT_MS=9000 ELECTRON_REMOTE_DEBUGGING_PORT=9223 npm run electron:dev > /d/tmp/cr-tier3-verify-dev.log 2>&1
