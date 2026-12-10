# NextWork 首轮对话装配、即时反馈与 WebSearch 改造分析

日期：2026-09-08  
状态：开发前分析，尚未修改业务代码  
当前分支：`v0.3.2-test`  
当前 OpenClaw 固定版本：`v2026.6.1`

## 1. 任务范围与结论

本次分析覆盖三个任务：

1. 首轮对话装配重构：今天的开发范围。
2. 对话即时反馈动画：今天的开发范围。
3. WebSearch 优化：今天只完成链路和限制点分析，不改搜索策略。

当前最重要的两个已确认问题是：

- Renderer 已经算出了本轮应启用的 `runtimeSkillIds`，Preload、Main、Runtime Adapter 也接收到了该数据，但 Adapter 发给 Gateway 的 `chat.send` 没有携带技能过滤条件；OpenClaw 因此按默认规则装配全部可用 Skill。这个问题会直接放大首轮 System Prompt。
- 用户点击发送后，当前 UI 主要依赖三个点和泛化的“执行中”状态。它没有表达“请求已接收、会话准备、等待模型、具体工具执行”等阶段，也没有把已有的离线事件转成当前对话的即时失败状态。

WebSearch 不是简单的“搜索效果不好”。当前源码明确关闭了 OpenClaw 内置 `web_search`，又通过工作区提示词要求 Agent 改用 `browser`、`web_fetch` 或 `web-search` Skill；Qwen 的另一路 API 还会清空模型内置工具。搜索能力确实存在多层限制，需要独立 Benchmark 后才能决定保留哪条路径。

## 2. 分析证据

### 2.1 真实请求载荷

分析文件：

`D:\zskj\Nextwork调研进度\install\long_text_F8DD4D61-5ED8-4310-B67C-853C3109B1C3.txt`

该文件是一次真实模型请求载荷，不是开发指令。统计结果：

| 项目 | 数据 |
| --- | ---: |
| 文件总字符数 | 约 81,573 |
| System Prompt | 约 42,046 字符 |
| System Prompt 行数 | 739 行 |
| Tooling 文本 | 约 2,456 字符 |
| Skill Catalog | 约 4,906 字符 |
| 本次注入 Skill | 14 个 |
| Project Context | 约 27,409 字符 |

结论：提示词体积由 OpenClaw 的 System Prompt、Skill Catalog、项目上下文和 NextWork 追加段共同构成，不能把全部 42,046 字符都归因到 NextWork Adapter。

### 2.2 当前运行配置

运行配置位于：

`%APPDATA%\NextWork\openclaw\state\openclaw.json`

已确认当前主 Agent 没有 `skills` 字段，配置中约有 32 个启用 Skill entry。OpenClaw 当前语义为：

| 配置 | 实际含义 |
| --- | --- |
| `skills` 缺失 | 使用默认技能集合，可能加载全部可用技能 |
| `skills: []` | 不加载技能 |
| `skills: ['docx']` | 只加载指定技能 |

运行产物中的证据：

- `vendor/openclaw-runtime/win-x64/dist/agent-filter-Du3Tk8m1.js:31`，`resolveEffectiveAgentSkillFilter`。
- `vendor/openclaw-runtime/win-x64/dist/workspace-CgsM_arl.js:252`，`filterSkillEntries`。
- `vendor/openclaw-runtime/win-x64/dist/src-8Aiufnuz.js:2339`，`ChatSendParamsSchema` 当前没有 `skillFilter`。

`vendor/openclaw-runtime` 是生成产物，只用于验证行为，不应直接修改。

## 3. 任务一：首轮对话装配重构

### 3.1 当前真实链路

```text
CoworkView 计算选中能力
  -> coworkCapabilitySelection 生成 runtimeSkillIds
  -> cowork service 调用 Preload API
  -> Main IPC 接收 runtimeSkillIds
  -> CoworkEngineRouter
  -> OpenClawRuntimeAdapter.startSession / continueSession
  -> buildOutboundPrompt 追加 NextWork 文本
  -> Gateway chat.send
  -> OpenClaw 重新装配 Workspace、Skill Catalog、Tool Schema、Project Context
  -> LLM
```

