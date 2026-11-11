# 修复留痕：手动触发定时任务被频率闸压成静默——userInvoked 七层透传

**日期**：2026-11-10（现场取证 2026-11-09）
**分支**：feat/11-30-merge-2026-11-30
**现场**：客户机 NextWorkDev，job 955dccb3「娱乐新闻推荐」（诊断思路见会话内日志取证，
未导诊断包——main-2026-11-09.log + openclaw-8.1 sessions 已够闭环）

## 症状 → 根因

用户在界面手动点「立即执行」，任务 3~35 秒收场，界面上只有绿勾「已完成」和一句
「这个任务这一轮没有需要发送的内容，模型判断无需回复，已正常完成」。用户质疑
「手动执行为什么没返回」——手动点击确实真实执行过（15:40:26 `cron.run` RPC → run
c14a70a5；19:26:48 → run 8a2a11f2），**不是没跑，是模型回了 NO_REPLY**。

三层叠加的完整链：

1. 任务调度实际是 `*/15 * * * *`（每 15 分钟一轮），与「每天」语义不符，多余轮全靠
   NO_REPLY 安静掉；
2. 当天首轮（10:28）零 toolCalls 凭训练记忆编出 1641 字符「娱乐热点速递」——内容进了
   run history 的 summary；
3. 第二轮起近史注入块把「今天已发过」带给模型，FOOTER 第 5 条（`run-recent-history.runtime.ts`）
   明说「当历史里已有今天的产出、而任务要求每天一次时，直接只回复 NO_REPLY」→ 模型
   严格照办。**手动轮走同一条 isolated 链、注入同一份近史，没有任何特权**。

判词签名：引擎日志 `treated an empty unattended cron run as a silent completion` +
`final message=non-record:undefined`；客户端文案 `coworkErrorCronSilentCompletion`。

## 用户拍板

「他只要手动触发，属于测试的动作，应该按照当前时间，不管规则，直接触发一次，才合理。」

## 修复（引擎侧，userInvoked 七层透传 + 两处 prompt）

传递链（全部落地，tsgo 我方改动面零错）：

| 层 | 文件 | 改动 |
|---|---|---|
| RPC 入口 | `src/gateway/server-methods/cron.ts` | `cron.run` 打 `userInvoked: true`（**只这条路**，调度侧 force 直调不打） |
| 契约 | `src/cron/service-contract.ts` | `enqueueRun` opts 加字段 |
| 手动 run | `src/cron/service/ops-run-preparation.ts` | `ManualRunOptions`/`PreparedManualRun` 加字段 |
| 执行 | `src/cron/service/ops-run.ts` | `enqueueRun` 透传 + `executeJobCoreWithTimeout` 带标记 |
| 核心 | `timer-job-runner.ts`（两处 coreOptions）/ `timer-execution-timeout.ts` | opts 透传 |
| 分发 | `timer-execution.ts` → `state.ts` 签名 → `server-cron.ts` 实现 | `runIsolatedAgentJob` 带标记 |
| isolated | `run.ts` → `run-prepare-runtime.ts`（`RunCronAgentTurnParams`） | `{...params}` 展开自动到位 |

prompt 两处（`run.ts:111` 的整体展开让 `input.userInvoked` 直接可用）：

1. **近史 FOOTER 手动版**（`run-recent-history.runtime.ts`）：`RECENT_RUN_FOOTER_MANUAL`
   前 4 条查重规则逐字保留，第 5 条整条换成「本轮是用户手动触发的立即执行（测试运行），
   按当前时间实际运行一次……即使历史里已有今天的产出，也要照常完成本轮任务并交付结果」。
   **刻意整条替换而不是追加豁免句**：两条语义相反的规则并排只会让模型自己挑，挑中哪条
   全看运气。
2. **无人值守前言**（`run-prepare-runtime.ts` 的 `appendCronUnattendedRunPreamble`）：
   手动轮追加「必须按当前时间实际执行任务并给出结果，不要回复 NO_REPLY」——core 首句
   的「没有需要做的事就回 NO_REPLY」在手动轮同样要解除，两处必须同步，单换 FOOTER
   挡不住前言这句。

## patch 落地（三件套缺一不可，本轮覆盖前两件）

1. **源码 TS**：上表 13 个文件（`openclaw/src/`）
2. **patch**：`scripts/patches/v2026.8.1/zz-openclaw-cron-manual-run-test-override-20261110.patch`
   —— 动的是 recent-run-* / unattended-* / workspace-memory-inject /
   skill-history-scan-cron 已动过的同一批文件，**必须排在其后**（应用器按文件名
   字母序），`zz-` 前缀落位；正反向 `git apply --check` 双验证通过；已登记
   `v20260801UpgradeDecisions.test.ts` 的 RETAINED_PATCHES（25/25 绿）+ README 留痕
3. **vendor 运行态热修**：**本轮不做**——minified bundle 手工改不动七层函数签名，
   透传类改动只能重建（`openclaw:runtime:*`，需关 dev）。发版窗口重建。

## 验证

- `run-recent-history.runtime.test.ts` 8/8 绿（普通轮 FOOTER 文本锁原样通过——手动版
  是新增串，不动既有断言）
- `run.message-tool-policy.test.ts` 59/59 绿（前言文本锁：`userInvokedLine` 只在
  opts.userInvoked 时拼接，默认行为逐字不变）
- tsgo：我方 13 文件零错；仓内另有 7 条既有红基线（failure-notification-text、
  timer-scheduler、runWithGatewayIndependentRootWorkContinuation 签名等，stash 对照
  确认 HEAD 即红，非本次引入）
- patch 清单登记测试 25/25 绿

## 别改回去

- **`cron.run` RPC 是唯一打标点**：fireOnExit / stream 恢复也用 `mode:"force"`
  直调 service 层 `run()`，那不是用户发起的——把标记下沉到 `run()` 签名默认值会把
  恢复轮也变成「必须交付」，静默省流就废了。
- **FOOTER 手动版第 5 条必须整条替换**（见上）；前 4 条查重规则手动轮照常生效——
  测试动作不等于允许重复发同一条新闻。
- **前言追加句与 FOOTER 换条必须同步**：只改一处，另一处的「NO_REPLY」出口还开着。

## 本轮没有覆盖

- **vendor 重建**：透传改动无法热修，dev 运行态要看到效果须跑 `openclaw:runtime:*`
  重建 + 重启引擎（重建前关 dev，见既有坑）。发版窗口处理。
- **任务本身的调度配置**：该 job 仍是 `10 * * * *`（用户 19:26 自己改过一次），
  「每天」语义与频率的错配属于任务定义问题，产品级表单校验未立项。
- **websearch 能力**：模型拿不到真实热点（全程零工具调用、首轮凭记忆编造）——
  本次只修「手动触发必产出」，联网查证是另一件事。
- 仓内 7 条既有 tsgo 红基线（别的会话的未收尾改动），不在本次范围。
