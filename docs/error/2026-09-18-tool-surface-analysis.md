# 工具分配机制分析与会话工具面改造建议

- 日期:2026-09-18
- 范围:`src/main/libs/agentEngine/*`(Cowork 侧工具策略)、`src/main/libs/openclawConfigSync.ts`、`openclaw/`(引擎侧工具策略与工具检索)
- 性质:源码级分析与改造建议,不含临时调试产物

---

## 0. 结论摘要

当前实现把"**每轮该给模型哪些工具**"交给了一组**基于用户措辞的正则**,产出一个**封闭白名单**交给引擎,由引擎删除名单外的全部工具。

这带来三个结构性问题:

1. **授权边界不稳定**:措辞变化即导致能力丢失(例:"查一下资料"命中,"查资料"不命中);
2. **大量工具不可达**:引擎实际注册 39 个工具,白名单词表只有 22 个,**24 个工具在任何裁剪轮次都无法出现**;
3. **授权与上下文混淆**:删除工具既被用于"省 prompt",又被用于"控风险",两者都做得不彻底。

建议改为**两层结构 + 三条边界**:

- **L1 永久内置**(10~11 个,恒在顶层);
- **L2 按需注入**(信号提升 + 模型检索两条路径,工具"不在顶层但可检索可调用");
- **边界**:授权在配置(`tools.deny`,deny wins)、风险在审批(复用现有 approval 桥)、观测在日志。
- **正则保留,职责反转**:由"授权(减法)"改为"提升(加法)"。

引擎侧已经内置了所需机制(Tool Search 目录模式、core coding surface 直显、`tool_search/tool_describe/tool_call` 控制工具、deny 策略),**不需要自造工具通道**。

### 0.1 2026-09-18 实施状态

本文件记录的改造前问题已经完成第一阶段修复，当前代码状态如下：

- 普通轮不再发送基于用户措辞生成的封闭 `toolsAllow`；OpenClaw 使用完整运行时工具库存和 `toolSearch.mode: "directory"`。
- OpenClaw 真实开发环境已经记录 `tool-search: cataloged 48 tools behind compact directory surface`。工具新增不需要再维护 NextWork 正则工具表。
- Skill 自动路由每次读取全部已启用 Skill 的轻量索引，再由模型按语义筛选最多 3 个候选；不再先由本地词面匹配决定候选范围。
- `toolsAllow` 仅保留给未批准的规划模式和安全恢复请求，防止规划阶段写文件或修改系统。
- 已加入配置级控制面 deny：`secrets`、`portal`、`gateway`、`openclaw`、`nodes`、`mobile_ui`、`dashboard`、`github_identity_status`。这些工具不会因为 `tool_search` 被重新发现。
- 已加入 `[ToolSurface]` 结构化观测，记录目录模式、是否处于规划只读限制、Skill 索引数量、候选 Skill 和最终 Skill。OpenClaw 的实际目录工具数量仍以网关日志为准，NextWork 不伪造该数字。

以下建议暂不实施：新增 `toolsDirect` OpenClaw 补丁、把 `web_search`/`browser`/`automations` 重新做成每轮人工提升名单、禁用 `sessions_spawn`/`subagents`/`tts` 等产品能力。它们需要真实漏调用数据或产品权限决策后再单独评估。

---

## 1. 现状分析

### 1.1 调用链路(源码位置)

```
用户提示词
 └─ resolveTurnCapabilities()            src/main/libs/agentEngine/turnCapabilityPrompt.ts:52
      · 17 条正则(中英双语)判定 10 类"能力":office / weather / web-search / browser /
        scheduled-task / memory / skill-creation / formula-formatting / file-delivery /
        command-execution
 └─ resolveTurnToolsAllow()              src/main/libs/agentEngine/turnToolPolicy.ts:97
      · 基准工具集只有 ask_user
      · 每个能力追加一组硬编码工具名;技能 ID 亦映射到固定工具组
      · 返回 undefined 表示"不裁剪"(当存在 MCP/连接器能力,或选中了白名单外的技能)
 └─ chat.send { toolsAllow }             src/main/libs/agentEngine/openclawRuntimeAdapter.ts:6207
 └─ 引擎侧 "runtime tools.allow" 策略层   openclaw/src/agents/conversation-tool-policy-pipeline.ts:120
      · 不在名单里的工具全部删除
      · 审计日志 openclaw/src/agents/tool-policy-audit.ts
```

