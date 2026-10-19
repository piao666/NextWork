# NextWork 首轮对话装配分析（OpenClaw v2026.8.1）

日期：2026-09-09  
分支：`feature/8.1-merge-initial`  
应用版本：`0.3.4`  
OpenClaw 固定版本：`v2026.8.1`  
状态：工程侧去重、按需 Skill 过滤和提示词正文瘦身已落地；构建与定向测试通过，2026-09-11 GUI 三场景需人工复测

> 说明：第 1-9 节保留改造前的诊断事实、源码链路和验收口径，作为基线记录。
> 当前代码状态与剩余验证项见第 10 节，不应再按旧链路判断当前实现。

## 1. 结论

当前首轮上下文过大的原因不是单一提示词文件，而是四类内容叠加：

1. NextWork 默认/Agent/Skill/Kit 文本由 Renderer 组装，并通过 Main、Adapter 放进首轮用户消息。
2. 同一份默认 System Prompt 又被写入 OpenClaw 工作区 `AGENTS.md`，作为 Project Context 再注入一次。
3. 本轮选择的 `runtimeSkillIds` 已传到 Adapter，但没有进入 Gateway `chat.send`；主 Agent 没有 `skills` 限制，因此 OpenClaw 装入全部可用 Skill Catalog。
4. Tool Schema 是独立于 System Prompt 和 Skill Catalog 的模型输入负载，不能通过缩短 `SYSTEM_PROMPT.md` 或过滤 Skill 自动解决。

当前最核心的已确认问题：

- 默认 System Prompt 存在双通道重复注入。
- 自定义 Agent 的 system prompt 可能同时进入 `SOUL.md`、`AGENTS.md` 和首轮用户消息，形成三份；identity 同时进入 `IDENTITY.md` 和首轮用户消息。
- `Scheduled Tasks` 策略同时进入 `AGENTS.md` 和每个 Cowork 会话的 system prompt，普通聊天也携带。
- 普通问答实际装入 46 个 Skill、17,696 字符 Skill Catalog。
- 全局提示词包含约 6,216 字符生图规则，即使任务与生图无关也会注入。
- 生图规则禁止读取 `seedream/qwen-image/seedance` Skill，但这些 Skill 又出现在 OpenClaw Catalog 中，存在直接冲突。
- `resources/SYSTEM_PROMPT.md` 与 `src/shared/branding/identityPrompt.ts` 重复身份约束。
- 定时任务提示中存在一段已确认的中文乱码。

因此必须并行区分两项工作：

- 工程侧：去重、按能力装配、贯通 `skillFilter`、单独统计 Tool Schema。
- 提示词侧：压缩和消除冲突，产出通用核心提示与各能力专属提示。

只改提示词文案不能解决 Skill 全量注入；只接通 `skillFilter` 也不能解决双通道重复 System Prompt。

## 2. 当前真实装配链路

```text
resources/SYSTEM_PROMPT.md
  -> CoworkStore.getDefaultSystemPrompt()
  -> coworkConfig.systemPrompt
  -> OpenClawConfigSync.syncAgentsMd()
  -> workspace-main/AGENTS.md
  -> OpenClaw Project Context
  -> OpenClaw system prompt

同一份 coworkConfig.systemPrompt
  -> Renderer buildCoworkAgentBaseSystemPrompt()
  -> + NEXTWORK_IDENTITY_POLICY_PROMPT
  -> + 选中 Skill/Kit 元数据或 Plan Mode 提示
  -> Main mergeCoworkSystemPrompt()
  -> + Scheduled Tasks 提示
  -> Runtime Adapter buildOutboundPrompt()
  -> [LobsterAI system instructions]
  -> 首轮 chat.send.message
  -> 作为用户消息进入并保留在 transcript

Renderer runtimeSkillIds
  -> Preload IPC
  -> Main IPC options.runtimeSkillIds
  -> CoworkEngineRouter options.skillIds
  -> OpenClawRuntimeAdapter options.skillIds
  -> 仅用于本地消息 metadata
  -X chat.send 没有 skillFilter
  -> OpenClaw 使用 Agent 默认 Skill 集合
  -> 主 Agent 无 skills 字段
  -> 46 个 Skill 进入 Skill Catalog

OpenClaw
  -> 基础 Runtime/Safety/Tool/Memory 等系统段
  -> Project Context（AGENTS.md、SOUL.md、IDENTITY.md 等）
  -> Skill Catalog
  -> Tool descriptions + Tool JSON Schema（独立负载）
  -> LLM
```

## 3. 源码定位

### 3.1 默认提示词读取与配置