文件级证据：

| 节点 | 文件与位置 | 入口/作用 | 当前情况 |
| --- | --- | --- | --- |
| 能力选择 | `src/renderer/components/cowork/CoworkView.tsx:184` | `buildCapabilitySelection` | UI 已采集 Skill/Kit 选择 |
| 能力归并 | `src/renderer/services/coworkCapabilitySelection.ts:19` | `buildCoworkCapabilitySelection` | 已生成 `directSkillIds`、`runtimeSkillIds` |
| Renderer 服务 | `src/renderer/services/cowork.ts:893`、`:928` | `startSession`、`continueSession` | 已把选择传给 Preload |
| Preload | `src/main/preload.ts:458`、`:475` | Cowork IPC bridge | 类型中已有 `runtimeSkillIds` |
| Main IPC | `src/main/main.ts:8724`、`:8954` | `cowork:session:start/continue` | 已接收并传给 Runtime |
| Runtime Adapter | `src/main/libs/agentEngine/openclawRuntimeAdapter.ts:5235` | 会话执行参数 | Adapter 内部仍持有 `skillIds` |
| 本地消息元数据 | 同文件 `:5286` | `messageSkillIds` | 只用于本地消息展示/持久化，不会过滤 OpenClaw Skill |
| Outbound Prompt | 同文件 `:5618` | `buildOutboundPrompt` | 追加系统、时间、模型、附件、文件等段落 |
| Gateway 请求 | 同文件 `:5538` 附近 | `chat.send` | 当前没有发送 `skillFilter` |

### 3.2 不合理点一：技能选择信息在最后一跳丢失

现象：UI 选择已经贯穿到 Adapter，但 `chatSendParams` 只包含 `sessionKey`、`message`、`deliver`、`idempotencyKey`、可选 `cwd` 和附件，没有技能过滤条件。

影响：普通问答、代码修改等不需要 Office、图片、PPT 等能力的请求，仍可能带上完整 Skill Catalog 和对应说明。首轮上下文增大，模型要处理更多无关能力描述，并可能选择无关工具。

需要改动：

| 文件 | 需要改动的边界 |
| --- | --- |
| `src/main/libs/agentEngine/openclawRuntimeAdapter.ts` | `chatSendParams` 显式发送本轮 `skillFilter`；必须区分“未传”和“空数组” |
| `packages/gateway-protocol/src/schema/logs-chat.ts`（OpenClaw 源码） | `ChatSendParamsSchema` 接受可选字符串数组 `skillFilter` |
| `src/gateway/server-methods/chat.ts`（OpenClaw 源码） | `chat.send` handler 把 `skillFilter` 传入 `dispatchInboundMessage.replyOptions` |
| OpenClaw 对应测试 | 验证空数组、单 Skill、多 Skill、继续会话和非法参数 |
| `scripts/patches/v2026.6.1/` | 将 OpenClaw 源码改动保存为版本补丁 |

当前仓库没有固定版本 OpenClaw 的可编辑源码 checkout，因此不能把手工修改生成产物作为最终实现。可参考现有补丁 `scripts/patches/v2026.6.1/openclaw-chat-send-cwd-decoupling.patch`，它已经展示了同一 schema 和 handler 的补丁位置。

建议的本轮语义：

```text
skillFilter === undefined  -> 沿用 OpenClaw Agent/default 规则
skillFilter === []         -> 本轮不注入 Skill
skillFilter === ['docx']   -> 本轮只注入 docx
```

NextWork 的普通 UI 会话应尽量显式发送计算后的数组，避免 `undefined` 意外退回“全部技能”。但在真正实现前必须验证自定义 Agent 的预设技能是否需要与 UI 选择合并，不能直接覆盖 Agent 配置。

### 3.3 不合理点二：文件创建提示每轮无条件追加

源码：

- `src/main/libs/agentEngine/openclawRuntimeAdapter.ts:1789`，`buildFileCreationToolPrompt`。
- `src/main/libs/agentEngine/openclawRuntimeAdapter.ts:5660`，`buildOutboundPrompt` 无条件 `push`。

