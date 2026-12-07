# 对话即时反馈动画交接

更新时间：2026-09-09  
分支：`feature/8.1-merge-initial`  
基线提交：`5980e652 chore: openclaw engine source不再入库（local开发用，远程已含初始 import）`

## 1. 目标

将用户发送消息后的单一“三个点”等待状态，改造成基于真实运行事件的执行阶段反馈，让用户能区分请求准备、AI 服务连接、会话准备、上下文装配、请求发送、等待模型、思考、生成回复、处理工具结果、完成和失败。

约束：

- 不伪造 MCP、模型或工具状态；只有收到真实事件或进入真实代码节点时才展示对应阶段。
- 不展示完整命令、完整路径、用户输入或其他敏感内容。
- “正在思考”只表示 Agent/模型进入思考阶段，不等于展示模型的思考正文。
- 保留用户当前工作区的其他未提交改动，不做无关清理。

## 2. 已完成工作

### 2.1 建立跨进程活动事件协议

- `src/shared/cowork/constants.ts`
  - 新增 `CoworkIpcChannel.StreamActivity`。
  - 新增 `CoworkActivityStage`、`CoworkActivityEvent`、`CoworkActivityTimelineEntry`。
- `src/main/libs/agentEngine/types.ts`
  - 在 `CoworkRuntimeEvents` 中增加 `activity` 事件。
- `src/main/libs/agentEngine/coworkEngineRouter.ts`
  - 将 Runtime 的 `activity` 事件转发到 Cowork Router。
- `src/main/main.ts`
  - 将活动事件广播到所有 Renderer 窗口。
- `src/main/preload.ts`
  - 暴露 `onStreamActivity` 订阅 API。
- `src/renderer/types/electron.d.ts`
  - 补充 Renderer 侧 Electron API 类型。

### 2.2 在 OpenClaw Adapter 发出真实阶段

- `src/main/libs/agentEngine/openclawRuntimeAdapter.ts`
  - 新增 `emitActivity()`。
  - 在真实执行节点发出：
    - `connecting_service`：准备 Gateway client。
    - `preparing_session`：准备本轮模型和会话。
    - `building_context`：构建 outbound prompt/context。
    - `sending_request`：调用 Gateway `chat.send`。
    - `waiting_for_model`：收到 `chat.send` ack 后等待生命周期/模型事件。
    - `thinking`：Agent 生命周期开始。
    - `generating`：收到首个可见 Assistant 内容。
    - `processing_tool_result`：收到工具结果并进入后续处理。
  - 使用同一 `runId` 关联一次运行的阶段。

### 2.3 Renderer 状态存储与临时会话迁移

- `src/renderer/services/cowork.ts`
  - 用户点击发送后立即写入 `preparing_request`。
  - 订阅 Main 发来的真实活动事件。
  - 将新会话建立前的 `temp-*` 状态迁移到真实 session ID。
  - 在 stream complete/error 时写入 `completed`/`failed`。
- `src/renderer/store/slices/coworkSlice.ts`
  - 新增当前活动和最多 32 条阶段时间线。
  - 为上一阶段补齐 `endedAt`，支持阶段耗时展示。
  - 忽略同一 run 在终态之后到达的迟到事件。
  - 新 run 开始时重置旧时间线。
- `src/renderer/store/selectors/coworkSelectors.ts`
  - 新增当前活动和当前会话时间线 selector。

### 2.4 时间线与工具友好文案

- `src/renderer/components/cowork/RuntimeActivityTimeline.tsx`（新文件）
  - 展示当前阶段、呼吸点、完成勾选、失败图标和耗时。
  - 运行中默认显示最近 4 个阶段；完成后收起为结果摘要，可展开历史阶段。
  - 等待超过 30 秒显示长等待提示。
  - 支持 `prefers-reduced-motion`。
- `src/renderer/components/cowork/AssistantTurnBlock.tsx`
  - 将原有纯三个点区域接入运行时间线。
- `src/renderer/components/cowork/CoworkSessionDetail.tsx`
  - 将当前 run 的时间线绑定到最后一个 Assistant turn。