| 节点 | 文件与代码位置 | 作用 | 问题 |
| --- | --- | --- | --- |
| 默认提示词读取 | `src/main/coworkStore.ts:703-715`，`getDefaultSystemPrompt()` | 读取 `resources/SYSTEM_PROMPT.md` 并缓存 | 14,362 字符全部成为全局默认提示 |
| 配置返回 | `src/main/coworkStore.ts:2356-2359` | `CoworkConfig.systemPrompt` 固定取默认提示 | 普通会话默认继承完整文本 |
| 打包 | `electron-builder.json:13` | 将 `resources/SYSTEM_PROMPT.md` 打进应用 | 这是应修改的权威源文件之一 |

### 3.2 Renderer 首轮装配

| 节点 | 文件与代码位置 | 作用 | 问题 |
| --- | --- | --- | --- |
| Agent 基础提示 | `src/renderer/components/cowork/skillSystemPrompt.ts:12-31`，`buildCoworkAgentBaseSystemPrompt()` | 选择 Agent prompt/identity 或全局 prompt，再追加 `NEXTWORK_IDENTITY_POLICY_PROMPT` | 默认身份规则重复；自定义 Agent 内容会再次进入消息 |
| 选中 Skill 提示 | `src/renderer/components/cowork/selectedSkillRoutingPrompt.ts:17-50` | 将选中 Skill 的 ID、名称、描述、路径写入轻量 XML | 只在显式选择时出现，属于有条件内容；与 OpenClaw Catalog 有元数据重复 |
| 选中 Kit 提示 | `src/renderer/components/cowork/selectedKitContextPrompt.ts:121-163` | 注入 Kit、Skill、MCP、Connector 索引 | 有条件内容，需保留语义但可继续压缩 |
| Plan Mode | `src/renderer/components/cowork/skillSystemPrompt.ts:34-54` | 注入只读规划规则 | 有条件内容，不是普通首轮的主要问题 |
| 输入组装 | `src/renderer/components/cowork/CoworkPromptInput.tsx:2536-2549` | 生成 Skill/Kit/Plan prompt | 无 Skill 时返回 `undefined` |
| 能力选择 | `src/renderer/services/coworkCapabilitySelection.ts:19-51` | 生成 `directSkillIds` 和 `runtimeSkillIds` | 能力选择本身已存在 |
| 首轮发送 | `src/renderer/components/cowork/CoworkView.tsx:438-548` | 将 prompt、systemPrompt、runtimeSkillIds 传入 Cowork service | `runtimeSkillIds` 为空时被转换为 `undefined`，语义会退回“使用默认全部” |

当前关键语义：

```text
undefined      使用 OpenClaw/Agent 默认技能集合
[]             本轮不注入任何 Skill
['docx']       本轮只允许 docx（还会与 Agent filter 求交集）
```

当前 `CoworkView.tsx:544` 和 `:681` 对普通无选择会话发送 `undefined`，接通 Gateway 后也必须同步修正为空数组语义，否则普通聊天仍会回退到全部 Skill。

### 3.3 Main 与 Runtime Adapter

| 节点 | 文件与代码位置 | 作用 | 问题 |
| --- | --- | --- | --- |
| 定时任务合并 | `src/main/main.ts:4172-4179`，`mergeCoworkSystemPrompt()` | 每个会话无条件追加 `buildScheduledTaskEnginePrompt()` | 普通聊天携带 2,305 字符定时任务规则 |
| 首轮 IPC | `src/main/main.ts:9799-10004` | 接收 Renderer 参数并启动 Runtime | `runtimeSkillIds` 已变为 `options.skillIds` |
| 继续会话 IPC | `src/main/main.ts:10053-10217` | 继续会话并传递 Skill IDs | 同样传到 Adapter |
| Router | `src/main/libs/agentEngine/coworkEngineRouter.ts:59-75` | 转发到唯一 OpenClaw Runtime | 不做任务/Agent/Harness 路由 |
| Adapter 入口 | `src/main/libs/agentEngine/openclawRuntimeAdapter.ts:4595-4628` | `startSession/continueSession` 传递 options | `skillIds` 继续存在 |
| 本地消息 metadata | 同文件 `:5418-5496` | 将 Skill IDs 写入本地消息元数据 | 只影响展示/持久化，不过滤 OpenClaw Skill |
| 首轮 outbound | 同文件 `:5805-5936`，`buildOutboundPrompt()` | 注入 system prompt、本地时间、模型、附件、桥接上下文和当前请求 | System Prompt 被放入用户消息而非 OpenClaw 原生 system channel |
| 前缀 | 同文件 `:5939-5945`，`buildSystemPromptPrefix()` | 使用 `[LobsterAI system instructions]` 包裹 | 该大段会成为用户消息内容并进入 transcript |
| Gateway 参数 | 同文件 `:5739-5764` | 构造 `chat.send` 参数 | 没有 `skillFilter`，`options.skillIds` 在这里丢失 |

