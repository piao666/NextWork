# NextWork 当前开发上下文与恢复记录

更新时间：2026-09-09  
工作目录：`D:\zskj\NextWork-new\nextclaw-electron-web`  
分支：`feature/8.1-merge-initial`  
基线提交：`5980e652267d6843a1cd35cf6276124eb23f238a`  
应用版本：NextWork `0.3.4`  
OpenClaw：`v2026.8.1`

## 1. 文档用途

本文件用于恢复当前开发上下文。聊天记录、旧总结或运行时生成文件与本文件冲突时，按以下优先级判断：

1. 当前 Git 工作区源码和 `package.json`。
2. 本文件记录的已验证结果。
3. 专项分析文档。
4. 旧聊天记录、旧报告和运行时生成文件。

当前工作区包含同事和用户的未提交改动。不要执行 `git reset --hard`、`git checkout -- .`、递归清理或整文件覆盖。提交前必须按功能拆分并逐块检查 diff。用户测试确认前不要提交。

## 2. 当前任务边界

当前有三个相关方向：

1. 首轮对话装配重构：当前主要开发任务。
2. 对话即时反馈动画：主体实现已在工作区，仍需 GUI 回归。
3. WebSearch 优化：已分析，当前不在本轮实现范围。

提示词文案瘦身已经交给提示词相关人员。工程侧不直接代替其改写 Core Prompt、Capability Prompt、Skill description 等文案；工程侧负责装配、去重、过滤、协议和统计。

## 3. 相关文档

- `docs/first-turn-prompt-assembly-v2026.8.1.md`：首轮装配链路、源码证据和基线数据。
- `docs/prompt-engineer-brief-v2026.8.1.md`：提示词工程师任务边界与交付标准。
- `docs/handoff.md`：对话即时反馈动画的详细交接。
- `docs/task-runtime-status.md`：当前可展示的真实运行状态和工具状态。
- `docs/2026-09-08-first-turn-feedback-websearch-analysis.md`：首轮、反馈和 WebSearch 综合分析。
- 外部调研资料：`D:\zskj\Nextwork调研进度`。

注意：`docs/first-turn-prompt-assembly-v2026.8.1.md` 顶部的“仅分析与方案梳理，未修改业务代码”已经过期。当前已经进入实现阶段。

## 4. 已确认的首轮装配问题

普通无历史首轮的既有基线：

| 指标 | 基线 |
| --- | ---: |
| 估算输入 | 约 23,568-23,596 tokens |
| OpenClaw system prompt | 约 53,523-53,529 字符 |
| NextWork outbound prompt | 约 19,493-19,520 字符 |
| `resources/SYSTEM_PROMPT.md` | 14,362 字符 |
| Skill Catalog | 17,696 字符 / 46 个 Skill |

已确认原因：

- 默认 System Prompt 同时进入 OpenClaw 工作区 `AGENTS.md` 和首轮用户消息。
- 自定义 Agent 的 Persona/Identity 存在 `SOUL.md`、`IDENTITY.md`、`AGENTS.md` 和首轮消息之间的重复。
- `runtimeSkillIds` 原先只到 Adapter，没有进入 Gateway `chat.send`。
- 主 Agent 没有 Skill 限制时，普通问答会回退到完整 Skill Catalog。
- Scheduled Task 等策略存在全局重复装配。
- Tool Schema 是独立输入成本，Skill 过滤不会自动减少 Tool Schema。

## 5. 首轮装配当前代码状态

以下内容已经存在于当前 Git 工作区。部分改动来自恢复后的其他会话或并行工作，后续以实际 diff 为准，不按聊天中的作者归属判断。

### 5.1 Skill Filter 协议链

- `scripts/patches/v2026.8.1/openclaw-chat-send-skill-filter.patch`
  - 为 `ChatSendParamsSchema` 增加可选 `skillFilter: string[]`。
  - Gateway request 类型接收 `skillFilter`。
  - `chat-send-agent-dispatch.ts` 将其传入 OpenClaw reply options。
  - Schema 测试覆盖非空数组、空数组和非法值。