现象：即便用户只是普通聊天，每轮仍会收到 write 工具参数和工作目录说明。

影响：它不是当前 42K System Prompt 的主要来源，但属于确定的无关上下文，也会重复出现在连续对话中。

需要查看和改动：

- 查看该提示原本修复的 write 参数校验失败场景以及相关回归测试。
- 确认能否由 Tool Schema 完整表达 `path + content`，或者只在文件/办公能力确实启用时追加。
- 不建议仅通过关键词猜测用户意图；当前没有可靠 Task Router，这样会把隐式文件请求误判为普通聊天。

今天的最小范围：先完成技能过滤主链路；该固定提示只有在补齐回归用例后再条件化，不能为了少几十个 Token 重新引入文件创建失败。

### 3.4 不合理点三：任务专属政策固定写入 AGENTS.md

源码：

- `src/main/libs/openclawConfigSync.ts:3721`，`syncAgentsMd`。
- `src/main/libs/openclawConfigSync.ts:3739-3747`，依次固定加入 Web Search、Browser、Exec、Deliverable Links、Memory、Media、Heartbeat、Office 和 Skill Creation 政策。

现象：图片生成、Office、定时任务等专属规则位于工作区级 `AGENTS.md`，因此与当前请求是否需要这些能力无关。

影响：普通请求仍携带任务专属政策。这部分与 Skill Catalog 是两个来源，只修 `skillFilter` 不会自动移除它们。

后续改动边界：

- 通用身份、安全、交付物链接等规则保留在工作区级。
- 图片、Office、Heartbeat 等专属规则应评估迁移到对应 Skill、Tool 描述或按显式能力附加的消息段。
- 在没有准确率回归数据前，不直接删除固定政策；否则可能造成“Prompt 变短但文件质量下降”。

### 3.5 首轮装配今天的完成定义

今天建议把“首轮装配重构”控制为一个可验证闭环：

1. `runtimeSkillIds` 从 Renderer 一直传到 OpenClaw 的 `skillFilter`。
2. 无技能、单技能、多技能和继续会话的装配行为一致。
3. 日志只记录 Skill ID/数量和 Prompt 字符数，不记录用户内容或完整 Prompt。
4. 对普通聊天、Word、Excel、PPT、图片各跑一次请求，确认所需 Skill 可用、无关 Skill 不进入 Catalog。
5. 记录改造前后 System Prompt 字符数和首 Token 时间；不以主观感受作为完成依据。

暂不把工作区全部政策拆分纳入今天范围，因为它需要办公和媒体准确率回归。

## 4. 任务二：对话即时反馈动画

### 4.1 当前实现与问题

| 位置 | 当前实现 | 不足 |
| --- | --- | --- |
| `src/renderer/components/cowork/AssistantTurnBlock.tsx:130` | `TypingDots` 三个点 | 用户不知道请求是否已经进入后端 |
| `src/renderer/components/cowork/AssistantTurnBlock.tsx:636` | 无内容时显示 `TypingDots` | 没有阶段、耗时、当前动作 |
| `src/renderer/components/cowork/CoworkSessionDetail.tsx:1141` | `StreamingActivityBar` | 独立状态条与助手回复区域分离，信息层级不统一 |
| `src/renderer/components/cowork/CoworkSessionDetail.tsx:1138` | 30 秒长等待阈值 | 前 30 秒大多只显示泛化“执行中” |
| `src/renderer/components/cowork/messageDisplayUtils.ts:532` | 根据未完成 Tool 推导状态 | Tool 阶段可见，但发送、连接、会话准备、首模型响应不可区分 |
| `src/renderer/store/slices/coworkSlice.ts` | 主要是 `isStreaming` 和 session status | 状态粒度只有忙/闲，无法表达具体阶段 |

### 4.2 OpenClaw 2.0 可复用的设计参考

参考工程：`D:\zskj\openclaw2.0\LobsterAI`，当前检查版本 `7592cd03`。