`buildOutboundPrompt()` 还可能追加以下有条件内容：

- 本地时间和当前模型。
- 媒体引用。
- 选中文本片段。
- 浏览器标注。
- Continuity Capsule。
- Workspace Rehydration Bridge。
- Top-K Evidence Bridge。
- 首次桥接时的历史摘要。
- Plan Mode reminder。

这些内容不是全部都不合理，应分别记录字符数并按是否真实需要判断，不能直接整体删除。

### 3.4 工作区 Project Context

| 节点 | 文件与代码位置 | 作用 | 问题 |
| --- | --- | --- | --- |
| 主 Agent AGENTS.md | `src/main/libs/openclawConfigSync.ts:3806-3839`，`syncAgentsMd()` | 写入 system prompt 和各类产品策略 | 默认 prompt 与 Adapter 首轮重复；任务专属策略全局常驻 |
| 配置同步入口 | 同文件 `:2116`、`:3361` | 每次配置同步刷新 `AGENTS.md` | 即使无模型配置也会写入 |
| 自定义 Agent 工作区 | 同文件 `:4054-4079` | system prompt 写入 `SOUL.md`，identity 写入 `IDENTITY.md`，随后 system prompt 又写入 `AGENTS.md` | 自定义 Agent system prompt 在 Project Context 内已重复一次，再加首轮消息共三份 |

当前 `syncAgentsMd()` 固定写入：

- System Prompt。
- Web Search。
- Browser Policy。
- Command Execution & User Interaction Policy。
- Deliverable File Links。
- Math Formula Formatting。
- Memory Policy。
- Heartbeat Policy。
- Skill Creation。
- Scheduled Tasks。

其中安全、交付链接等规则可能需要常驻；WebSearch、Browser、Heartbeat、Skill Creation、Scheduled Tasks 是否全局常驻应由工程装配策略决定，而不是单纯由提示词工程师删改。

### 3.5 OpenClaw v2026.8.1

当前仓库没有 `v2026.8.1` 的可编辑 OpenClaw 源码 checkout，以下路径是生成后的运行产物，仅用于确认行为，不应直接修改：

| 行为 | 运行产物证据 | 结论 |
| --- | --- | --- |
| `chat.send` schema | `vendor/openclaw-runtime/current/dist/src-DG6qdQYv.js:3521-3546` | `ChatSendParamsSchema` 没有 `skillFilter` |
| `chat.send` handler | `vendor/openclaw-runtime/current/dist/chat-send-handler-CXr8Gdg1.js:2894-2930` | `replyOptions` 没有转发 `skillFilter` |
| Skill 过滤 | `vendor/openclaw-runtime/current/dist/workspace-skill-loader-D-1bMF2X.js:249-264` | OpenClaw 内部已支持明确过滤；空数组表示无 Skill |
| Agent/Channel filter 合并 | `vendor/openclaw-runtime/current/dist/get-reply-CFOuJwWH.js:5975-5983`、`:6347-6351` | 两个 filter 都存在时取交集 |
| Skill snapshot | `vendor/openclaw-runtime/current/dist/session-snapshot-DrU_bm5N.js:42-81` | filter 改变会刷新 snapshot，继续会话可支持逐轮变化 |
| Prompt 装配 | `vendor/openclaw-runtime/current/dist/system-prompt-params-CPOJrvJO.js:161-174`、`:257-268`、`:544` 起 | 组装 Runtime、Project Context、Skills、Memory、Delegation 等系统段 |
| Tool Schema 统计 | `vendor/openclaw-runtime/current/dist/system-prompt-report-CIzqB3uk.js:18-48`、`:63` 起 | OpenClaw 能分别统计工具描述和 JSON Schema 字符数 |

最终实现时应修改 OpenClaw 8.1 源码并形成 `scripts/patches/v2026.8.1/` 的版本补丁。不可把对 `vendor/openclaw-runtime` 的手改作为最终实现。

## 4. 实际数据

### 4.1 首轮模型边界

数据来源：`%APPDATA%/NextWorkDev/logs/main-2026-09-08.log`。

多次无历史首轮结果稳定在：

| 指标 | 实测范围 |
| --- | ---: |
| OpenClaw `systemPromptChars` | 53,523-53,529 字符 |
| NextWork `promptChars` | 19,493-19,520 字符 |
| `messages` | 0 |
| `estimatedPromptTokens` | 23,568-23,596 tokens |

