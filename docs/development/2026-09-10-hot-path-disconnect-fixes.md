# 热路径断连修复：断开才重连、turn 不陪葬（2026-09-10）

## 背景与根因

用户在 2.0 拼命优化引擎**首次加载**（冷启动 ~20s+，砍了大量启动功能），同时观察到"每次任何操作，引擎在背后不断重连"。实测诊断日志（当时为共享目录 `NextWorkDev/openclaw/logs/gateway-connection-diagnostics.log`，2026-09-10；注：该文件由 1.0 时代的 app 写入——2.0 的 configure 调用在 8.1 合并时丢失，自身 JSONL 直到 2026-09-11 修复后才开始落盘，见下文"日志文件全景"）：

| 事件 | 次数 | 触发点 |
|---|---|---|
| `model-sync-acquire/decision` | 43 次 | 每次 getModels 都跑一轮 |
| `config-sync-hard-restart`（整杀进程） | 4 次 | server-models-restored ×3、dingtalk-mcp-connected ×2 |
| `tick-watchdog-timeout`（拆 WS 连接） | 2 次 | 90s 无 tick 判死 |

最恶劣实录：**13:44:06 → 13:44:22 十六秒内连杀两次**——第一趟硬重启还在 starting 时，第二波 getModels 又判定 changed → 再 kill。

两个核心恐惧的核实结果：

1. **"断开导致 turn 被废"——成立，最严重。** 旧代码 post-handshake onClose（原 openclawRuntimeAdapter.ts:6170-6176）一律把**所有活跃 turn 全量 reject**、会话标记 error，并且 `stopGatewayClient()` 把引擎客户端自带的无限自动重连也掐了。用户必须重发消息，复杂任务交互直接报废。
2. **"引擎重启走了我裁剪的冷启动路径"——半成立。** `OPENCLAW_SKIP_STARTUP_MODEL_PREWARM=1` 旧代码在**每次 spawn 都无条件设置**，中途重启后模型预热被跳过，恢复后首 token 变慢。（`SKIP_CHANNELS` 按配置判断，无需担心。）

关键已核实事实（决定了设计方向）：

- 引擎 GatewayClient **本身就有"断开才重连"的无限重连**（protocol-client.js 1s→30s 退避，`handleClose` 里 `decision.retry && !stopped` 就 `scheduleReconnect`）。用户想要的"监听器"引擎侧已存在——是 app 侧 onClose 把它杀了并顺手杀了 turn。
- `onHelloOk` 在**每次**内部重连握手成功后都会重触发（client.js:204-210），重订阅逻辑自动跑。
- `chat.send` RPC 服务端 **ack 先返回、dispatch 后台跑**（chat-send-handler.js:293-296）——长任务断连时 RPC 早已 resolve，断的只是事件流。
- 服务端**无 runId 幂等去重**——盲目重发会双开 run，必须先查 chat.history 确认 run 不存在再重发。
- tick-watchdog 拆连接路径**不杀 turn**（stopGatewayClient 不动 activeTurns）——证明 turn 状态跨断连存活在现有代码里已被验证可行。
- 断线期间事件只走 `onGap` 通知不重放；缺口由 app 侧已有的 chat.history 增量回填补。

## 设计原则：冷热分离

所有改动只在"引擎已运行"的**热路径**生效；冷启动首启路径**字节不变**（唯一例外是刀3 的 env flag，用"首次 spawn 判定"保证首启行为完全一致）。**openclaw/ 引擎源码与 1.0 项目零改动。**

## 四刀改动（全部 app 侧）

### 刀1 — TickWatchdog 先验尸再拆线

文件：`src/main/libs/agentEngine/openclawRuntimeAdapter.ts` `checkTickHealth`

问题：90s 无 tick 直接拆连接。但子任务风暴/重工具会堵引擎事件循环——tick 饿死时**进程活得好好的、turn 还在跑**（实测工具用例 34/57/180s 正好撞这个）。

改法：
- 超阈值先查 `engineManager.getGatewayProcessPid()`（公开方法、无 I/O）。
- 进程活着 → 宽限：不拆线，`tickWatchdogGraceUsed++`（上限 2 次 ≈ 90s+2×60s ≈ 4.5 分钟容忍），记诊断事件 `tick-watchdog-grace`。
- tick 恢复（handleGatewayEvent 收到任意事件）→ grace 计数清零。
- 宽限耗尽或进程已死 → 走原有拆线路径（不变），记 `tick-watchdog-timeout`。

