# OpenClaw 2.0 深度分析（代码层面 + 链路层）

> 本文单独把 OpenClaw 2.0 从代码层面、链路层面扒一遍。所有结论都来自本机源码精读（vendored `openclaw/` 仓，内嵌的 `v2026.6.1`、以及仓库里全版本的 git tag 都在）：用 `git show v2026.8.2:<路径>` 取 2.0 的代码、`git show v2026.6.1:<路径>` 取 1.0 对照，逐文件 diff。不参考网络帖子。
>
> 版本锚点：1.0 = `v2026.6.1`（我们内嵌的版本，pre-2.0，已有 harness H0-H5 全套）；2.0 = `v2026.8.1`（2026-08-31 发布的品牌名），源码取 `v2026.8.2`。`server-startup-context-cache-prewarm.ts` 在 1.0 不存在、2.0 才有，可作版本锚点。

---

## 1. 总览：1.0 → 2.0 代码层面到底改了什么

2.0 的改动可以归纳成**一个整理动作 + 三个新能力**。

### 一个整理动作：单体大文件 → 薄编排器 + 职责单一的子模块

2.0 把几乎所有链路节点，从"一个几千行的巨型 .ts 文件"拆成了"一个薄薄的编排器 + 一批各管一件小事的小模块"（管道式子模块）。**功能没变、行为不变，纯粹是把代码分化，让每个环节都小到一眼能看懂。** 典型如下：

| 链路节点 | 1.0 行数 | 2.0 行数 | 拆分后 |
| --- | --- | --- | --- |
| `gateway/server-methods/chat.ts` | ~4300 行（所有 chat.* 内联） | 228 行（re-export hub） | `chat-send-external-entry`、`chat-send-setup`、`chat-send-admission`、`chat-send-attachments`、`chat-send-user-turn`、`chat-send-message-injection`、`chat-broadcast`、`chat-origin-routing` 等 |
| `auto-reply/reply/dispatch-from-config.ts` | ~1000 行单体 | 137 行 | `.gather` / `.prepare-delivery` / `.prepare-context` / `.prepare-operation` / `.choose-route` / `.prepare-execution` / `.execute` / `.finalize` / `.audit` / `.abort` |
| `auto-reply/reply/get-reply-run.ts` | ~1456 行单体 | 73 行 | `get-reply-run-context` / `-admission` / `-execute` / `-helpers` / `prepared-reply-dispatch-context` |
| `auto-reply/reply/agent-runner.ts` | ~1456 行单体 | 1 行 re-export | `agent-runner-run` / `agent-runner-execution` / `-core` / `-error-handler` / `-fallback-cycle` / `-failure-reply` / `-presentation` / `-turn-timing` / `-message-tool-outcome` |
| `agents/embedded-agent-runner/run.ts` | 3706 行单体 | 3 行 re-export | 逻辑移到 `run-orchestrator.ts`，attempt 逻辑移到 `run/attempt.ts` |
| `agents/embedded-agent-runner/run/attempt.ts` | 5287 行单体 | ~600 行 | 15 个 `attempt-*-prepare.ts` 子模块 |
| `agents/harness/native-hook-relay.ts` | 2362 行单体 | 712 行 | 15 个 `native-hook-relay-*.ts` 子模块 |
| `extensions/active-memory/index.ts` | 3151 行单体 | 编排器 | 17 个聚焦模块 |

> **对 NEXTWORK 的意义**：拆分本身对运行时性能无影响（模块边界不增加运行开销），但**降低了我们合并升级的难度**——2.0 的槽位契约没破，我们升级时是"逐子模块对齐"，不是"重写一个巨型文件"。这也印证 [[openclaw-provenance-and-2-0]] 记的"六层骨架没变、槽位契约没破 → 平滑升级"。

### 三层新增（2.0 才有、1.0 完全没有）

1. **启动预热层**（`server-startup-context-cache-prewarm.ts` + `server-startup-handler-prewarm.ts`）——1.0 完全没有。
2. **harness 能力扩展层**（native-hook-relay 拆分 + model-catalog + context-engine outbox + host-capability 安全边界）——1.0 有骨架、没有这些能力。
3. **记忆自动召回层**（active-memory 双 lane + 熔断/缓存/超时恢复）——1.0 只有被动存搜。

下面逐层展开。

---

## 2. 消息链路层（2.0 版 9 跳，逐跳源码）

> 对应主文档 §1.2 的 14 步链路，这里只看引擎内部（L5）的 9 跳——一条消息进来后，在引擎里被一步步处理完。**读法：每跳都按「这一步干什么 → 2.0 的代码在哪个文件（函数带行号）→ 比 1.0 多了什么」看**。9 跳的顺序就是消息的实际处理顺序，从网关进来到模型回流，逐跳往下读即可。

### 跳① 网关入站：收消息（`chat.send`）

**2.0 文件**：`src/gateway/server-methods/chat.ts:99`（`"chat.send": handleDirectExternalChatSend`，单行委托到 `./chat-send-external-entry.js`）

2.0 把 1.0 那个 ~4300 行的 `chat.ts` 巨兽拆成了薄 re-export hub。新增子能力：
- **`chat.toolTitles`**（`chat.ts:52-98`）：opt-in（`cfg.gateway.controlUi.toolTitles === true`）用 utility model 给 tool call 结果生成短标题——1.0 没有。
- **`chat-broadcast.js`**（`chat.ts:23-25`）：`sendGlobalAwareNodeChatPayload` 跨节点投递——1.0 没有。
- **`session-lifecycle-admission.js`**：`beginSessionWorkAdmission` 取代 1.0 的 ad-hoc session 锁——`chat.inject` 用它。

### 跳② auto-reply 入站 `dispatch`

> 承接跳①——消息收下了，先过一个"后台自动回复"的总入口（`dispatch`），决定这条消息走不走自动回复、投递给谁。**2.0 在这里换了更通用的排队锁、加了 run 绑定。**

**2.0 文件**：`src/auto-reply/dispatch.ts:199`（`dispatchInboundMessage`）→ 委托 `dispatchReplyFromConfig`（`./reply/dispatch-from-config.js`）

2.0 关键变化：
- **前台回复栅栏从自定义 Map 换成 `KeyedFifoLease` 注册表**（`dispatch.ts:54`，`createKeyedFifoLeaseRegistry`）。1.0 用 `ForegroundReplyFenceState`（generation 计数 + waiter Set），2.0 换成更通用的 FIFO lease，按 `channel+account+sessionKey+chatType+target` 序列化投递。
- **`bindReplyPayloadRunState`**（`dispatch.ts:141`）：拦截 `onAgentRunStart` 把 `runId` 绑进 `ReplyPayloadRunState`，让 before-deliver hook 能把 payload 和 run 关联——1.0 没有。
- `dispatchInboundMessage` 传 `usePublishedModelRuntime: true`（`dispatch.ts:254`）——2.0 用 published/prepared model runtime。

### 跳③ dispatch-from-config 管道：按配置把这回合的活排排站

> 承接跳②——既然决定要回，就按配置走一个**8 阶段流水线**，每阶段负责一小块（集齐请求→备好投递→备好上下文→备好操作→选路由→备执行→执行→收尾审计），这就是前面说"单体拆 8 段"的主战场。

**2.0 文件**：`src/auto-reply/reply/dispatch-from-config.ts:24`（`dispatchReplyFromConfig`）→ `dispatchReplyFromConfigInner`（`:68`）跑 8 阶段管道

8 阶段（中文意先读，代码名跟着）：**第①步 收请求**（`gatherDispatchRequest`）→ **第②步 备投递**（`prepareDispatchDelivery`）→ **第③步 备操作上下文**（`prepareDispatchOperationContext`）→ **第④步 备操作**（`prepareDispatchOperation`）→ **第⑤步 选路由**（`chooseDispatchRoute`）→ **第⑥步 备执行**（`prepareDispatchExecution`）→ **第⑦步 执行**（`executeDispatch`）→ **第⑧步 收尾+审计**（`finalizeDispatchAndAudit`）。每阶段都可 `{status:"complete"}` 提前终结（短路，不再走下阶段）。

2.0 新增：
- **`REPLY_ADMISSION_TICKET`**（`:41` `reserveReplyAdmissionTicket`）：按 SessionKey+CommandTargetSessionKey 排队 admission——1.0 没有。
- **`createInboundMessageAuditTerminal`**（`:51`）：入站消息审计终端，`finishSuccess`/`finishError`——1.0 没有。
- **`withPluginRuntimeRegistryScope`**（`:82`）：管道外包裹 plugin registry scope。

### 跳④ get-reply 准备上下文