- `src/renderer/components/cowork/ToolCallGroup.tsx`
  - 工具执行行改用运行中/完成/失败的友好动作描述。
- `src/renderer/components/cowork/messageDisplayUtils.ts`
  - 增加阶段文案、耗时格式化和工具动作映射。
  - 已覆盖读写文件、编辑、测试、安装依赖、构建、项目检查、命令、搜索、浏览器、Todo、子 Agent 等类别。
  - 摘要隐藏完整路径和命令，只显示安全的文件名或通用动作。
- `src/renderer/services/i18n.ts`
  - 增加中英文阶段和工具状态文案。
- `src/renderer/index.css`
  - 增加呼吸动画及 reduced-motion 降级。

## 3. 测试文件

- `src/renderer/components/cowork/messageDisplayUtils.test.ts`
  - 覆盖真实阶段文案、长等待、工具状态和敏感信息裁剪。
- `src/renderer/store/slices/coworkSlice.test.ts`
  - 覆盖时间线耗时、终态保护、新 run 重置和切换会话保留。
- `src/renderer/components/cowork/RuntimeActivityTimeline.test.tsx`（新文件）
  - 覆盖活动阶段、耗时、完成摘要和展开入口。

注意：仓库当前 `vitest.config.ts` 只包含 `src/**/*.test.ts`，因此 `.test.tsx` 不会进入默认 `npm test`。该组件测试已使用临时配置单独执行通过，但后续应将它纳入正式测试入口（例如调整 include，或在不含 JSX 的前提下改为 `.test.ts`）。

## 4. 关键命令与结果

```text
git branch --show-current
feature/8.1-merge-initial

git log -1 --oneline
5980e652 chore: openclaw engine source不再入库（local开发用，远程已含初始 import）
```

定向 Vitest：

```text
npx vitest run src/renderer/components/cowork/RuntimeActivityTimeline.test.tsx \
  src/renderer/components/cowork/messageDisplayUtils.test.ts \
  src/renderer/store/slices/coworkSlice.test.ts

Test Files  2 passed (2)
Tests       45 passed (45)
```

说明：这条命令受 `vitest.config.ts` include 限制，实际只执行两个 `.test.ts` 文件。

时间线组件单独验证：

```text
Test Files  1 passed (1)
Tests       2 passed (2)
```

功能相关文件 ESLint：

```text
npx eslint --ext ts,tsx --report-unused-disable-directives --max-warnings 0 <即时反馈相关文件>
Exit code: 0
```

Electron Main/Preload 编译：

```text
npm run compile:electron
tsc --project electron-tsconfig.json
Exit code: 0
```

首次在受限沙箱中编译曾因不能写 D 盘 `dist-electron` 报 `TS5033 EPERM`；允许写入后同一命令通过，因此不是 TypeScript 代码错误。

## 5. 当前 Git Diff

当前工作区总 diff（包含非即时反馈改动）约为：

```text
20 tracked files changed, 768 insertions(+), 168 deletions(-)
```

即时反馈相关文件：

```text
src/shared/cowork/constants.ts
src/main/libs/agentEngine/types.ts
src/main/libs/agentEngine/coworkEngineRouter.ts
src/main/libs/agentEngine/openclawRuntimeAdapter.ts
src/main/main.ts
src/main/preload.ts
src/renderer/types/electron.d.ts
src/renderer/services/cowork.ts
src/renderer/store/slices/coworkSlice.ts
src/renderer/store/selectors/coworkSelectors.ts
src/renderer/components/cowork/AssistantTurnBlock.tsx
src/renderer/components/cowork/CoworkSessionDetail.tsx
src/renderer/components/cowork/ToolCallGroup.tsx
src/renderer/components/cowork/messageDisplayUtils.ts
src/renderer/components/cowork/messageDisplayUtils.test.ts
src/renderer/store/slices/coworkSlice.test.ts
src/renderer/components/cowork/RuntimeActivityTimeline.tsx
src/renderer/components/cowork/RuntimeActivityTimeline.test.tsx
src/renderer/services/i18n.ts
src/renderer/index.css
```