相关引擎侧事实:

| 事实 | 位置 |
| --- | --- |
| `runtime tools.allow` 是流水线中的一层,`includeRuntimeToolPolicy: true` 只在核心工具构造时启用 | `openclaw/src/agents/agent-tools.ts:993` |
| bundled(MCP/插件/LSP)工具**不受**该层约束 | `openclaw/src/agents/embedded-agent-runner/effective-tool-policy.ts:73` |
| 另有一处 `["read"]` 投影探针,会在该轮 read 不在白名单时产生一条 `removed 1 tool(s): read` 审计行 | `openclaw/src/agents/agent-tools.ts:507`、`openclaw/src/auto-reply/reply/get-reply.ts:259` |
| 窄白名单会连带关闭引擎功能(例如 code-mode skills 被清空) | `openclaw/src/agents/embedded-agent-runner/run/attempt-tool-prepare.ts:152` |

### 1.2 观测到的行为

引擎日志每轮输出(格式稳定,可用于核对):

```
[agents/tool-policy] tool policy removed 34 tool(s) via runtime tools.allow: agents_list, apply_patch, ...
```

结合会话库中模型的自述,可确认"模型实际可调用工具"远少于引擎注册数:

| 场景 | 引擎注册 | 该轮被删 | 模型可用 |
| --- | --- | --- | --- |
| 文档类轮次 | 40 | 31 | 9 |
| 本地检查类轮次 | 39 | 34 | 5 |
| 无能力命中的问答轮次 | 39 | 32(另有 `removed 1: read` 探针行) | 1(`ask_user`) |

注:无能力命中的轮次会同时出现两行审计 —— `removed 1 tool(s): read` 与 `removed 32 tool(s)`,两者来自不同策略应用点、过滤的工具集不同,不构成简单加减关系;探针行本身即说明 `read` 不在该轮白名单内。

模型在会话中的自述与上表一致(例如"当前这个会话里,我能实际调用的工具只有这 5 个:`exec`、`read`、`process`、`terminal`、`ask_user`")。

### 1.3 工具面账目(源码级)

| 项 | 数量 | 来源 |
| --- | --- | --- |
| 引擎静态工具描述符 | 53 | `openclaw/src/agents/core-tool-factory-descriptors.ts` |
| 引擎实际注册(当前配置) | 39 | 引擎日志 union |
| App 白名单词表 `OpenClawToolName` | 22 | `src/main/libs/agentEngine/turnToolPolicy.ts:7` |
| **结构上不可达的工具** | **24** | 见附录 A |

不可达清单:`agents_list`、`conversations_list/send/turn`、`dashboard`、`gateway`、`github_identity_status`、`message`、`mobile_ui`、`nodes`、`openclaw`、`portal`、`secrets`、`session_status`、`sessions`、`sessions_history/list/search/send/spawn/yield`、`subagents`、`transcripts`、`tts`。

即:这 24 个工具**没有任何一条正则能把它们放进白名单**,与用户如何描述无关。

例外说明:`message` 在 IM 通道场景下会被引擎按"可见回复唯一路径"强制保留(`forceDirectMessageTool`、`runtimeProfileAlsoAllow`),不属于"绝对不可达";其余 23 个在本层策略下无任何可达路径。

### 1.4 正则脆弱性(对 `turnCapabilityPrompt.ts` 17 条正则的静态核对)