紧急回退：env `LOBSTERAI_DISABLE_TICK_WATCHDOG_GRACE=1`。

### 刀2 — 容忍式断连：断开才重连、turn 不陪葬（核心）

文件：`src/main/libs/agentEngine/openclawRuntimeAdapter.ts`（onClose、runTurn 的 chat.send catch）

问题：意外断开 → 全量 reject turn + `stopGatewayClient()`（掐掉引擎客户端的内部重连）→ app 自己 10 次退避重连 → 用户 turn 报废。

改法——**把引擎客户端自带的"断开才重连"还给它，app 只做兜底**：

1. **close code 分类**：瞬时类（1000/1001/1005/1006/1011/4000）且进程存活且开关开着 → 容忍模式；终局类（1009 MessageTooBig、1012 ServiceRestart、1008 鉴权/协议错）→ 维持旧破坏性路径不变。
2. **容忍模式**：不 reject turn、不改 session 状态、不调 stopGatewayClient。引擎客户端自己无限重连；onHelloOk 重触发时现有代码自动重订阅、重置 RPC health、重启 tick watchdog。turn 状态跨断连存活 = watchdog 路径已验证的行为。
3. **兜底定时器**：进入容忍模式起 60s 窗口；窗口内收到 onHelloOk → 清定时器，对每个活跃 turn 跑 chat.history 对账（复用 reconcileWithHistory 补断线期间丢的事件）。窗口耗尽仍无握手 → 执行旧破坏性路径（reject + stopGatewayClient + scheduleGatewayReconnect），行为有界不悬死。
4. **chat.send 被 flush 的兜底**（runTurn catch）：容忍模式激活且 turn 还活着 → 不 emit error/throw，params 挂到 `pendingChatSendReflush`；恢复握手后查 chat.history——run 已存在 → 继续等事件流；run 不存在 → **用同一 runId 重发一次**（已确认不存在，不会双开）；**history 查询本身失败（状态未知）→ 故意不重发**（服务端无幂等去重，未知状态下重发有双开风险，卡死的代价交给 turn 自身的超时看门狗兜）；窗口耗尽 → 旧报错路径。
5. 每个状态迁移记诊断事件：`tolerant-close-enter` / `tolerant-close-recovered` / `tolerant-close-fallback` / `chat-send-reflush-held` / `chat-send-reflush-resend`（完整事件表见下文"排障日志索引"）。

紧急回退：env `LOBSTERAI_DISABLE_TOLERANT_DISCONNECT=1`。

### 刀3 — 预热冷热分离：首启照旧跳过，中途重启带预热

文件：`src/main/libs/openclawEngineManager.ts`（env 构建）+ `src/main/main.ts`（turn 预热）

问题：`OPENCLAW_SKIP_STARTUP_MODEL_PREWARM: '1'` 每次 spawn 无条件设置。引擎侧该预热在后台跑、**不阻塞 /startupz**（server-startup-post-attach.ts publishStartupModelRuntime，~15s I/O），中途重启跳过它等于恢复后首 token 白掉速。

改法：
- 只在 **app 会话首次 spawn** 设该 flag：env 构建处判 `this.gatewayGeneration === 0`（该字段 spawn 时递增，构建时 === 0 即首次）→ **首启 env 与旧版字节一致，冷启动优化成果零影响**。
- 中途重启（config-sync/crash 恢复/自重启）不设 → 引擎后台预热照跑（重启本来就付了 ~20s 冷启成本，后台预热免费搭车）。
- 配套：`main.ts` 的 `resetGatewayPrewarmForRestartedProcess()`——中途重启 ready 后重置一次性 `gatewayPrewarmScheduled`，让 `scheduleGatewayTurnPrewarm` 再跑一轮真·预热（新进程缓存是空的）。

### 刀4 — 硬重启风暴去重：重启在途时禁止再杀

文件：新建 `src/main/libs/openclawConfigSyncGate.ts` + `src/main/main.ts`