- `scripts/apply-openclaw-patches.cjs`
  - 增加强校验规则。
  - 默认源码路径已从错误的上级 `../openclaw` 修正为项目内 `./openclaw`，与 ensure/build 链保持一致。
- `src/main/libs/agentEngine/openclawRuntimeAdapter.ts`
  - 将 `options.skillIds` 发送为 `chat.send.skillFilter`。
  - 保留三态：`undefined` 使用 Agent 默认、`[]` 不加载 Skill、非空数组使用指定 Skill。
- `src/main/libs/agentEngine/openclawRuntimeAdapter.test.ts`
  - 已增加上述三态的 Adapter 测试。

OpenClaw 当前源码中的补丁已通过 `git apply --reverse --check`，说明补丁完整存在于 `openclaw` 工作树。

### 5.2 Renderer Skill 语义

- `src/renderer/services/coworkCapabilitySelection.ts`
  - 新增 `resolveCoworkRuntimeSkillFilter()`。
  - 主 Agent 普通空选择发送 `[]`，避免回退到全量 Skill。
  - Plan Mode 始终发送 `[]`。
  - 非主 Agent 空选择发送 `undefined`，继续使用该 Agent 的预设 Skill。
  - 非空选择发送本轮明确的 Skill 列表。
- `src/renderer/components/cowork/CoworkView.tsx`
  - 首轮和续轮均使用统一三态解析。
- `src/renderer/components/cowork/CoworkPromptInput.tsx`
  - 排队跟进消息也使用相同三态解析。
- `src/renderer/services/coworkCapabilitySelection.test.ts`
  - 覆盖主 Agent、非主 Agent、显式 Skill 和 Plan Mode。

当前约定：OpenClaw 会把本轮 `skillFilter` 与 Agent 配置的 `skills` 取交集。不要把所有空选择统一改成 `[]`，否则非主 Agent 的后续轮次会丢失预设 Skill。

### 5.3 持久提示去重

当前磁盘上的实现已经把“持久指令”和“本轮能力提示”分开：

- `src/renderer/components/cowork/skillSystemPrompt.ts`
  - `buildCoworkSystemPrompt()` 只返回本轮能力提示。
  - Renderer 不再把完整默认/Agent System Prompt重复塞进用户消息。
- `src/renderer/components/cowork/CoworkView.tsx`
  - 首轮和续轮只通过 IPC 发送本轮能力上下文。
  - 持久产品和 Agent 指令由 OpenClaw 工作区加载。
- `src/renderer/services/coworkQueuedFollowUpCoordinator.ts`
  - 排队跟进同样只发送本轮能力提示。
- `src/main/im/imCoworkHandler.ts`
  - IM turn prompt 不再重复全局 System Prompt 和 Scheduled Task policy，只保留 IM 本轮 Skills/媒体能力。
- `src/main/libs/openclawConfigSync.ts`
  - 自定义 Agent 的 Persona 保留在 `SOUL.md`，Identity 保留在 `IDENTITY.md`。
  - 自定义 Agent 的 `AGENTS.md` 不再重复 Persona/Identity，只保留产品身份与共享 managed policies。

这些去重改动已经落盘，但截至本文件生成时尚未完成整组定向测试、Electron 编译和真实首轮数据复测，不能标记为验收完成。

### 5.4 诊断日志

`src/main/libs/agentEngine/openclawRuntimeAdapter.ts` 已增加 `[OpenClawPromptAssembly]` 日志，记录：

- Session ID / Run ID。
- Skill filter 是 Agent default 还是 explicit。
- Skill 数量。
- outbound prompt 字符数。
- outbound system prompt 字符数。

日志不记录完整 Prompt 和用户内容。

仍缺 OpenClaw `systemPromptReport` 中的 Tool Schema、Project Context、Skill Catalog 等细分指标。

## 6. 对话即时反馈当前状态

即时反馈实现详情见 `docs/handoff.md`。当前工作区已经包含：

- Runtime -> Router -> Main -> Preload -> Redux -> UI 的活动事件链。
- `runId` 分组和阶段耗时。
- 准备请求、连接服务、准备会话、整理上下文、发送、等待模型、思考、生成、处理工具结果、完成和失败状态。
- 工具调用的进行中/成功/失败友好文案。
- 安全裁剪，不显示完整命令、完整路径和用户隐私内容。
- 中文和英文文案。

