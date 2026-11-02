# 2026-11-02 deferred 硬超时兜底强杀健康网关（钉钉 MCP 路径）——根因与修法

诊断包：`使用统计-ab55d160-20261102-102936.zip`（会话 ab55d160-49da-454a-bb69-7b880a9cc4b6，fengyan，appVersion 1.0.4）。
症状：错误条「AI 引擎连接中断，请重试。如果问题持续，请尝试重启应用。」+ 原始错误 `NextWork gateway client disconnected`，侧栏同分钟 2-3 条近期失败会话（【使用统计】【数据更新】等，两条在跑轮次被同一刀掐掉）。

## 修过么：同症状修过一次，但不是这条路径

- 2026-10-28 修的是**工坊开关路径**（删 `skills/workshop.ts` `SetSettings` 的 `restartGatewayIfRunning` flag，见 memory `workshop-toggle-triggered-spurious-hard-restart.md`；同会话 ab55d160 的 2026-10-10 案例即其现场）。
- memory `config-restart-defer-guards.md` 明记「仅剩 5 分钟硬边界」为**刻意保留项**。
- **2026-11-02 这次是 `dingtalk-mcp-connected` 路径踩中那条刻意保留的 5 分钟硬超时，未修。**

## 根因链（五步，全部有日志铁证）

1. **10:18:29.639** 钉钉 MCP 连上（`src/main/ipcHandlers/mcp/handlers.ts:640` `syncMcpConfig(syncOpenClawConfig, 'dingtalk-mcp-connected')`）触发配置同步，`changed=true`（写了 `agents.defaults.sessionStore`）+ `expectedImpact=Restart`（handlers.ts:56 固定传）→ `needsHardRestart=true` → 有活跃 turn → `RESTART DEFERRED (active workloads)`，scheduleDeferredGatewayRestart（3s 轮询 + 300000ms 硬超时）。
2. **10:18:30.642** 网关已热应用该变更：gateway-2026-11-02.log `[reload] config change detected` → `[reload] config hot reload applied (agents.defaults.sessionStore)`——**从这一刻起重启已无必要**（该行全文件仅此一处）。
3. deferred 轮询每 3s 查 `hasActiveConfigRestartWorkloads()`，5 分钟内活跃任务一直没空闲。
4. **10:23:29.803** 恰好 300000ms **硬超时**触发（main-2026-11-02.log:41646 `syncOpenClawConfig START reason=deferred:dingtalk-mcp-connected restartIfRunning=true`）。重入同步 `changed=false`（盘上早已收敛），但 `executeDeferredGatewayRestart` 固定带 `restartGatewayIfRunning:true` → `needsHardRestart=true`（:43112 `envChanged=false bindingsChanged=false configChanged=false restartImpact=none expectedRestart=false restartFlag=true` ← 唯一触发项）；`bootedFromCurrentConfig` 抑制闸因「configMtime(02:18:29) > spawnedAt(01:24:46)」不给热应用 credit 而失效（:43113）。
5. `forceRestart:true` 穿透活跃守卫（main.ts `hasActiveConfigRestartWorkloads() && !options.forceRestart` 拦不住）→ `HARD RESTART EXECUTING` → `gateway teardown with 2 active turn(s)`（:43115-43117）→ 10:23:30 SIGTERM 杀 pid=12856 → 02:23:29.998Z system 消息 `OpenClaw gateway client disconnected`（与 SIGTERM 同秒）。

**本质**：一次「配置已被热应用、盘上已收敛」的同步，被 5 分钟硬超时兜底误判成「配置漂移」，强杀了健康网关。被杀的 2 条 turn 里一条 02:23:13 还正等着 `ask_user` 回复。

**为什么 10-28 的工坊修法救不了这条路径**：那次修法是删调用方的 `restartGatewayIfRunning` flag（`changed=true` + `needsHardRestart=false` → 热下发）。MCP 路径的 `syncMcpConfig` 固定传 `expectedImpact: Restart`（`handlers.ts:56`），首次同步 `changed=true` 合理（确实写了 sessionStore）——问题不在首次同步，而在 **5 分钟后硬超时重入时**：此时 `changed=false`、四个真实重启项全无，仅剩「兜底意志」单独立项，抑制闸又因「热应用不给 credit」失效，兜底穿透守卫强杀。

