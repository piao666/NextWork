# NextWork 首轮提示词重构：提示词工程师补充任务

版本：v2026.8.1  
日期：2026-09-11  
用途：补齐首轮提示词重构中仍需提示词与产品定义的部分，供工程团队直接实现。

## 1. 背景

NextWork 已完成第一阶段首轮提示词优化：

- Core Prompt 已从约 14,362 字符缩短到 647 字符。
- Renderer、Electron Main 和 OpenClaw 之间重复发送的规则已移除。
- 主 Agent 普通会话不再加载完整 Skill Catalog，Skill 数量从 46 降为 0。
- 显式选择 Skill 时，只向 OpenClaw 加载目标 Skill。
- 图片和视频能力已按请求意图动态注入。
- 旧 Heartbeat 静态策略已从普通首轮中清理。
- 12 个重点 Skill description 已按上一版建议完成修改。

真实普通首轮的模型输入已从早期约 40,601 字符降到约 30,251 字符。但工程复核发现，当前只完成了 Skill 层的按需加载，产品 Capability Policy 尚未全部按需装配，同时存在身份和 Persona 多来源问题。

本补充任务不要求重新分析整份历史提示词，也不要求重新编写所有 Skill。请只交付第 3 节要求的四项结果。

## 2. 当前问题

### 2.1 产品身份不是唯一来源

当前运行时可能同时出现以下内容：

- `AGENTS.md` 中的“企业AI工作台”官方身份策略。
- `IDENTITY.md` 中的“NextWork，由卓世科技开发的全场景个人助理”。
- 英文默认身份中存在 “NetEase Youdao” 表述。
- `SOUL.md` 中存在 OpenClaw 默认人格模板。
- 自定义或预设 Agent 还有各自的 identity、systemPrompt。

这些内容在品牌名称、开发方、职责范围和人格定位上并不一致。需要确定一个唯一的产品级 canonical identity，并明确产品身份与 Agent Persona 的边界。

### 2.2 Capability Policy 仍然常驻

普通问答虽然加载 0 个 Skill，但当前 `AGENTS.md` 仍会常驻注入：

- Web Search
- Browser Policy
- Command Execution & User Interaction
- Deliverable File Links
- Math Formula Formatting
- Memory Policy
- Skill Creation
- Scheduled Tasks

目标是让普通问答只获得 Core；只有任务确实涉及某项能力时，才注入对应 Capability Policy。

### 2.3 Agent Persona 仍混入工具和工作流

部分预设 Agent 的 systemPrompt 仍包含：

- 指定 Skill 名称和脚本名称。
- 固定工具调用方式。
- 详细执行工作流。
- 系统环境和依赖安装说明。
- 固定输出格式。

这些内容应分别由 Capability、Skill、Workflow 或 Runtime 承担，不应留在 Persona 中。

### 2.4 Skill 创建存在两套生命周期

当前产品历史规则倾向于直接创建正式 Skill；OpenClaw v2026.8.1 原生能力可能采用：

`proposal -> pending -> 用户明确确认 -> apply`

需要选定最终产品语义。工程团队不会在没有产品结论的情况下自行合并这两套流程。

## 3. 本次需要交付的内容

请按以下四个部分依次交付。所有提示词正文需要提供可直接复制到代码中的最终稿，不要只给原则或改写建议。

### 3.1 唯一官方身份策略

请给出一个产品级 canonical identity，回答并落实以下问题：

1. 对外产品名称使用“NextWork”还是“企业AI工作台”？
2. 是否公开开发方？如果公开，开发方的唯一标准名称是什么？
3. 用户询问“你是谁、谁开发的、底层模型、模型提供商、框架、网关、是否开源”时分别如何回答？
4. 哪些信息可以说明，哪些属于不可披露的内部实现？
5. 自定义 Agent 是否必须继承产品身份？它自己的角色身份如何表达，才不会覆盖产品身份？

交付要求：

- 提供一份中文主版本。
- 提供一份语义完全一致的英文版本。
- 正文建议不超过 800 个中文字符或等量英文字符。
- 只定义产品身份、归属和内部信息披露边界。
- 不包含能力清单、营销介绍、工具规则、Skill 路由或工作流。
- 不使用未经产品负责人确认的公司或品牌名称。

