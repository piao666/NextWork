# 2026-10-28 首次调用子 Agent 被 requireAgentId 拒掉 —— 修复留痕与判据索引

来源：客户端诊断包 `调用你的三个子Agent (word Excel PPT)帮我同时做三件事 1上-2a2fc236-20261023-160750.zip`
（本地解压在 `D:/tmp/diag-2a2fc236`）。

## 症状

用户一句话要求主 Agent 并行派三个子 Agent（Word / PPT / Excel）。右侧「子任务」面板第一次出现
三条红点，分组标题裸出英文 key `subagentPanelFailed`；主会话时间线出现「子 Agent 执行异常，主任务
正在继续…」。随后模型自己纠正、带 `agentId` 重发，三份交付物全部落盘成功 —— 用户看到的失败是第一次
的残影。

## 判据串

**这个症状不读 UI、不读文案，读三个文件：**

1. `app/subagent-runs.jsonl` 前几行 —— `status: "error"` 且
   `agent_id` 是**配置里不存在的名字**（本次为 `word-report` / `ppt-outline` / `excel-table`），
   同时 `session_key: null`、`child_cowork_session_id: null`、`messages_persisted: 0`，
   `created_at` 与 `ended_at` 相差 **< 100ms**。
2. `engine/transcript-events.jsonl` 里对应 toolResult：

   ```json
   {"status": "forbidden", "error": "sessions_spawn requires explicit agentId when requireAgentId is configured. Provide an allowed configured agentId."}
   ```

3. `app/logs/main-*.log` 同一时刻：

   ```
   [SubagentTracker] committed spawn result: <runId> error sessions_spawn requires explicit agentId when requireAgentId is configured...
   ```

**`status: "forbidden"` 是这个根因的唯一指纹。** 别按「子 Agent 报错」这个 UI 文案去猜别的原因
（模型崩了、spawn EPERM、网关挂掉），那些的 run 都有 `session_key` 且 `ended_at` 是分钟级。

## 根因

两条各自独立、叠在一起才是这个现象：

1. **提示词没要求传 `agentId`**。用户给主 Agent 勾了协作 Agent，
   `buildSubagentConfig`（`src/main/libs/openclawAgentModels.ts:110` 附近）就会在引擎配置里写
   `allowAgents: [selfId, ...]` + `requireAgentId: true`。而
   `MANAGED_SUBAGENT_DELEGATION_PROMPT`（`src/main/libs/openclawConfigSync.ts`）通篇只说「设
   `label` 方便映射回计划」，从没要求 `sessions_spawn` 必须带 `agentId`，也没说 `label` /
   `taskName` 不能顶替它 ⇒ 模型第一次用自编的 `taskName` 当身份并发 spawn，三条全被引擎拒。
2. **forbidden 被记成 `error` 并立即终结**。`commitSpawnResult`
   （`src/main/libs/agentEngine/subagent/tracker.ts:438` 起）的判据是
   `status === 'accepted' && childSessionKey`，非 accepted 一律 `status: 'error'` + 立刻写
   `endedAt`。这条行为在 `tracker.test.ts:364` 有已固化用例，是**有意的当前口径**，不要顺手推翻。

渲染侧：`SubagentPanelContent.tsx:267` 按 `status === 'error'` 分进 `grouped.error` ⇒ 红点 +
「失败」分组；`RuntimeActivityTimeline.tsx:135` 读 `coworkActivitySubagentFailedContinuing`
（`i18n.ts` 里那句中英双语的提示）。

## 落点

| # | 改动 | 文件 |
|---|---|---|
| 1 | 补 `subagentPanelCompleted` / `subagentPanelFailed` 中英文 key（原本两个都不存在，`t()` 回落成 key 原文，所以分组标题裸出英文） | `src/renderer/services/i18n.ts`（中文侧紧随 `subagentPanelRunning`，英文侧同位置） |
| 2 | 托管提示词新增一条硬约束：每次 `sessions_spawn` 都必须传 `agentId`，id 取自 `agents_list`，首轮 spawn 前先查一次；`label` / `taskName` 是展示名，不能当 id | `src/main/libs/openclawConfigSync.ts` 的 `MANAGED_SUBAGENT_DELEGATION_PROMPT` |

两个 i18n key 是纯 bug 修复：原来中文界面「已完成」和「失败」两个分组标题都会裸出英文 key，
只是「失败」这次走到了、被截图看到。

## 为什么不要改回去

- **不要为了让 forbidden 不显示红点就把它改成 `running` 或直接丢弃**。子任务面板如实反映
  「这次 spawn 没起来」是对的；把它藏起来会让人以为三次都正常，反而更难查。
- **不要把 `agentId` 从 `requireAgentId: true` 降级**。这个开关是用户勾协作 Agent 的语义产物，
  放开等于允许模型随便点名不存在的 agent。
- **`MANAGED_SUBAGENT_DELEGATION_PROMPT` 有 20,000 字符的 AGENTS.md 硬预算**
  （`openclawConfigSync.runtime.test.ts` 断言）。新加那句已经按最紧的写法落，再加内容前先跑那条
  用例，别把预算撑爆。

## 本轮没有覆盖

- **forbidden 与「真跑挂」在展示层未区分**。两者都进「失败」分组、都会触发时间线那句
  「子 Agent 执行异常」。把 forbidden 单独标一个不显红点的状态需要动 `tracker.ts` 的
  `commitSpawnResult` 和 `tracker.test.ts:364` 那条已固化用例，改动面明显大于提示词修复，
  本轮按建议先不动 —— 若后续 forbid 类失败仍频繁出现，再评估。
- **提示词修复的实效未真机验证**。这次改的是托管节，模型是否真的每次都先 `agents_list` 再
  spawn，需要下一次 >3 子 Agent 的实测确认；判据是 `subagent-runs.jsonl` 里不再出现
  `status: "error"` + 自编 agent_id 的行。
- **三条失败 run 仍留在 `subagent_runs` 表里**。历史数据不做清理，重开会话仍会看到旧红点。
