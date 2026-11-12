# 定时任务周报「拿不到数据」——cron 轮读不到 agent workspace 每日记录

> 2026-11-07 · 现场：诊断包 `周报.zip`（session `171434c3…`，job `e5d6e1bc…`，run `c2351ebb…`，2026-11-06 18:00:01→18:01:23）
> 关联：[2026-11-07-定时任务跳过-预检死线被饿死-引擎侧治本.md](2026-11-07-定时任务跳过-预检死线被饿死-引擎侧治本.md)、[2026-11-06-定时任务跳过无解释-本地预检判词失配-修复留痕.md](2026-11-06-定时任务跳过无解释-本地预检判词失配-修复留痕.md)
>
> 结论先行：**不是幻觉，也不是模型偷懒**。周报任务每次都在如实报告「系统内没有新增的每日工作日志」——它确实一份都读不到。两处结构缺陷叠加：读侧（cron 轮上下文里根本没有日记）与源侧（新 home 里的 memory 副本冻结在 2026-10-09）。

## 一、现场取证

### 1.1 界面与投递的表象

- 定时任务页：`周报草稿 / 成功 / 每周周五 18:00 / deepseek-v4-pro-0813 / 钉钉·群聊·0606002868215… / 上次运行 2026/11/6 18:00 成功 / 1m / 已投递`。
- 钉钉「小钉」18:01 投递的正文：「本周系统内仍没有新增的每日工作日志」。
- 引擎侧 `isError=false`、`outcome=completed`、`durationMs=82412`、投递成功 —— 绿标是**真的**，任务确实跑完了、也确实投出去了。

### 1.2 cron 轮的上下文是空的

诊断包 `engine/*.jsonl` 的 run `c2351ebb`：

```
[context-diag] pre-prompt messages=0 roleCounts=none historyTextChars=0
systemPromptChars=28395 promptChars=1717
```

- `messages=0` / `historyTextChars=0`：这是 isolated cron 轮，全新会话，**没有任何历史**。
- `promptChars=1717`：拼出来的 prompt 只有「任务指令 + 时间块 + 历轮回灌块 + 无人值守前言」。
- 对照：17:40 的主会话手动轮刚产出一份**完整周报**（msg 111，`inputTokens=53065`）——那份数据在 20 分钟后完全没进 cron 轮的上下文。

**撤回一处早期误判**：曾把 msg 112「四件套缺失」当成前言注入回归。查 `logs/app/main-2026-11-06.log:22920` 的 `[CronRunStatus] surfaced cron task message up front. … Chars 85.` 与 `surfaceCronRunTaskMessage` 源码后确认——msg 112 是 app 侧唤醒条，本来就不该带四件套；四件套由引擎拼在发给模型的 prompt 上，`promptChars=1717` 与之相符。该缺陷不成立。

### 1.3 cron 轮唯一的「历史」是它自己的失败结论

`run-recent-history.runtime.ts` 的回灌块，数据源是 run history 的 summary —— 即**本任务前几轮的回复全文**。前几轮全是「系统内没有新增日志」，于是本轮继承的正是这个结论。这是一个只会自我确认的闭环。

### 1.4 日记实际写在哪里

| 位置 | 最后内容 | mtime |
|---|---|---|
| `openclaw/state/workspace-main/memory/`（老 home） | 每日日志实际写在这里 | 持续更新 |
| `openclaw-8.1/state/workspace-main/memory/`（新 home，引擎 `workspaceDir` / 会话 cwd / `ensureAgentWorkspace` 的返回） | `2026-10-08.md`、`2026-10-09.md` | 2026-10-09 18:19 |

**两套 workspace home 并存**。模型按历史会话惯性拼出老 home 的绝对路径去读/写；引擎给它的 `workspaceDir` 是新 home，里面那份副本冻结在接管那一刻。

### 1.5 分叉是怎么形成的

`openclawLegacyHomeAdoption.ts` 里：

```js
// copyTree
if (fs.existsSync(dst)) continue;          // 目标已存在就跳过，从不更新
// adoptLegacyOpenClawHome
if (fs.existsSync(markerPath)) return;      // 见到 marker 就整体 return
```

adoption 只在首次启动跑一次，之后 marker 短路。老 home 后来继续写下的日记**永远不会**到新 home。