问题：硬重启从 SIGTERM 到 F4 last-good 验证完成需要 ~15s。这期间快照（lastSyncedServerModelSnapshot）尚未重锚，后续 getModels 仍判"模型变了"再排一趟 sync → 第二次整进程 kill（16s 双杀实录）。F2-F6 闸门只管单轮决策，管不了"上一趟还没落地"的窗口。

改法：
- 新模块 `openclawConfigSyncGate.ts`：模块级闩锁 `withHardRestartGate(reason, fn)`——硬重启执行段（含 F4 验证循环）持锁，成功或失败 finally 释放（重启崩溃绝不能把锁卡死饿死 model-sync）。
- getModels 在 `serverModelsActuallyChanged` 判定后、调度 sync 前：闩锁被持 or 引擎 phase === 'starting' → 跳过本轮，记 `model-sync-storm-skip`。在途那趟完成后快照已重锚，下一轮 getModels 比对相等自然 no-op。
- 独立小模块而非塞进 main.ts 是为了可单测。

## 日志文件全景（长时间测试时的全部落盘位置）

四刀的每个状态迁移都有两层痕迹：**console 前缀日志**（主进程 stdout，dev 控制台）+ **JSONL 诊断事件**（引擎 logsDir 下的 `gateway-connection-diagnostics.log`，带时间戳）。出问题时按事件名 grep 这两个地方即可还原完整流程。

dev（8.1 线）的完整日志清单——**整天测试时这些文件都在持续追加，异常一定有记录**：

| 日志 | 路径（dev） | 内容与轮转 |
|---|---|---|
| **主进程全量日志**（最重要） | `%APPDATA%\NextWorkDev\logs\main-YYYY-MM-DD.log` | electron-log 拦截所有主进程 `console.*`（含四刀日志、uncaughtException/unhandledRejection、renderer error 转发）；按**UTC 日期**命名（本地凌晨的记录在前一天的文件里）；单文件 80MB 转 `.old`；保留 7 天 |
| cowork 专项 | `%APPDATA%\NextWorkDev\logs\cowork.log` | cowork 轨道独立日志 |
| 引擎进程日志 | `%APPDATA%\NextWorkDev\openclaw-8.1\logs\gateway-YYYY-MM-DD.log` | 网关进程 stdout/stderr（启动分段 trace、插件加载、报错栈都在这）；每日一份，保留 3 天 |
| **连接诊断 JSONL** | `%APPDATA%\NextWorkDev\openclaw-8.1\logs\gateway-connection-diagnostics.log` | 四刀全部事件 + 既有连接事件；5MB 转 `.old` |

