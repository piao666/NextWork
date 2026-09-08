# try 分支全项目走查证实报告（2026-09-06 深夜，只验证不改）

> **对象**：`try/upstream-openclaw-v2026.8.1`（HEAD a8b8e17，其下 f3f14cdf「全面接入 openclaw v2026.8.1（2.0）+ 生产级修复与性能对标」、ec0ab244 网易冲突合并）。**目的**：把《引擎改造落地方案.md》每条任务锚点在目标分支上核一遍，为「闭着眼睛都能改」铺路。**纪律**：只证实、零改动。
>
> **坐标系（先立住，否则全错）**：`openclaw/` 引擎源码**不进任何分支的 git 树**（`.gitignore:2`，构建时 `scripts/build-openclaw-runtime.sh` 从 `../openclaw` 拷进 `vendor/openclaw-runtime/`，被忽略）。磁盘部署态 `openclaw/package.json` version = **2026.8.1**，与 try 分支合并目标一致 → 引擎侧锚点以部署态为准可验；主仓侧 `git show try/upstream-openclaw-v2026.8.1:<path>` 可验。~~构建期补丁 `scripts/apply-openclaw-patches.cjs` 只触碰 agent-loop.ts（model-compat）与 attempt.ts（runtimeCwd），增量追加、不动锚点行号。~~
>
> **⚠️ 2026-09-07 整夜啃码修正注记（本句退役）**：补丁面实为 **v2026.6.1 30 个 + try 分支 v2026.8.1 23 个，覆盖 packages/agent-core（agent.ts/agent-loop.ts）、src/agents（before-tool-call、sessions/sdk.ts、embedded-agent-runner 10+ 文件）、src/config（zod-schema.core.ts）** 10+ 文件——远非 2 文件。且补丁会**触碰含锚点的文件**（如 kimi-k3-length-continuation 改 run.ts/incomplete-turn.ts、live-tool-result-cache-stability 改 attempt.ts），主线锚点本次未位移是增量追加的巧合而非保证；锚点行号校验需在 patch 应用后重做。升级到 8.1 时补丁目录必须随 try 分支（patches/v2026.8.1/ + v20260801StrongPatchValidators），dev 分支 pin v2026.6.1 与 vendor v2026.8.1 错配，重跑构建即坏（详见《opclaw2.0啃码笔记.md》块 11/12）。

## 一、核心结论

**文档 13 个引擎锚点：8 稳（🟩）、5 漂移（🟨）、0 缺失；会话/UI 链路 8 项：4 稳（🟩）、4 漂移（🟨）、0 功能缺失。唯一硬缺口是「分支 git 树不含引擎源码」，把文档原文「分支内可查」的说法修正为「部署态 v2026.8.1 可查」即可。** 行号漂移全部有明确新坐标（见下表），机制全部成立。

## 二、引擎链锚点对照（13 项）