| 措辞 | 是否命中 | 后果 |
| --- | --- | --- |
| 查一下资料 | 命中 WEB_SEARCH | 放行 web 三件套 |
| **查资料** | **不命中** | 只剩 `ask_user` |
| **打开这个网址** | **不命中**(词表只有 网站/网页/后台) | 只剩 `ask_user` |
| **把这个文件转成 PDF** | **不命中**(词表只有 转换成/导出为) | 只剩 `ask_user` |
| **web_search 能用吗** | **不命中** | 只剩 `ask_user` |
| **看一下我的会话列表** | **不命中** | 只剩 `ask_user`(且 sessions 系列本就不可达) |
| 生成一张图片 | 命中 FILE_DELIVERY | 放行文件工具,**而非**图片生成工具 |
| 现在针对所有工具测试,查看哪些工具不能使用 | 命中 COMMAND_EXECUTION(由"现在…测试"误触发) | 放行 `read/exec/process/terminal` |

此外,判定在**模型开跑前冻结**:模型中途发现缺少工具也无法申请,只能改用 `exec` 自行实现(例如用 Python 抓取数据),这正是长任务工具调用数暴涨、最终触发调用次数上限的直接原因。

### 1.5 上下文与工具面不一致

`SKILLs/dingtalk-orchestrator/SKILL.md` 明确要求调用 `dingtalk_list_servers` / `dingtalk_call`,但:

- 测试环境 `mcp_servers` 表为空 → 该连接器未配置,工具不存在;
- 即便存在,MCP/插件工具也不在本层白名单的覆盖范围内(见 1.1 表格第二行),但会被其它策略层处理;
- 结果是系统提示词与工具清单自相矛盾,模型只能自行解释为"未连接"。

---

## 2. 目标设计(两层 + 三边界)

```
┌─ L1 永久内置(顶层 schema,恒在)──────────────────────────────────┐
│  引擎 core coding surface:read write edit apply_patch exec process │
│  App 追加常驻:ask_user web_search web_fetch automations [browser]  │
└────────────────────────────────────────────────────────────────────┘
┌─ L2 按需(不在顶层 schema,但可检索、可调用)──────────────────────┐
│  路径 A 信号提升(App 侧,正则驱动):命中 → 本轮提升到顶层,省一轮检索 │
│  路径 B 模型检索(引擎侧,兜底):tool_search → tool_describe → tool_call │
└────────────────────────────────────────────────────────────────────┘
边界 1 授权:tools.profile + tools.deny(deny wins,检索不可绕过)
边界 2 风险:审批(复用 openclawApprovalController / openclawApprovalBridge)
边界 3 观测:每轮记录 essential / promoted / reasons / catalogChars
```

### 2.1 引擎既有能力的对应关系

| 需求 | 引擎既有实现 | 位置 |
| --- | --- | --- |
| L1 常驻工具(直显) | `isCoreCodingSurfaceToolName()` = base-coding + shell 家族;外加调用方指定名 | `openclaw/src/agents/core-tool-factory-descriptors.ts:97`、`openclaw/src/agents/tool-search-catalog.ts:243` |
| L2 按需目录 | `tools.toolSearch`(mode: `tools` / `directory` / `code`) | `openclaw/src/config/types.tools.ts:166`、`openclaw/src/agents/tool-search-config.ts` |
| L2 控制工具 | `tool_search` / `tool_describe` / `tool_call` / `tool_search_code`,在窄白名单下仍被强制保留 | `openclaw/src/agents/embedded-agent-runner/run/attempt-tool-prepare.ts:136` |
| 授权边界 | `tools.profile`(minimal/coding/messaging/full)+ `allow/alsoAllow/deny` | `openclaw/src/config/types.tools.ts:159`、`:242` |
| 检索不越权 | 目录与可调用名来自**策略过滤后**的工具集 | `openclaw/src/agents/embedded-agent-runner/run/attempt-tool-catalog.ts:138`、`buildToolSearchRunPlan` |
| 目录容量上限 | 18000 字符 | `openclaw/src/agents/tool-search-directory.ts:23` |
| 审批 | `ExecToolConfig.mode` + 现有 approval 桥 | `openclaw/src/config/types.tools.ts`、`src/main/libs/agentEngine/openclawApprovalController.ts` |

注意:Electron 环境下 `mode: "code"` 不可用(`isToolSearchCodeModeSupported()` 对 Electron 返回 false),应使用 `"directory"`。

---

## 3. 源码改动建议