代表 trace：

```text
sessionKey=agent:main:lobsterai:11fa7924-8ab6-41cd-bb62-98d465158936
messages=0
systemPromptChars=53523
promptChars=19498
estimatedPromptTokens=23568
```

同一 session 随后的 pre-prompt 记录出现：

```text
messages=1
historyTextChars=19757
systemPromptChars=53523
promptChars=19498
estimatedPromptTokens=30412
```

这证明首轮 `[LobsterAI system instructions]` 大段被作为用户消息写进 transcript，并在后续模型迭代中成为历史负载。当前日志尚不足以把第二次 pre-prompt 的每一份重复文本逐字归因，但上下文由约 23.6K 增至约 30.4K tokens 是已确认事实。

### 4.2 默认提示与 AGENTS.md

| 内容 | 实测字符数 |
| --- | ---: |
| `resources/SYSTEM_PROMPT.md` | 14,362 |
| `src/shared/branding/identityPrompt.ts` 生成的身份文本 | 约 822 |
| `Scheduled Tasks` 策略 | 约 2,305 |
| 当前 `workspace-main/AGENTS.md` | 31,742 |
| `AGENTS.md` 中 OpenClaw 原始模板 | 7,928 |
| LobsterAI managed section | 23,814 |
| managed section 中默认 System Prompt block | 14,380 |
| managed section 中其他固定策略 | 9,377 |

其他固定策略分布：

| 策略 | 字符数 |
| --- | ---: |
| Web Search | 1,013 |
| Browser Policy | 1,059 |
| Command Execution & User Interaction | 1,415 |
| Deliverable File Links | 957 |
| Math Formula Formatting | 688 |
| Memory Policy | 980 |
| Heartbeat Policy | 710 |
| Skill Creation | 250 |
| Scheduled Tasks | 2,305 |

注意：OpenClaw Project Context 还可能包含 `SOUL.md`、`IDENTITY.md`、`USER.md`、`BOOTSTRAP.md`、`MEMORY.md` 等，并受单文件/总 bootstrap 预算影响。因此不能简单用文件长度相加等同于最终 `systemPromptChars`；最终应使用 OpenClaw `systemPromptReport.projectContextChars` 记录真实模型边界值。

### 4.3 Skill Catalog

数据来源：

`%APPDATA%/NextWorkDev/openclaw/state/agents/main/agent/openclaw-agent.sqlite` 中当前 session `skillsSnapshot`。

| 指标 | 实测值 |
| --- | ---: |
| 主 Agent `skills` 配置 | 字段缺失 |
| OpenClaw config Skill entries | 35 |
| 其中 enabled | 31 |
| 最终 session Skill 数 | 46 |
| Skill Catalog prompt | 17,696 字符 |
| 其中 description 合计 | 8,790 字符 |

来源分布：

| 来源 | 数量 |
| --- | ---: |
| NextWork `SKILLs` | 28 |
| OpenClaw bundled | 13 |
| OpenClaw custodian | 4 |
| OpenClaw plugin | 1 |

普通会话中出现的非必要示例包括 `docx`、`xlsx`、`pptx`、`pdf`、`seedream`、`seedance`、`browser-automation`、`playwright`、文章写作、股票、音乐、影视、邮件、网关诊断和运行时管理等。

当前最长的 Skill descriptions：

| Skill | description 字符数 |
| --- | ---: |
| `xlsx` | 445 |
| `frontend-design` | 399 |
| `content-planner` | 376 |
| `docx` | 362 |
| `article-writer` | 335 |
| `dingtalk-orchestrator` | 313 |
| `stock-analyzer` | 312 |
| `develop-web-game` | 298 |
| `canvas-design` | 294 |
| `imap-smtp-email` | 281 |

`article-writer` 的触发描述包含单独的 `create`、`draft` 等宽泛词，存在误触发风险；`frontend-design` 和 `canvas-design` 都覆盖 poster/design，边界重叠；Office Skill descriptions 使用 “When Claude needs” 等底层模型措辞，与产品身份策略冲突。

## 5. `SYSTEM_PROMPT.md` 内容诊断

当前二级段落体积：

