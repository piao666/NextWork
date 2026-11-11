# 子 agent 完成结果回传截断（主 agent 说 0 天）：根因、溯源、影响评估与修复方案

- **日期**：2026-11-11（诊断）／2026-11-11（成文，同日补影响评估与方案重排）
- **诊断来源**：`D:\Work\1111修改定时任务bug\主agent-7139d8d1-20261111-155440.zip`（下称"诊断包"，解压于 `_diag-7139d8d1`）
- **现场环境**：NextWorkTest 1.1.1（Windows）；主会话模型 `qwen3.6-plus`（session 级覆盖），子代理同模型；引擎 openclaw v2026.8.1（vendored，部署于 `AppData\Roaming\NextWorkTest\openclaw-8.1`）
- **用户报告**：同一问题，**子 agent 查询出 12 天超过 20 点下班，主 agent 最终答复 0 天**
- **关联文档**：[1111-定时任务子代理三bug-根因溯源与修复方案.md](./1111-定时任务子代理三bug-根因溯源与修复方案.md)——同日 15:11 的**首问会话**（d53675a8），三个 bug 全在自研 cowork 层；本文是 15:31 **重问会话**（7139d8d1），核心 bug 在**引擎上游层**。两份文档互补，合起来才是这个问题当天的全貌
- **分析产物**：`D:\Work\1111修改定时任务bug\_scripts\`（消息流解析、512 截断复现脚本、上游源码抓取）
- **结论可信度**：主因果链有代码行号 + 日志行号 + **逐字节复现验证**三重证据；上游溯源有 tag 级 byte-identical 比对 + 上游官方修复提交序列佐证；**影响评估经 3 个并行调研 agent 交叉验证**（引擎消费方与投递链路 / 上下文溢出与内存增长 / app 侧联动），关键结论均有 file:line 证据，未证实项单独标注

---

## 一、问题现象与时间线

**现象**：用户问"查 10 月份钉钉考勤，多少天打卡超过 20 点（次日凌晨算前一天）"。主 agent 委派子 agent 查询；子 agent 逐日查完 31 天并给出正确结论 **12 天**（含 10/13 次日凌晨 00:02:55 归前一天的处理）；主 agent 最终答复"**10 月份共有 0 天**"，且补充说明与它自己收到的部分数据自相矛盾。

**时间线（CST，2026-11-11，会话 7139d8d1）**：

```
15:31:04  用户提问
15:31-15:34  主 agent 自查 3 天（10/1、10/2 休息日；10/8 下班 19:27）后
            决定委派子 agent（当日刚接入的 MANAGED_SUBAGENT_DELEGATION_PROMPT 引导）
15:34:38.158  sessions_spawn「10月考勤查询」（childSessionKey
              agent:main:subagent:73691734-04e0-45d0-822c-73918aeb2f9c，runId c0c4683b）
15:34:51.783  sessions_yield，主 agent 挂起等待（spawn 接受注记告知：等完成事件，
              不要轮询）
15:35-15:37  子 agent 分 4 批（8+8+8+7）查完 31 天，产出完整最终报告
              （1857 字符：逐日表格 + "超过20点的天数：12天" + 12 条明细 + 次日规则备注）
15:37:47.333  子 agent run 状态 done
15:37:48.300  引擎 requester-settle-wake 注入唤醒消息：child result 被
              wrapPromptDataBlock(maxEscapedChars=512) 截断，断点恰在
              "| **10/9** | **工作日** | **20:"，后缀 [child result truncated]
15:37:50.363  主模型 thinking（明知截断）：
              "The result was truncated... 10/9 The line shows '20:'..."
15:37:58.614  主模型最终答复："10月份共有 0 天……10/9 及之后工作日：下班打卡时间均未超过20点"
              ——与它自己 thinking 里刚确认的 10/9 超 20 点自相矛盾，纯编造