### 3.1 新增 `src/main/libs/agentEngine/toolTiers.ts`

集中定义两层名单与提升规则(纯数据 + 纯函数,无 IO,便于单测):

```ts
export const ESSENTIAL_TOOLS = [
  'read', 'write', 'edit', 'apply_patch', 'exec', 'process',
  'ask_user', 'web_search', 'web_fetch', 'automations',
] as const; // 条件性:'browser'(仅在浏览器能力注册时)

export const DENIED_TOOLS = [
  'secrets', 'portal', 'gateway', 'openclaw', 'nodes', 'mobile_ui',
  'sessions_spawn', 'subagents', 'tts', 'transcripts', 'dashboard',
  'github_identity_status', 'conversations_send', 'conversations_turn',
] as const;

export const CAPABILITY_PROMOTIONS: Record<TurnCapability, readonly string[]> = {
  // 由 turnToolPolicy.ts 现有 switch 迁移而来,语义由"放行"改为"提升"
  // web-search → ['web_search','web_fetch','browser'];browser → ['browser','web_fetch']
  // scheduled-task → ['automations'];memory → 文件4 + ['memory_search','memory_get']
  // weather → ['read','exec','process','terminal'](与 weather 技能映射一致)
  // skill-creation → 文件4 + 命令3 + ['skill_workshop']
  // command-execution → ['read','exec','process','terminal']
  // file-delivery / office → 文件4 + 命令3
};

export function resolveTurnToolSurface(input: {
  prompt: string;
  skillIds?: string[];
  mediaSelection?: CoworkMediaSelection;
  workflowKind?: string;
  planMode?: boolean;
  planModeExecutionApproved?: boolean;
}): {
  essential: readonly string[];
  promoted: readonly string[];
  direct: readonly string[];          // = essential ∪ promoted,受预算上限约束
  reasons: Record<string, string>;    // 可观测:哪个工具因何被提升
};
```

建议同时新增 `toolTiers.test.ts`,至少覆盖:

1. `ESSENTIAL_TOOLS ⊇ 引擎 core coding surface`(防止引擎升级后 L1 变窄);
2. 每个能力 / 技能 / UI 状态的提升结果;
3. 预算截断(默认上限 14);
4. 提升名单与 `DENIED_TOOLS` 不相交。

### 3.2 `src/main/libs/agentEngine/turnToolPolicy.ts`

| 现状 | 建议 |
| --- | --- |
| `resolveTurnToolsAllow()` 返回封闭白名单(基准 `ask_user`) | 拆为两个函数:`resolveTurnToolSurface()`(提升,默认路径)与 `resolveRestrictedToolsAllow()`(仅受限模式:IM 通道、子代理、受限 agent) |
| 白名单词表 `OpenClawToolName`(22 项) | 保留常量表,用于 deny 校验与提示;不再作为"授权全集" |
| 技能 → 工具组映射(`KNOWN_*_SKILL_IDS`) | 语义改为"提升",保留映射表本身 |

`turnToolPolicy.test.ts` 中"普通问答轮只给 `ask_user`"这类断言**必须删除**:它把错误行为固化为契约。

### 3.3 `src/main/libs/agentEngine/turnCapabilityPrompt.ts`

- **保留** `resolveTurnCapabilities()` 与 `buildTurnCapabilityPrompt()`,但解除与工具白名单的耦合;
- 它仍有四个不可替代用途:能力提示词注入、技能自动选择(`resolveTurnSkillIds`)、提升信号、弱模型/无检索能力时的确定性兜底;
- 补齐中文措辞(对应 1.4 表中的漏检项):`查资料`、`打开网址/链接/页面`、`转成/转为`、直接点名工具名、`看一下我的会话`、`生成一张图片`;
- 建议把 17 条正则改为**表驱动 + 命中率测试**,避免再次出现"差一个字就丢能力"。

### 3.4 `src/main/libs/agentEngine/openclawRuntimeAdapter.ts:6207`