打包版对应：主进程日志在 `%APPDATA%\<产品名>\logs\main-*.log`，引擎/诊断日志在 `<userData>\openclaw\logs\`。

两个 2026-09-11 的配套修复（都是"日志没记录"问题）：

1. **JSONL 落盘接线丢失**：`configureGatewayConnectionDiagnostics(this.logsDir)` 在 8.1 合并时从 openclawEngineManager 构造器里丢失（1.0 有这行，2.0 没有），导致 2.0 所有 `recordGatewayConnectionEvent` 静默 no-op——四刀事件一个都没写过盘。已补回 + 回归测试（runtimeRecovery.test.ts）。
2. **渲染进程报错转发**：renderer 的 console.error 原本只存在于 DevTools，关掉即丢。现通过 `app.on('web-contents-created')` + `console-message`（只转 error 级别、排除 DevTools 自身）转发进主进程日志，行前缀 `[Renderer]`，带 sourceUrl:line。

盯日志的姿势：PowerShell `Get-Content <文件> -Wait -Tail 50`；事后排查按事件名/前缀 grep（见下表）。

### 事件名速查表

| 事件 / 前缀 | 含义 | 关键字段 | 出现它该查什么 |
|---|---|---|---|
| `[TickWatchdog]` + `tick-watchdog-grace` | 刀1 宽限生效：tick 饿死但进程活着，没拆线 | elapsedMs / graceUsed / graceMax / gatewayPid / activeTurns | 正常。若频繁出现说明引擎事件循环常被堵（重工具/子任务风暴），考虑调阈值 |
| `tick-watchdog-timeout`（含 `graceDisabled: false`） | 刀1 宽限耗尽后拆线 | graceUsed / graceExhausted / gatewayPid | grace 用完进程还活着=引擎真堵死 >4.5 分钟；gatewayPid=null=进程死了 |
| `tick-watchdog-timeout`（含 `graceDisabled: true`） | 回退开关生效，直接走旧拆线路径 | — | 只应在 `LOBSTERAI_DISABLE_TICK_WATCHDOG_GRACE=1` 时出现 |
| `[TolerantDisconnect] close NOT tolerated — ...` | 刀2 没进容忍模式，走旧破坏路径；后半句给原因 | kill-switch / code 非瞬时 / pid null | 对照原因排查：code 是多少、进程为什么死 |
| `tolerant-close-enter` | 刀2 进入容忍模式：turn 存活、引擎客户端自己重连 | code / reason / gatewayPid / activeTurns / windowMs | 起点。从这里开始 60s 倒计时 |
| `tolerant-close-recovered` | 窗口内重握手成功 | recoveredAfterMs / activeTurns / pendingChatSendReflush | 好结局。断的连回来了，后面看对账结果 |
| `tolerant-close-fallback` | 窗口耗尽，走旧破坏路径 | code / waitedMs / activeTurns / flushedChatSends | 60s 内引擎客户端没重连成功——查引擎进程日志为什么 |
| `[TolerantDisconnect] fallback: rejecting turn for session ...` | fallback 逐 turn 拒绝的明细 | code / waited | 受影响的具体 session 列表 |
| `tolerant-reconcile-failed` | 恢复后 chat.history 对账失败 | sessionId / error | 单个 session 的补洞失败，不影响其他 turn |
| `chat-send-reflush-held` | 断连瞬间 chat.send 被 flush，turn 挂起等重连 | sessionId / runId | 说明有"在途发送"需要恢复后裁决 |
| `[TolerantDisconnect] chat.history run check: ...` | 恢复后查 run 是否已存在 | found / messages | 每次查询都有，found=true 续流 / false 重发 |
| `chat-send-reflush-continue` | run 已存在服务端 → 不重发，续等事件流 | sessionId / runId | 好 case，无双开风险 |
| `chat-send-reflush-resend` | run 确认不存在 → 同 runId 重发一次 | sessionId / runId | 有事件流就该跟上 |
| `chat-send-reflush-history-unknown` | history 查询失败，run 状态未知 → **故意不重发**（防双开） | sessionId / runId / error | turn 会等自己的 timeout watchdog。若用户反馈卡住，看这个 |
| `chat-send-reflush-resend-failed` | 重发失败 | sessionId / runId / error | 重发本身报错（网络/引擎拒绝） |
| `chat-send-reflush-drop` | 挂起的 chat.send 被丢弃（turn 已关 / 无 runId / 客户端没了） | cause | 对照 cause 看是哪条边 |
| `[OpenClaw] spawn #N prewarm policy: ...` | 刀3 每趟 spawn 的冷/热身份 + 预热 flag 走向 | spawn 序号 / flag 值 | `spawn #1 ... =1 (first spawn)` = 冷启动路径（应与改前一致）；`#2+ ... unset` = 中途重启带预热 |
| `[OpenClawRuntime] 刀3: restarted gateway process detected ...` | 中途重启 ready 后重置了一次性 turn 预热 | generation | 新进程会再跑一趟 warm-up turn |
| `[ConfigSyncGate] hard-restart latch acquired/released` | 刀4 闩锁获取/释放（各打一条） | reason / heldMs | 每次硬重启一对；heldMs 异常大 = F4 验证卡了 |
| `hard-restart-gate-reentered` | 重入警告（理论上不应发生） | heldReason / newReason | 出现即说明 sync 队列串行化被破坏，要看 |
| `model-sync-storm-skip` | getModels 因重启在途跳过本轮 | where / heldReason / heldForMs / gatewayPhase | 风暴被挡住的证据。修复生效=旧日志里的连环 kill 不再出现 |

### 典型排障路径