## 二、根因（两条独立链）

1. **读侧：cron isolated 轮拿不到 workspace 日记。**
   引擎的 startup memory 回灌（`auto-reply/reply/startup-context.ts` 的 `buildSessionStartupContextPrelude`）只挂在「主会话 bare reset」那条链上（`get-reply-run-context.ts:348-352` 的 `startupContextPrelude`）。cron 走的是 `cron/isolated-agent/run-prepare.ts` **自己拼的 prompt** —— 两条链互不相交。所以周报任务在任何一轮 cron 里都看不到 `<workspaceDir>/memory/*.md`，只能自己去 `exec` 翻目录；一旦翻错 home，结论必然是「没有数据」。

2. **源侧：新 home 的 memory 副本冻结。**
   见 1.5。即使模型翻对了新 home，读到的也是 2026-10-09 截止的那一份。

两条链叠加 = 每周都「拿不到数据」、每周都报成功、每周都投递。10-09 / 10-16 / 10-23 / 10-30 / 11-06 同一口径。

## 三、修法

### 3.1 P0-A 引擎侧：isolated cron 轮注入 workspace 每日记录

新增 `openclaw/src/cron/isolated-agent/run-workspace-memory.runtime.ts`：

- 数据源与 startup-context 同根（`<workspaceDir>/memory`），**复用**它的边界读与裁剪函数，不重写。
- 窗口 `WORKSPACE_MEMORY_DAYS = 14`（周报 7 天、月末复盘跨 10 天以上）、单文件 `1200` 字、整块 `6000` 字预算。
- 按日历日回退生成 stamps，`reverse()` 使最旧的在前 —— 模型按时间正序读「这一周发生了什么」更自然。
- 一个文件都读不到时返回 `undefined`，调用方原样跳过：**这是增益，不是运行前提**，读不到日记不能让任务跑不起来。
- 整体 `try/catch` 吞错。

`startup-context.ts` 三处加 `export`（`fitStartupMemoryBlock` / `readStartupMemoryFile` / `listStartupMemoryPathsByDate`），让 cron 路复用同一套边界读与块格式，而不是抄一份。三者中 `readStartupMemoryFile` 走 `openRootFile({ rootPath: workspaceDir, boundaryLabel: "workspace root" })` —— 越界读取被挡在 workspace 根内。

`run-prepare.ts` 在 `if (input.job.sessionTarget === "isolated")` 块内、历轮回灌之后追加注入；`run-prepare-runtime.ts` 加 lazy loader。

### 3.2 展示侧剥离

注入块是**给模型看的输入**，里面是用户日记原文，绝不能进聊天气泡。

新增 `src/common/cronWorkspaceMemory.ts`：锚固定中文长句（`以下内容由运行时从本工作区的每日记录（memory 目录）读取`），尾锚取 FOOTER 末句，兜底切到文末。失败方向与既有两处（`cronRecentRunHistory.ts` / `cronUnattendedPreamble.ts`）一致：**块头被改写时退回原样显示，尾锚失配时多剥一点**，绝不误删用户内容。

调用顺序是硬约束：本块排在历轮回灌块**之后**，所以必须**先剥本块再剥回灌块**（回灌块的文末兜底依赖「它是最后一节」）。已接进 `src/renderer/utils/userMessageDisplay.ts` 与 `src/renderer/components/scheduledTasks/utils.ts`。

### 3.3 P1 app 侧：老 home → 新 home 的 memory 增量同步

`openclawLegacyHomeAdoption.ts` 新增 `syncLegacyWorkspaceMemory` / `copyFilesMissingFrom` / `isMissingOrEmpty`：

- 枚举老 `state/workspace-*`（跳 symlink），对每个 `memory/` 子目录做「目标缺失或为空才复制」。
- **只增不改**：目标已有内容绝不覆盖，模块「从不覆盖」的性质保持；同一天两边都有内容时保留新 home 的，不去赌哪边更新。
- 老 home 只读。
- 排在 marker 检查**之前**，理由与 `removeCopiedRetiredWorkspaceStateFiles` 相同：需要它跑的正是那些已经带 marker 的 home。
- 复用 `isSkippedAssetEntry`，sync 不会重新引入 adoption 刻意留下的东西。

### 3.4 patch 与登记