查看完整 diff：

```powershell
git diff -- src/shared/cowork/constants.ts `
  src/main/libs/agentEngine/types.ts `
  src/main/libs/agentEngine/coworkEngineRouter.ts `
  src/main/libs/agentEngine/openclawRuntimeAdapter.ts `
  src/main/main.ts src/main/preload.ts `
  src/renderer
```

工作区还有与本功能无关或用途待确认的内容，交接时不要顺手删除：

```text
.vscode/settings.json
scripts/electron-dev.cjs
.cache/
electron-dev*.log
electron-restart*.log
npm-install*.log
vite-dev.log
2026-09-08-first-turn-feedback-websearch-analysis.md（2026-12-07 已移入 docs/）
```

其中 `src/main/main.ts` 含部分 import 顺序变化，属于混合 diff，后续提交前必须逐块检查，不要整文件覆盖。

## 6. 已知边界与遗留问题

1. **没有思考正文流**：现在能显示“正在思考”这一真实阶段，但当前 Gateway/Adapter 没有收到可供展示的 reasoning/thinking 正文。该问题主要在后端模型协议或 OpenClaw Gateway 事件层，不是时间线组件漏渲染。
2. **没有伪造 MCP 连接状态**：当前只显示“连接 AI 服务”；没有真实 MCP 连接事件时，不展示“正在连接 MCP 服务器”。若产品需要该文案，必须先补真实 MCP 生命周期事件。
3. **离线即时失败尚未接入本状态机**：Renderer 已有全局 online/offline 监听，但本次 diff 没有将其与当前 Cowork run 的 `failed` 状态和错误原因贯通。
4. **失败阶段缺少细分原因**：活动事件目前只有 `failed`，错误详情仍依赖现有错误消息；网络、鉴权、Gateway、模型、工具失败没有在活动协议中细分。
5. **时间线只在内存中**：切换当前会话时可保留，应用重启后不持久化。
6. **工具阶段不是独立顶层枚举**：工具运行状态主要从实际 tool use/result 消息推导并由 `ToolCallGroup` 展示；顶层活动阶段只在工具结果返回后发 `processing_tool_result`。
7. **组件测试未进入默认 CI**：`RuntimeActivityTimeline.test.tsx` 需要纳入 `vitest.config.ts` 的 include。
8. **尚未完成本轮完整 GUI 回归**：需要真实启动 Electron 验证普通问答、首轮建会话、继续会话、文件读写、命令失败、Gateway 断开、模型长等待和多工具任务。
9. **后续提交需拆分无关改动**：当前工作区包含日志、开发脚本和编辑器设置，不能与即时反馈功能一起提交。

## 7. 建议另一个会话的接手顺序

1. 先执行 `git status --short` 和上述定向 `git diff`，不要重置工作区。
2. 先修正/纳入 `RuntimeActivityTimeline` 的正式测试入口。
3. 启动 Electron 做第 8 条所列 GUI 场景回归，并记录每个阶段是否来自真实事件。
4. 若继续做“思考内容展示”，从 OpenClaw Gateway 原始事件和 Provider 返回数据开始查，先确认是否有 reasoning delta，再决定 Adapter 与 Renderer 改动；不要在前端生成模拟思考内容。
5. 若继续做“网络断开立即提示”，复用现有 online/offline 和错误分类，不要把浏览器离线直接等同于服务端 run 已取消。

## 8. 简短交接摘要

目标：把发送后的三个点改为真实、可解释的执行状态。  
改动：新增 Runtime→Main→Preload→Redux→UI 活动事件链、阶段时间线、工具友好文案、中英文文案和安全裁剪。  
验证：状态逻辑 45 个测试通过，时间线组件 2 个测试通过，功能文件 ESLint 通过，Electron TypeScript 编译通过。  
遗留：没有思考正文流、无真实 MCP 连接事件、离线即时失败未贯通、组件测试未进入默认 CI、尚需完整 Electron GUI 回归。