**2.0 文件**：`src/auto-reply/reply/get-reply.ts:309`（`getReplyFromConfig`，~1040 行）→ 调 `runPreparedReply`（`get-reply-run.ts:23`）

`getReplyFromConfig` 干的活——**一句兜底：把"这一条消息要怎样回"要用的东西都准备齐，才交出去真正跑**。展开是：解析 config、建计时器（timing tracker）、finalize 入站 context、解析 agent scope/session key、解析默认模型、解析 workspace/agent dir/超时、建打字指示器（typing controller）、**跑 native slash 命令快路**（能短路直接回）、ensure workspace、staging 远程媒体、apply media/link understanding、init session state、解析模型覆盖（model override）、解析回复指令（commands/skills/thinking/verbose/reasoning）、处理 inline action、最后调 `runPreparedReply`。

2.0 新增：
- **`preparedReplyDispatchRuntime`** 模式（`:315-317, :370-380`）：`getPreparedReplyDispatchRuntime()` + `publishedModelCatalogOwnerMatchesAgent` 校验 prepared model runtime 的 catalog owner 匹配 agent——1.0 无。
- **`resolveActiveExplicitSteerSessionKey`**（`:348`，来自 `./explicit-steer-routing.js`）：explicit steer 命令目标 session key——1.0 无。
- **`createReplyTimingTracker`**（`:328`）：per-stage timing——1.0 无。
- **`maybeResolveNativeSlashCommandFastReply`**（`:494`）：native slash 快路可短路——1.0 无。
- **`resolveConversationCapabilityProfile`**（`:226`）+ `projectConversationToolNames`（`:259`）：tool policy projection——1.0 用内联 `isToolAllowedByPolicies` 等。
- **`attachProgressNarratorToReplyOptions`**（`:721`）：进度叙述，session model 锁定时禁用——1.0 无。

### 跳⑤ agent-runner 跑 turn：进入真正"想一步、走一步"的回合循环

> 承接跳④——该准备的都备齐了，这一跳才是**真调模型的回合循环**：任务交给 agent-runner，它内部反复"想→调工具→再看结果"，直到答完或报错，全程带 fallback/重试。

**2.0 文件**：`src/auto-reply/reply/agent-runner.ts`（1 行 re-export）→ `agent-runner-run.js` → `agent-runner-execution.ts:711`（`executeAgentTurn`）

`executeAgentTurn` → `executeAgentTurnOutcome`（`:587`）→ `executeAgentTurnInternal`（`:530`）→ `executeAgentTurnInternalWithRetryState`（`:124`）跑 `while(true)` 循环：`createAgentTurnPresentation` → `executeAgentFallbackCycle`（`:346`，跑 `runEmbeddedAgent` 带 fallback/retry）→ 成功 break / 失败 `handleAgentExecutionError`。

2.0 新增：
- **`OverloadRetryState`**（`:530`）：overload 重试跟踪——1.0 无。
- **`liveModelSwitchRuntimeEntry`**：运行时模型切换（`LiveSessionModelSwitchError`）——1.0 无。
- **`resolveRunStartupPhase`**（`:98`）：把 `EmbeddedAgentExecutionPhase` 映射成 `ChatRunStartupPhase` 给 UI 报状态——1.0 无。
- **`createDeferredEmbeddedRunLifecycleManager`**（`:560`）：延迟生命周期管理——1.0 内联。
- **rate-limit/overload 错误 payload 注入**（`:466-496`）：把格式化错误 payload 注入 `runResult` 而不是 early-return，保留 streaming dedup 和 session bookkeeping——1.0 用内联 `formatRateLimitOrOverloadedErrorCopy`。
- **`createAgentPatchedSessionModelRunGuard`**（`:302`）：session model auto-revert guard——1.0 用 `snapshotFallbackSelectionState` 等。
- **`prepareChannelRunAdmission`**（`:548`）：channel run admission——1.0 无。

### 跳⑥ harness：选执行器 → 过生命周期 → 内置干活

> 这就是主文档状态表里那个"选谁执行 + 怎么跑完整"的调度层。**顺序是：先选（select，从已登记的执行器里挑一个）→ 再过一遍完整生命周期（lifecycle，准备→开工→收尾，全程打日志）→ 最后才调执行器真正干活（runAttempt）。** 2.0 这一跳比 1.0 多了啥，看下面。

**2.0 文件**：
- `src/agents/harness/selection.ts:221`（`selectAgentHarnessDecision`）→ `:366`（`runAgentHarnessAttempt`）→ `:404`（`runSelectedAgentHarnessAttempt`）
- `src/agents/harness/lifecycle.ts:291`（`runAgentHarnessLifecycleAttempt`）
- `src/agents/harness/builtin-openclaw.ts:83`（`createOpenClawAgentHarness`）

`selection.ts` 从 1.0 的 498 行扩到 2.0 的 1021 行。核心变化：
- 选择逻辑重写：1.0 用 `resolveConfiguredAgentHarnessPolicy` + 内联 `harness.supports()`；2.0 换成 `resolveAgentHarnessAvailabilityDecision`（`./availability.js`）+ `buildAgentHarnessSupportContext`（`./support.js`）+ `resolveAgentHarnessAutoSelectionHint`（`./auto-selection.js`，providerId 快速排除）。
- 新增选择原因：`implicit_plugin_unsupported_openclaw`、`plugin_declared_fallback_openclaw`（1.0 只 6 个，2.0 有 8 个）。
- `selectAgentHarnessForPreparedModelProviders`（`:180`，2.0 新增）：选一个能保留所有 prepared route/auth retry 候选的 harness。
- `runAgentHarnessSettledTurnFinalization`（`:373`，2.0 新增）：fail-closed settled-turn finalization。

`lifecycle.ts` 2.0 关键变化：
- **`normalizeAgentHarnessAttemptResult`**（`:106`，2.0 新增）：把 `AgentHarnessAttemptResult` 规范成 canonical `EmbeddedRunAttemptResult`，剥 legacy terminal 字段、用 `normalizeAgentRunAttemptTerminal` 算 terminal。1.0 直接透传 raw result。
- `runAgentHarnessLifecycleAttempt` 签名加第三个 `execute?` 参数（默认 `harness.runAttempt`），允许注入执行函数——1.0 直接 `harness.runAttempt(params)`。
- **`runAgentHarnessLifecycleFinalization`**（`:384`，2.0 新增）：跑 isolated finalization + `EmptySettledTurnFinalizationError` 处理 + `assertSettledTurnFinalizationResult` 校验。
- 诊断事件从 `emitTrustedDiagnosticEvent` 升级到 `emitTrustedDiagnosticEventWithPrivateData`（带 optional `errorMessage` private payload）。

`builtin-openclaw.ts` 从 1.0 的 10 行扩到 2.0 的 105 行：
- 返回 `AgentHarnessV2`（1.0 是 `AgentHarness`）。
- 新增 `runIsolatedCompletionV2` → `runHostPreparedIsolatedCompletion`。
- 新增 `finalizeSettledTurn`（`:91`）：用 restricted operation（`disableTools/disableTrajectory/skipPreparedUserTurnMessage`）跑 `runEmbeddedAttempt`。
- **`buildRestrictedFinalizationAttempt`**（`:21`，2.0 新增）。
- **`isBuiltInOpenClawAgentHarness`**（`:103`，2.0 新增）：用 `WeakSet` 验证身份，防止外部 harness 伪造 `id:"openclaw"`。

### 跳⑦ embedded attempt：真正把一次"回合执行"跑完

> 承接跳⑥：选好执行器、走过生命周期，这一跳才是**内置执行器真正干活**——把一次 attempt（一次起止完整的执行单元）的所有准备和循环做完。入口 `run.ts` 只有 3 行，实际逻辑在编排器（`run-orchestrator.ts`）+ 执行（`run/attempt.ts`），模型接入由 `run/backend.ts` 包一层。

**2.0 文件**：`src/agents/embedded-agent-runner/run.ts`（3 行 re-export，逻辑在 `run-orchestrator.ts`）→ `run/attempt.ts:56`（`runEmbeddedAttempt`，~600 行）→ `run/backend.ts:31`（`runEmbeddedAttemptWithBackend`）

`runEmbeddedAttempt` 编排一次 attempt 的**完整流水**（顺着读即执行顺序）：先准备（`prepareEmbeddedAttemptSetup` `:78`：workspace/sandbox/权限/model provider/thinking）→ 技能（`:160`）→ 工具基座（`:193`）→ 初始化引导 bootstrap（`:242`）→ 打包工具集（`:263`）→ 工具目录 （`:281`）→ 系统提示词（`:310`）→ 恢复会话记录 transcript 生命周期（`:340`）→ 会话运行时（`:354`）→ 进入执行阶段跑 agent 循环（`runEmbeddedAttemptExecutionPhase` `:460`）→ 最后清理会话（`cleanupEmbeddedAttemptSessionPhase` `:536`）。