- **用户报"对话中途断了要重发"** → grep `tolerant-close-`：有 `recovered` 但之后用户仍见报错 → 看 `chat-send-reflush-*` 和 `tolerant-reconcile-failed`；直接 `fallback` → 看 waitedMs 和引擎进程当时为什么没起来。
- **怀疑冷启动被波及** → 首启日志找 `spawn #1 prewarm policy: ... =1 (first spawn)`，有这行且值是 1 即冷启动路径未被改动；再对照 `OPENCLAW_GATEWAY_STARTUP_TRACE` 分段耗时。
- **怀疑重启风暴回归** → 硬重启次数 = `latch acquired` 的条数；每次 acquired 后应跟一条 released；`model-sync-storm-skip` 大量出现但只有一对 latch = 风暴被正常吸收。

## 明确不动的东西

- 冷启动首启链路：bootstrapOpenClawEngine、首次 spawn env（字节一致）、启动分段埋点、SKIP_CHANNELS 逻辑。
- `openclaw/` 引擎源码（含 vendored .js 孪生文件）。
- 1.0（newElectron 仓库）。
- deferred restart / 软重启 / crash-breaker 既有机制——刀4 只加闩锁，不改语义。

## 测试

新增 12 个测试全过：

- `openclawRuntimeAdapter.test.ts` 追加 7 个（`npx vitest run ... -t "刀"`）：
  - 瞬时 close + 进程活着 → turn 存活、无 error、客户端不 stop；60s 窗口耗尽 → 破坏性路径。
  - 窗口内重握手 → 定时器清除、turn 存活、之后不再触发 fallback。
  - 1012 / 进程死 → 走旧路径（回归保护）。
  - watchdog：活着 → 两次宽限不拆线，第三次拆；事件恢复 → 计数清零。
  - chat.send flush → 恢复后查 history、run 不存在 → 同 runId 重发。
- `openclawEngineManager.prewarmEnv.test.ts` 2 个：首次 spawn env 含 SKIP_STARTUP_MODEL_PREWARM；第二次 spawn 不含。
- `openclawConfigSyncGate.test.ts` 3 个：持锁/成功释放/异常释放/跨 await 持有。

注：adapter 原有 8 个失败（outbound prompt capsule/429/browser 用例）改动前就存在（git stash 基线对比验证），与本次无关。

## 上线验证

1. 单测：`npx vitest run src/main/libs/agentEngine/openclawRuntimeAdapter.test.ts src/main/libs/openclawEngineManager.prewarmEnv.test.ts src/main/libs/openclawConfigSyncGate.test.ts -t "刀"`（或全量）。
2. dev 起应用，盯 `%APPDATA%\NextWorkDev\openclaw-8.1\logs\gateway-connection-diagnostics.log` 新事件：`tick-watchdog-grace` / `tolerant-close-*` / `model-sync-storm-skip` / `chat-send-reflush-*`。
3. 场景复现：对话中途断网/杀网关 → 对话应续上而非报错；连 MCP 触发 config-sync 硬重启 → turn 延迟而非陪葬；反复刷新制造 getModels 风暴 → 只有一趟重启。
4. 冷启动回归：首启 OPENCLAW_GATEWAY_STARTUP_TRACE 分段耗时与改前一致（新会话 TTFB ≥5s 基线不劣化）；中途重启后日志出现模型预热完成、恢复对话首 token 正常。
5. 紧急开关演练：`LOBSTERAI_DISABLE_TOLERANT_DISCONNECT=1` / `LOBSTERAI_DISABLE_TICK_WATCHDOG_GRACE=1` 各起一次，确认回到旧行为。

## 涉及文件

| 文件 | 改动 |
|---|---|
| `src/main/libs/agentEngine/openclawRuntimeAdapter.ts` | 刀1 宽限 + 刀2 容忍式断连全套 |
| `src/main/libs/agentEngine/openclawRuntimeAdapter.test.ts` | +7 测试 |
| `src/main/libs/openclawEngineManager.ts` | 刀3 预热 flag 首启专属 |
| `src/main/libs/openclawEngineManager.prewarmEnv.test.ts` | 新文件，+2 测试 |
| `src/main/libs/openclawConfigSyncGate.ts` | 新文件，刀4 闩锁 |
| `src/main/libs/openclawConfigSyncGate.test.ts` | 新文件，+3 测试 |
| `src/main/main.ts` | 刀3 预热重置 + 刀4 持锁接入 + getModels storm-skip |