| 段落 | 字符数 | 判断 |
| --- | ---: | --- |
| 首个 Critical Image Rules | 1,329 | 与后文生图规则重复，应合并并条件化 |
| Identity + Personality | 1,782 | 与独立 identity policy 重复，应形成单一权威版本 |
| Tone and style | 2,698 | 混入运行时、链接、思考过程等工程约束，需拆分 |
| Tool Restrictions | 1,275 | 与 `AGENTS.md` Web Search 策略重复 |
| Capability handling | 466 | 可压缩为一条条件规则 |
| Image Generation Priority | 4,887 | 模型列表、模板、清单、完整示例过多，应迁移为能力专属提示 |
| Responsiveness | 1,896 | 主要适合长任务，不应无条件约束简单问答 |

### 5.1 已确认的重复

- `resources/SYSTEM_PROMPT.md:5-49` 与 `:96-234` 两次定义生图规则，合计约 6,216 字符。
- `resources/SYSTEM_PROMPT.md:54-63` 与 `src/shared/branding/identityPrompt.ts:1-13` 重复品牌和底层实现保密规则。
- `resources/SYSTEM_PROMPT.md:81-87` 与 `src/main/libs/openclawConfigSync.ts:360-374` 重复 WebSearch/WebFetch/Skill 路由规则。
- `resources/SYSTEM_PROMPT.md:236-260` 与 OpenClaw 自身的响应、工具使用和运行时协作规则存在职责重叠。
- `src/scheduledTask/enginePrompt.ts` 通过 `syncAgentsMd()` 和 `mergeCoworkSystemPrompt()` 注入两次。

### 5.2 已确认的冲突或过时内容

- `resources/SYSTEM_PROMPT.md:70` 要求“整个 thinking/reasoning 过程用中文写出”。当前 reasoning 正文可能被模型或 Gateway 隐藏，产品也不应强制披露内部思考过程。应只规定可见回复语言。
- `resources/SYSTEM_PROMPT.md:8` 禁止读取 `seedream`、`qwen-image`、`seedance` Skill，但这些 Skill 仍进入 Catalog 并声明用于图像/视频任务。
- `resources/SYSTEM_PROMPT.md:43-47` 声称可用模型总数固定为 3，`:115-120` 又列出 4 个模型，内部不一致。
- `resources/SYSTEM_PROMPT.md:110` 声称图片不会在聊天界面显示，需要按当前实际产品行为复核。
- `resources/SYSTEM_PROMPT.md:143-232` 用大量检查清单、双场景模板和完整示例强制模型列表展示。这属于生图结果展示策略，不应进入普通任务的全局提示。
- `resources/SYSTEM_PROMPT.md:82` 将失败原因绑定到特定供应商后端，已经超出通用行为提示职责。
- `src/scheduledTask/enginePrompt.ts:21` 以及生成后的 `AGENTS.md:532` 含中文乱码，模型会收到损坏文本。
- Skill 描述出现 `Claude`、`Codex` 等内部产品名，与 NextWork 的身份提示相互拉扯。

## 6. 工程侧改造建议

### P0：去重与 Skill 过滤

1. 为 OpenClaw 8.1 `ChatSendParamsSchema` 增加可选 `skillFilter: string[]`。
2. 在 `chat.send` handler 将它传入 `replyOptions.skillFilter`。
3. 在 NextWork Adapter 的 `chatSendParams` 发送现有 `options.skillIds`。
4. 保留三态语义：`undefined` 使用 Agent 默认、`[]` 无 Skill、非空数组使用指定 Skill。
5. 普通 Main Agent 无 UI 选择时应明确发送 `[]`，不能继续将空数组转为 `undefined`。
6. 自定义 Agent 的预设 Skill 与 UI 临时 Skill 必须明确采用覆盖、并集或交集语义；OpenClaw 当前内置行为为交集。
7. 去掉默认 system prompt 的双通道发送，确定唯一权威来源。Electron 和原生 IM 都要覆盖，不能只修 Renderer。
8. 自定义 Agent 只保留一次 system prompt 和一次 identity 来源，避免 `SOUL.md`、`AGENTS.md`、首轮消息三重重复。

OpenClaw 源码补丁预计涉及：

- Gateway protocol 的 `ChatSendParamsSchema` 所在源码。
- `src/gateway/server-methods/chat-send-request.ts`。
- `src/gateway/server-methods/chat-send-agent-dispatch.ts`。
- 对应 schema、handler 和 continued-session 测试。
- `scripts/patches/v2026.8.1/` 版本补丁。

确切源码文件需在 OpenClaw `v2026.8.1` checkout 可用后再次核对，不能根据旧版 6.1 路径直接修改。

### P1：按职责拆分装配

将提示分为以下层次：