2.0 新增：
- **Tool Search catalog**（`ToolSearchCatalogRef` / `ToolSearchCatalogToolExecutor` / `clearToolSearchCatalog`）：工具搜索目录机制——**注意：这是在准备阶段，不是 agent-loop 内部每轮动态过滤**。
- **sessions yield**（`queueSessionsYieldInterruptMessage` / `SESSIONS_YIELD_ABORT_REASON`）：`sessions_yield` 工具调用可中止当前 session 并排队 interrupt message——1.0 无。
- `measureEmbeddedAgentPreparation`（`./preparation-timing.js`）：准备阶段计时——2.0 新增。
- `createEmbeddedRunStageTracker`（`./attempt-stage-timing.js`）：core-plugin tool stage 计时——2.0 新增。
- `AgentRunTerminalOutcomeError`：timeout terminal outcome 时抛——1.0 无 terminal-outcome 错误包装。

`backend.ts` 从 1.0 的 7 行扩到 2.0 的 65 行：
- **`resolveRuntimeModelAttempt`**（`:15`，2.0 新增）：用 prepared request fact（provider/model/credentialSource from `runtimePlan.auth`）替换 backend 保留的 provenance。
- **`runEmbeddedAttemptWithBackend`**（`:31`）：`runAgentHarnessAttempt` 后，若非 openclaw harness 且有 `acceptedSessionSpawns`，调 `settleRequesterAfterSessionSpawns` settle 子代理 session spawn，再 strip `_backendModelAttempt` 重派生——1.0 直接 return raw result。
- **`runEmbeddedSettledTurnFinalizationWithBackend`**（`:59`，2.0 新增）。

### 跳⑧ agent-loop（★工具注入关键判断在这里）

**2.0 文件**：`packages/agent-core/src/agent-loop.ts`（1.0 851 行 → 2.0 ~900+ 行）

**关键发现——工具注入方式**：

`streamAssistantResponse`（2.0 `:543`，1.0 `:345`）构建传给 provider 的 context：

```typescript
const llmContext: Context = {
    systemPrompt: context.systemPrompt,
    messages: llmMessages,
    tools: context.tools,  // <-- 全量传入，无按需过滤
};
```

**1.0 和 2.0 在这一点上完全一致**——工具 schema 从 `context.tools` 全量塞入，agent-loop 本身不做任何按需过滤。工具在进入 agent-loop 前（`run/attempt.ts` 的 `prepareEmbeddedAttemptToolBase` 阶段）确定后，整个 loop 内每轮 provider 调用都拿同一份全量。

2.0 在 agent-loop 新增的（**都不是工具按需注入**）：
- `toolLoopRecoveryState`：critical tool loop 检测和终止（`criticalToolLoopSeen`）。
- `beforeToolBatch`：工具批量执行前的 admission hook，可返回 `ToolLoopIntervention` 短路——这是**执行**层 admission，不是 schema 注入。
- `ToolBatchContext` + `validateToolCallForBatchAdmission`：工具调用验证。
- `turnTainted`：turn 被标记 tainted 的跟踪。
- `consumeQueuedMessageCancellation`：队列消息取消（drained 的 batch 在 `message_end` commit 前可取消）。
- `pendingMessages` 支持异步 steering（`getSteeringAtCheckpoint` 从 sync 变可 sync/async）。
- `prepareNextTurnWithContext`：带 context 的 turn 准备 hook。
- `ExecutedToolCallBatch` 新增 `steeringMessages`/`terminateRun`/`intervention`/`fatal` 字段。
- `PendingMessageQueue`（在 `agent.ts` 中）完整 enqueue/drain/commit/restore/cancel 机制（inFlight + cancelled WeakSet）。

> **结论：2.0 也没有改全量注入。** 工具 schema 仍是 `context.tools` 全量传 provider，agent-loop 内部没有"根据当前轮次选工具子集"的逻辑。Tool Search catalog 在准备阶段存在，但不是 agent-loop 内每轮动态过滤。**"工具按需注入得自研"成立**——2.0 给不了，NEXTWORK 的工具首字 28~47s（Tool Schema 35476 字符）这条病根，升级 2.0 治不了。

### 跳⑨ provider stream + openai wrapper

**2.0 文件**：`src/llm/stream.ts`（1.0 11 行 re-export → 2.0 115 行 facade）+ `src/llm/providers/stream-wrappers/openai.ts`（1.0 735 行 → 2.0 832 行）

`stream.ts` 2.0 关键变化——**完全重写**：
- 1.0 是 11 行：`registerBuiltInApiProviders()` 无参 + re-export `stream/complete/streamSimple/completeSimple`，底层 `getApiProvider(model.api).stream(model, context, options)` 直接 provider 注册表派发。
- 2.0 是 115 行 facade，引入 **`ensureTransportRuntimeHost`**（`:24`）懒加载闸：heavy provider ports 只在真正有 stream 请求时才 import，不在 import 时。
- **`deferUntilTransportRuntimeHost`**（`:54`）：streaming caller 立即拿到一个 `AssistantMessageEventStream`，内部异步等 host 就绪再迭代——非阻塞懒初始化。
- **`resolveRuntime`**（`:75`）：`getModelLlmRuntime(model) ?? defaultLlmRuntime`——model 可通过 Symbol 属性绑定 runtime。
- transport host 由 `configureAiTransportRuntimeHost()`（`src/agents/ai-transport-runtime-host.ts:35`）配置，装 provider stream resolver、plugin runtime hooks、provider request policy。

`openai.ts` 2.0 关键变化：
- import 从本地路径改到 `@openclaw/ai/internal/openai` + `@openclaw/ai/transports`——包边界移动。
- **`createCodexNativeWebSearchWrapper` 大扩**（1.0 ~80 行 → 2.0 ~210 行 `:591-799`）：code mode tool surface filtering、Codex native web search activation、`codeModeToolSurfaceObserver` 诊断收集器；参数从 `{config?,agentDir?,codeModeToolSurfaceEnabled?}` 扩到加 `sandboxToolPolicy/messageProvider/agentAccountId/group*/sender*` 等 ~15 个。
- code mode tool surface 从 6 个内联函数（`readPayloadToolName`/`isCodeModePayloadToolName`/`filterCodeModeToolDeclarations`/...）重构为 `filterCodeModePayloadHookResult`（`:144`）+ `resolveCodeModeVisibleToolNames`（`:156`），委托 `@openclaw/ai/transports`。
- `OpenClawSimpleStreamOptions` 加 `openclawCodeModeAllowedHostedToolTypes?: Set<string>`（`:57`）。
- `resolveOpenAIRequestCapabilities`（`:77`）用 `resolveProviderRequestPolicyConfig` + `routeFacts: getModelProviderRequestRouteFacts(model)`——1.0 无 routeFacts。
- 移除 `createOpenAIDefaultTransportWrapper`（1.0 `:694`）和 `emitModelTransportDebug`。

---

## 3. 启动/预热链路（2.0 新增，1.0 完全没有）

> 讲完"消息怎么跑"，这节讲"引擎一起床先准备什么"。2.0 新加了启动预热：服务就绪后、第一轮对话来之前，把后面要用的重件提前算好冷下来。**这是 2.0 里对我们"接进来就能白捡"价值最大的一块——专降头一轮延迟**（详见 [[perf-new-session-5s-ttfb]]）。共两层，逐层看。

### 3.1 第一层：context-cache-prewarm（把每个模型的"上下文窗口多大"提前算好）

**文件**：`src/gateway/server-startup-context-cache-prewarm.ts:16`（入口 `scheduleContextCachePrewarm`，56 行）

- **预热什么**：模型调用时要用的一个大件——context window cache（`prewarmContextWindowCacheAfterReady` → `prepareContextWindowCaches` → `replaceContextWindowCaches`）。做法：加载 published model catalog owner snapshot，用它的配置 + 模型目录，把每个模型的上下文窗口大小、token 预算**提前预计算好**。
- **何时触发**：Gateway ready 后 **`CONTEXT_CACHE_PREWARM_START_DELAY_MS = 5_000`**（就绪 5 秒后），通过 `scheduleGatewayIdleTask` 调度。
- **idle-gated（不抢活）**：`getActiveGatewayRootWorkCount({ excludeCurrent: true }) > 0` 时（引擎正忙）延迟重试（`retryDelayMs: 250`），绝不抢事件循环。源码注释（`:35`）："Source-backed provider discovery can consume the main thread. Give readiness probes and immediate client work a clean event-loop window."——大意：供应商发现会吃主线程，得给就绪探测和用户请求留干净的事件循环窗口。
- **降什么延迟**：避免第一轮对话才临时加载 model catalog + 算 context window 预算（读 models.json、解析 provider capabilities 等），把这些挪到空闲窗口提前完成。
- **请求时还等它**：`waitForContextWindowCacheLoad`（超时 250ms）——就算没算完，请求也最多等 250ms。