| # | 锚点 | 文档记录 | try/部署态实测 | 状态 |
|---|---|---|---|---|
| 1 | agent-loop.ts `tools: context.tools` | :563 全量传 | **:566**（streamAssistantResponse :543） | 🟩 精确 |
| 2 | system-prompt.ts 前缀缓存 | :145/:1467 | **:145 声明、:1467 boundary** | 🟩 精确 |
| 3 | anthropic.ts cache_control 边界 | :1396 | **:1401**（:1397-1403 块，:1396 是块声明行） | 🟨 +5 |
| 4 | agent-tools.ts policy import | :106 | **:106**（调用 :979） | 🟩 精确 |
| 5 | initSessionState 链路 | 446/631/1013/145 | **全精确**（get-reply.ts:630 trace 段 :631-646；session-accessor.reset.ts:145；再导出 :232） | 🟩 精确 |
| 6 | runEmbeddedAttempt | 57/78/45 | **57/78/45 全精确**（attempt.ts 2026-09-06 全量重构为 114 个 attempt-*.ts，从零装配机制仍在） | 🟩 精确 |
| 7 | CoworkView handleStartSession | :344 | **:325**（使用点 :566/:967） | 🟨 -19 |
| 8 | 适配器系统提示注入 | :2401 | **:2464 声明**，注入条件 :5757-5765（非空且变化才注入） | 🟨 +63 |
| 9 | CoworkForwarder 转发段 | :3293-3321 | **try 分支 :3184 bind / :3197 日志 / :3201 send**（文档行号实为工作区测得，漂移 -98） | 🟨 |
| 10 | 网关预热 | "2.0 自带" | **🟩 属实 + 补精确锚点**：`server-startup-context-cache-prewarm.ts:16` scheduleContextCachePrewarm，消费点 `server-startup-post-attach.ts:1555`（旁有 scheduleGatewayHandlerPrewarm :1553） | 🟩 |
| 11 | 简单问答快路 | :3016/:2549/:14481 | **三处全偏移**：`coworkOpenAICompatProxy.ts:2946` 定义、**/v1/chat/completions :2504**（双 upstream，Anthropic /v1/messages 亦有）、main.ts 启动点 **:14292**（14481 实为 deep-link/IM 段） | 🟨 |
| 12 | 新会话写盘（L807） | 🟥 已自纠 | **确认 session.ts 无 updateSessionStore 符号**；真实链：initSessionState:446→runExclusiveSessionStoreWrite（store-writer.ts:9-21，按 storePath 排他排队）→initSessionStateAttemptLocked:526→commitReplySessionInitialization:1013→accessor.reset.ts:145→**SQLite 层**（session-accessor.sqlite-projection.ts:243，node:sqlite DatabaseSync 同步写） | 🟨 方向对 |
| 13 | 网关协议 | ws v4 无需改 | **帧全在**：connect.challenge（ws-connection.ts:385）、hello-ok（frames.ts:81，**PROTOCOL_VERSION=4**）、chat.send（core-descriptors.ts:388 legacy 标记保留）；adapter 已配套 v2026.8.1（:6103-6110 challenge 超时自动重连） | 🟩 |

## 三、会话/UI 链锚点对照（8 项）

| 任务 | 核实结果 | 状态 |
|---|---|---|
| T1 打字指示器 | cowork.ts **无 sending 字段**；现依托 = 全局 isStreaming（:1055/1061/1078/2194）+ session.status running/error + 消息级 metadata.isStreaming（:844）；失败返回 ENGINE_NOT_READY 码（:1072）；**引擎已有 `session.typing` 协议**（sessions-suggestions.ts:518 上报 / server-broadcast.ts:99 广播）但适配器 0 处消费——**T1 可白捡的原生通道**，文档未提 | 🟨 |
| T3 新会话装载 | trace 段 get-reply.ts:630 `reply.init_session_state` + 第二段 `reply.capture_session_diff_baseline` :648 均为首字前 awaited；**存储已 SQLite 化**（DatabaseSync 同步写 + store-writer 按 storePath 串行队列）——T3 落点不是改「JSON 文件写盘」而是改「SQLite 同步写排队等待语义」；run 后写盘 post-run.ts:156-157 调 updateSessionStoreAfterAgentRun（session-store.ts:52）为下一轮阻塞点 | 🟨机制成立 |
| T5 回流去重 | 转发器 :3197 纯 broadcast 无疑似去重；**但 adapter 内已有按 runId+seq 去重**（lastChatSeqByRunId :2443→:8848、lastAgentSeqByRunId :2444→:7668-7674 注释"Sequence-based dedup"）——T5 是补「toolCallId→messageId 映射级」去重，不是从零建 | 🟨 |
| T6 reasoning | **已有完整 thinking 子系统**：OpenClawThinkingController（adapter:7745 消费 stream='thinking' 的 data.text/delta）+ ThinkingBlock.tsx + AssistantTurnBlock.tsx:691；reasoning_content 只在格式转换/proxy 层（coworkFormatTransform.ts:229/320、proxy:1359/1547/1936）——**T6-1 工作量比预想小**：把 reasoning_content 接进现有 thinking 管线，非新建 | 🟩 |
| §8 UI先开 | isEngineReady 绑定确认：CoworkView.tsx:803（定义 :248-250 phase running/ready）+ 输入框 disabled **:970**；不绑 gateway ws ready | 🟩 |
| 快路 | 上表 #11（:2504/:2946/:14292） | 🟨 |
| L2-6 技能注入 | **已是目录协议，非全量塞提示**：openclawConfigSync.ts:3691-3695 resolveSkillsExtraDirs→userData/SKILLs，:3765 注释"Skills loaded by OpenClaw natively via skills.load.extraDirs，no longer embed routing prompt"；系统提示只注入轻量路由块 buildSelectedSkillRoutingPrompt（selectedSkillRoutingPrompt.ts:17，XML id/name/description + 按需读 SKILL.md）；CoworkView:476-477 注释明确 skip auto-routing prompt 防 Claude SDK 工具指令混淆非 Claude 模型；skillManager.ts 是安装/env 机制不涉提示 | 🟩 与评审口径待对账 |
| 网关协议 | 上表 #13 | 🟩 |