| 层次 | 应包含 | 不应包含 |
| --- | --- | --- |
| Core（始终注入） | 产品身份、安全红线、可见回复语言、最基本交付约束 | 图片模型列表、Office 步骤、WebSearch 实现、定时任务细节、长任务更新模板 |
| Agent Persona | 当前 Agent 的角色、领域目标、语气 | 重复全局身份、安全和通用工具说明 |
| Capability Policy | 当前实际激活的图片、Office、Browser、WebSearch、Schedule 等规则 | 与本轮无关的其他能力规则 |
| Skill Catalog | 仅候选 Skill 的简短触发描述与位置 | 全部 46 个 Skill、完整 SKILL.md 正文 |
| Tool Schema | 本轮可用工具的描述和 JSON Schema | 当前任务不可能使用的工具 |
| Turn Context | 用户请求、附件、选中文本、必要的连续性信息 | 完整重复 system prompt、无关历史桥接 |

不要用简单关键词判断作为最终路由方案。应优先利用显式 Skill/Kit 选择、Agent 配置和 OpenClaw 原生 filter；需要自动识别时应建立可测试的 Task/Capability Router。

### P1：Tool Schema 单独治理

Skill 过滤只减少 Skill Catalog，不会自动减少 Tool Schema。应接入 OpenClaw 已有 `systemPromptReport` 指标，至少记录：

- `systemPrompt.chars`
- `systemPrompt.projectContextChars`
- `skills.promptChars`
- `skills.entries.length`
- `tools.entries.length`
- `tools.schemaChars`
- `currentTurn.promptChars`

日志只记录数量、字符数、hash、traceId/runId，不记录完整 prompt、用户内容或隐私路径。

### P2：条件上下文预算

对 Continuity Capsule、Workspace Rehydration、Top-K Evidence、选中文本、浏览器标注和历史桥接分别统计体积和命中率。它们属于任务上下文，不应与全局提示词一起粗暴裁剪。

## 7. 提示词工程师工作边界

提示词工程师主要负责：

- `resources/SYSTEM_PROMPT.md`
- `src/shared/branding/identityPrompt.ts` 中身份规则文本
- `src/main/libs/openclawConfigSync.ts` 中产品 managed policy 文案
- `src/scheduledTask/enginePrompt.ts` 中定时任务文案
- `SKILLs/*/SKILL.md` 的 frontmatter `description`
- `selectedSkillRoutingPrompt.ts` / `selectedKitContextPrompt.ts` 的模板文案（低优先级）

提示词工程师不负责：

- 修改 `vendor/openclaw-runtime` 生成文件。
- 设计或实现 Gateway 协议字段。
- 决定 `undefined`、`[]`、非空 Skill filter 的代码语义。
- 决定 Tool allowlist 或 Runtime 事件链。
- 用关键词路由替代工程侧能力选择。

详细交付要求见 `docs/prompt-engineer-brief-v2026.8.1.md`。

## 8. 验收矩阵

| 场景 | 预期 Skill | 预期专属提示 | 关键验证 |
| --- | --- | --- | --- |
| 普通问答 | 0 | Core only | 不出现图片、Office、Schedule、WebSearch 专属文本 |
| 显式选择 docx | docx | Office/docx | 文档能力正常，其他 Skill 不进入 Catalog |
| docx + xlsx | docx、xlsx | 对应 Office policy | 两个 Skill 都可加载 |
| 生图 | generate_image 对应能力 | Image policy | 不再与 seedream/qwen-image Skill 冲突 |
| Browser/WebSearch | 对应能力 | Browser/WebSearch policy | 只在需要时出现 |
| 定时任务 | cron | Scheduled policy | 普通聊天无 Scheduled policy |
| 继续会话切换 Skill | 新 filter | 新能力 policy | snapshot 随 filter 变化刷新 |
| Plan Mode | 0 | Plan Mode | 不加载执行型 Skill |
| 自定义 Agent | Agent 预设与本轮选择按既定语义 | 单份 Persona | system/identity 不重复 |

改造前后统一记录：

- 有效 Skill 数。
- Skill Catalog 字符数。
- Project Context 字符数。
- Tool Schema 字符数。
- 当前 turn prompt 字符数。
- 估算输入 tokens。
- 首 token 时间。
- 任务完成正确性与工具选择正确率。

## 9. 当前不能确认的事项

- Tool Schema 当前准确字符数和各工具贡献排名：OpenClaw 已有统计能力，但现有 NextWork 日志未输出该 report。
- 每个 Project Context 文件在 bootstrap 预算截断后的最终贡献：应读取 `systemPromptReport.injectedWorkspaceFiles`，不能仅按磁盘文件大小推算。
- 自动 Skill 路由在过滤后的准确率：需要实现 filter 后跑普通问答、Office、图片、Browser、WebSearch 回归。
- 哪些 managed policy 必须为了原生 IM 常驻：需要按 Electron 与各 IM channel 分别验证。
- 第二次 pre-prompt 中 `promptChars` 与已持久化 user history 的精确重复方式：当前日志确认 token 增长，但仍需 OpenClaw 边界 report 逐项确认。