| 现状 | 建议 |
| --- | --- |
| 组装 `toolsAllow` 并随 `chat.send` 下发 | 默认**不再下发** `toolsAllow`;改下发 `toolsDirect = surface.direct`(本轮顶层工具) |
| 无开关 | 增加 `NEXTWORK_TURN_TOOL_POLICY=legacy \| restricted \| off` 便于灰度与回滚 |
| 无工具面日志 | 每轮输出结构化日志:`essential / promoted(含 reason) / direct / deniedByConfig / catalogChars` |

受限模式(IM 通道、子代理、受限 agent)继续走 `resolveRestrictedToolsAllow()`,保持现有安全语义。

### 3.5 `src/main/libs/openclawConfigSync.ts:2779`

当前只写 `tools: buildWebToolsConfig(...)`。建议扩展为 `buildToolsConfig()`:

```ts
tools: {
  ...buildWebToolsConfig(browserWebAccess, resolvedSearchProvider),
  toolSearch: { enabled: true, mode: 'directory', searchDefaultLimit: 8, maxSearchLimit: 20 },
  deny: DENIED_TOOLS,
},
// 同步写入 agent 级策略
agents: [{ id, tools: { profile: 'full', deny: DENIED_TOOLS } }],
```

说明:

- `toolSearch` 与 `deny` 均为引擎原生配置,无需补丁;
- 目录只包含策略允许的工具(`attempt-tool-catalog.ts:138`),`deny` 是硬边界,`tool_search`/`tool_call` 无法绕过;
- `message` 不建议 deny:IM 通道下引擎会强制其直接可见(`forceDirectMessageTool`)。

### 3.6 引擎侧(可选补丁:路径 A 的前提)

路径 A 需要把"本轮提升的工具"传给引擎,而现有 `chat.send` 管道只透传了 `toolsAllow`。若采纳,可参照现有补丁 `scripts/patches/v2026.8.1/openclaw-chat-send-tools-allow.patch` 的四处改法,新增一个兄弟参数 `toolsDirect`:

| 文件 | 改动 |
| --- | --- |
| `packages/gateway-protocol/src/schema/logs-chat.ts` | 新增 `toolsDirect: Type.Optional(Type.Array(NonEmptyString))` |
| `src/gateway/server-methods/chat-send-request.ts` | 类型增加 `toolsDirect?: string[]` |
| `src/gateway/server-methods/chat-send-handler.ts` | 透传 `toolsDirect` |
| `src/agents/tool-surface-plan.ts` | `directToolNames = [...(params.toolsDirect ?? []), ...(forceDirectMessageTool ? ['message'] : [])]` |

**零补丁退化版**:不做路径 A,L2 完全依赖 `tool_search`(模型多一轮检索),功能等价,仅多一次往返。

### 3.7 执行层(建议独立提交)

| 项 | 现状 | 建议 |
| --- | --- | --- |
| 危险能力 | 一律删除 | 分级:`deny` / "保留 + 审批"(复用 `openclawApprovalController`,已支持 exec、plugin 两类) |
| 工具调用熔断 | `60 distinct tool calls` 硬上限 | 改为重复调用率 + 失败率口径,上限可配,熔断后提供"继续执行" |
| 大输出 | 直接进入上下文 | 外溢到 artifact/blob,避免上下文膨胀 |

---

## 4. 迁移步骤

| 阶段 | 内容 | 验证 | 回滚 |
| --- | --- | --- | --- |
| 1 配置层(零补丁) | `openclawConfigSync` 写入 `toolSearch + deny + profile` | 引擎日志不再出现大额 `removed ... via runtime tools.allow`;`tool_search` 可搜到 `sessions_list`;`tool_call` 调 `secrets` 失败 | 删除配置项 |
| 2 分层(需补丁) | 新增 `toolTiers.ts` + 单测;adapter 停发 `toolsAllow`、改发 `toolsDirect` | 普通问答轮工具面 = L1(10 个);`[ToolSurface]` 日志数值正确;受限模式行为不变 | `NEXTWORK_TURN_TOOL_POLICY=legacy` |
| 3 信号与词表 | 上线 `CAPABILITY_PROMOTIONS`;补中文措辞;删除旧断言 | "搜索最新新闻" → `web_search` 在顶层;"查资料"(旧漏检)→ 模型可经 `tool_search` 取得;模型能报出完整目录 | 关闭提升开关(退回纯路径 B) |