```

**对照（首问会话为什么没踩坑）**：d53675a8（15:11）也走了 spawn+yield，settle-wake 同样截断，但恢复轮的模型读的是**三个落盘结果文件** + 自写脚本统计，绕开了注入文本——所以那单只报了消息重复等问题，没暴露截断。本会话模型完全依赖注入的完成事件，正面踩中。**两个会话，同一截断闸门，两种后果。**

> 备注：正确答案按用户规则是 12 天（子 agent 报告，含次日凌晨归前一天）。首问会话的 11 天是脚本只算当日 ≥20:00、漏了 10/13 次日规则，属模型行为问题，不在本文范围。

---

## 二、根因分析

### 2.1 截断机制：512 字符硬上限

**直接根因**：引擎把子 agent 完成结果注入父会话（settle-wake 消息）时，单个子结果被 `MAX_CHILD_COMPLETION_RESULT_CHARS = 512`（转义后字符）封顶。

代码定位（v2026.8.1 vendored 树，全部为上游原样代码，见溯源 3.1）：

- [openclaw/src/agents/subagents/announce/subagent-announce-output.ts:35](../openclaw/src/agents/subagents/announce/subagent-announce-output.ts#L35) — `const MAX_CHILD_COMPLETION_RESULT_CHARS = 512;`
- 同文件 [:407-416](../openclaw/src/agents/subagents/announce/subagent-announce-output.ts#L407-L416) `formatChildResultData()` → `wrapPromptDataBlock({ maxEscapedChars: 512, truncationMarker: "\n[child result truncated]" })`
- [openclaw/src/agents/sanitize-for-prompt.ts:50-84](../openclaw/src/agents/sanitize-for-prompt.ts#L50-L84) — `escapePromptDataPrefix` 逐字符转义（`<`→`&lt;` 占 4 字符）后按 512 封顶，只保留**前缀**，再拼截断标记

**复现验证（铁证）**：取子 agent 完整报告原文（app/subagent-messages.jsonl #74，1857 字符），用引擎同款算法模拟 512 截断，输出与引擎实际注入主会话的内容（engine/transcript-events.jsonl 第 56 行 settle-wake 消息）**逐字符一致（MATCH: True，均为 512 字符）**。结论段"12天"位于报告第 ~1300 字符处，永远到不了父会话。

### 2.2 为什么没有任何兜底（三个叠加缺陷）

1. **预算全链路最紧偏偏压在产品主路径上**。子结果从产生到送达父模型要过多个闸门，settle-wake 路径的 512/child 是其中最狠的一个：

   | 闸门 | 常量 | 位置（8.1 vendored） | 适用路径 |
   |---|---|---|---|
   | ① terminal reply 捕获 | 4 096 | [agent-run-terminal-reply.ts:5](../openclaw/src/agents/agent-run-terminal-reply.ts#L5) | 子回复进 registry 持久态前（>4k 的报告在源头就被砍） |
   | ② **settle-wake 单子结果** | **512** | [subagent-announce-output.ts:35](../openclaw/src/agents/subagents/announce/subagent-announce-output.ts#L35) | **本 bug：yield 等待路径注入** |
   | ③ 标题/status 字段 | 256 | 同文件 :36 | 每段头部 |
   | ④ settle-wake 聚合 | 4 096 | 同文件 :37 | 整批 findings 上限 |
   | ⑤ internal event 投影 | 6 000 | [internal-events.ts:44](../openclaw/src/agents/internal-events.ts#L44) | 未 yield 时的逐子完成事件 |
   | ⑥ steering 注入 | 6 000/条、24 000 合并 | [agent-steering-queue.ts:15-16](../openclaw/src/agents/agent-steering-queue.ts#L15-L16) | 父会话活跃时的注入路径 |
   | ⑦ sessions_history 每条文本 | 4 000 | [sessions-history-tool.ts:113](../openclaw/src/agents/tools/sessions-history-tool.ts#L113) | "补全兜底"工具自身也截断 |

   而产品引导的标准用法（当日接入的委派提示词）恰恰是 **spawn → yield → 等完成事件**——被截得最狠的那条路。512 是为"最多 8 个子共享 4096 聚合"场景定的下限：单子时聚合预算大量闲置，**结论型报告的结论永远在末尾、永远被砍**。

2. **前导指令只有催答，没有截断处置**。[subagent-announce.requester-settle-wake.ts:51-66](../openclaw/src/agents/subagents/announce/subagent-announce.requester-settle-wake.ts#L51-L66) 的唤醒前导逐字为：

   > `[Subagent Context] Every subagent spawned from this session has now settled — …`
   > `[Subagent Context] Do not keep waiting or call sessions_yield again for this batch; …`
   > `[Subagent Context] Review the completion results and send your consolidated final answer to the user now.`

   全链路检索确认：模型可见文本中**没有任何一句**告诉它 `[child result truncated]` 该怎么办（补查 / 如实说明 / 禁止作答）。同时 spawn 接受注记（[subagent-spawn-accepted-note.ts:9](../openclaw/src/agents/subagents/spawn/subagent-spawn-accepted-note.ts#L9)）明令 **"do NOT call sessions_list, sessions_history, exec sleep, or any polling tool … wait for runtime completion events"**——设计上把注入事件当唯一结果源，却把它截得最紧。

3. **App 提示词引用了不存在的工具**。[openclawConfigSync.ts:822](../src/main/libs/openclawConfigSync.ts#L822)（自研 MANAGED_SUBAGENT_DELEGATION_PROMPT）让模型 "Collect every child's terminal result (`sessions_resume` / `sessions_read`)"——这两个工具名在引擎里**不存在**（实际是 `sessions_history`）。模型即使想遵守"先收集完整结果再总结"也无从调用。

### 2.3 模型行为：明知截断仍编造

引擎转录（transcript-events.jsonl 第 57 行）保存了主模型对唤醒轮的完整回复：thinking 明说 "The result was truncated… The line shows '20:' which suggests the clock-out time was after 20:00"，text 却输出"0 天""10/9 及之后均未超过 20 点"。上下文仅 42k token（cacheWrite 42 539）——**不是上下文不够，是在催答指令 + 无处置指引下基于残缺数据的自信编造**，且与它自己刚确认的部分数据矛盾。修复必须治数据链（2.1/2.2），不能指望换模型解决。

### 2.4 附带 bug：消息库污染（与本文主 bug 独立，同会话可见）

轮末（15:37:58.8xx，~300ms 内）messages.jsonl 被追加 **48 行污染数据**（#93-#133：7 条重复 thinking、24 行整段历史重放、17 条全部堆在末尾的乱序 tool_result、1 条 THINK 误标 FINAL）。根因与首问会话的消息重复同源同型（历史同步去重的 30 条尾窗盲区 + turn 重建清空去重映射 + 轮边界扫描失效），**根因分析与修复方案已完整覆盖在关联文档的 2.4 节与 P0-2 中，本文不重复**。

---

## 三、起源溯源：原生 bug 还是开发积累？

**总判定（与会话 7139d8d1 相关的三个问题）：**

| 问题 | 来源 | 判据 |
|---|---|---|
| ① 结果回传截断（0 天 vs 12 天的直接根因） | **OpenClaw 上游 v2026.8.1 原生**，本地冻结在旧版 | 见 3.1/3.2 |
| ② App 提示词错误工具名 | **自研引入** | 见 3.3 |
| ③ 消息库污染 | **自研演化遗留**（关联文档 3.4 已详证） | cron 路径 11-01 修了、chat.final 路径没跟 |

与关联文档结论并不冲突：**首问会话（d53675a8）的三个 bug 全在自研层；重问会话（7139d8d1）的核心 bug 在上游层**。前者是"自研防御未跟上新工作流"，后者是"上游 bug 被我们冻结在 8.1"。

### 3.1 引擎侧：上游原生的完整证据链

1. **字节级一致**：本地 vendored `subagent-announce-output.ts`（23 571 bytes）与上游 `openclaw/openclaw` 仓库 **v2026.8.1 tag 的同一文件逐字节一致**（GitHub contents API 拉取比对，IDENTICAL）。512/4096 常量原封来自上游。
2. **本地从未触碰**：`scripts/patches/` 下**全部六个版本目录**（v2026.3.2 → v2026.8.1）没有任何补丁 diff 过 announce-output / terminal-reply / internal-events / steering-queue / sessions-history 或这些常量（v2026.8.1 目录仅 1 个文件名级命中，实为注释/导入提及，零行为改动）。本仓库 git 史中该文件仅随初始导入（`a5e239430`，2026-09-08）与两笔 chore（vendored 树并入 / shadow .js 清理）变动。
3. **上游作者指纹**：文件自带上游 issue 引用 `openclaw#125407`（[:342](../openclaw/src/agents/subagents/announce/subagent-announce-output.ts#L342) 及其测试文件），与全库其他上游编号（#75799、#114612 等）同族。
4. **上游官方已证伪该设计**：见 3.2。

