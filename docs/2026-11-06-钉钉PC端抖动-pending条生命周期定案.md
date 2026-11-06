# 2026-11-06 钉钉 PC 端整日抖动：pending 条 flag 永生定案（1105 修复的补刀）

## 现象（用户原话）

钉钉私聊电脑端界面频繁抖动闪烁，发出两遍指令、第一遍报错、第二遍正常回复；手机端无此现象。诊断包 `钉钉 私聊PC端问题和回复还闪.zip`（appVersion 1.1.1，与 1105 案同一会话 969d0d7b，客户机 TWT/NextWorkTest）。

## 与 1105 案的关系

1105 修复（59fb5b277，对齐认 cron 包装等价）**确实装上了**：release 包 `NextWork-Test-Setup-1.1.1-x64-20261105223853.exe` 构建于 11-05 22:38，晚于提交时刻（21:58）；客户机 11-06 09:37 安装、09:39 重启。但装完风暴照旧——**修复只治了「回灌条还在权威窗口内」的当下配对，没治 pending 条没有生命周期这件事**。

## 根因（证据链）

1. **风暴形态**：main-2026-11-06.log 里 09:39–10:38 共 361 次 `[Reconcile] full replace`、0 次 tail replace、0 次 already in sync，`alignIdx` 恒 -1，`local: 50 → auth: 37` 每 10 秒一轮 → `notifySessionsChanged` → renderer `reloadActive` 整段重拉。手机端不走本地渲染链，故无此现象。
2. **僵尸清单**：本地 50 条 user/assistant = 权威 37 条 + **13 条 pendingScheduledTaskRun 条**（11 条 11-05 遗留的 `[cron:…]` 正文混合态 + 2 条裸提示词，全部带 `openclawCronRunSessionKey`）。这些 run 早已 finished，回灌条滚出 50 条窗口后永远配不上 → 对齐点恒 -1。
3. **自持环**：每轮 full replace 后 `mergePendingScheduledTaskRunEntries` 把 13 条 pending **无条件全数插回** → 库稳定在 50 条 → 下一轮照样 -1。全仓库没有任何摘除 `pendingScheduledTaskRun` 标记的代码——**flag 一经写入就是永生的**，且每新增一个 IM 投递 run 就多一条，队列单调递增。
4. **flag 的传染路径**：mergePending 合并方向是 `auth.metadata + cover.metadata`，pending 的 flag 传染给权威条；`syncCronRunHistory` 的 `match=local` 分支把 runKey/entryIndex 写进 pending 却不摘 flag。两个出口都在生产僵尸。
5. **「两遍指令、第一遍报错」**：库里 15 条 system 错误条（7 条「这一轮没有跑完」+ 超时/网络/无回复），对应 job fa5805df / f21db32f 反复失败重试，每次落一条任务指令条 + 错误条；成功的轮次正常回复。表象与库吻合。

## 修复（本轮，客户端侧）

pending 条生命周期 = run 生命周期，三道防线：

| 防线 | 位置 | 行为 |
|---|---|---|
| 写入带锚 | `surfaceCronRunTaskMessage` | pending 写入时带 `openclawCronRunSessionKey`（run 级 key，`resolveOpenClawCronRunHistoryKey` 同一形态） |
| 收口摘锚 | `markCronSessionFinished` → `forgetActiveCronRun` | finished 事件按 runKey（或 jobId 前缀兜底）从 `activeCronRunsByRunKey` 摘除；stale 30 分钟兜底（`ACTIVE_CRON_RUN_STALE_MS`） |
| 插回收紧 | `mergePendingScheduledTaskRunEntries` 新增 `options.isRunActive` | missing 分支只插回「run 还在飞」的 pending；僵尸不插回，下一次 full replace 自然收敛 |

外加两处「消费即摘 flag」：
- mergePending 合并分支：带 runKey 的 pending 被权威回灌条消费后 flag 摘除（无 runKey 的旧条保留旧语义以维持幂等——runKey 幂等锚只认带 key 的条）。
- `syncCronRunHistory` `match=local` 分支：pending 匹配上权威条后 flag 摘除（下次走 `match=indexed`，不再依赖 pending 支路）。

**不传 options 时 mergePending 行为完全不变**——历史调用方与旧测试全部保持绿。

## 验证判据

- 单测：`openclawConversationReconciliation.test.ts` 21 个（含 5 个新增生命周期测试）、`openclawRuntimeAdapter.test.ts` 373 个、`openclawCronRunHistorySync/cronDeliveryTarget` 16 个全绿；`compile:electron` 通过。
- 实机（装新包后看 main 日志）：`[Reconcile] full replace` 归零、`already in sync` 占比回升；`flag=true` 的库条数收敛到 0；`alignIdx` 不再恒 -1。

## 本轮没有覆盖

- turn 收尾后 ~10s 的 completed↔running 横跳（`resolveChannelSessionNextStatus` 的 hasActiveRun 压过 rawStatus）——1105 已列为未覆盖项，维持。
- 12 条存量 `[cron:…]` 正文混合态不做正文迁移（收紧后整条收敛消失，不逐条修复文本）。
- finished 事件彻底丢失时靠 30 分钟 stale 兜底，期间该 run 的 pending 仍会被插回（风暴最多续 30 分钟，不再永生）。