### 3.2 第二层：handler-prewarm（把首屏数据提前备好）

**文件**：`src/gateway/server-startup-handler-prewarm.ts:96`（`scheduleGatewayHandlerPrewarm`，164 行）

紧接第一层，这一层预热的是**界面要用的数据**：

- **预热什么**：Dashboard 数据——按 agentId 预热会话列表（`prewarmGatewaySessionListData` → `loadCombinedSessionStoreForGatewayCore` + `listSessionsFromStoreAsync`，上限 `SIDEBAR_PREWARM_MAX_SESSION_ENTRIES=2000`）+ 插件列表（`listManagedPlugins`）。
- **何时触发**：`delayMs: 0`（ready 后立即就做），但会等 `waitForPostReadyWork?.()`（post-ready 的收尾工作先干完）。
- **逐条让出事件循环**：`scheduleGatewayIdleTask` 一个事件循环 turn 只跑一个条目（`:154` 注释："One cache fill per event-loop turn lets immediate client work run between steps"——每轮只填一条缓存，让用户请求插空跑）。
- **明确不预热 provider catalog**（`:105` 注释）："Provider catalogs stay request-driven because their adapters may do unbounded external work"——供应商目录保持"来请求才加载"，因为它的适配器可能做无边界外部工作，只预热有界的本地数据。

### 3.3 两层预热在哪挂上去

**文件**：`src/gateway/server-startup-post-attach.ts:1562-1564`

```typescript
const newGatewayLifetimeSidecars = [
    scheduleContextCachePrewarm(params),
    scheduleGatewayHandlerPrewarm(params),
    ...(mainSessionRecoverySidecar ? [mainSessionRecoverySidecar] : []),
];
```

位置：在 `unlockStartupMethods()` 解锁启动方法、channels 渠道启动完之后，作为两个"终身副驾"（lifetime sidecar）注册——启动序的最后一步，之后就绪。

### 3.4 1.0 对比（少多少）

1.0 的同一个文件 `server-startup-post-attach.ts` 里只有 `prewarmConfiguredPrimaryModel`——**只预热 model 元数据**（调 `ensureOpenClawModelsJson` 确保 models.json 存在，且源码明确注释"Keep startup prewarm metadata-only; resolving models can import provider runtimes and block readiness"，即"预热只碰元数据，解析真实模型会加载供应商运行时代码、堵就绪"）。2.0 保留了这层 model 预热，**上面再叠 context cache prewarm + handler/dashboard data prewarm 两层新预热**。

> **对 NEXTWORK 的意义**：升级 2.0 即得这两层预热。但注意——这只降"头一轮"延迟（首次 agent turn 的 context window 计算 + 首次 dashboard 加载），**不治新会话首字 8.56s 的写盘阻塞**（那是 `initSessionState` 同步阻塞首字，2.0 没改，得自研）。

---

## 4. harness 层深度（六层骨架不变 + 各层增量）

> 回到引擎核心。**harness 的骨架六层两版完全相同**：H0 注册表（谁登记了）→ H1 政策（允许谁上）→ H2 选择（每回合挑谁）→ H3 生命周期（选中后跑完整）→ H4 执行器（真正干活）→ H5 底层循环。核心文件 `registry.ts`/`policy.ts`/`selection.ts`/`lifecycle.ts`/`types.ts` 两版都在。**2.0 加的是各层"能力"，不是"结构"**——盒子没换，盒子里的零配件多了。逐层看下面。

### 4.1 H0 注册表层增量：native-hook-relay 单体 → 15 模块

1.0 的 `native-hook-relay.ts` 是 2362 行单体，2.0 缩到 712 行 + 拆出 15 个子模块。这是 2.0 harness 最大的工程治理。

核心是 **SQLite locator + HTTP bridge 的进程间通信模式**：宿主进程起一个 127.0.0.1:0 随机端口的 HTTP server（`native-hook-relay-bridge.ts:40` `registerNativeHookRelayBridge`），冷 CLI 子进程通过 SQLite locator 找到 bridge 的 host:port:token 发 HTTP POST /invoke（`native-hook-relay-client.ts:17` `invokeNativeHookRelayBridge`）。

关键模块：

| 模块 | 归层 | 主要 export | 干什么 |
| --- | --- | --- | --- |
| `native-hook-relay-state.ts` | H0 | `nativeHookRelayState`(L15), `MAX_NATIVE_HOOK_RELAY_INVOCATIONS=200` | `Symbol.for("openclaw.nativeHookRelay.state")` 全局共享状态（relays Map/relayBridges Map/invocations/pendingApprovals） |
| `native-hook-relay-store.ts` | H0 | `readNativeHookRelayBridgeRecord`(L58), `writeNativeHookRelayBridgeRecord`(L70), `renewOrRestoreNativeHookRelayBridgeRecord`(L94), `pruneNativeHookRelayBridgeRecords`(L163) | SQLite 持久化，`runOpenClawStateWriteTransaction` 内乐观并发控制，`WHERE pid=? AND token=? AND updated_at_ms=?` 防并发覆盖 |
| `native-hook-relay-bridge-record.ts` | H0 | `NativeHookRelayBridgeRecord`(L1), `readNativeHookRelayBridgeRecordRow`(L14) | 类型 + 行验证（hostname 必须 127.0.0.1，port 1-65535） |
| `native-hook-relay-client-store.ts` | H0 | `readNativeHookRelayClientBridgeRecord`(L34) | 只读 locator，不加载完整 state DB 写入生命周期 |
| `native-hook-relay-types.ts` | H0 | 全 type/interface | 4 种事件（pre_tool_use/post_tool_use/permission_request/before_agent_finalize）、provider adapter 接口、bridge 注册结构 |
| `native-hook-relay-utils.ts` | H0 | `isJsonValue`(L60, 64 层/20000 节点/4MB 防DoS), `shellQuoteArgs`(L20), `snapshotNativeHookRelayPayload`(L132) | 基础工具，JSON 验证严格大小/深度限制 |
| `native-hook-relay-constants.ts` | H1 | `DEFAULT_RELAY_TIMEOUT_MS=5000` | 单行常量 |
| `native-hook-relay-codec.ts` | H1 | `normalizeNativeHookInvocation`(L65), `nativeHookRelayParamsWereRewritten`(L150), `normalizeNativeHookToolName`(L166) | Provider 适配器，Codex payload 解码 + 工具名别名（exec_command→exec, write/edit→apply_patch）+ 参数指纹防 Codex 用改写后的原始参数 |
| `native-hook-relay-response-codec.ts` | H4 | `codexNativeHookRelayResponseCodec`(L3) | 策略结果编码成 Codex 原生 hook 协议 stdout/stderr/exitCode |
| `native-hook-relay-events.ts` | H3/H1 | `processNativeHookRelayInvocation`(L65), `runNativeHookRelayPreToolUse`(L82), `runNativeHookRelayPostToolUse`(L133), `runNativeHookRelayBeforeAgentFinalize`(L176) | 事件分发；优化：无本地工作的事件不 spawn 子进程 |
| `native-hook-relay-permissions.ts` | H1 | `runNativeHookRelayPermissionRequest`(L128), `resolveNativeHookRelayDeferredToolApproval`(L108), `pruneNativeHookRelayPermissionAllowAlways`(L276) | 完整权限审批：allow-once/allow-always(30min TTL)/deny/timeout；速率限制（60s 窗口最多 12 次）；SHA-256 指纹防重放；两阶段 `plugin.approval.request`+`plugin.approval.waitDecision` |
| `native-hook-relay-command.ts` | H4 | `buildNativeHookRelayCommand`(L38), `buildNativeHookRelayCommandWithStateDatabase`(L48), `resolveNativeHookRelayCommandTimeoutMs`(L24) | 构建 `openclaw hooks relay --provider codex --relay-id ... --event ... --timeout ...` 命令；非 Win32 用 `exec` 前缀替换 shell 进程 |
| `native-hook-relay-bridge.ts` | H4 | `registerNativeHookRelayBridge`(L40), `renewNativeHookRelayBridgeRecord`(L102), `unregisterNativeHookRelayBridge`(L121) | 宿主侧本地 HTTP server（127.0.0.1:0），Bearer token 鉴权，记录持久化 SQLite |

