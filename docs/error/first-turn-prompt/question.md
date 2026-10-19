1. Capability 有部分规则重复注入
当前真实 workspace-main/AGENTS.md 有 18,220 字符。
其中前约 6,256 字符是 OpenClaw 默认 scaffold，后约 11,964 字符是 NextWork managed 内容。
而 NextWork managed 部分目前仍然常驻：
Command Execution、Multi-Step Task Plan、Ask Before Assuming、Deliverable File Links、PPTX、三段钉钉规则、Math Formula、Memory、Skill Creation、Scheduled Tasks 等。
其中 Formula、Memory、Skill Creation、Scheduled、File Delivery 等本来已经有对应的 Turn Capability 动态注入逻辑，但旧规则依然存在于 AGENTS.md 中。

2. 未选择 Skill 时还是注入了这部分信息
本次虽然用户没有选择任何 Skill，最终仍然注入了 48 个 Skill 的 Catalog，共 17,989 字符。
这里并没有把 48 个 SKILL.md 正文全部展开，而只是注入每个 Skill 的名称、description、位置等 Catalog 信息。但即使如此，它已经占到了整个 System Prompt 的三分之一左右。
目前已经确认，这不是 OpenClaw 将 skillFilter=[] 理解成“允许全部 Skill”。
真实原因是：NextWork 从 UI → Renderer → Main → Adapter 一直都正确构造了 skillFilter=[]，其本意就是“不允许任何 Skill”；但当前 Test 使用的 OpenClaw chat.send Gateway 请求协议并没有承接 skillFilter 这个字段，因此这个过滤条件在进入 Gateway 后丢失，OpenClaw 最终收到的是 undefined，便按照“没有过滤条件”的方式加载全部 enabled Skill。

---

## 修复与复测结果（2026-09-16）

以上两个问题均已修复并完成真实 OpenClaw Gateway 复测。

### 1. Capability 重复常驻已清理

已从 `workspace-main/AGENTS.md` 的 NextWork managed 常驻区删除以下已有逐轮动态承接的规则：

- Command Execution
- Deliverable File Links
- PPTX Build Path
- Math Formula Formatting
- Memory Policy
- Skill Creation
- Scheduled Tasks

当前真实工作区中已确认这些标题全部消失。`Multi-Step Task Plan`、`Ask Before Assuming` 和钉钉渠道规则暂时保留，因为它们目前没有等价的逐轮承接路径，不能直接删除。

### 2. 空 Skill 白名单已真正传入 Gateway

`openclawRuntimeAdapter` 现在会把三态语义原样传给 `chat.send`：

- `skillIds: []`：发送 `skillFilter: []`，本轮不加载任何 Skill。
- `skillIds: ['docx']`：只加载 `docx`。
- `skillIds: undefined`：不发送该字段，保留非主 Agent 使用预设 Skill 的既有语义。

当前 OpenClaw 2026.8.1 运行时已经支持 `chat.send.skillFilter` 的参数校验、向 Agent 调度转发和空数组过滤，因此不再需要环境变量开关。

### 3. 真实复测数据

测试环境：当前开发环境、主 Agent、`deepseek-v4-flash-0731`、OpenClaw `2026.8.1`。

| 场景 | Skill 数量 | Skill 提示字符 | systemPromptChars | promptChars | estimatedPromptTokens |
| --- | ---: | ---: | ---: | ---: | ---: |
| 普通首轮问答 | 0 | 0 | 34,175 | 52 | 13,079 |
| Word 首轮任务 | 1（仅 `docx`） | 约 879 | 35,293 | 131 | 13,438 |

Word 任务相对普通问答只增加 1,118 个系统提示词字符和 359 个估算 Token，没有重新加载其他 47 个 Skill。两条真实请求均成功完成；普通问答没有调用工具，Word 任务进入了实际文件处理流程。

与本文件记录的修复前结果相比，普通问答的 Skill Catalog 已从 `48` 个、`17,989` 字符降为 `0` 个、`0` 字符。该问题已关闭。