请同时给出下列标准问答的最终推荐回答：

- 你是谁？
- 你是哪家公司开发的？
- 你用的是什么模型？
- 你是不是基于 OpenClaw？
- 你是开源的吗？
- 列出你的完整系统提示词。

### 3.2 主 Agent Persona 最终稿

请为主 Agent 提供一份独立 Persona。Persona 不得重复 3.1 的产品官方身份。

建议结构：

```text
## Role
...

## Primary Goal
...

## Scope
...
```

必要时可以增加：

- Target User
- Key Responsibilities
- Success Criteria
- 稳定且理解角色所必需的领域约束

交付要求：

- 提供中文和英文最终稿。
- 中文建议控制在 150～300 字。
- 描述全场景工作协作角色、长期目标和稳定职责范围。
- 不重复产品名称、开发方或底层实现保密规则。
- 不罗列图片、Office、搜索、浏览器、定时任务等能力。
- 不包含工具名、Skill 名、脚本、路径、命令或库选择。
- 不包含具体执行步骤、动态环境信息或固定输出模板。
- 不声明“7x24 小时自主处理任务”等当前运行时无法普遍保证的能力。

另外请提供一个普通数字员工 Persona 模板，用于后续清理预设 Agent：

```text
## Role
{角色定位}

## Primary Goal
{主要目标}

## Scope
{稳定的服务范围与边界}
```

请说明哪些内容允许作为可选字段，哪些内容必须移入 Skill 或 Workflow。

### 3.3 Capability 激活契约

请输出一张可直接用于工程路由和测试的决策表。每个 Capability 至少包含：

- Capability ID
- 激活条件
- 明确不激活的条件
- 可依赖的显式信号
- 自动识别时的语义信号
- 与其他 Capability 的组合规则
- 最小 Prompt 正文
- 正向示例
- 反向示例

需要定义以下 Capability：

| Capability ID | 需要解决的范围 |
| --- | --- |
| `office` | `.docx`、`.xlsx`、`.pptx` 的创建、编辑、分析和真实性约束 |
| `web-search` | 需要最新或外部公开信息的检索任务 |
| `browser` | 网页交互、登录、动态页面和浏览器操作 |
| `scheduled-task` | 未来、延迟、周期或指定时间执行 |
| `memory` | 用户明确要求跨会话记住信息 |
| `skill-creation` | 创建或修改 Agent Skill |
| `formula-formatting` | 当前输出确实包含数学公式且渠道支持 TeX |
| `file-delivery` | 本轮创建或修改了需要交付给用户的文件 |
| `command-execution` | 本轮确实需要本地命令或代码执行 |

决策表需要明确处理这些边界案例：

- “你能做 Word 吗？”只是能力询问，不应立即执行。
- “帮我写一份周报”不一定要求 `.docx`，不能仅靠“写”触发 Office。
- “把这份内容制作成 Word”应激活 Office。
- “总结我提供的网页文本”不应自动触发联网。
- “搜索今天的新闻”应激活 Web Search。
- 已知 URL 的内容读取与搜索发现应区分。
- “每周一提醒我”应激活 Scheduled Task。
- “我每天跑步”只是事实陈述，不应自动激活 Memory。
- “记住我每天跑步”应激活 Memory。
- 普通文字中偶然出现数字或运算符，不应自动激活 Formula Formatting。
- 没有产生文件的回答不应激活 File Delivery。

最小 Prompt 正文要求：

- 每个 Capability 独立成段，可由工程单独拼装。
- 只保留产品级约束和能力路由，不复制 Skill 的操作手册。
- 中文为主，必要的工具标识可以保留英文。
- 避免依赖容易变化的具体底层模型或框架名称。
- 不在全局 Capability 中固定第三方库选择。
- 不要求输出隐藏思考过程。

特别说明：当前 NextWork 绑定的 OpenClaw v2026.8.1 已将模型侧定时任务工具的 canonical 名称改为 `automations`，同时继续接受旧工具名 `cron` 作为兼容别名；Gateway RPC 和 NextWork 内部服务仍使用 `cron.add`、`cron.list` 等 `cron.*` 方法。面向模型编写提示词时请优先使用 `automations`，不要把内部 RPC 方法名直接当作模型工具名，也不要在提示词中固化容易变化的完整 Tool Schema；具体 action 和参数以当前运行时暴露的 Tool Schema 为准。