当前边界：

- “正在思考”是运行阶段，不等于展示模型隐藏的 reasoning 正文。
- 当前没有可靠的 MCP 连接生命周期事件，因此不伪造“正在连接 MCP”。
- 离线、鉴权、Gateway、模型、工具等失败原因尚未全部拆成独立状态。
- 尚未完成完整 Electron GUI 回归。

## 7. 已执行验证

### 7.1 当前通过

Renderer Skill 语义：

```text
npm test -- coworkCapabilitySelection
Test Files  1 passed
Tests       5 passed
```

相关 Renderer 文件 ESLint：

```text
npx eslint --ext ts,tsx --report-unused-disable-directives --max-warnings 0 \
  src/renderer/services/coworkCapabilitySelection.ts \
  src/renderer/services/coworkCapabilitySelection.test.ts \
  src/renderer/components/cowork/CoworkView.tsx
Exit code: 0
```

OpenClaw Gateway schema：

```text
pnpm test packages/gateway-protocol/src/schema/logs-chat.test.ts
Test Files  1 passed
Tests       7 passed
```

### 7.2 已知测试噪声

一次组合运行：

```text
npm test -- coworkCapabilitySelection openclawRuntimeAdapter skillSystemPrompt
```

当时结果为 260 个测试中 251 个通过、9 个失败。其中：

- 1 个是本轮新增的 Plan Mode 判断顺序错误，现已修复，并由 `coworkCapabilitySelection` 的 5/5 通过确认。
- 其余 8 个来自工作区既有的浏览器超时、错误提示文案和 `LobsterAI`/`NextClaw` 标记断言差异，不是 Skill Filter 三态用例失败。

Adapter 的三个新增 Skill Filter 用例在该组合运行中没有失败，但仍应单独重跑并保留清晰结果。

## 8. 尚未完成

按当前优先级：

1. 单独运行 Adapter 的三个 Skill Filter 测试。
2. 运行 `skillSystemPrompt`、IM prompt、OpenClaw config sync 和 queued follow-up 定向测试。
3. 对所有首轮装配 touched files 跑 changed-file ESLint。
4. 运行 `npm run compile:electron` 和必要的 Renderer build。
5. 在不清理同事 OpenClaw 工作树的前提下重建/同步 Runtime。
6. 启动 Electron，验证普通问答、显式 docx、Plan Mode、自定义 Agent、续轮切换 Skill 和 IM 会话。
7. 重新采集有效 Skill 数、Skill Catalog 字符数、Project Context、Tool Schema、outbound prompt、估算 tokens 和首 token 时间。
8. 根据实测更新 `docs/first-turn-prompt-assembly-v2026.8.1.md` 的状态和改造后数据。

提示词人员提交 Core/Capability 文案后，再接入按能力条件装配并跑准确率回归；当前不要自行编写其最终提示词交付物。

## 9. 运行环境已知问题

- 最近一次模型请求失败曾由 Dev Token Proxy 使用 `127.0.0.1:4190` 引起；Fetch 将 4190 判定为 `bad port`，请求没有到达后端。真实性能复测前需完整重启并选择其他代理端口。
- 已安装应用的 Gateway 曾使用 `18789`，开发版 NextWork 使用 `18790`。测试时要确认日志属于正确实例。
- `openclaw` 子仓库当前有大量已应用版本补丁形成的 dirty 状态。不要直接运行会先执行 checkout/clean 的脚本，除非已经确认所有改动都有对应 patch 且不会清除同事工作。

## 10. 恢复工作时的固定步骤

```powershell
Set-Location 'D:\zskj\NextWork-new\nextclaw-electron-web'
git branch --show-current
git status --short
git diff --stat
```

随后依次阅读：

1. `docs/current-development-context-2026-09-09.md`
2. `docs/first-turn-prompt-assembly-v2026.8.1.md`
3. `docs/handoff.md`

继续开发时先完成第 8 节验证，不要重新从零分析，也不要清理未归属的改动。