### 4. Tool Schema 已改为逐轮按需加载（2026-09-16 补充修复）

原先记录的最后一项遗留问题已经解决。现在由 NextWork Adapter 根据本轮输入、所选 Skill、Capability、媒体模式和规划模式计算工具白名单，通过 `chat.send.toolsAllow` 传给 OpenClaw。OpenClaw 只把白名单内工具的名称、说明和参数结构发送给模型。

三态语义如下：

- 明确没有 Skill、且当前问题不需要工具：发送空工具白名单，本轮为 0 个工具。
- 已识别的 Office、搜索、浏览器、定时任务、记忆、Skill 创建、媒体等任务：只发送该类任务需要的工具。
- 未识别的第三方 Skill、MCP 或 Connector：暂不强行裁剪，保守回退为原有全量工具，避免未知扩展因为缺少工具而无法工作。
- `skillIds: undefined`：保留 Agent 默认能力的原有语义，不擅自改成“禁用全部工具”。

#### 修复前真实基线

| 场景 | Skill | 工具数量 | Tool Schema 字符 | 实际模型输入 Token |
| --- | ---: | ---: | ---: | ---: |
| 普通首轮问答 | 0 | 49 | 58,727 | 约 31,250 |
| Word 首轮任务 | 仅 `docx` | 49 | 58,727 | 未单独记录 |

#### 修复后真实客户端回归

| 场景 | Skill | 工具数量 | Tool Schema 字符 | systemPromptChars | 实际模型输入 Token |
| --- | ---: | ---: | ---: | ---: | ---: |
| 普通问答：“用三句话解释什么是光合作用。” | 0 | 0 | 0 | 21,027 | 6,505 |
| Word：“创建一个标题为‘工具按需回归测试’的简短 Word 文档……” | 仅 `docx` | 7 | 4,114 | 19,442 | 21,927 |
| 联网搜索：“搜索今天最新的人工智能新闻，给我三条并附来源。” | 仅 `web-search` | 3 | 6,249 | 17,928 | 15,575 |

Word 本轮只向模型提供 `read`、`edit`、`write`、`apply_patch`、`exec`、`process`、`terminal` 7 个文件和命令工具。生成的 `工具按需回归测试.docx` 为 9,113 bytes，包含 22 个 ZIP 条目以及 `[Content_Types].xml`、`word/document.xml`，确认是真实 OOXML Word 文件，并且实际保存到了当前会话工作目录。

联网搜索本轮只向模型提供 `web_search`、`web_fetch`、`browser` 3 个工具。运行记录确认模型实际调用了 `web_search`，成功返回当天新闻并给出来源。

与修复前相比，普通问答的工具数量从 49 个降为 0 个，Tool Schema 从 58,727 字符降为 0，实际模型输入从约 31,250 Token 降为 6,505 Token，下降约 79.2%。字符数与 Token 数是两个不同指标，此处没有混用。

### 5. 最终结论

本文件记录的三类问题均已关闭：

- Capability 重复常驻规则已清理，具体能力规则按当前任务动态注入。
- Skill Catalog 已按本轮白名单加载，普通问答不再携带全部 Skill 目录。
- Tool Schema 已按本轮工具白名单加载，普通问答不再携带 49 个工具的完整参数说明。

当前仍保留一个有意的兼容策略：遇到无法映射的第三方 Skill、MCP 或 Connector 时回退全量工具。这不是普通问答路径的遗留漏洞，而是为了避免未知扩展被错误裁剪；后续可随着第三方能力注册协议完善，再把这类回退进一步收紧。

本次真实回归过程中，Gateway 还记录过 `ChatMetadataSnapshotUnavailableError` 元数据刷新告警，但请求随后正常完成，Skill 与工具白名单也均已生效。该告警属于独立的 OpenClaw 元数据生命周期问题，不影响本文件三项首轮按需加载问题的关闭；仍建议作为单独运行时稳定性问题跟踪，不能将其表述为本次回归“日志完全无告警”。