## 10. 工程侧落地状态（2026-09-09）

### 10.1 已完成

| 项目 | 当前实现 | 源码位置 |
| --- | --- | --- |
| Gateway Skill Filter 协议 | `chat.send` 支持可选 `skillFilter`，并转发到 Agent reply options；保留 `undefined`、`[]`、非空数组三态语义 | `scripts/patches/v2026.8.1/openclaw-chat-send-skill-filter.patch` |
| Adapter 透传 | `options.skillIds` 在定义时原样进入 `chat.send.skillFilter`，空数组不会丢失 | `src/main/libs/agentEngine/openclawRuntimeAdapter.ts` |
| 主 Agent 默认过滤 | 主 Agent 无显式 Skill 时发送 `[]`；Plan Mode 始终发送 `[]`；非主 Agent 无本轮选择时保留 `undefined`，继续使用 Agent 预设 | `src/renderer/services/coworkCapabilitySelection.ts` |
| 发送路径一致性 | 首轮、普通续轮和排队续问统一使用相同的 Skill Filter 语义 | `src/renderer/components/cowork/CoworkView.tsx`、`CoworkPromptInput.tsx`、`src/renderer/services/coworkQueuedFollowUpCoordinator.ts` |
| Renderer 去重 | 不再把全局默认提示、Agent persona 和 identity 装入本轮 system prompt；只发送本轮 Skill/Kit/Plan 能力增量 | `src/renderer/components/cowork/skillSystemPrompt.ts`、`CoworkView.tsx` |
| Main 去重 | 不再用 `config.systemPrompt` 回填本轮参数，不再每轮追加 Scheduled Task Prompt；新会话不再持久化整份 system prompt，续聊时清理历史 turn instructions | `src/main/main.ts` |
| 自定义 Agent 去重 | Persona 保留在 `SOUL.md`，identity 保留在 `IDENTITY.md`；Agent 的 `AGENTS.md` 不再重复 persona/identity | `src/main/libs/openclawConfigSync.ts` |
| IM 去重 | 原生 IM 每轮只发送 IM Skill/媒体能力增量，不再重复全局提示和 Scheduled Task Prompt | `src/main/im/imCoworkHandler.ts` |
| 构建脚本路径 | 默认 OpenClaw 源码路径修正为仓库内 `./openclaw`，并为新补丁增加强校验 | `scripts/apply-openclaw-patches.cjs` |

当前首轮装配链路变为：

```text
OpenClaw workspace
  -> AGENTS.md：产品身份与共享 managed policies
  -> SOUL.md：自定义 Agent persona
  -> IDENTITY.md：自定义 Agent identity
  -> OpenClaw 原生 system prompt

Renderer 当前轮能力上下文
  -> Skill / Kit / Plan 增量
  -> Main（不回填全局提示、不追加 Scheduled Task）
  -> Runtime Adapter 当前轮 outbound message

Renderer runtimeSkillIds
  -> Main / Router / Adapter
  -> chat.send.skillFilter
  -> OpenClaw 本轮 Skill Catalog
```

### 10.2 已完成验证

| 验证项 | 结果 |
| --- | --- |
| IM、Skill Prompt、能力选择、排队续问定向 Vitest | 30 passed，1 skipped |
| Adapter Skill Filter 定向 Vitest | 3 passed |
| OpenClaw Gateway Protocol schema Vitest | 7 passed |
| OpenClaw 补丁反向校验 | 通过，确认当前源码已完整应用补丁 |

### 10.3 尚待运行验证

以下项目不能仅靠静态测试宣告完成，必须启动当前 OpenClaw runtime 后重新采集：

- 普通问答的有效 Skill 数与 `skills.promptChars` 是否降为 0。
- 显式选择 docx/xlsx 时是否只出现目标 Skill，继续会话切换 Skill 时 snapshot 是否刷新。
- 改造后 `systemPrompt.chars`、`projectContextChars`、Tool `schemaChars` 和当前 turn `promptChars`。
- 首 Token 时间，以及提示装配减少前后的输入 token 差值。
- Electron、原生 IM、自定义 Agent、Plan Mode 的真实回归结果。