---

## 5. 验收标准

1. L1 恒在:任意轮次(含闲聊)都能看到 10 个常驻工具;
2. 提升可见:命中 web-search 时 `web_search` 位于顶层,日志含提升原因;
3. 漏检可兜底:词表外措辞下,模型能 `tool_search` 找到并调用目标工具;
4. deny 硬边界:`tool_search`/`tool_call` 均无法触达 14 个 deny 工具;
5. 受限模式不回归:IM 通道、子代理仍受白名单约束;
6. 事故回归:文档类轮次不再出现"缺少联网工具 → 自建脚本抓取";
7. 可观测:任一轮次都能回答"给了什么、为什么给";
8. 上下文可控:目录 ≤ 18k 字符,顶层工具数 ≤ 14。

---

## 6. 风险与对策

| 风险 | 对策 |
| --- | --- |
| 放开白名单导致 prompt 膨胀 | directory 模式(≤18k)+ 顶层工具预算 14 |
| 授权从"每轮删"移到配置,漏配即放开 | deny 清单与审批同批上线;配置纳入单测 |
| `toolsDirect` 补丁随引擎版本漂移 | 纳入 `npm run verify:installer-patches`;增加工具面快照测试 |
| L1 与引擎 core surface 漂移 | 单测断言 "core surface ⊆ L1" |
| 模型沿用"我没有工具"的旧认知 | 系统提示词补充"可用 `tool_search` 查询工具目录" |
| Electron 下 `mode:"code"` 不可用 | 明确配置 `"directory"` |

---

## 附录 A:工具清单

### A.1 引擎实际注册(当前配置,39)

```
agents_list  apply_patch  ask_user  automations  conversations_list  conversations_send
conversations_turn  create_goal  dashboard  edit  exec  gateway  get_goal
github_identity_status  message  mobile_ui  nodes  openclaw  portal  process  read
secrets  session_status  sessions  sessions_history  sessions_list  sessions_search
sessions_send  sessions_spawn  sessions_yield  skill_workshop  subagents  terminal
transcripts  tts  update_goal  web_fetch  web_search  write
```

### A.2 App 白名单词表(22,`OpenClawToolName`)

```
apply_patch  ask_user  automations  browser  create_goal  edit  exec  get_goal
memory_get  memory_search  nextclaw_image_generate  nextclaw_video_generate
lobsterai_preserve_selected_skills_prompt  lobsterai_skin_manage  process  read
skill_workshop  terminal  update_goal  web_fetch  web_search  write
```

### A.3 建议的 L2(按需,示例 15 + 条件性工具)

```
agents_list  conversations_list  create_goal  get_goal  message  session_status
sessions  sessions_history  sessions_list  sessions_search  sessions_send
sessions_yield  skill_workshop  terminal  update_goal
```

条件性注册的工具按实际注册进入 L2:`browser`、`memory_search`、`memory_get`、`nextclaw_image_generate`、`nextclaw_video_generate`、`lobsterai_skin_manage`、`computer`、`screen`、`view_image`、`image_generate`、`video_generate`、`music_generate`、`pdf`、`agents_wait`、`github_publish`、`heartbeat_respond`、`show_widget`、`progress_card`、`structured_output`、`suggest_task`、`dismiss_task`。

### A.4 建议 deny(14)

```
secrets  portal  gateway  openclaw  nodes  mobile_ui  sessions_spawn  subagents
tts  transcripts  dashboard  github_identity_status  conversations_send  conversations_turn
```

---

## 附录 B:证据来源(便于复核)

- 引擎审计日志:`[agents/tool-policy] tool policy removed N tool(s) via runtime tools.allow: ...`
  (OpenClaw 日志目录,格式见 `openclaw/src/agents/tool-policy-audit.ts`)
- 应用主日志:`[SkillRouter] routing completed. Candidates ... Selected ...`(用于确认每轮技能选择)
- 会话库:模型自述的工具清单(可与引擎日志的保留集合交叉验证)