### 4.2 H1 政策层增量：host-capability 安全边界

2.0 在 H1 加了完整的 **admitted-run-authority 安全边界**——插件 harness 的所有能力调用都过 closure-bound `assertActive()` 校验，插件代码无法伪造。

| 模块 | 主要 export | 干什么 |
| --- | --- | --- |
| `host-capability.ts` | `createAgentHarnessHostCapabilities()`(L113), `retainBeforeToolCallForNativeHookRelay()`(L52) | 2.0 harness 核心安全边界。创建闭包绑定的 capability 集合：`assertActive()`（每次调验证 operationalRunInstance+delegatedAuthority+callerIdentity 存活）、`reportOutputTokens`、`trajectory`、`preparedEnvironment`、`bindToolSurface`（工具链绑定：source guard→before_tool_call hook→gateway caller identity→abort signal→gate bound tool）、`createToolSurface`、`prepareMutableFileApproval`、`runBeforeToolCall`、`requestApproval`、`waitForApproval`。TTS provenance transfer 和 scheduled tool projection 通过 private capability 注册 |
| `host-capability-types.ts` | `AgentHarnessHostCapabilities`(L29), `AgentHarnessHostApprovalDecision`(L3, "allow-once"\|"allow-always"\|"deny"), `AgentHarnessPreparedEnvironment`(L16) | 类型契约；terminalReason: user/timeout/malformed-verdict/no-route/run-aborted/gateway-restart/storage-corrupt |
| `host-private-capabilities.ts` | `registerAgentHarnessScheduledToolProjectionCapability`(L19), `registerAgentHarnessTtsProvenanceTransferCapability`(L44) | WeakMap 实现 private capability，只有 owner pluginId 能解析。Scheduled tool projection（cron 定时工具投影）+ TTS provenance transfer |

### 4.3 H2 选择层增量：模型目录 + 可用性决策

| 模块 | 主要 export | 干什么 |
| --- | --- | --- |
| `model-catalog.ts` | `augmentModelCatalogWithAgentHarness()`(L75), `augmentPreparedModelCatalogWithAgentHarness()`(L132) | 允许 harness 插件（如 Codex）向模型目录注入自己发现的模型条目。先解析默认模型 ref，确定 runtime，调插件 `loadModelCatalog` 获取条目，与现有快照合并去重（route variant key + identity key 双重匹配） |
| `model-catalog-readiness.ts` | `createAgentHarnessCatalogEvaluator()`(L21) | 评估 native runtime 账号对模型目录条目的可用性。只影响元数据展示，不影响执行鉴权 |
| `auto-selection.ts` | `resolveAgentHarnessAutoSelectionHint()`(L6) | 快速排除器。harness 声明 `autoSelection.providerIds` 且当前 provider 不在列表→立即返回负面结论，避免完整 probing。空数组=explicit-only |
| `availability.ts` | `resolveAvailableAgentHarnessPolicy()`(L50), `resolveAgentHarnessAvailabilityDecision()`(L55), `AgentHarnessAvailabilityDecision`(L37) | 统一可用性决策。处理 pinned runtime override、implicit codex runtime 回退、registered harness probing。不支持当前 provider 且来源 implicit→回退 openclaw runtime；显式声明且声明 fallbackRuntime→也回退 |

### 4.4 H3 生命周期层增量：context-engine outbox（durable turn advancement）

2.0 在 H3 引入了 **durable turn advancement 的完整 outbox 模式**——保证 turn commit 的 exactly-once 语义。这是 2.0 harness 最深的状态机变化。

| 模块 | 1.0 | 2.0 | 干什么 |
| --- | --- | --- | --- |
| `context-engine-lifecycle.ts` | 299 行 | 475 行 | `bootstrapHarnessContextEngine`(L97)、`assembleHarnessContextEngine`(L150)、`finalizeHarnessContextEngineTurn`(L214)。2.0 新增 `ensureAssembleResultShape()`（修 #75541：引擎返回非数组 messages 致 runner 崩溃）、`preparePreTurnRuntimeContext()`、transcript read fence、`buildContextEngineConversationSnapshot()` 分离 pre-prompt 和 turn 消息 |
| `context-engine-logical-turn.ts` | 无 | 2.0 新增 | `ContextEngineLogicalTurnLease`(L18)、`selectContextEngineForTranscriptHost`(L30)、`createContextEngineLogicalTurnLease`(L57)。逻辑 turn 内 context engine 选择与降级（不支持当前 host→降级 legacy fallback，只影响当前 turn，下 turn 重试）。状态机：unselected→selected→started→disposed |
| `context-engine-turn-attempt.ts` | 无 | 2.0 新增 | `drainPendingContextEngineTurnsBeforeRun`(L24)、`finalizeAcceptedContextEngineTurn`(L80)。运行前排空 outbox 待处理 turn；turn 成功后读 closed transcript turn 消息 enqueue commit 再 drain；失败丢弃 intent；target 一致性校验 |
| `context-engine-turn-outbox.ts` | 无 | 2.0 新增 | `enqueueContextEngineTurnIntent`(L153)、`acceptContextEngineTurnIntent`(L165)、`enqueueContextEngineTurnCommit`(L174)、`blockContextEngineTurnIntent`(L185)、`recoverContextEngineTurnOutbox`(L213)、`drainContextEngineTurnOutbox`(L272)。SQLite outbox 模式，状态机：admitted→accepted→ready→(commitTurn)→删除；accepted→blocked（终态）。Blocked 不阻塞后续 turn。Recovery：admitted 丢弃（无 accepted 过渡不能确认），accepted 重读 transcript 转 ready/blocked。commitTurn 失败记 attempt_count+last_error，行保留 |

| 其它 H3 模块 | 主要 export | 2.0 变化 |
| --- | --- | --- |
| `gateway-question.ts` | `runAgentHarnessGatewayQuestion()`(L277), `registerPendingAgentQuestion`(L101), `claimPendingAgentQuestionAnswer`(L149) | 2.0 新增。Gateway question 生命周期 + **plain-text claim 抢答**（用户在 question 注册完成前发消息，buffered 到 registration 完成后 resolve）+ secret input（本地 prompt，不入持久记录）。注册竞态/cancel 竞态/delivery 竞态都处理 |
| `compaction.ts` | `maybeCompactAgentHarnessSession()`(L372) | 1.0 145 行→2.0 584 行。新增完整 auth 解析链（`resolveHarnessCompactApiKey()` ~200 行，区分 harness-owned auth vs host API key）、`nativeCompactionRequest`（"after_context_engine" 触发）、`stripHarnessOwnedAuthInputs()`、`buildHarnessCompactionModelProvider()`、secret sentinel wrap/unwrap |
| `compaction-recovery.ts` | 24 行 | 32 行 | `isRecoverableNativeHarnessBindingFailure`(L17)：识别 thread binding 失败（missing_thread_binding/stale_thread_binding）可回退 context-engine compaction |
| `agent-end-side-effects.ts` | 32 行 | 61 行 | `runAgentEndSideEffects`(L44)/`awaitAgentEndSideEffects`(L50)。2.0 新增 `runCoreAgentEndSideEffects()`→`scheduleSkillExperienceReview()` + `EmbeddedForegroundPromptContext` 集成 |
| `tool-result-middleware.ts` | 472 行 | 491 行 | `createAgentToolResultMiddlewareRunner`(L356)。2.0 新增 `buildDeliveredMessagingFailureFallback()`（middleware 后处理失败但消息已投递→返回"Message delivered, but result post-processing failed"而非错误）、`sanitizeToolResultForMiddleware()`、`sanitizeMiddlewareDetailsValue()`（>100KB 截断） |
| `prompt-compaction-hook-helpers.ts` | 133 行 | 219 行 | `resolveAgentHarnessBeforePromptBuildResult()`(L24)。2.0 新增 heartbeat_prompt_contribution hook、authorized before_prompt_build hook（带 toolAuthority fingerprint 校验）、`AgentHarnessDeveloperInstructionBuilder`（toolsAllow 参数化）、`wrapPluginSystemContextSection`、promptInputRange 精确计算 |

### 4.5 H4 执行器层增量

native-hook-relay-bridge / -client / -command / -events / -response-codec / -bridge-record（见 §4.1 表）都在 H4，2.0 新增。

### 4.6 H5 底层循环

2.0 无新增（底层循环由 H3/H4 覆盖，agent-loop 本身的变化见 §2 跳⑧）。

### 4.7 harness 一句话总结

