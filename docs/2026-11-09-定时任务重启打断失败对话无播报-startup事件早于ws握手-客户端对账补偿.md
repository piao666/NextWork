# 2026-11-09 定时任务重启打断的那轮失败：详情页看得到、对话里一个字没有 —— 客户端对账补偿（方案 A）

## 现象（fengyan Mac 测试机，任务「科技早报」job 4c19dcba，诊断包 定时 科技早报-4c19dcba-20261109-134138.zip）

- 详情页：失败，文案「本次定时任务运行失败：这一轮没有跑完，也没有任何结果。常见原因是运行过程中应用退出或被重启」，已连续失败 2 次（上次 09:47）；
- 同一任务的会话流里：**没有任何对应报错**。上一条可见内容还是 11/6 19:02 成功轮的产出（11/6 19:07 那轮失败同样没吭声，是同一缺口的前一次发作）；
- 用户追问两点：「测试问这个定时任务报错，对话里面怎么没对应显示」「这种报错，这个页面不展示报错信息么」。

## 根因：失败事件的发出时刻早于 ws 握手 0.85 秒，跨进程重启必丢

时间线（诊断包三方日志对齐）：

| 时刻 | 事件 | 来源 |
|---|---|---|
| 09:45:17 | 应用启动 | app 日志 |
| 09:47:41 | run 起飞（补跑 09:05 错过的轮），`runningAtMs=1794188861210` | gateway 日志 |
| 09:47:46 | 用户退出应用：`runAppCleanupAndExit` → gateway SIGTERM 硬杀在跑 run（零产出），会话置回 idle，`cronRunsInFlight`（内存 Map）清空 | app 日志 5145-5210 |
| 11:37:18.633 | 引擎重启后 startup repair：`markInterruptedStartupRun` 把 job.state 标 error（`lastError='cron: job interrupted by gateway restart'`，`lastRunAtMs` 写 run **起飞**时刻）+ `emitInterruptedRun` 发 `finished+error` 事件 | openclaw runtime 日志 2063（openclaw/src/cron/service/startup-run-repair.ts:41、ops-lifecycle.ts:28） |
| 11:37:19.486 | 客户端 ws 握手成功 | app 日志 7833 |
| 11:37:19.55 | cron.list 拉到失败态（详情页/运行历史从此看得到） | app 日志 |

关键事实：**事件走推送（握手前 0.85s 发出、无重放，必丢）；job.state 走拉取（cron.list 随时拉得到）**。所以「详情页有、对话里没有」不是渲染 bug，是两条数据通道一活一死。

会话侧三条播报链全不触发的逐一排除：

1. `surfaceCronRunFailureMessage`：依赖 cron 终态事件 —— 事件已丢；
2. `surfaceDroppedCronRunNotice`：是 stale-running 兜底（会话还挂着 running 才触发）—— 退出流程已把会话置回 idle、`cronRunsInFlight` 清空，判据不命中；
3. CronJobService 评估链（auto-retry 系列）：只做重试决策，不落会话消息；且首轮 poll 对 error **刻意不重放**（既有取舍），跳变分支也观察不到（启动后 state 没再变过）。

## 修法（用户拍板「A」）：客户端对账补偿，轮询侧发现 → adapter 侧补落条

拉得到的那条数据（job.state）就是对账依据：轮询观察到 `CronRunInterruptedByRestart` 失败时，交钩子去会话里查「报过没有」，没报过才补。

### 触发侧：cronJobService.ts（+ manager 镜像 + main.ts 装配）

- 新 deps 钩子 `onInterruptedRunUnsurfaced({ jobId, lastRunAtMs })`；
- `maybeReconcileInterruptedRun`：只认 `CronRunInterruptedByRestart` 一个 key（与 1107 拍板的 `RESTART_WINDOW_ERROR_KEYS` 口径一致）；`lastRunAtMs` 必须是数值（startup repair 恒写 run 起飞时刻）；钩子抛错吞掉不炸穿 pollOnce；
- 两个触点：
  - **跳变分支**（状态 hash 变化、`previousHash !== undefined`）：兜「本进程活着但 ws 短暂断开时引擎热重启」的丢事件形态；
  - **首轮分支唯一例外**（`previousHash === undefined` 且 error）：跨进程重启（1109 主路径）正是这种形态 —— 其余 error 维持「首轮不重放」的既有取舍不动。
- `cronJobServiceManager.ts` 镜像接口同名字段 + 构造透传（该层纪律：新钩子两边接口都加）；`main.ts` 装配处接到 `openClawRuntimeAdapter.reconcileUnsurfacedInterruptedCronRun`。

### 落条侧：openclawRuntimeAdapter.ts 新公开方法 `reconcileUnsurfacedInterruptedCronRun(jobId, lastRunAtMs)`

五层幂等闸，任何一层命中静默返回（**宁可不补也不能重报/谎报**）：

1. jobId 找不到现存本地会话（IM 播报任务、会话已回收）—— 不建会话；
2. 会话 status === 'running' —— 可能有新一轮在跑或失败挂在自愈窗口，别抢答；
3. `[lastRunAtMs-5s, +60s]` 窗口反查不到该轮唤醒消息 —— 无法归属 job/run（运行历史仍有失败行，只是不落会话条）；
4. 已报过：进程内 `surfacedCronFailureRuns` 互斥闸（同 runId）+ kv `droppedRunLedger`（跨进程，`surfaceDroppedCronRunNotice` 落条时写）；
5. 唤醒消息之后已有错误 system 条（事件其实收到了，走的是 `surfaceCronRunFailureMessage`）或 assistant 非空正文（run 被杀前已吐过字 —— `CronRunNoResult` 的「也没有任何结果」会成谎话，半截产出本身就在讲「跑到一半没了」）。

全过后：`updateSession({status:'error'})` + `emitSessionStatus('error')` + `surfaceDroppedCronRunNotice(sessionId, lastRunAtMs)`（复用 1107 的 CronRunNoResult 统一口径、cronJobId 归属、kv 台账）+ `notifySessionsChanged`。

支持方法：`coworkStore.getSessionMessagesFrom(sessionId, fromMs)`（时间戳过滤的窗口读，读不了返回 null 不炸）。

## 验证

- `npx tsc --project electron-tsconfig.json --noEmit`：无输出；
- `npx vitest run src/scheduledTask/cronJobService.test.ts`：108 全绿（新增 describe「1109 重启后丢播报对账」5 用例：首轮主路径触发、跳变分支触发、别的 error 不重放、lastRunAtMs 缺失不交钩子、钩子抛错不炸穿轮询）；
- `npx vitest run src/main/libs/agentEngine/openclawRuntimeAdapter.test.ts`：400 全绿（新增 8 用例：五层闸全过 happy path + 幂等重调、running 跳过、无会话跳过、窗口反查不到跳过、kv 台账已记录跳过、已有错误条跳过、半截产出跳过、空串产出不拦）。

## 本轮没有覆盖

- 引擎侧不改：`emitInterruptedRun` 不加重放/延迟广播（方案 B 被否）；
- 「已连续失败 2 次」的另一次（11/6 19:07 轮）属于历史既成 —— 修复只保证今后的轮次补播，不回溯补旧失败；
- 「连续失败 2 次」计数与推送去唤醒（`cron-wake-dedup-must-read-system-tail-1107`）那条链无关，未动；
- IM 播报型任务（无本地会话，第 ① 层静默跳过）的补偿属于 IM 渠道侧诉求，本轮不做。