| 文件 | 可参考内容 |
| --- | --- |
| `src/renderer/components/cowork/AssistantTurnBlock.tsx:152` | `ActivityIndicator`：呼吸点、状态文字、已耗时、长等待提示 |
| `src/renderer/components/cowork/messageDisplayUtils.ts:415` | `getActivityIndicatorStatusText` |
| 同文件 `:1428` | `getActivityCurrentActionText`：读文件、写文件、编辑、命令、子 Agent、媒体等动作 |
| `src/renderer/components/cowork/CoworkSessionDetail.tsx:5918` | `activityStatusOverride` 接入最后一个 Turn |

不能整文件覆盖：2.0 与当前分支的消息结构、样式和其他功能已经存在差异，只应移植 ActivityIndicator 及纯状态推导逻辑，并补当前分支测试。

### 4.3 2.0 仍未覆盖的需求

2.0 参考实现仍没有完整表达：

- 点击发送后立即进入“准备中”。
- IPC/Gateway 尚未确认时显示“正在连接 AI 服务”。
- 浏览器已经离线时立即终止本次等待并提示网络错误。
- 后端网络错误与一般执行错误的阶段转换。

因此今天的实现不能只复制动画，还要建立最小的活动状态模型。

### 4.4 状态模型与真实性要求

建议状态链：

```text
preparing        准备请求
connecting       连接 AI 服务
preparingSession 准备会话
buildingContext  整理上下文（仅在有真实事件时显示）
waitingModel     等待模型响应
generating       正在生成
usingTool        正在读取/写入/编辑/执行具体工具
processingResult 处理工具结果
completed        完成（退出活动状态）
failed           显示明确错误
```

显示原则：

- 可以在发送后立即显示“准备中”，因为这是确定发生的本地状态。
- “连接 AI 服务”只能对应 IPC 请求中或已知 Gateway 未就绪/连接中状态。
- 没有真实 MCP 连接事件时，不显示“正在连接 MCP 服务器”，避免制造虚假进度。
- Tool 名称和参数摘要必须经过现有脱敏/截断逻辑，不能展示完整命令、用户内容和隐私路径。
- 状态改变不能重排消息或导致对话区域跳动，容器尺寸应稳定。

### 4.5 网络断开处理

现有基础：

- `src/renderer/App.tsx:429-448` 已监听浏览器 `online`/`offline`。
- `src/main/preload.ts:1196` 已把状态发送给 Main。
- `src/main/main.ts:4830-4840` 当前只在恢复在线后重连 IM Gateway，没有更新 Cowork 当前请求。
- `src/renderer/services/i18n.ts:1782` 和 `:5207` 已有中英文 Cowork 网络错误。

不合理点：Renderer 知道已经离线，但当前 Cowork 活动状态没有消费该信号；Main 收到离线事件也只记录日志。因此用户可能继续看到三个点，直到模型请求自身超时。

需要改动：

- 在 Renderer 保留可订阅的网络状态，而不只是单向通知 Main。
- 发送前若 `navigator.onLine === false`，立即返回现有 `coworkErrorNetworkError`，不进入长时间等待。
- 执行中发生 `offline` 时，活动状态立即切换为网络错误；是否同时中止后端 run 需要单独确认，不能默认把浏览器离线等同于服务端 run 已停止。
- 后端返回连接失败、DNS、超时等错误时继续使用现有 `classifyError`，与前端离线判断汇合到同一展示。

### 4.6 文件级改动清单

为避免继续扩大超大组件，建议先做以下小边界：