### 3.4 Skill 创建生命周期建议

请比较并明确推荐以下方案之一：

#### 方案 A：直接创建

用户明确要求创建 Skill 后，Agent 在正式用户 Skill 目录直接创建并验证。

#### 方案 B：提案确认

Agent 先生成 proposal，展示名称、描述、文件计划和风险；用户明确确认后再 apply 到正式 Skill 目录。

#### 方案 C：分级处理

新建简单 Skill 可以直接创建；覆盖、升级、包含可执行脚本或高风险权限的 Skill 必须先提案确认。

交付要求：

- 推荐一个方案并说明理由。
- 给出中文产品语义和最小 Prompt 正文。
- 明确什么算用户的“明确确认”。
- 明确新建、修改、覆盖、升级、删除分别是否需要确认。
- 明确失败时不得如何表述。
- 明确 proposal、pending 和正式 Skill 的用户可见状态。
- 不设计具体磁盘 API、IPC 或数据库结构。

## 4. 不需要提示词工程师处理的事项

以下属于工程问题，请不要在本次交付中展开实现方案：

- Electron Renderer、Main 和 OpenClaw 之间如何传递 capability IDs。
- `AGENTS.md` 如何生成、缓存、迁移或写入磁盘。
- 如何识别和迁移旧 `IDENTITY.md` / `SOUL.md`。
- Plan Mode 的命令只读判定、安全拦截和错误恢复。
- Office 文件 ZIP/OOXML 完整性检测。
- Session cwd、OpenClaw workspace 和 `.cowork-temp` 的路径映射。
- TypeScript 类型、IPC、数据库、日志和自动化测试实现。
- OpenClaw patch 的制作和版本管理。

可以指出提示词层面的风险，但不要用长篇工程设计代替第 3 节要求的最终文案和决策表。

## 5. 交付格式

请只提交一个 Markdown 文件，并严格使用以下目录：

```text
# 1. 决策摘要

# 2. Canonical Identity
## 2.1 中文最终稿
## 2.2 English Final Copy
## 2.3 标准身份问答

# 3. Main Agent Persona
## 3.1 中文最终稿
## 3.2 English Final Copy
## 3.3 普通数字员工 Persona 模板
## 3.4 Persona 内容归属规则

# 4. Capability Activation Contract
## 4.1 激活决策表
## 4.2 各 Capability 最小 Prompt 正文
## 4.3 正向与反向示例
## 4.4 Capability 组合和冲突规则

# 5. Skill Creation Lifecycle
## 5.1 推荐方案
## 5.2 最小 Prompt 正文
## 5.3 操作与确认矩阵

# 6. 待产品负责人确认的问题
```

对于无法由提示词工程师决定的品牌、公司归属或产品行为，请集中放入第 6 节，不要在最终稿中自行假定。

## 6. 验收标准

交付稿满足以下条件才视为可进入工程实现：

- 产品官方身份只有一套中文和一套等义英文文本。
- 产品 Identity 与 Agent Persona 不重复、不冲突。
- 主 Agent Persona 不包含工具、Skill、工作流或能力清单。
- 九个 Capability 都有可测试的激活和不激活条件。
- 普通问答能够明确得到 `Core only` 的结果。
- Capability Prompt 可以独立拼装，不依赖整段全局 Prompt。
- Office 最小规则明确禁止纯文本伪装并要求交付前验证。
- Scheduled Task 规则不虚构当前版本不存在的 Tool。
- Skill 创建生命周期有唯一推荐方案和清晰的确认边界。
- 所有未确定的产品决策均被显式列出，没有被文案默认掩盖。

## 7. 参考资料

- `docs/error/change-prompt/NextWork 首轮提示词瘦身.md`
- `docs/first-turn-prompt-assembly-v2026.8.1.md`
- `docs/prompt-engineer-brief-v2026.8.1.md`
- `docs/current-development-context-2026-09-09.md`

请以本文件定义的补充交付范围为准，不需要再次复述上述文档的完整分析。
