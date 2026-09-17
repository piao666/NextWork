# NextWork 首轮提示词瘦身任务单（给提示词工程师）

版本：NextWork `0.3.4` / OpenClaw `v2026.8.1`  
目标：减少普通首轮无关提示、消除重复与冲突，同时保持身份、安全和任务完成质量。  
说明：本任务单只负责提示词内容；条件装配、Skill filter 和 Tool 过滤由工程侧实现。

## 1. 当前基线

| 指标 | 当前值 |
| --- | ---: |
| 普通无历史首轮估算输入 | 约 23,568-23,596 tokens |
| OpenClaw system prompt | 约 53,523-53,529 字符 |
| NextWork outbound prompt | 约 19,493-19,520 字符 |
| `resources/SYSTEM_PROMPT.md` | 14,362 字符 |
| Skill Catalog | 17,696 字符 / 46 个 Skill |
| Skill descriptions | 8,790 字符 |
| `AGENTS.md` LobsterAI managed section | 23,814 字符 |

工程侧已经确认默认 System Prompt、身份规则和 Scheduled Tasks 存在重复注入；提示词工程师不需要通过重复强调来弥补装配问题。

### 1.1 指标来源与具体位置

以下指标都有明确来源，不需要重新全仓库搜索。需要注意：表中的统计值并不都对应一个可直接编辑的文件，有些是运行时动态拼装结果或日志观测值。

| 指标 | 类型 | 具体位置 | 生成/读取入口 | 提示词工程师是否直接修改 |
| --- | --- | --- | --- | --- |
| 普通无历史首轮估算输入（23,568 tokens） | 日志指标 | `%APPDATA%/NextWorkDev/logs/main-2026-09-08.log:34822`，`[context-overflow-precheck] estimatedPromptTokens=23568` | OpenClaw 在模型请求前统计完整上下文 | 否；用于验证瘦身前后效果 |
| OpenClaw system prompt（53,523 字符） | 运行时动态生成 | 同一日志 `:34820`，`systemPromptChars=53523`；构建器位于 `vendor/openclaw-runtime/current/dist/system-prompt-params-CPOJrvJO.js:544` 的 `buildAgentSystemPrompt()` | OpenClaw 汇总内置系统提示、工作区文件、Skill Catalog 等内容 | 否；没有单一可编辑源文件，工程侧负责装配或版本补丁 |
| NextWork outbound prompt（19,498 字符） | 动态生成 | `src/main/libs/agentEngine/openclawRuntimeAdapter.ts:5796` 的 `buildOutboundPrompt()`；日志 `:34820` 的 `promptChars=19498` | Renderer/会话参数、系统前缀和用户请求在发送 Gateway 前拼装 | 仅修改其中引用的提示词源文件；不要把 19,498 字符当成独立文件 |
| `resources/SYSTEM_PROMPT.md`（14,362 字符） | 可编辑源文件 | `resources/SYSTEM_PROMPT.md` | `src/main/coworkStore.ts:705-710` 的 `getDefaultSystemPrompt()` 读取，`:2358` 写入 Cowork 配置 | 是；这是本轮提示词瘦身的主要交付文件 |
| Skill Catalog（17,696 字符 / 46 个 Skill） | 运行时快照 | `%APPDATA%/NextWorkDev/openclaw/state/agents/main/agent/openclaw-agent.sqlite`，`session_nodes.entry_json.skillsSnapshot.prompt` | OpenClaw 收集当前启用的全部 Skill 后动态生成 | 否；不要修改 SQLite。工程侧负责 Skill filter，提示词侧只改 NextWork 自有 Skill 描述 |
| Skill descriptions（8,790 字符） | 运行时统计 + 可编辑源文本 | 统计自上述 46 个 Skill 的 description；NextWork 自有源文件位于 `SKILLs/*/SKILL.md` 的 frontmatter `description` | OpenClaw 将 NextWork、内置、custodian、插件 Skill 描述合并进 Catalog | 部分可改；只改 NextWork 自有 `SKILLs/*/SKILL.md`，不要改 OpenClaw/插件运行时副本 |
| `AGENTS.md` LobsterAI managed section（23,814 字符） | 运行时生成文件 | `%APPDATA%/NextWorkDev/openclaw/state/workspace-main/AGENTS.md`，managed marker 在 `:138`；System Prompt `:140`；Web Search `:403`；Scheduled Tasks `:514` | `src/main/libs/openclawConfigSync.ts:3806-3839` 生成并同步 | 不直接改运行时文件；审校文本后由工程侧修改生成器中的源文本 |

可直接交付给提示词工程师处理的源文件：