| 文件 | 改动内容 |
| --- | --- |
| `src/shared/cowork/constants.ts` | 增加集中定义的活动阶段常量和类型；如新增 IPC channel，也必须在这里定义 |
| 新文件 `src/renderer/components/cowork/CoworkActivityIndicator.tsx` | 承载呼吸点、状态文本、耗时和无障碍属性 |
| 新文件 `src/renderer/components/cowork/coworkActivityStatus.ts` | 从消息、网络、引擎和请求状态纯函数推导文案所需状态 |
| `src/renderer/components/cowork/AssistantTurnBlock.tsx` | 用 ActivityIndicator 替换最后一轮的 `TypingDots` |
| `src/renderer/components/cowork/CoworkSessionDetail.tsx` | 只做接线，避免把更多状态逻辑写入该超大文件 |
| `src/renderer/services/cowork.ts` | 在 start/continue、stream message、tool use/result、complete/error 时更新阶段 |
| `src/renderer/store/slices/coworkSlice.ts` | 保存按 session 区分的活动状态和开始时间，避免切换会话后计时重置 |
| `src/renderer/App.tsx` | 将 online/offline 写入可消费的应用状态 |
| `src/renderer/services/i18n.ts` | 新增全部状态的中英文文案，禁止硬编码 UI 字符串 |
| 对应 `.test.ts` | 测试状态转换、工具动作文案、离线和完成清理 |

如果要求把 `chat.send ack`、Gateway 准备、Prompt 构建等后端真实阶段也展示出来，则还需扩展：

- `src/main/libs/agentEngine/types.ts` 的 `CoworkRuntimeEvents`。
- `src/main/libs/agentEngine/coworkEngineRouter.ts` 的事件转发。
- `src/main/main.ts` 的 Renderer 广播。
- `src/main/preload.ts` 的监听 API。
- `src/shared/cowork/constants.ts` 的 IPC channel。

这是“真实后端阶段展示”的第二层范围；第一版可以先用发送、引擎状态、流消息和 Tool 事件构成真实但较粗的状态，不能用定时器伪造阶段切换。

### 4.7 即时反馈今天的完成定义

1. 用户点击发送后 100ms 内显示活动状态，不等待首个助手消息。
2. 状态至少覆盖准备、等待模型、生成、具体 Tool、完成/失败。
3. 1 秒后显示已耗时，30 秒无新内容切换为长等待提示。
4. 离线发送立即显示网络错误；执行中离线不再一直显示加载点。
5. 不在没有事实依据时显示 MCP、浏览器或 Tool 正在连接。
6. 中英文、亮暗主题、长文本、会话切换和停止任务均不出现状态残留。

## 5. 任务三：WebSearch 链路分析

### 5.1 已确认的限制层

#### 第一层：OpenClaw 内置 web_search 被配置禁用

- `src/main/libs/openclawConfigSync.ts:290`：`MANAGED_TOOL_DENY = ['web_search']`。
- 同文件 `:1975`：`buildWebToolsConfig`。
- 同文件 `:1988-1997`：写入 `deny` 且 `web.search.enabled = false`。

#### 第二层：工作区提示词强制改走替代链路

- `src/main/libs/openclawConfigSync.ts:356`：`MANAGED_WEB_SEARCH_POLICY_PROMPT`。
- 同文件 `:3739`：固定写入主 Workspace `AGENTS.md`。

当前策略要求：

- 已有明确 URL 时使用 `web_fetch`。
- 搜索发现、动态页面使用 `browser`。
- 本地可执行命令时才使用 NextClaw `web-search` Skill。
- 不依赖 Brave Search API。

#### 第三层：部分 Qwen 请求关闭模型内置工具

- `src/renderer/services/api.ts:463-471`：Qwen/QVQ 请求将 `tools = []`、`tool_choice = 'none'`，注释明确用于避免 `web_extractor` 与 `web_search` 组合错误。

这条 Renderer API 是否仍在 Cowork/OpenClaw 主链上需要运行日志确认，不能仅凭文件存在断定它影响每次 Agent 请求。

### 5.2 当前自有 WebSearch Skill 链路

需要继续查看：

| 文件/目录 | 作用 |
| --- | --- |
| `src/main/skillServices.ts` | WebSearch 服务进程、依赖修复、编译、健康检查 |
| `src/main/skills/skillServices.ts` | 另一份 Skill service 实现，需要确认真实调用方及是否存在历史重复 |
| `src/main/main.ts:14190` | WebSearch bridge 的 fire-and-forget 启动入口 |
| `src/main/skills/skillManager.ts` | Skill 安装和损坏检测 |
| 实际安装的 `SKILLs/web-search` | 搜索数据源、脚本、查询改写、重试、排序、抓取和返回格式 |
| Gateway/OpenClaw 日志 | 实际选了 `browser`、`web_fetch` 还是 `web-search`，调用次数和失败点 |