骨架六层不变，2.0 加的都在这儿（对照 §4.1~4.6 看了不迷路）：**H0** native-hook-relay 2362 行单体→15 模块微服务化（SQLite locator + HTTP bridge IPC）；**H1** host-capability admitted-run-authority 安全边界 + 完整权限审批；**H2** model-catalog/availability/auto-selection（插件注入模型 + 可用性决策 + 快速排除）；**H3** context-engine outbox（durable turn advancement exactly-once）+ gateway-question 抢答 + compaction auth 链；**H4** relay bridge/client/command/events/response-codec。**横向一句话：2.0 把 harness 从"能跑"打磨成"能安全、能排障地跑"**。

---

## 5. 记忆系统深度（active-memory：单 lane → 双 lane）

> 这节讲 2.0 的"记忆"怎么升级的。**1.0 的记忆**是一个 3151 行的巨型文件 `extensions/active-memory/index.ts`（连带 `doctor-contract-api.ts`、`openclaw.plugin.json` 共 3 个文件），能力只有"被动存、被动搜"——你不问它不会自己想起来。**2.0 的记忆**拆成 17 个模块，还新增了"双 lane 自动召回"：一条 lane 用确定性关键词匹配秒回命中（0 延迟、0 LLM 调用），只有真需要时才启动第二条 lane 派 LLM 子代理深挖。核心变化在 §5.3。

### 5.1 自动召回链路全流程

> 上面说了双 lane，这里看它们具体怎么跑：每次对话某一步之前，都会走 `before_prompt_build` hook 编排一整条自动召回（代码在 `index.ts:96-280`）。**先 Lane 1 快速词汇匹配，Lane 1 没强命中才升迁 Lane 2 派模型子代理深挖**——两条 lane 并行着来。逐条看：

#### Lane 1：Trigger Recall（确定性触发匹配，2.0 全新）

**触发条件**（`index.ts:170-185`，全部满足才跑）：
- `activeMemoryConfigured` 为 true
- `deterministicRecallToolName` 存在且在 `allowedRecallTools` 中
- `isPrivateRecallDestination(destinationContext)`（只 direct/explicit 私聊）
- `chatIdAllowed`（allowedChatIds/deniedChatIds 过滤）

**执行**（`trigger-recall.ts`）：
1. `loadTriggerRecallCandidates()`（`:115-145`）：`getActiveMemorySearchManager().search()` + `manager.listTriggerCandidates()` 两路合并去重。搜索用 `lexicalOnly: true`（禁用 embedding，保持确定性），`maxResults: TRIGGER_CANDIDATE_LIMIT = 24`。
2. `scoreTriggerPhrase()`（`:40-60`）：对候选条目 `triggers` 字段（分号/换行分隔短语）算匹配分——单词匹配 0.85、精确序列 1.0、覆盖率 `coverage*0.8 + min(1,overlap/2)*0.2`。
3. `scoreTriggerMatch()`（`:75-80`）：`triggerScore*0.8 + relevance*0.2`。
4. `selectStrongTriggerMatches()`（`:85-95`）：阈值 **`STRONG_TRIGGER_MATCH_SCORE = 0.65`**（`:25`）。注释：0.65 在 20 trigger/50 unrelated 合成语料测出，0.60 以下引入主题漂移，0.72 误杀合法改写。最多注入 `TRIGGER_INJECTION_LIMIT = 3` 条，上限 `MAX_TRIGGER_CONTEXT_CHARS = 1800`。
5. `isPromotedTrustedMemoryEntry()`（`:62-73`）：条目 `source==="memory"` 且所有 `projectKey` 在 `activeProjectKeys` 中——防跨项目泄漏。
6. `resolveTriggerRecallCandidates()`（`:147-175`）：同 runId+authorityFingerprint 重复请求复用 Promise，`forgetTriggerRecallRun()` 在 `agent_end` 清理。

返回 `{ context?, hasStrongHit, injectedCount }`，通过 `buildPromptPrefix()` 包成 `<active_memory_plugin>` XML 注入。

#### Lane 2：Deep Recall（LLM 子代理深度召回）

**触发决策** `shouldEscalateRecall()`（`escalation.ts:88-98`）：
```
mode === "off"   → false
mode === "always" → true
mode === "escalate"（默认）→ !hasStrongLaneOneHit && hasRecallIntent(message)
```

**召回意图检测** `hasRecallIntent()`（`escalation.ts:5-85`）：14 个英文正则 + 3 组本地化（中/日/韩）。如 `/\b(?:previously|earlier|last time|used to)\b/iu`、`/\b(?:remember|recall)\s+(?:when|what|which|who|where|why|how)\b/iu`。还有 future 检测——消息提"明天/下周/将来"但无 retrospective 上下文则不触发（避免对未来提醒做回顾召回）。

**执行**（`recall.ts` + `recall-run.ts`）：
1. **缓存检查** `getCachedResult(cacheKey)`（`recall-state.ts:100-112`）：cacheKey = sha256(agentId+sessionKey+query+authorityFingerprint+modelProvider+modelId+toolsAllow)，TTL `DEFAULT_CACHE_TTL_MS = 15_000`（15s）。conversationRecall（跨会话）不缓存——Memory Core 每次重新鉴权。
2. **熔断器** `isCircuitBreakerOpen()`（`recall-state.ts:20-32`）：同 agent+provider+model 连续超时 `DEFAULT_CIRCUIT_BREAKER_MAX_TIMEOUTS = 3` 次后跳过，冷却 `DEFAULT_CIRCUIT_BREAKER_COOLDOWN_MS = 60_000`（1 分钟）。
3. **子代理启动** `runRecallSubagent()`（`recall-run.ts:95-200`）：独立 session `active-memory-${timestamp}-${randomUUID}`，`api.runtime.agent.runEmbeddedAgent()` 启动嵌入子代理，`lane:"active-memory"`、`disableMessageTool:true`、`bootstrapContextMode:"lightweight"`、`cliBackendDispatch:"subscription-auth"`（订阅制走 CLI 后端避免额外计费）。超时默认 15s，CLI 后端 `DEFAULT_CLI_RUNTIME_RECALL_TIMEOUT_MS = 45_000`。
4. **三路竞速**（`recall.ts:95-160`）：`Promise.race([subagentPromise, timeoutPromise, terminalMemorySearchWatch.promise])`。`watchTerminalMemorySearchResult()`（`transcript-watch.ts:120-175`）以 `TERMINAL_MEMORY_SEARCH_POLL_INTERVAL_MS = 25`ms 轮询 transcript，所有 recall 工具都返回 unavailable 时提前终止。
5. **超时恢复** `buildTimeoutRecallResult()`（`transcript-result.ts:60-105`）：超时不丢弃——等 `TIMEOUT_PARTIAL_DATA_GRACE_MS = 500`ms 让子代理结算，从 transcript 提取部分助手文本和 memory tool 结果，有可用结果返回 `timeout_partial`（summary 非空）。
6. **归一化** `buildSubagentRecallResult()`（`transcript-result.ts:110-130`）：`normalizeActiveSummary()` 过滤 NONE/空/超时模板/寒暄，`truncateSummary()` 截断 `DEFAULT_MAX_SUMMARY_CHARS = 220` 字符。
7. **注入** `buildPromptPrefix()`（`prompt.ts:115-125`）：summary 包 `<active_memory_plugin>` XML，前缀 `Context:`，通过 `before_prompt_build` hook 返回 `{ prependContext: ... }` 注入主对话 prompt 前。

### 5.2 模块清单（17 个非 test 文件）

`index.ts`（编排器）/ `config.ts` / `types.ts` / `transcript.ts` / `transcript-watch.ts` / `transcript-result.ts` / `trigger-recall.ts`（**2.0 全新**）/ `recall.ts` / `recall-run.ts` / `recall-state.ts` / `escalation.ts`（**2.0 全新**）/ `prompt.ts` / `query.ts` / `session.ts` / `session-policy.ts` / `doctor-contract-api.ts` / `openclaw.plugin.json`。

插件挂接：`openclaw.plugin.json` 声明 `activation.onStartup:true`、`doctorContract:{configRepair:true,stateMigrations:true}`。`index.ts` 经 `definePluginEntry()` 注册 `/active-memory` command（on/off/status + `--global`，per-session toggle 存 `KeyedStore("session-toggles")`）、`before_prompt_build` hook（`requiresToolAuthority:true`）、`agent_end` hook（清理 run 级状态）。

### 5.3 2.0 vs 1.0 记忆本质变化