- `scripts/patches/v2026.8.1/openclaw-cron-workspace-memory-inject.patch`（含 5 个文件：3 改 2 新增），纯 LF。
- `scripts/apply-openclaw-patches.cjs` 新增 `v20260801StrongPatchValidators['openclaw-cron-workspace-memory-inject.patch']`，4 个文件的内容级哨兵（含新测试文件的块头/末句逐字断言）。
- `v20260801UpgradeDecisions.test.ts` 的 `RETAINED_PATCHES` 已登记。

## 四、验证

| 项 | 结果 |
|---|---|
| `openclaw/src/cron/isolated-agent/run-workspace-memory.runtime.test.ts`（新增 9 条） | 9 passed — 读目录/同日 slug 笔记/空目录返回 undefined/窗口过滤 + 5 条文案锁 |
| `src/common/cronWorkspaceMemory.test.ts`（新增 6 条） | 6 passed — 含「与回灌块同时存在时按先本块后回灌块顺序全部剥净」 |
| `src/main/libs/openclawLegacyHomeAdoption.test.ts` | 14 passed（含新增「接管后再写入老 home 的日记仍同步过来、且已有内容不被覆盖」） |
| `src/main/libs/openclawPatches/v20260801UpgradeDecisions.test.ts` | 25 passed（patch 集合相等 + 哨兵） |
| patch 纯净树正向 apply | `git archive HEAD:openclaw` → 新树 `git apply --ignore-whitespace` → 5 文件全部 `Applied cleanly` |
| patch 应用结果与工作树比对 | 5 文件逐字节相同（去 CR 后 md5 一致） |
| `npx tsc --noEmit -p tsconfig.json` / `-p electron-tsconfig.json` | 均零输出 |
| 引擎 `tsgo -p tsconfig.core.json` | 7 处红，**已用「临时还原到 HEAD 再跑一遍」对照确认改动前就在**（`failure-notification-text.ts` / `ops-run.ts` / `timer-scheduler.ts` / `server-startup-post-attach.ts` / `state-migrations.workspace-setup.ts` / `loader-runtime-load.ts` / `workshop/store.ts`），本轮 4 改 1 增文件零报错 |

## 五、本轮没覆盖的

- **P0-B（AGENTS.md 托管节：明确 memory 目录位置）未落盘。** 拟在 `openclawConfigSync.ts` 的 `syncAgentsMd` sections 里新增一段，说明「daily memory 位于引擎 workspace 根目录下的 `memory/`，由运行时决定，不要自己拼绝对路径」；同时收窄 `openclawRuntimeAdapter.ts:9852` 的 `The agent workspace is internal runtime storage; do not place user deliverables there.`。**两处都是提示词改动，按铁律须先给用户过目再落盘。** 且 P0-A + P1 已闭环本次事故，P0-B 属加固，可单独拍板。
- **P2-1：cron 轮 token 用量记账为 0。** msg 113 `usage.inputTokens=0, outputTokens=0`，与实际消耗不符。
- **P2-2：「本周无日志」不该报成功。** 目前任务如实说「没有数据」也照样绿标 + 投递，缺一道自证闸门（例如注入块为空且任务类型是汇总类时，改报 warning 或要求回复带缺失日期说明）。
- **vendor 重建与真机验证未做。** 引擎侧改动要进 `vendor/openclaw-runtime` 才生效（`scripts/build-openclaw-runtime.sh`，注意先关 dev）。测试机 1.1.1 装于 11-06 11:24:37，早于本轮全部改动 —— **必须重装新包**才能验证。
- **`openclaw/src/cron/isolated-agent` 分片全量跑仍有 4 条红，均为既有欠账。** `run.tools-allow.test.ts` 两条（`scheduledToolPolicy` 期望对象缺 `denyOutboundMessaging: true`）+ `run.diagnostic-events.test.ts` 两条（`usageEvents` 期望 1 条实得 0），来自 `c02d50ded`「cron「不投递」运行摘掉外发工具」改了 `run-executor.ts` 却漏改测试。已用「临时还原到 HEAD 再跑」对照，同样 4 failed / 25 passed，与本轮改动无关。另 `run-session-state.test.ts` 在 Windows 上收尾清理报 `EPERM`（临时目录句柄未释放），单跑同样复现，环境性。两笔都需另起一轮补。