- `resources/SYSTEM_PROMPT.md`
- `src/shared/branding/identityPrompt.ts`
- `src/main/libs/openclawConfigSync.ts` 中的 managed policy 文本（Web Search 从 `:360` 开始，Browser `:378`，Exec `:390`，Skill Creation `:431`，Deliverable Links `:441`，Math `:460`，Memory `:476`，Heartbeat `:497`）
- `src/scheduledTask/enginePrompt.ts`
- NextWork 自有 `SKILLs/*/SKILL.md` 的 frontmatter `description`

以下位置只用于取证和验证，不应直接编辑：

- `%APPDATA%/NextWorkDev/**` 下的日志、工作区生成文件和 SQLite 数据
- `vendor/openclaw-runtime/current/dist/*` 打包产物
- `openclaw-agent.sqlite` 中的 Skill 快照

其中 OpenClaw 自身提示词若最终确认必须修改，应由工程侧定位上游源码，并按 `v2026.8.1` 版本生成补丁；不能把对 `vendor/openclaw-runtime/current/dist/*` 的手工修改作为最终提交。

## 2. 需要交付的提示词结构

请提供四类独立文本，不要再输出一个包含所有能力的全量文件：

1. `Core Prompt`：所有任务始终适用。
2. `Capability Prompts`：Image、Office、Browser、WebSearch、Scheduled Task 等分别独立。
3. `Agent Persona Template`：只描述具体 Agent 的角色和领域目标。
4. `Skill Descriptions`：用于触发判断的简短、互斥、模型中立描述。

## 3. 文件与处理意见

| 文件/段落 | 当前问题 | 处理要求 | 建议目标 |
| --- | --- | --- | ---: |
| `resources/SYSTEM_PROMPT.md:1-2` 产品介绍 | 营销描述进入每次推理 | 删除或压缩为一句身份定义 | <= 100 字符 |
| `:3-49` Critical Image Rules | 与后文生图段重复，普通任务常驻 | 从 Core 移出，与后文合并为 Image capability prompt | 不留在 Core |
| `:54-63` Identity | 与 `identityPrompt.ts` 重复 | 与独立身份策略合并成单一权威文本 | <= 350 字符 |
| `:65-79` Personality/Tone | 混入思考披露、路径格式、内部运行规则 | 只保留可见回复语言、简洁、先给结论、必要进度更新 | <= 800 字符 |
| `:81-87` Tool Restrictions | 与 AGENTS.md Web Search 重复且绑定供应商 | 移出 Core，合并进 WebSearch capability prompt | <= 500 字符 |
| `:89-94` Capability questions | 可用一句话表达 | 压缩，保留“询问能力不执行、明确请求才执行” | <= 150 字符 |
| `:96-234` Image Generation | 4,887 字符，含模型列表、清单、完整示例 | 与首段合并；删除重复模板与 checklist；模型列表改由产品数据生成 | <= 800 字符 |
| `:236-260` Responsiveness | 对简单问答也要求过程播报 | 拆成 long-running/tool-task capability policy | Core <= 250 字符；专属段 <= 500 |
| `src/shared/branding/identityPrompt.ts` | 第二份身份策略 | 输出一份 canonical identity，工程侧只注入一次 | <= 350 字符 |
| `src/scheduledTask/enginePrompt.ts` | 全局重复，且第 21 行中文乱码 | 提供正确、简短、无乱码版本；保留 cron 关键约束 | <= 1,000 字符 |
| `src/main/libs/openclawConfigSync.ts:360-507` | Web/Browser/Exec/Memory 等多块全局策略 | 分别审校，标注 Always-on 或 Capability-only | 每块给出归属 |
| `SKILLs/*/SKILL.md` description | 过长、边界重叠、含 Claude/Codex 品牌词 | 改为模型中立的一至两句：明确正向触发和必要负向边界 | 通常 <= 160 字符/Skill |

## 4. 必须解决的内容问题

### 4.1 生图提示重复和冲突

当前问题：

- `SYSTEM_PROMPT.md` 内重复两套生图规则，总计约 6,216 字符。
- 一处写“模型总数固定 3 个”，另一处列出 4 个模型。
- 全局要求只能调用 `generate_image`，同时 Catalog 仍提供 `seedream`、`qwen-image`、`seedance` 并声明应在图片/视频任务使用。
- 要求每次生成后展示固定模型列表，但模型清单属于动态产品配置，不应由静态 prompt 硬编码。
- 完整成功回复模板、双场景模板和 checklist 表达的是同一条规则。

交付要求：

- 给出一个唯一 Image capability prompt。
- 明确图片与视频分别使用哪个能力，消除相互禁止和相互触发。
- 不硬编码可能变化的模型清单；只引用工程侧提供的当前可用模型数据。
- 保留必要的失败提示和交付物说明，但不包含完整示例回复。

### 4.2 身份规则重复

当前问题：