## 四、新发现（文档没覆盖但影响开工的 5 条）

1. **会话存储已 SQLite 化**（node:sqlite DatabaseSync + store-writer-queue 按 storePath 串行）：T3 的「写锁」实为 SQLite 同步写排队——无文件损坏风险，代价是队列头阻塞首字。§5 T3 描述应从「JSON 写盘」更新为「SQLite 串行队列表述」。
2. **`session.typing` 协议未消费**：T1 打字指示器有现成引擎原生通道，可少写一个 transformer。
3. **thinking 子系统已存在**：T6-1 从「新建渲染」降级为「接入现有管线」。
4. **adapter 已有 runId+seq 去重**：T5 从「加去重表」细化为「补 toolCallId 映射」。
5. **技能已是 extraDirs 目录机制**：评审「skill 注入完全是屎」与现状（轻量路由块+按需读）对不上——需对账评审针对的是哪个版本/哪条链路（可能是工作区旧行为或指 MCP 工具全量挂载），L2-6 的实际工作 = 深化目录协议 + 对齐技能词典，不是「从全量塞提示改成目录」。

## 五、文档行号修正表（改动前先 grep 校准，try 分支口径）

| 位置 | 旧 | 新 |
|---|---|---|
| anthropic.ts cache_control | :1396 | **:1401** |
| adapter lastSystemPromptBySession | :2401 | **:2464**（注入条件 :5757-5765） |
| CoworkView handleStartSession | :344 | **:325** |
| CoworkView 输入框 disabled | — | **:970**（isEngineReady :803） |
| main.ts CoworkForwarder | :3293-3321 | **:3184-3206**（日志 :3197） |
| coworkOpenAICompatProxy 定义/端点 | :3016/:2549 | **:2946/:2504** |
| main.ts proxy 启动点 | :14481 | **:14292** |
| 引擎写盘（新增锚点） | session.ts L807（已作废） | store-writer.ts:9-21 + accessor.reset.ts:145 + sqlite-projection.ts:243 |

**口径修正**：「分支内可查」→「部署态 v2026.8.1 可查」（引擎源码不进 git 树）；网关预热补锚点 prewarm.ts:16 / post-attach.ts:1555。

## 六、结论

**落地方案的每一条任务在 try 分支上都站得住**：机制全部存在、方向全部成立，差异只有行号位移（已全部给出新坐标）。三处「从零建」预期实际是「深化/接入现存机制」（T1 有 typing 协议、T6 有 thinking 子系统、T5 有 runId+seq 去重），一处口径待对账（L2-6 评审与现状差异）。**这份报告配合《落地方案问题总表.xlsx》使用：Excel 是问题索引，本报告是"开工前最后一轮校准"。**