## 已修（commit 208dead92，src/main/main.ts）

在 `_syncOpenClawConfigImpl` 的 `bootedFromCurrentConfig` 短路之后、`RESTART DEFERRED` 之前，加「deferred 硬超时兜底收敛探测」：

- **触发条件（全部同现）**：`options.forceRestart`（只有 deferred 硬超时路径会传）+ `!syncResult.changed` + `!secretEnvVarsChanged` + `!bindingsChanged` + `!syncRestartImpact` + `!expectedRestartImpact` —— 即「重启需求全部来自兜底意志，无任何真实重启项」。
  - env 变化不进此探测：`secretEnvVarsChanged` 是真实重启项（无法热应用），不是兜底意志。
- **动作**：先走 `deliverOpenClawConfigToGateway`（`config.set` RPC 热投递，复用 `bootedFromCurrentConfig` 短路之后的同款投递参数）正面确认收敛：
  - ack（`mode=Rpc` config.set acked，或 `Applied` 当前配置已生效 write-skipped）→ **放弃硬重启**，日志 `NO RESTART, deferred hard-cap restart moot: gateway confirmed on-disk config`；
  - 网关真漏了写入（watcher miss）→ `config.set` 推送正面解决漂移（这正是该投递模块的设计目的，见 openclawConfigDelivery.ts 头注释）；
  - RPC 失败（Skipped/Fallback/Rejected 之外的失败形态）→ 落回下方原硬重启路径，兜底语义（避免配置漂移）不变。
- **为何不扩 bootedFromCurrentConfig**：那道闸要求「configMtime <= spawnedAt+100」（网关启动读的就是这份文件）；本次场景是网关 spawn 后配置才变、又被热应用——时间锚点天然不满足，改它的时间锚点会动摇 9 秒自激循环修复（F5 锚定门）的判据。故另起独立探测。

**验收判据**：复现路径（钉钉 MCP 连上 + 长任务占满 5 分钟）下，那段日志里 `HARD RESTART EXECUTING` / `gateway teardown` / SIGTERM 次数 = 0，且出现 `NO RESTART, deferred hard-cap restart moot`；轮次零断连。

**参照样板**：`selfRestartSatisfiesSync`（main.ts:3739-3752）对 `config-delivery-fallback:*` 前缀的「热投递即满足」豁免——同一思想：兜底重启的唯一目标是「网关加载盘上配置」，热投递正面达成该目标则重启无必要。

## 本轮没有覆盖

- ~~`syncMcpConfig`（src/main/ipcHandlers/mcp/handlers.ts:56）固定传 `expectedImpact: OpenClawConfigImpact.Restart`~~ → **已覆盖（commit 6e28c9e6d）**：核对引擎 reload 表后收窄——`mcp` 整段 = hot（dispose-mcp-runtimes）、`agents.defaults.sessionStore` / `agents.defaults` = hot，全表唯一 restart 的 MCP 相关段是 `mcp.apps`（专用 HTTP listener），本文件所有路径都不写它。收窄后 MCP 变更走热下发正面收敛。
- workshop-toggle-triggered-spurious-hard-restart.md 记的「通用宽修仍未做：deferred 定时器**等待期间**若发现该配置已被热应用应 `clearDeferredRestart()`」（轮询期提前取消）——本轮修的是**硬超时执行时**的收敛探测（changed=false 后置确认）；等待期的主动探测（watcher 事件驱动 clearDeferredRestart）未做，两者互补。
- kits/handlers.ts computer-use（:395、:479 两处 `restartGatewayIfRunning:true` + `expectedImpact: Restart`）、plugins/handlers.ts plugin-batch-save 等同类保留项未逐一路径核查——computer-use 装的是 `plugins.load`/`plugins.installs` 段（reload 表确实 `kind:"restart"`），大概率合理，但没逐字段确认。