### 3.2 上游自己的修复时间线（关键发现）

上游在 **我们冻结 8.1 之后五周起**，自己撞上了同一问题并整串重构修复：

| 日期 | PR | 内容 |
|---|---|---|
| **2026-10-14** | #172068 *fix(agents): large subagent completion batches overflow requester context* | **核心修复**：findings 聚合预算 4 096 → **160 000 字符**；水位分配（小结果先全量保住，剩余预算再分配）；极端多子时保住每个子的身份头 + 结果头部；省略尾巴给出 session keys 与自查指引 |
| 2026-10-23 | #181622 *collect complete swarm child answers…* | collector 子答案完整性 |
| 2026-10-24 | #182223 *keep child completion results verbatim for requesters* | 结果块改 verbatim 编码，防 OpenClaw 分隔符在结果内逃逸 |
| 2026-10-26 | #180451 *keep native child replies consistent in parent completion* | 子回复与父完成事件的渲染一致性 |
| 2026-10-28~31 | #185730 等 | 配套重构（registry 读写拆分、会话恢复） |

上游修复后的形态（`src/agents/subagents/announce/subagent-announce-result.ts`，上游 main）：

- `MAX_CHILD_COMPLETION_FINDINGS_CHARS = 160_000`（比 4096 放大 **39 倍**，也超过我们内部讨论的 64k 方案——与"现代模型上下文窗口已达 1M"的判断互相印证）
- `MIN_CHILD_COMPLETION_RESULT_CHARS = 64`，按水位动态分配
- **截断标记内嵌恢复指令和钥匙**：`[result truncated; sessions_history sessionKey=… (text fields truncated to 4,000 characters)]`——模型拿到标记就知道去哪、用什么工具补全，上限是多少
- 省略行给出 keys：`N additional child results omitted; [keys]. Inspect remaining children with the session tools available to you.`
- 结果来源改为 `readSubagentRunFinalAnswerUsing` 等从 transcript 直读，绕开捕获闸门 ① 的 4096 预截断（上游捕获常量未改，靠改读取路径解决）

**判定：本 bug 是"冻结在旧版上游"的原生 bug——上游用五周时间替我们确认了病灶并给出官方解法。**

### 3.3 App 侧：自研引入