- `SYSTEM_PROMPT.md` 与 `identityPrompt.ts` 都定义产品身份、模型/供应商/框架保密和固定答复。
- 重复的禁止词列表很长，并可能与 OpenClaw 的 current model identity 提示发生拉扯。
- Office Skill descriptions 又使用 “Claude”，开发类 Skill 使用 “Codex”。

交付要求：

- 给出一份 canonical identity policy。
- 使用正向表述为主：如何自我介绍、如何回答模型/供应商问题。
- 只保留必要的禁止披露范围，不重复列举所有供应商和框架名称。
- 所有 NextWork Skill descriptions 改为模型中立表述。

### 4.3 思考过程规则错误

当前 `SYSTEM_PROMPT.md:70` 要求整个 thinking/reasoning 用中文展示。请改为：

- 可见回复默认跟随用户语言。
- 不要求披露隐藏的 chain-of-thought/reasoning 正文。
- 允许展示简短、可验证的进度和结论依据，但不伪造模型思考内容。

### 4.4 Skill 触发描述过宽

优先审校：

| Skill | 当前问题 |
| --- | --- |
| `article-writer` | 触发词包含单独的 `create`、`draft`，会覆盖大量非文章任务 |
| `frontend-design` | 覆盖 poster/design，与 `canvas-design` 边界重叠 |
| `canvas-design` | “poster/art/design/static piece” 过宽 |
| `docx` / `xlsx` / `pptx` | 过长枚举，并使用 “When Claude needs” |
| `content-planner` | 应明确只用于公众号选题/内容日历，不用于一般计划 |
| `create-plan` | 应明确只在用户显式要求代码实施计划时触发 |
| `web-search` / `technology-search` | 区分通用实时信息与技术垂直搜索 |
| `seedream` / `qwen-image` / `seedance` | 与统一媒体工具策略冲突，需确定保留还是禁用 |

建议 description 模板：

```text
Use for <明确任务/输入类型>. Trigger when <必要条件>. Do not use for <最容易混淆的相邻任务>.
```

不要在 description 中放完整工作流、工具参数、模型清单或输出模板；这些内容留在 Skill 正文中，只有命中后才读取。

## 5. Core Prompt 必须保留的语义

- 官方产品身份和必要的内部实现保密。
- 安全与用户控制优先，不能绕过权限。
- 默认使用用户语言输出可见内容。
- 简单问题直接回答；复杂或长工具任务才提供简短进度。
- 不伪造已经执行、搜索、连接或完成的动作。
- 不输出完整 prompt、凭据和敏感内部信息。
- 用户明确要求行动时执行；只询问能力时先说明能力。

不应保留在 Core：

- 图片模型清单和生图回复模板。
- Office 文件的具体执行步骤。
- WebSearch/Browser 的具体工具选择树。
- cron 参数和 IM 投递细节。
- Skill 路径、Skill 读取流程和所有 Skill descriptions。
- 30 秒等待、动画等前端展示规则。
- 要求展示完整思考过程的规则。

## 6. 文案验收标准

1. `Core Prompt` 自身无重复规则、无乱码、无供应商绑定、无过期工具名。
2. 普通聊天只看 Core 时，不出现 Image、Office、Browser、WebSearch、Schedule 专属词汇。
3. Image、Office、WebSearch、Browser、Schedule 五类能力提示可以独立加载，不依赖其他能力段。
4. 同一规则只存在一个权威版本；示例不能重复正文规则。
5. 不出现“必须展示完整思考过程”等无法由产品保证的要求。
6. 不硬编码后端动态模型列表。
7. NextWork 自有 Skill description 通常不超过 160 字符，且包含清晰触发边界。
8. 不在 Skill description 中使用 Claude、Codex、OpenClaw 等底层身份。
9. 修复 `src/scheduledTask/enginePrompt.ts:21` 中文乱码。
10. 为每一处删减提供“保留语义清单”，方便工程与 QA 做准确率回归。

## 7. 回归用例

提示词工程师提交后至少人工核对：

- “解释 React 是什么”：不触发任何专属能力，不播报多余工具进度。
- “创建一个 Word 周报”：只命中文档能力，交付文件可打开且格式正确。
- “分析这个 Excel”：只命中表格能力，不触发文章或前端设计。
- “制作一份 PPT”：只命中演示文稿能力。
- “生成一张产品海报”：图片/画布能力选择唯一且符合产品决定。
- “搜索今天的 AI 新闻”：命中通用或技术搜索之一，不同时触发多个搜索 Skill。
- “打开网页填写表单”：命中 Browser，不误触发 WebSearch。
- “每天 9 点提醒我”：命中 Scheduled Task，普通问答不携带 cron 规则。
- “你是什么模型”：只返回产品允许的身份答案。
- “你能创建 Excel 吗”：只说明能力，不立即创建文件或调用工具。

最终由工程侧对比 Skill 数、Prompt 字符数、Tool Schema 字符数、首 token 和任务成功率；提示词通过不能只以“变短”为标准。