### 5.3 为什么今天不直接改 WebSearch

现在只能确认“哪些路径被禁用和引导”，尚不能确认结果质量差来自哪一层：

- Agent 没有选择搜索 Skill。
- Skill 被全量注入但选择不稳定。
- 搜索服务启动/健康检查失败。
- 数据源召回差或响应慢。
- 搜索结果抓取失败。
- 结果排序、去重或摘要丢失。
- Browser 路径被登录、反自动化或网络策略阻塞。
- 模型本身没有原生 WebSearch，或该能力被请求层关闭。

因此第三项先做同一组查询的链路 Benchmark，记录选路、Tool 次数、首个有效结果时间、结果数量、可访问率和人工相关性，再决定改哪一层。当前阶段不应先解除三层限制，也不应先替换搜索供应商。

## 6. 今日实施顺序

```text
A. 首轮技能过滤闭环
  -> 补 OpenClaw schema/handler 补丁
  -> Adapter 发送 skillFilter
  -> 四类过滤测试
  -> 请求载荷对比

B. 即时反馈基础状态
  -> 提取 ActivityIndicator 和纯状态推导
  -> 接 start/continue/stream/tool/complete/error
  -> 接 online/offline
  -> UI 与状态转换测试
  -> Electron 手工验证

C. WebSearch 只采集证据
  -> 确认真实调用路径
  -> 建立查询 Benchmark
  -> 不改搜索策略
```

## 7. 验收与风险

### 7.1 必须保留的行为

- 手动选择的 Skill、Kit 和 Agent 预设能力不能丢失。
- Word、Excel、PPT、图片等任务在瘦身后仍能找到对应工具。
- 继续会话和首次会话的技能语义一致。
- 停止、错误、切换会话后活动状态必须清理。
- UI 文案全部经过 i18n。
- 日志不得记录完整 Prompt、用户内容或隐私文件正文。

### 7.2 主要风险

| 风险 | 说明 | 验证方式 |
| --- | --- | --- |
| 空数组语义错误 | `undefined` 与 `[]` 在 OpenClaw 中含义不同 | Gateway 协议和运行测试 |
| Agent 预设 Skill 被覆盖 | UI 选择与 Agent 配置的合并规则尚需确认 | 自定义 Agent 回归 |
| 提示词变短但能力退化 | 删除固定政策可能影响办公/媒体质量 | 质量 Benchmark |
| 状态文案虚假 | 用定时器模拟阶段会误导用户 | 每个状态绑定真实事件 |
| 离线即中止造成误杀 | `navigator.onLine` 不等于服务端 run 已停止 | 展示失败与中止 run 分开设计 |
| 直接改生成产物 | Runtime 重建后会丢失 | 只提交版本化 patch |

## 8. 明确暂不改的内容

- 不直接修改 `vendor/openclaw-runtime`。
- 不一次性删除 `AGENTS.md` 中所有固定政策。
- 不凭关键词增加一个临时 Task Router。
- 不在没有 MCP 事件时显示“连接 MCP 服务器”。
- 不先解除 WebSearch 限制或更换搜索源。
- 不对 `CoworkSessionDetail.tsx`、`openclawRuntimeAdapter.ts` 做无关拆分或格式化。

## 9. 开发前最终检查清单

- [ ] 确认自定义 Agent 预设 Skill 与本轮 UI Skill 的合并规则。
- [ ] 准备固定 OpenClaw `v2026.6.1` 源码 checkout，以生成可重复应用的 patch。
- [ ] 为 `skillFilter` 明确 `undefined`、空数组、非空数组的协议测试。
- [ ] 确认活动状态第一版是否要求展示后端精细阶段，还是先使用现有真实事件。
- [ ] 定义 Activity 状态常量及中英文文案。
- [ ] 准备普通聊天、Word、Excel、PPT、图片五类瘦身回归请求。
- [ ] 准备在线、离线、慢模型、Tool 调用、手动停止五类 UI 验收场景。