Tool Schema 不会随 Skill Catalog 自动减少。当前只增加了 NextWork outbound/system 字符数的安全日志，尚未把 OpenClaw `systemPromptReport.tools.schemaChars` 和逐项 Project Context 指标接入 NextWork 日志，因此这部分仍是独立的待采集项。

## 11. 提示词正文接入与复测（2026-09-11）

### 11.1 本轮完成

- 将提示词工程师交付的 Core 语义接入 `resources/SYSTEM_PROMPT.md`，删除全局生图模型清单、回复模板、旧工具路由、营销描述和完整思考过程披露要求。
- `NEXTWORK_IDENTITY_POLICY_PROMPT` 成为唯一产品身份策略；Core 不再重复身份正文。自定义 Agent 仍只在 `SOUL.md` / `IDENTITY.md` 保存 persona 与 identity。
- 精简 Web、Browser、命令安全、Skill 创建和定时任务 managed policy；删除普通首轮的独立 Execution Commentary 与 Heartbeat policy 重复段。
- 保留当前 `v2026.8.1` 的真实定时任务协议 `cron` / `cron.add`。提示词工程师稿中的 `automations` 不适用于当前固定版本，未接入。
- 修复 Scheduled Task Prompt 中文乱码。
- 更新 article、frontend、canvas、docx、xlsx、pptx、content-planner、web-search、technology-search、seedream、qwen-image、seedance 共 12 个 Skill description，收窄触发边界并删除底层执行主体措辞。
- 扩展 OpenClaw 默认模板迁移：同时识别旧 `Heartbeats - Be Proactive!` 与当前 `Automations - Be Proactive` 段。新工作区不再写入；已有工作区只删除精确匹配的官方 H2 段，marker 上方其他用户内容保持不变。

### 11.2 字符指标

| 指标 | 修改前 | 修改后 | 变化 |
| --- | ---: | ---: | ---: |
| `resources/SYSTEM_PROMPT.md` | 14,362 | 647 | -13,715（-95.5%） |
| `src/scheduledTask/enginePrompt.ts` | 约 2,305 | 1,124（源码字符） | 约 -51% |
| 当前 `workspace-main/AGENTS.md` | 16,803 | 13,777 | -3,026（-18.0%） |
| 当前 `AGENTS.md` managed section | 未单独复测 | 7,521 | - |

当前工作区结构检查：Identity 1 份、Core 1 份、Scheduled Tasks 1 份、媒体专属规则 0 份、Heartbeat policy 0 份、主动 Automations 模板 0 份。

昨晚工程去重后的真实普通首轮日志基线为：`systemPromptChars` 约 30,251、`promptChars` 约 857、`estimatedPromptTokens` 约 9,447，且 Skill filter 为 explicit、Skill count 为 0。这组数据比早期 40,601 字符口径降至约 30,779 字符的记录更细，属于同一优化阶段。今天的正文瘦身已完成配置同步，但新请求在 Gateway 配置热重启时被中止，没有生成可比较的最终 pre-prompt 指标，因此不能把静态字符差值冒充新的模型输入实测值。

### 11.3 验证结果

- Prompt 内容契约、Scheduled Prompt、媒体路由、Skill Prompt：19/19 通过。
- OpenClaw 模板清理、Browser policy、自定义 Agent persona 隔离、已有工作区迁移：相关用例通过。
- 本轮触碰 TypeScript 文件 changed-file ESLint：通过，0 warning。
- `npm run compile:electron`：通过。
- `npm run build`：通过；仅有既有的 Vite 动态/静态 import 和 `lottie-web` eval 警告。
- 扩展相关组合测试：358 项中 349 通过、9 失败。失败为既有 Kimi compatibility 插件环境差异、浏览器超时/错误文案断言和 LobsterAI/NextClaw 历史品牌断言，不涉及本轮新增契约。
- 开发版 Electron 与 OpenClaw Gateway 已重新启动，Gateway 最终进入 ready，工作区迁移已落盘。

### 11.4 仍需人工 GUI 回归

昨晚普通问答、Word 能力和 Plan Mode 已真实验证通过。今天由于当前自动化接口不能操作 Electron 窗口，无法在新提示词上自动重放三项 UI 请求。人工复测时应使用同一模型、新建无历史会话，并记录：

1. 普通问答：Skill count 0，回答简洁，不出现 Image、Office、Web、Schedule 专属规则。
2. Word：只加载 docx Skill，生成可打开的有效 `.docx`。
3. Plan Mode：Skill count 0，只产出计划，不修改文件。
4. 分别采集 `systemPromptChars`、`promptChars`、`estimatedPromptTokens` 和首 token 时间，再与昨晚约 30,251 / 857 / 9,447 的细分基线对比。