[openclawConfigSync.ts:822](../src/main/libs/openclawConfigSync.ts#L822) 的 `sessions_resume` / `sessions_read` 是自研提交 **`df2565bb4`（2026-10-19，"同一工具失败反复重演时给运行中的 turn 注入一条 [system] 提示"）**在演化委派提示词时写错的工具名。纯自研积累，与上游无关。

---

## 四、影响范围与新 bug 风险评估（修复方案重排依据）

> 本章由三个并行调研交叉验证：引擎消费方与投递链路、上下文溢出与内存增长、app 侧联动。除单独标注"未证实"外，所有结论均有 file:line 证据。

### 4.1 变更面全景：改一个常量到底会碰到谁

| 拟改动 | 直接消费者 | 评估结论 |
|---|---|---|
| `buildChildCompletionFindings` 预算（announce-output.ts） | **仅 2 个生产调用点**：settle-wake（[requester-settle-wake.ts:373](../openclaw/src/agents/subagents/announce/subagent-announce.requester-settle-wake.ts#L373)，唯一"全文直达"路径）；普通 announce（[subagent-announce.ts:294](../openclaw/src/agents/subagents/announce/subagent-announce.ts#L294)，其 findings 进入 triggerMessage 时会被 internal-events 的 **6 000 字符投影重新截断**，[internal-events.ts:44](../openclaw/src/agents/internal-events.ts#L44)） | settle-wake 扩容立即生效；普通 announce 路径受 6000 二次截断维持现状（已是 512 的 12 倍，记入 Stage 2） |
| `AGENT_RUN_TERMINAL_REPLY_MAX_CHARS`（terminal-reply.ts） | 8 处消费者：registry sqlite 行（**3 份序列化副本**：terminalReply.text / resultText / delivery.payload，[subagent-registry-lifecycle-completion.ts:485-497](../openclaw/src/agents/subagents/registry/subagent-registry-lifecycle-completion.ts#L485-L497)、[subagent-registry-lifecycle-delivery.ts:505-539](../openclaw/src/agents/subagents/registry/subagent-registry-lifecycle-delivery.ts#L505-L539)）；agents_wait 工具结果（无自身截断，[agents-wait-tool.ts:64-82](../openclaw/src/agents/tools/agents-wait-tool.ts#L64-L82)，但受通用工具结果守卫 16k/32k/64k 压制，[tool-result-limits.ts:6-10](../openclaw/src/agents/tool-result-limits.ts#L6-L10)）；**cron 兜底拼接**（[cron/isolated-agent/subagent-followup.ts:53-83](../openclaw/src/agents/cron/isolated-agent/subagent-followup.ts#L53-L83)，取最近 4 个孙代结果拼接、**无拼接上限**）；活动摘要（自带 120/360 字符帽，无风险） | 磁盘/内存放大可忽略；**cron 兜底拼接无帽是唯一需要加防护的点**（外发渠道拒收风险），补丁中加一行拼接帽 |
| app 侧 | settle-wake 消息的 app 全链路 | **零接触**（见 4.5） |

### 4.2 投递链路核查：扩容消息不会被二次截断（已证实）

settle-wake 消息从组装到进入模型，逐段核验无长度限制：

1. `deliverSubagentAnnouncement` → `requireDirectDelivery: true` 只走 direct 分支（[subagent-announce-dispatch.ts:124-130](../openclaw/src/agents/subagents/announce/subagent-announce-dispatch.ts#L124-L130)），消息体原样透传；
2. gateway `agent` 方法 schema 仅要求非空字符串、**无 maxLength**（[packages/gateway-protocol/src/schema/agent.ts:291-292](../openclaw/packages/gateway-protocol/src/schema/agent.ts#L291-L292)）；进程内派发不走 WebSocket，即使走 WS 上限也是 25MB（[gateway/server-constants.ts:3](../openclaw/src/gateway/server-constants.ts#L3)）；
3. **steering 队列（6 000/条、24 000 合并）是另一条独立队列**——只装载"投递失败的挂起完成结果"（[agent-steering-queue.ts:182](../openclaw/src/agents/agent-steering-queue.ts#L182)），settle-wake 消息**不经过它**；
4. **cron 被代码级排除**：[requester-settle-wake.ts:251-258](../openclaw/src/agents/subagents/announce/subagent-announce.requester-settle-wake.ts#L251-L258) 对 cron 会话直接完结、不注入；`buildChildCompletionFindings` 无任何 cron 调用方；运行时旁证——同日 cron 会话（定时分享古诗）引擎转录里零命中 settle-wake 文本。

### 4.3 上下文溢出定量分析（防新 bug 的核心）

**舰队窗口实况（已用运行时数据核实）**：窗口由**后端平台模型表**下发（[main.ts:6334](../src/main/main.ts#L6334) `readFiniteNumber(model.contextWindow)` → serverModelMetadataCache → 引擎 models 配置，服务端值优先于静态目录）。本机运行时引擎配置（`AppData\Roaming\NextWorkTest\openclaw-8.1\state\openclaw.json`，与诊断同源测试后端）实测：**qwen3.7-max = 1M**（静态目录缺项已被数据库值覆盖，引擎 128k 兜底不触发）、doubao = 256k、qwen/deepseek/MiniMax 系 = 1M、**glm-5.1 = 202,752 —— 全舰队文本模型的真实窗口下限**。静态目录 [constants.ts](../src/shared/providers/constants.ts) 中 doubao 无 contextWindow 属静态兜底缺项（潜在不一致，见 R1 残余）。

**溢出后会发生什么（已证实）**：引擎有提交前 precheck（[preemptive-compaction.ts:24-27](../openclaw/src/agents/embedded-agent-runner/run/preemptive-compaction.ts#L24-L27)）先压缩后提交；若仍溢出，413 已被 app 补丁分类为 context_overflow → 压缩 ≤3 次 → 重试同轮 → surface blocked。**关键限制：compaction 的保留区必然包含当前轮注入消息本身**（[agent-core compaction.ts:440-492](../openclaw/packages/agent-core/src/harness/compaction/compaction.ts#L440-L492)，keepRecent ~20k token）——**注入消息自身超限时压缩救不回**，settle-wake 重试 2 次后耗尽（有界、无死循环、但唤醒失败）。app 侧行为：终态分类 retryable → 同模型重试 3 次 → 换模型 → 6 步预算耗尽 → 诚实终态 + "超出上下文"UI 文案（[coworkTurnRecovery.ts:420](../src/main/libs/agentEngine/coworkTurnRecovery.ts#L420)、[i18n.ts:2420-2421](../src/renderer/services/i18n.ts#L2420-L2421)）。

**结论与对策**：纯字符预算在 CJK 下有放大风险（96k CJK 字符 ≈ 96k token，在 202k 下限模型上叠加系统提示与历史仍有贴线风险）。**引擎自带 CJK 感知估算器**（[packages/normalization-core 的 cjk-chars](../openclaw/packages/normalization-core/src/cjk-chars.ts)，与 precheck 同源口径：CJK 按字计、ASCII 按 4 字符/token）——**预算从"字符"改为"估算 token"即可数学上兜住**：48k 估算 token 的 findings 增量 + 系统提示最坏 ~51k + 历史 60k = 159k < 182k 预算线（glm-5.1：202,752 − 20k 储备），且再留 32k 输出额度（maxTokens 32,768）仍不超窗；256k+ 的模型余量更大。

### 4.4 内存 / 磁盘增长（可忽略）

- registry 为内存 Map + SQLite 双写（[subagent-registry-memory.ts:107](../openclaw/src/agents/subagents/registry/subagent-registry-memory.ts#L107)）：32k/child × 3 份序列化 ≈ 0.1-0.2MB/行，对照 10GB 会话存储预算（[store-maintenance.ts:30](../openclaw/src/config/sessions/store-maintenance.ts#L30)）与 100KB 冻结上限，量级可忽略；8 子全满 ≈ 0.5MB。
- agents_wait 的 LLM 暴露仍被 16k/32k/64k 工具结果守卫压住，不会把 32k 原文整段塞进上下文。
- chat.history 单条 128KB 字节闸（[chat-history-budget.ts:5](../openclaw/src/gateway/server-methods/chat-history-budget.ts#L5)）：32k 字符（CJK ~98KB UTF-8）**不触发**——这也是捕获上限选 32 768 而非 65 536 的原因（65k CJK ≈ 196KB 会触发，面板降级为占位符）。

### 4.5 App 侧联动（零接触已证实）

**settle-wake 消息永远到不了 app 的库/渲染**，四层防护全部与消息大小无关：

1. 引擎 chat.history 显示投影按 provenance 丢弃该消息（[chat-display-projection.history.ts:236-267](../openclaw/src/gateway/chat-display-projection.history.ts#L236-L267)，kind=inter_session + sourceTool=subagent_announce 三重判据）；
2. app 落 user 消息仅 4 个入口（用户亲自发/goal 命令/城市闸/渠道会话回灌），托管 cowork 会话直接跳过引擎对账（[openclawRuntimeAdapter.ts:20556-20560](../src/main/libs/agentEngine/openclawRuntimeAdapter.ts#L20556-L20560)）；
3. chat 事件流只携带 assistant 产物，注入消息不在其中；
4. 子代理面板只读 child 会话历史。唯一能读到全文的是用户主动导出的诊断包（64MB/artifact 上限，[engineEvidence.ts:264-277](../src/main/sessionDiagnostics/engineEvidence.ts#L264-L277)）。

其余联动：面板传 maxChars=500 000（[chatHistoryMaxChars.ts:25](../src/main/libs/agentEngine/chatHistoryMaxChars.ts#L25)），32k 正文全链路无断点；胶囊/turn 恢复/蒸馏只读本地库且处处硬截断；app 无任何基于消息尺寸的缓存键。

**P0-2（app 提示词）约束实测**：AGENTS.md 组装后 ~12 098 字符 / 20 000 上限，**余量 ~7 900**，加一句安全；需保绿测试仅 3 个（预算闸 [:3711](../src/main/libs/openclawConfigSync.runtime.test.ts#L3711)、agentId 钉子 [:3764-3773](../src/main/libs/openclawConfigSync.runtime.test.ts#L3764-L3773)、排除断言），**没有任何测试钉死 822 行原文**。一个连带发现：app 有 **4 处按 `sessions_resume`/`sessions_read` 工具名挂钩**的"收集即标 done"逻辑（[tracker.ts:179-193](../src/main/libs/agentEngine/subagent/tracker.ts#L179-L193)、[historyBackfill.ts:14-20](../src/main/libs/agentEngine/subagent/historyBackfill.ts#L14-L20)、adapter 三处）——B 修正后模型改调 `sessions_history`，这些匹配器不再触发，但子代理状态仍会经引擎 announce/终态事件收敛（收敛时点略变，语义不丢）。

### 4.6 风险登记表

| # | 风险 | 触发条件 | 缓解 | 残余 |
|---|---|---|---|---|
| R1 | 窗口下限模型（glm-5.1 202k / doubao 256k）被大 findings 顶穿 → 压缩救不回当前轮 → blocked + settle-wake 3 次耗尽 | 病理长输出 + 下限窗口模型 | **token 感知预算**（48k 增量 + 系统最坏 51k + 历史 60k = 159k < 182k 预算线，含 32k 输出额度不超窗） | 系统提示+历史本身超长的会话仍会溢出（既有行为）；**潜在不一致**：静态目录 doubao 无 contextWindow，若后端未来漏发该字段会退化到引擎 128k 兜底——建议 Stage 2 把静态目录缺项补齐（防御性，非本次范围） |
| R2 | settle-wake 重试向 transcript 追加多份大消息拷贝（≤3 份） | 派发超时/失败 | 全链路有界（3 次压缩/3 次唤醒/6 步 app 自愈）；timeout-ambiguous 补丁让歧义超时**不重试** | 拷贝份数未实测（未证实项，进观察清单） |
| R3 | cron 兜底回复超长被外发渠道拒收 | 无合成回复 + 4 个孙代大结果 | 补丁给拼接加 8 000 字符帽（一行） | 无 |
| R4 | app「收集即标 done」匹配器不再触发 | B 上线后模型改调 sessions_history | 状态仍经引擎事件收敛（已证实） | 收敛时点变化；matcher 补齐记 Stage 2 |
| R5 | 溢出重试口径矛盾（分类层"别重试" vs 自愈层 retryable）烧满 6 步 | 小窗模型溢出 | 既有行为，非本补丁引入 | 既有；进观察清单 |
| R6 | 测试红 | 补丁上线 | 3 个测试文件枚举更新（见 P0-1.4），fixture 按新预算成比例放大 | 无 |

### 4.7 负面清单（明确不动，控制变更面）

1. **internal-events 6 000 / steering 6 000+24 000 不动**——普通 announce 与活跃轮注入路径维持现状（已是 512 的 12 倍；上游对齐留 Stage 2/引擎升级）
2. **sessions_history 4 000 不动**——上游同样保留此值且在标记文案中如实声明
3. **不引入 env 配置开关**——跟随上游形态，减少分歧面
4. **不动 settle-wake 前导文案**——恢复指引内嵌在截断标记里，少改一个文件
5. **不移植 verbatim 编码与上游水位分配全套**——上游新算法与其 10 月重构系列深度耦合（transcript 直读、所有权检查、directive-tags），逐文件拷贝不可行；Stage 1 按 8.1 管线最小重实现
6. **app 侧 4 个 matcher 不动**（Stage 2 随语义确认再补）

---

## 五、修复方案（影响最小化重排版）

> 方案演化记录：初版自造动态预算（64k 字符）→ 用户方向"按 1M 上下文时代放大" → 溯源发现上游 #172068 官方修复（160k 字符 + 水位分配）拟回植 → 影响评估后改 **CJK 感知估算 token 制** → **运行时窗口核实后终版**：舰队下限为 glm-5.1 的 202,752（窗口全由后端数据库下发，qwen3.7-max 实际 1M、doubao 256k，128k 引擎兜底不触发），聚合预算定为 **48k 估算 token**——既覆盖 5 子 × 现实报告全量，又在下限窗口上留足 23k+ 余量；变更面收敛为 **1 个引擎文件主改 + 1 个常量 + 1 行 cron 拼接帽 + 3 个测试文件**；上游全套算法对齐挪入 Stage 2。按 AGENTS.md patch 政策走 version-scoped patch（`scripts/patches/v2026.8.1/`）。

### P0-1 引擎补丁（Stage 1）：`openclaw-subagent-completion-findings-budget-20261111.patch`

无现存补丁触碰目标文件、无叠加顺序要求。改动清单：

1. **A1（核心）[subagent-announce-output.ts](../openclaw/src/agents/subagents/announce/subagent-announce-output.ts)**：
   - 预算改 **token 制**：`MAX_CHILD_COMPLETION_FINDINGS_TOKENS = 48_000`（CJK 感知估算 token，替代 4 096 字符聚合）；单子预算 `clamp(聚合/n, 下限 1_000, 上限 24_000)` 估算 token，另受捕获 32 768 字符硬顶；字段 256 不变
   - 估算器用引擎现有 [cjk-chars](../openclaw/packages/normalization-core/src/cjk-chars.ts) 工具实现（~10 行 helper，与 precheck 同口径：CJK 1 字 ≈ 1 token、ASCII 4 字符 ≈ 1 token）
   - `formatChildResultData`：超预算时**头 60% + 尾 30% 保留**（结论在尾部）+ 显式中段标记；截断标记带恢复指引与钥匙：`[child result truncated; full reply: sessions_history sessionKey=<childKey> (text fields truncated to 4,000 characters)]`
   - 保留现有 render/整段丢弃逻辑作为聚合溢出兜底（新预算下按构造几乎不触发）
   - **效果**：本事故 1857 字符报告完整送达；单子 CJK ≤24k 字符 / ASCII ≤96k 字符全量（受捕获 32 768 字符硬顶时按头尾保留）；5 子 × 现实报告（~10k token/子）可全量装下；多子按预算均分
2. **A2（配套）[agent-run-terminal-reply.ts:5](../openclaw/src/agents/agent-run-terminal-reply.ts#L5)**：4 096 → **32 768**（选 32 768 而非 65 536 的原因：CJK 32k ≈ 98KB UTF-8，不触发 chat.history 128KB 字节闸，面板不降级——见 4.4）
3. **A3（防 R3）[subagent-followup.ts](../openclaw/src/agents/cron/isolated-agent/subagent-followup.ts)**：cron 兜底拼接加 8 000 字符帽（一行）
4. **A4 测试更新**：[subagent-announce-output.test.ts](../openclaw/src/agents/subagents/announce/subagent-announce-output.test.ts)（:550-684 系列按新预算成比例放大 fixture，不只改断言）；[subagent-announce-delivery.test.ts:1840-1868](../openclaw/src/agents/subagents/announce/subagent-announce-delivery.test.ts#L1840-L1868)（4096 断言改 32 768 或输入放大）；新增回归用例：settle-wake 大 findings 完整注入不被截断、截断标记含 sessionKey

### P0-2 App 提示词修正（自研 bug，直接改源码）

[openclawConfigSync.ts:822](../src/main/libs/openclawConfigSync.ts#L822)：工具名 `sessions_resume`/`sessions_read` → `sessions_history`；同一行内补截断纪律（见 `[child result truncated…]` 标记时先按 sessionKey 补全再总结，禁止凭残文作答）。**净增量 ≤200 字符，预算余量 7 900**；保绿 3 个测试（4.5 已列）。

### P0-3 登记、部署与观察

1. 补丁登记 `RETAINED_PATCHES`（[v20260801UpgradeDecisions.test.ts](../src/main/libs/openclawPatches/v20260801UpgradeDecisions.test.ts)，不登记集合相等测试直接红——4.5 已证实），附事故注释：会话 7139d8d1、子 12 天 → 主 0 天、上游 #172068 系 Stage 1 回植
2. `scripts/patches/v2026.8.1/README.md` 补一节（判据、上游对应 PR、负面清单 4.7）
3. **重建 runtime 并重启**（`scripts/build-openclaw-runtime.sh` / `run-build-openclaw-runtime.cjs`）——不能只热更新 renderer
4. **灰度顺序**：NextWorkTest 先行（事发环境即测试环境）→ 验收标准全绿 → 生产
5. **上线观察清单**（R1/R2/R5 的实证渠道）：
   - settle-wake findings 实际长度分布（诊断包 transcript-events 或引擎日志抽样）
   - 413/context_overflow 分类命中次数与 settle-wake 轮占比（app 侧已有分类埋点）
   - `requester settle wake attempts exhausted` 出现次数（唤醒失败信号）
   - cron 兜底回复长度 / 外发渠道拒收率
   - registry sqlite 行大小与会话存储增速
   - 子代理面板 32k 正文渲染抽查
   - 子结论 vs 主答复一致性抽检（本事故形态回归）

### Stage 2（延期项，随引擎升级 8.1 → 2026.11.x 整体对齐）

internal-events 6 000 与 steering 上限、sessions_history 4 000、verbatim 编码、上游水位分配全套与 transcript 直读、app 侧 4 个 matcher 补齐；引擎升级本身（100+ 补丁迁移）建议作为独立项目评估——届时本补丁整体退役对齐上游。消息库污染（2.4）按关联文档 P0-2 另行排期，与本补丁独立可并行。

### 验收标准

1. **复现场景回放**：子 agent 返回 1857 字符报告（本事故原数据）→ 父会话注入消息含完整"12 天"结论，无截断标记；主 agent 答复与子 agent 结论一致
2. 单子 CJK 24k / ASCII 96k 估算 token 内报告全量送达；超出时结论段（尾部）保留、截断标记含 `sessions_history sessionKey=…` 指引
3. 8 子 + 大结果：findings 估算 token ≤48 000 有界；无静默整子丢弃（丢弃行必带 keys 与省略说明）
4. 窗口下限模型（glm-5.1 202k / doubao 256k）下构造病理长输出场景：不出现唤醒耗尽，最坏走 413 → 压缩 → 诚实终态（有界）
5. 引擎既有 subagent-announce 测试 + 移植用例全绿；`ships exactly the reviewed patch set` 白名单测试绿；app 侧 openclawConfigSync 3 个测试绿
6. 重建 runtime 后实测 spawn → yield → settle 全流程，messages.jsonl 无新增污染行（关联文档 P0-2 未落地前以"不劣化"为界）

## 六、落地记录（2026-11-11 同日实施）

**P0-1/P0-2 已全部落地并通过验证，P0-3 的重建 runtime 待执行（见下）。**

| 项 | 状态 | 产物 |
|---|---|---|
| A1 findings token 预算 + 头尾保留 + sessionKey 标记 | ✅ | [subagent-announce-output.ts](../openclaw/src/agents/subagents/announce/subagent-announce-output.ts) |
| A2 捕获 4 096 → 32 768 | ✅ | [agent-run-terminal-reply.ts:5](../openclaw/src/agents/agent-run-terminal-reply.ts#L5) |
| A3 cron 拼接 8 000 帽（保最新丢最旧） | ✅ | [subagent-followup.ts](../openclaw/src/cron/isolated-agent/subagent-followup.ts) |
| A4 引擎测试（5 个重写 + 3 个新增回归） | ✅ | 新增回归：① 1857 字符事故报告全量送达无标记（findings 级）② 大报告头尾保留且含 sessionKey ③ **settle-wake 唤醒消息级**：yield 批量的单子报告结论完整注入 triggerMessage（顺带实证唤醒门禁——仅 yield 重臂批次唤醒，非 yield 的已投递单子有意跳过，即事故形态）。announce 目录 815/817、settle-wake 76/76（2 红为 storePath Windows 路径分隔符存量问题，stash 原树复验同样红）；`<` 密集 120k 收敛 ≤24k token。**自检补充（1111 晚）**：cron/isolated-agent 全套 239/710 失败经原树对照裁定为 100% 存量红基线（`buildCronWeekdayAnchor` 在 `run.runtime.js` mock 中缺导出，最大失败文件原树/补丁树均 57/59 逐字一致，与本补丁无关）；`tsgo:prod` 类型检查 0 新错（原树基线 7 错完全一致）；app 侧 openclawConfigSync 全文件 108/109（1 红为新配置键 vs 待重建旧 runtime 的存量问题，stash 复现） |
| B app 提示词修正 | ✅ | [openclawConfigSync.ts:822](../src/main/libs/openclawConfigSync.ts#L822)（`sessions_history` + 截断纪律一句）；delegation/预算 2 测试绿 |
| C 补丁登记 | ✅ | `scripts/patches/v2026.8.1/openclaw-subagent-completion-findings-budget-20261111.patch`（541 行，正反向 apply 双验证）；RETAINED_PATCHES 登记 + README 五段式条目；白名单测试 25/25；apply 脚本整体 exit 0 并正确识别"Already applied" |
| C 重建 runtime + 重启 | ⏳ 待执行 | `npm run openclaw:runtime:win-x64`（**先关闭 dev/测试应用**，验证=patchHash 变），之后 NextWorkTest 灰度回放验收标准 1-6 |

实施中发现并修复的一个实现层 bug：截断迭代缩放公式最初误用目标预算平方（`target²/measured`）而非当前分割预算比例（`current × target/measured`），导致转义膨胀场景临界不收敛（24 056 > 24 000）——修正后首测即全绿。该公式只影响补丁内新代码，不影响既有路径。

---

## 附：证据索引

- 诊断包：`D:\Work\1111修改定时任务bug\_diag-7139d8d1\`
  - 主会话 `messages.jsonl`（133 行；spawn=81-84，yield=87-88，最终答复=92，污染块=93-133）
  - 子代理 `app/subagent-messages.jsonl`（74 行；完整报告=#74，1857 字符）、`app/subagent-runs.jsonl`（spawn 15:34:38 / done 15:37:47）
  - 引擎转录 `engine/transcript-events.jsonl`（57 行；**settle-wake 注入含截断 child result=第 56 行**；主模型自相矛盾的回复=第 57 行）
  - 引擎轨迹 `engine/trajectory-events.jsonl`（14 行；唤醒轮 `context.compiled` 完整请求形态=第 10 行，含 51 190 字符系统提示与 42 539 token cacheWrite）
- 复现验证：`_scripts/verify_truncation.py` → `verify-truncation.txt`（模拟 512 截断与实际注入逐字符一致，MATCH: True）
- 上游比对：`_scripts/up-tag-8.1.ts`（v2026.8.1 tag 原文，与 vendored 23 571 bytes IDENTICAL）、`up-main-result.ts`（上游 main 新算法，160 000/64 常量与 sessionKey 标记）、`up-main-sanitize.ts`（上游 wrapPromptDataBlock 仅加法式新增 verbatim 选项）、上游提交序列（GitHub API：#172068 2026-10-14 → #180451 2026-10-26）
- 溯源提交：本仓库 `a5e239430`（2026-09-08 初始导入）、`df2565bb4`（2026-10-19 错误工具名）、`341588a8e`（2026-11-01 cron 半修）；补丁目录 v2026.3.2→v2026.8.1 对五个闸门文件 0 行为改动
- 影响评估：3 个并行调研（引擎消费方与投递链路 / 上下文溢出与内存增长 / app 侧联动）交叉验证，关键结论 file:line 见第四章各节；**舰队窗口取值经运行时核实**（`AppData\Roaming\NextWorkTest\openclaw-8.1\state\openclaw.json` 的 lobsterai-server 模型清单：qwen3.7-max=1M、doubao=256k、glm-5.1=202,752 下限），下发链路 [main.ts:6334](../src/main/main.ts#L6334) → [claudeSettings.ts:544](../src/main/libs/claudeSettings.ts#L544)，静态目录缺项仅为兜底不一致（R1 残余）
- 分析脚本：`_scripts/analyze.py`（消息流时间线）、`dump_events.py`（事件结构化导出）、`check_budget.py`（预算公式边界验证）