1. **单 lane → 双 lane**：1.0 每次 eligible turn 都启 LLM 子代理；2.0 拆 Lane 1 确定性词汇匹配（0 延迟、0 LLM 调用，每 eligible turn 都跑，命中跳过 Lane 2）+ Lane 2 LLM 子代理（escalate 模式且 Lane 1 无强命中且有召回意图才触发）。把"每次跑 LLM"降级为"真需要才跑"。
2. **超时从丢弃变部分恢复**：1.0 超时即丢；2.0 等 500ms grace 从 transcript 提部分结果，返回 `timeout_partial`。
3. **terminal memory search 提前终止**：25ms 轮询，所有 recall 工具 unavailable 立即终止，不等超时。
4. **CLI 后端超时自适应**：subscription-only auth 时从 15s 提到 45s（CLI 进程启动 14-20s）。
5. **跨会话 Remember**：`ConversationRecallContext` + `shouldRememberAcrossConversations()`，支持跨 session 私聊 transcript 召回（每次重新鉴权，不缓存）。
6. **session policy 精细化**：`isPrivateRecallDestination()`（只 direct/explicit）、`isAllowedChatId()`、`shouldSkipActiveMemoryForHarnessSession()`（harness session 隔离）、`isEligibleInteractiveSession()`（排除 dreaming-narrative session）。

> **对 NEXTWORK 的意义**：记忆是**体验项不是性能项**——详见 §6.6。2.0 的双 lane 把"每次跑 LLM 召回"变成"确定性匹配优先、真需要才跑 LLM"，降的是召回本身的延迟和计费，不是主对话首字延迟。我们若升级 2.0 接 active-memory，得来的是"聊着不忘"的体验，不是"首字更快"。

---

## 6. structured-input 安全编译层（2.0 全新）

1.0 完全没有这套。2.0 新增 5 个源文件 + 1 个测试——它在"上游发来的不可信表单"和"我们要展示给用户的提问/表单"中间建一道**安全编译闸**。

### 6.1 它解决什么

**问题背景**：上游 agent（Codex app-server、MCP server）可以发任意 JSON Schema 表单/问题来问你。这些 schema 是上游给的、**不可信的**；但最后要渲染成你眼前能看得见、能点选的 Gateway 提问。**如果照着原样渲染，恶意/畸形的 schema 能把程序搞崩（无限递归、内存爆炸）**。`structured-input` 就是中间那层防线——在不可信 schema 与用户可见的 Gateway 问题之间做安全编译：

| 模块 | 主要 export | 干什么 |
| --- | --- | --- |
| `structured-input.ts` | `compileStructuredInputQuestions()`(L32), `compileStructuredInputForm()`(L43), `compileStructuredInputUrl()`(L100) | MCP elicitation / Codex `request_user_input` 的中间编译层，输出 `StructuredInputCompileResult`（ready/unsupported） |
| `structured-input-boundary.ts` | `snapshotStructuredInput()`(L33), `hasUnsafeVisibleCharacters()`, `boundStructuredInputText()` | 深度/广度受限快照：`MAX_SNAPSHOT_DEPTH=8`、`MAX_SNAPSHOT_NODES=256`、`MAX_SNAPSHOT_OBJECT_KEYS=32`、`MAX_SNAPSHOT_ARRAY_ITEMS=16`、`MAX_SNAPSHOT_TEXT=65536`。只复制 enumerable own data properties，不调 accessor。防恶意/畸形 schema 无限递归/内存爆炸 |
| `structured-input-schema.ts` | `compileStructuredInputField()`(L25) | 单字段编译：string（enum/oneOf/format 校验 email/uri/date）、number/integer（min/max）、boolean（自定义 Yes/No）、array（multi-select）、openai/imagePicker。返回 `decode(values)` 回调 |
| `structured-input-execution.ts` | `runStructuredInput()`(L31) | 执行编译后 form/url 确认。Form 用 `QUESTION_BATCH_SIZE=3` 批量提交，secret 字段单独。返回 `answered/declined/cancelled/unsupported` |

硬上限：`MAX_FORM_FIELDS=12`、`MAX_SCHEMA_KEYS=24`、`MAX_CHOICE_COUNT=4`、`MAX_FIELD_NAME=256`、`MAX_MESSAGE_TEXT=1024`、`MAX_URL_TEXT=2048`，只允许 http/https URL（禁含凭据），禁 unsafe 可见字符（控制字符、零宽、BOM）。

> **对 NEXTWORK 的意义**：这是 2.0 才有的"仪表盘/按钮输入"能力。非性能，当前不急（§8.2/§9.2 已列"不抄 2.0 结构化输入"）。

---

## 7. codex app-server 运行时增强（2.0 新增）

> 这节是接 Codex 执行器配套的运行时能力，2.0 在 `extensions/codex/src/app-server/` 下新增了一批文件。**核心价值：把 Codex 这个外部执行器的「模型发现 / 进程冷启动 / 提问交互」都做进框架，我们将来若装 codex 插件 harness 会直接受益**。逐文件看：

| 文件 | 主要 export | 干什么 |
| --- | --- | --- |
| `model-catalog.ts` | `createCodexAppServerModelCatalog(runtime)`(L33) | 运行时模型发现。连 Codex app-server 调 `listAllCodexAppServerModels()` + `account/read` 获取模型列表+账户类型（apiKey/chatgpt），转 `ModelCatalogEntry[]`。`WeakMap<config,Map<scopeKey,Observation>>` 观察隔离，`isCurrent()` 防过期回调覆盖。发现超时 `DEFAULT_MODEL_DISCOVERY_TIMEOUT_MS=2500`，超时降级静态 catalog |
| `run-attempt-client-prewarm.ts` | `prewarmCodexAttemptClient(params)`(L8) | 工具和 prompt context 准备期间提前启动共享 app-server 进程。调 `getSharedCodexAppServerClient()`（非 leased 路径）开始进程/鉴权初始化。失败静默降级回串行路径。把进程启动移出冷启动关键路径 |
| `attempt-startup.ts` | `startCodexAttemptThread(params)`(L95), `isCodexContextRestartSelectionChangedError()`(L38) | Codex attempt 线程启动编排：shared-client leasing、plugin thread config、sandbox 环境、thread lifecycle binding。`CODEX_APP_SERVER_STARTUP_MAX_ATTEMPTS=3` 重试，`withCodexStartupTimeout` 包裹，支持 context-restart-selection-changed 错误重放 |
| `user-input.ts` | `buildCodexUserInput(text, images)`(L7) | 构建 Codex 协议有序用户输入数组（text/image，图片过 `sanitizeInlineImageDataUrl` 清洗） |
| `user-input-bridge.ts`（1.0 有，2.0 重构） | `createCodexUserInputBridge(params)`(L30) | 单 per-turn owner 管理 `request_user_input` + MCP elicitation。串行队列 `jobs[]`+`pump()`。阻塞 `DEFAULT_USER_INPUT_TIMEOUT_MS=15*60000` / 非阻塞 `NONBLOCKING_USER_INPUT_TIMEOUT_MS=120000`。最多 `MAX_USER_INPUT_QUESTIONS=3` 个问题、每最多 `MAX_USER_INPUT_OPTIONS=4` 选项。委托 `structuredInput.run()` |
| `native-hook-relay-state.ts` | `nativeHookRelayUnregisterQueue`(L6) | 延迟 hook-relay 清理。`pending` Set + `flush()` + `clear()`。跨 runtime 调度和测试 teardown 安全清理 |
| `event-projector.native-hooks.ts` | — | native hooks 事件投影 |
| `run-attempt.native-hook-relay-retention.ts` | — | relay retention |

---

## 8. provider/stream 层（2.0 懒加载重写）

> 前面 §2 跳⑨已经点过，这里补全到"能懂"。**核心一句话：2.0 把底层 LLM 直连从"启动时全装"改成"真发请求才加载"——冷启动不再被重负载拖慢。**

见 §2 跳⑨。核心：入口文件 `stream.ts` 从 11 行 re-export 重写为 115 行的调度外壳（facade），三点变化——**懒加载闸**（`ensureTransportRuntimeHost`，重组件只在真有 stream 请求时才 import）、**非阻塞占位**（`deferUntilTransportRuntimeHost`：调用方立刻拿到事件流对象，内部异步等就绪后再迭代）、**按模型绑定运行时**（`resolveRuntime`：模型可通过 Symbol 属性绑自己的 runtime，不绑就走默认）；`openai.ts` 出口（`createCodexNativeWebSearchWrapper`）大扩——加 multi-channel/multi-sender 参数 + `codeModeToolSurfaceObserver` 诊断收集器。

启动 boot 序列（顺着读就是引擎起床的顺序）：`prepareGatewayServerBootstrap`（`server-startup-bootstrap.ts:75`）→ `finishGatewayStartup`（`server-startup-finish.ts:26`）→ 内部 `startGatewayPostAttachRuntime`（`server-startup-post-attach.ts`，`:1562-1564` 注册上面 §3 那两层预热副驾）→ 副驾就绪后 `activateGatewayScheduledServices`。`server-startup-finish.ts` 2.0 新增了 `startupTrace` 测量、`activateScheduledServicesWhenReady` 闸、`activeWorkInspectors`、`providerAuthPrewarm` 配置、retained-plugin 清理副驾（延迟 30s 做）。

---

## 9. 关键判断：2.0 没改什么（对 NEXTWORK 的意义）

> 前面讲的都是 2.0 加了什么；这节反过来问**它没改什么，以及我们真正病根它治不治**。结论先行：**2.0 不是银弹**——它没治住我们四大病根，但我们看图、记体验类的"白捡"还是有的。逐条对。

### 9.1 工具注入：2.0 也没改（全量塞）

`agent-loop.ts` 的 `streamAssistantResponse`（`:543`）构建 `llmContext.tools = context.tools`，全量传 provider，无按需子集选择。1.0（`:345`）完全相同。

2.0 在 agent-loop 加的是 **tool-loop recovery / beforeToolBatch admission / steering / pending message queue**——都是**执行**层和**循环控制**层，不是 schema 注入层。Tool Search catalog 在 `attempt.ts` 准备阶段存在，不是 agent-loop 内每轮动态过滤。

> **结论**：NEXTWORK 的工具首字 28~47s（Tool Schema 35476 字符）这条病根，升级 2.0 治不了。**工具按需注入必须自研**（改 `agent-loop.ts` 或在 `attempt.ts` 准备阶段做按需过滤）。详见 §8.3/§9.4。

### 9.2 新会话写盘：2.0 没改

2.0 加了启动预热（§3），但 `initSessionState` 同步阻塞首字的问题 2.0 没碰。新会话首字 8.56s（写盘阻塞）得自研。

### 9.3 秒回：2.0 不带来

2.0 没有对话秒回能力。升级 2.0 不会让 NEXTWORK 秒回。

### 9.4 2.0 真能给 NEXTWORK 的

| 2.0 能力 | 对 NEXTWORK 价值 | 落实 |
| --- | --- | --- |
| **context-cache-prewarm** | 降头一轮 context window 计算延迟 | 升级 v2026.6.1→2.0；确认 `openclawRuntimeAdapter.ts` 启动链不绕过 `scheduleContextCachePrewarm()` |
| **handler-prewarm** | 降首次 dashboard/session list 加载 | 同上 |
| **model-catalog + readiness** | 列模型清单 + 就绪检测，避免选不可用模型白跑 | 升级即得 |
| **active-memory 双 lane** | "聊着不忘"体验（非性能） | 升级 + 配置 active-memory 插件 |
| **native-hook-relay 拆分** | 不接 codex 执行器当前不急，但拆分降低合并冲突 | 升级顺带 |
| **structured-input** | 仪表盘/按钮输入（非性能，当前不急） | 不急 |
| **tool-loop recovery / steering / pending message queue** | agent-loop 健壮性（循环检测/steering/取消） | 升级即得 |

### 9.5 一句话

2.0 是**工程治理（单体拆子模块）+ 能力扩展（预热/记忆/native-hook/context-engine outbox/structured-input）**，**不是性能重写**。它降的是"头一轮冷路径"（预热）和"召回延迟计费"（记忆双 lane），**不治四样病根**（工具全量注入 / 新会话写盘 / 秒回 / Context 24806 token）。对 NEXTWORK，2.0 是"接入即得预热 + 记忆体验"，提速仍靠自研那 5 处。详见 §8.5/§9.4。

---

## 附录：源码出处

所有结论用 `git -C d:/Development/项目/zoeclaw/newElectron/openclaw show v2026.8.2:<path>` 取 2.0、`git show v2026.6.1:<path>` 对比 1.0。

| 章节 | 关键文件（2.0 路径，v2026.8.2） |
| --- | --- |
| §2 跳① | `src/gateway/server-methods/chat.ts`、`chat-send-external-entry.ts`、`chat-send-setup.ts`、`chat-send-admission.ts`、`chat-send-user-turn.ts`、`chat-broadcast.ts`、`chat-origin-routing.ts`、`session-lifecycle-admission.ts` |
| §2 跳②③ | `src/auto-reply/dispatch.ts`、`src/auto-reply/reply/dispatch-from-config.ts` + `.gather/.prepare-delivery/.prepare-context/.prepare-operation/.choose-route/.prepare-execution/.execute/.finalize/.audit/.abort.js` |
| §2 跳④⑤ | `src/auto-reply/reply/get-reply.ts`、`get-reply-run.ts` + `-context/-admission/-execute/-helpers.js`、`explicit-steer-routing.ts`、`reply-timing-tracker.ts`、`get-reply-native-slash-fast-path.ts`、`progress-narrator.ts`、`prepared-reply-dispatch-context.ts`、`agent-runner.ts`、`agent-runner-run.ts`、`agent-runner-execution.ts` + `-core/-error-handler/-fallback-cycle/-failure-reply/-presentation/-turn-timing/-message-tool-outcome.js`、`channel-run-admission.ts`、`deferred-lifecycle-owner.ts` |
| §2 跳⑥ | `src/agents/harness/selection.ts`（1.0 498→2.0 1021）、`lifecycle.ts`、`builtin-openclaw.ts`（1.0 10→2.0 105）、`availability.ts`、`auto-selection.ts`、`support.ts`、`errors.ts`、`settled-turn-finalization-result.ts` |
| §2 跳⑦ | `src/agents/embedded-agent-runner/run.ts`（1.0 3706→2.0 3 行）、`run-orchestrator.ts`、`run/attempt.ts`（1.0 5287→2.0 ~600）、`run/backend.ts`（1.0 7→2.0 65）、`run/attempt-*-prepare.ts`（15 个）、`preparation-timing.ts`、`attempt-stage-timing.ts`、`attempt-sessions-yield.ts` |
| §2 跳⑧ | `packages/agent-core/src/agent-loop.ts`（1.0 851→2.0 ~900）、`agent.ts`（`PendingMessageQueue` L165）、`internal-hooks.ts`、`reasoning.ts`、`turn-interruption.ts`、`errors.ts`、`tool-execution-context.ts` |
| §2 跳⑨ | `src/llm/stream.ts`（1.0 11→2.0 115）、`src/llm/providers/stream-wrappers/openai.ts`（1.0 735→2.0 832）、`src/agents/ai-transport-runtime-host.ts:35` |
| §3 | `src/gateway/server-startup-context-cache-prewarm.ts`（2.0 新增）、`server-startup-handler-prewarm.ts`（2.0 新增）、`server-startup-post-attach.ts:1562-1564`、`server-idle-task.ts:15`、`server-startup-finish.ts:26`、`server-startup-bootstrap.ts:75` |
| §4 | `src/agents/harness/native-hook-relay-*.ts`（15 文件）、`host-capability.ts`、`host-capability-types.ts`、`host-private-capabilities.ts`、`model-catalog.ts`、`model-catalog-readiness.ts`、`auto-selection.ts`、`availability.ts`、`context-engine-lifecycle.ts`（1.0 299→2.0 475）、`context-engine-logical-turn.ts`、`context-engine-turn-attempt.ts`、`context-engine-turn-outbox.ts`、`gateway-question.ts`、`compaction.ts`（1.0 145→2.0 584）、`compaction-recovery.ts`、`agent-end-side-effects.ts`、`tool-result-middleware.ts`、`prompt-compaction-hook-helpers.ts` |
| §5 | `extensions/active-memory/`（1.0 3 文件→2.0 17 非test）：`index.ts`、`trigger-recall.ts`、`escalation.ts`、`recall.ts`、`recall-run.ts`、`recall-state.ts`、`transcript-watch.ts`、`transcript-result.ts`、`prompt.ts`、`query.ts`、`session.ts`、`session-policy.ts`、`config.ts`、`types.ts`、`transcript.ts`、`doctor-contract-api.ts`、`openclaw.plugin.json` |
| §6 | `structured-input.ts`、`structured-input-boundary.ts`、`structured-input-schema.ts`、`structured-input-execution.ts` |
| §7 | `extensions/codex/src/app-server/model-catalog.ts`、`run-attempt-client-prewarm.ts`、`attempt-startup.ts`、`user-input.ts`、`user-input-bridge.ts`、`native-hook-relay-state.ts`、`event-projector.native-hooks.ts` |
| 版本锚点 | `server-startup-context-cache-prewarm.ts` 在 v2026.6.1 不存在（`git show v2026.6.1:src/gateway/server-startup-context-cache-prewarm.ts` fatal），v2026.8.2 才有 |
