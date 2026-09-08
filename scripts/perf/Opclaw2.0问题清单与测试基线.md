# NEXTWORK 任务执行链路问题清单与测试基线

> 文档性质：**客户端的同学执行/参考**。汇总当前 NEXTWORK（OpenClaw 引擎）+ 客户端的慢 / 性能 / 准确率问题，
> 并以此作为「是否换 OpenClaw 2.0 / 对标 WorkBuddy」的决策参考。
>
> ⚠️ **文档状态（2026-09-06）**：本文档原为 **v2026.6.1** 阶段的基线记录（2026-09-02），用作"是否换 2.0"的决策前置。
> 现 **OpenClaw 2.0（= v2026.8.1 品牌名）已接入并全链路跑通**，原 1–6 节保留为 v2026.6.1 历史基线供对照，
> **2.0 接入后的实测问题统计见 [第七节](#七openclaw-20v202681-接入问题现状统计2026-09-06)**。
> 原始报告：
> - 附着生产链路（修正后）：`reports/np-perf-2026-09-02T09-07-44-358Z.{md,json}`
> - headless 纯引擎基线（对照）：`reports/np-perf-2026-09-02T09-12-32-417Z.{md,json}`
> - 附着首轮（含事件去重前数据）：`reports/np-perf-2026-09-02T08-57-10-895Z.{md,json}`
> - **v2026.8.1（2.0）性能对标报告**：`reports/v2026.8.1-性能对标报告-对同事基线-2026-09-06.md`

时间：2026-09-02（v2026.6.1 基线）；2026-09-06 更新 2.0 接入情况。模型：客户端 config 中当前默认模型。

### 本阶段目标（三句话，对应领导关心的问题）

| # | 目标 | 本文档对应 |
| --- | --- | --- |
| 1 | 统计 NEXTWORK 目前存在哪些问题（慢 / 性能 / 准确率） | 第一节问题清单 + 第二节基线 |
| 2 | 若换 OpenClaw 2.0（已自带 harness，无需单独开发），是否性能对标 WorkBuddy | 第四节结论 + 第五节行动清单 |
| 3 | 不是全抄上游：部分借鉴 + 自己优化（尤其 harness 秒回效果） | 第四节「必须自己优化」的路径表 |

---

## 〇、背景（大白话版，给领导看）

**NEXTWORK 是什么**：一款桌面办公"数字员工"软件。用户像聊天一样给它发任务（"把这份表格按地区汇总"、"算一下 1 到 50 的和"），
它需要**理解任务 → 思考 → 必要时自己调工具（读文件/跑命令/上网）→ 返回结果**。这套链路由我们的自研 App（客户端）+
内置的 OpenClaw 引擎（大脑/执行调度）组成。本次测试的是这条链路每一段的耗时。

**"秒回"是什么意思**：用户发出任务后，理想情况像聊天工具一样**不到 1 秒就开始有内容**。
WorkBuddy（我们想对标的竞品）号称做到了这种即时响应。本次测试的目标之一就是量化我们离它差多远、差在哪。

**本文档能回答的三件事**：
1. 现在哪里慢、慢多少、为什么慢（每 1 秒花在了哪个环节）；
2. 如果换上家 openclaw 2.0 能不能自动变快；
3. 要想到达 WorkBuddy 的秒回，我们必须自己做什么。

---

## 一、问题清单（按严重度排序）

### 🔴 P0-1 工具调用链路长尾 + 模型 hang（最大瓶颈）

> **领导视角一句话**：用户让数字员工"算个求和/读个文件"这类**需要用工具完成的任务**，要等 **半分钟到 3 分钟**，
> 而且**每跑 2~3 次就有一次直接卡死没结果**。这是最伤用户口碑的问题。

**现象**：工具用例 L3-tool-sum（1..50 整数和，请模型用工具验证）三次运行 **34s / 57s / 180s(超时)**。
TTFB（首个文本）占到总耗时 80%+：前两次分别是 28.8s、51.6s——**模型在「决定调用工具」前就空转思考了 25~47 秒**。

| 运行 | 总耗时 | ack | lifecycleStart | 首个文本 | 工具 |
| --- | --- | --- | --- | --- | --- |
| L3 run1 | 34.2s | 48ms | 3.3s | **28.8s** | exec×1 |
| L3 run2 | 57.7s | 79ms | 2.9s | **51.6s** | exec×1 |
| L3 run3 | **180s(timeout)** | 117ms | 3.0s | 无(挂死) | 0 |

**非工具用例不受影响**：L1/L2 全部 <21s（TTFB 3.9~11s）。问题特定于**工具决策路径**。

**证据强调**：headless 纯引擎对照（无 App 参与）下 L3 照样 48s / 64s(hang) —— **排除客户端/环境因素，是引擎侧的模型循环 + 工具规划问题**。

**影响**：任何「先推理再用工具」的数字员工任务（文件读取、代码执行、联网）都会拖到几十秒，用户可直接感知为卡死。

**测试环境配置佐证**（`%APPDATA%\NextWorkDev\openclaw\state\openclaw.json`）：
- 默认模型 `lobsterai-server/deepseek-v4-flash-0731`（云端 deepseek，深度思考类模型——模型先做完整 reasoning 再有输出，工具场景 reasoning 阶段尤其长）；
- 工具配置宽松：仅 `tools.deny:["web_search"]`，exec / fetch 等工具全开，sandbox 关闭。模型有大量工具可选，且这类模型会在推理中反复权衡再调用，放大决策时长。

**建议排查**：
1. 引擎模型循环里「工具决策前的思考」用的哪段配置（`agents.defaults.*` 或工具参数注入）——是否是常规推理无约束、工具 schemas 过大；
2. 引擎 `chat.send` → 工具执行的持续链路，看 `agent:lifecycleStart` 后这么久才输出首文本的具体原因（LLM 首 token 大 / 工具清单每次全量注入）;
3. 见 P0-2 —— hang 的那个 run 与「重复事件推送」是否同源（都可能是代理/网关层事件复制或模型侧卡顿）。

**大白话解释**：这 25~47 秒不是"卡"，而是**模型在"想太多"**——当前配置让模型每次动手前都要**完整推理一遍再干活**（深度思考模式），
这个思考过程不显示给用户（界面一片空白），所以看起来像卡死。要变快：要么调低思考强度，要么让思考过程也能边想边显示出来。

<details>
<summary>给工程师看的源码级根因（点开）</summary>

① **可空窗 25~47s 的机制**：默认 `thinkingLevel:"medium"`（多次模型调用前先深度推理）。thinking 走 `thinking_delta`（openai-completions.ts:368-401），
被订阅层归入 reasoning 流（messages.ts:568-596），**不产生 assistant 可见文本**。模型"先想完再一起吐文本"时，就是——

```
lifecycleStart ──25~47s 无任何可见字符（深度推理 thinking_delta）──▶ 首段可见文本
```

② **工具列表每次模型调用全量注入**：`streamAssistantResponse` 每轮都携带 `tools: context.tools`（agent-loop.ts:408-410），无裁剪/缓存。
默认 embedded run 工具 ~25-30 个（base coding + shell + openclaw ~20 + 插件），schema token 量可观，每次请求参与预填充，放慢首 token。

③ **hang 最可能挂点**（`agent-loop.ts:427` provider 流 for-await 静默）> run-timeout 硬杀（attempt.ts:3426）> compaction 聚合等待 60s（attempt.ts:4547）> beforeToolCall hook。
本地 provider（baseUrl 回环）时 idle watchdog 被禁用（llm-idle-timeout.ts:192-199），真静默只能等 run timeout——180s 超时样本与 120s+ 兜底吻合但不完整。

④ **"完成但没内容"的解答**：当有 `before_agent_finalize` hook 时 `deferBlockReplyDelivery` 开启（subscribe.ts:191），
所有 assistant 文本 delta 被压进 deferred 队列，**直到 lifecycle end 前一次性全吐**——这就是 34-57s 时 UI 尾部才出内容的形态（也解释了为何文本不流式到达）。

⑤ **exec 工具本身不贵**：本地 child spawn 个位数 ms（bash-tools.exec-runtime.ts），首次调用才懒加载模块。工具结果回灌下一轮后、模型不再产出（token/loop）是另一嫌疑。

</details>

---

### 🔴 P0-2 网关工具事件重复推送（同一 toolCallId 推 2~4 次）

> **领导视角一句话**：数字员工明明**只调用了一次工具，系统却重复报告 2~4 次**，
> 导致界面上的操作记录、以及运维要看的**用量/成本数据全都对不上账**。

**现象**：一次 `exec` 调用，网关推送 `tool:result` **4 次**（同一 `toolCallId`），`tool:start` 也可能重复 3 次。

```
09:01:56.404 tool:start [exec] id=call_sudifn8i2
09:01:57.365 tool:result [exec] id=call_sudifn8i2
09:01:57.479 tool:result [exec] id=call_sudifn8i2
09:01:57.483 tool:result [exec] id=call_sudifn8i2
09:01:57.487 tool:result [exec] id=call_sudifn8i2   ← 同一调用，重复 4 次
```

**影响**：
- 客户端把重复事件当成多次工具调用（首轮报告里工具计成 4 次，实际 1 次）——**UI 上的工具执行足迹、token 统计、成本统计全部失真**；
- 消息客户端会渲染 4 条工具通知；
- 如果客户端对工具结果做幂等工作（如文件写入），重复推送可能造成重复副作用。

**建议**：客户端侧按 `toolCallId` 去重；引擎侧定位为何重推（可能是 runId/通道订阅重复注册）。

**实测范围**：两轮附着测试 + headless 纯引擎测试均复现（首轮报告工具计 4 次 vs 实际 1 次；headless/第二轮同样多次 result）。
**根因状态**：源码层看，`tool:start`/`tool:result` 由 embedded 订阅层按 runId/phase 广播（`embedded-agent-subscribe.handlers.ts`），
重复推送更像**网关事件分发/订阅注册重复**，而非模型侧。待打开网关 debug 日志确认唯一事实源单次发送后，再定位复制点。

---

### 🟠 P1-1 新建对话首次响应 ≥5s（用户实测，场景级）

> **领导视角一句话**：用户每**新开一个对话**，第一句话都要**干等 5 秒以上**才见字。
> 这是最频繁的操作，也是最直接的"卡不卡"感受来源——**秒回的首要打击面**。

**现象（用户实测）**：**每次新建一个对话，第一次回复的响应时间都在 5 秒以上**才出内容。
同一对话内的后续追问会快一些，但每一次新开会话都重新付出这个代价。

**测试数据对应**（本套脚本每个用例都用全新的 `sessionKey`，即天然还原「新建对话」场景）：

| 场景 | 首个字耗时（中位数） | 最慢一次 |
| --- | --- | --- |
| 通过 App（用户真实体感） | **8.56s** | 10.6s |
| 直连引擎（引擎自身能力） | 7.13s | — |
| 同一对话内追问 | 未测 —— 需补测 | — |

**根因构成**：首字延迟拆成两段——
1. 提交后 ~2~3.3s：**系统在"准备"**（建新对话的档案、查模型配置），这段还没叫模型干活；
2. 之后到首字 2~5s：**模型真正开始出第一个字**。

**影响**：新会话是最高频操作，5s+ 首字直接决定「卡不卡」的用户感知，是秒回目标的最大打击面。

<details>
<summary>给工程师看的源码级根因（点开）</summary>

1. `ack → lifecycleStart` 的 2~3.3s **不含任何 LLM 网络调用**——纯会话存储加载 + 回复分拣 + 内嵌 agent 启动/资源装配；
2. `lifecycleStart` = agent-core 的 `agent_start` 事件（agent-loop.ts:134），其后下一停留点就是 LLM 流式调用 → **lifecycleStart → 首文本 ≈ 模型首 token 延迟**；
3. **新会话独占的开销**（同 key 后续追问全部跳过）：
   - `initSessionState`：组装 session entry + **原子写 sessions.json**（temp+rename）+ **创建会话 JSONL 转写文件**（session-manager/open）；
   - `resolveSessionAuthProfileOverride`：新会话选中并**持久化 auth profile**；
   - `ensureSkillSnapshot` 首次建快照；`resourceLoader.reload()` 扫 settings/AGENTS.md/技能目录；
   - 懒加载模块（embedded-agent-runner / get-reply-run / agent-runner）**首个进程回合的 JIT**；
4. **可预热杠杆点**（秒回优化的下手处）：
   - models.json 预热（`discoverCachedAgentStores`，避免兜底全量模型发现联网写文件）；
   - boot 时预热懒加载模块 + `resourceLoader.reload()` + skill snapshot + auth store；
   - 新会话的非关键持久化（session store 写、auth persist、转写 append）后置到首 token 之后或并行；
   - HTTP/keep-alive 连接复用，剪掉 `lifecycle→首文本` 里的 TLS/DNS；
5. 源码有现成诊断 span（`gateway.chat_send.*` / `reply.*` / `<phase>.measureDiagnosticsTimelineSpan`）可精确分账，无需先优化即可先定位大头。

</details>

---

### 🟠 P1-2 出第一个字（首字时间）普遍偏慢——秒回最大的敌人

> **领导视角一句话**：就算是最简单的问答（不需要工具），**4~8 秒才出第一个字**。
> "秒回"要求 1 秒内见字，我们离达标还差一个数量级。

**现象**（headless 纯引擎，无客户端干扰；"TTFB"= 从发出任务到看到第一个字的用时）：

| 用例难度 | 首个字耗时（中位数） | 最慢一次 |
| --- | --- | --- |
| 极简单（数学/常识问答） | 4~5.6s | 6.4s |
| 简单（列 10 个城市） | 4.7~4.8s | 5s |
| 中等（多步推理） | 7.1~7.5s | — |
| 较难（写 500 字长文） | 11~12s | — |
| 需工具（求和并验证） | **47s** | 64s(hang) |

**结论**：单轮无工具问答尚且 4~5.6s 才出首字，`秒回` 远未达成。首字时间是用户等待感最强的指标。

**换 OpenClaw 2.0 能自动变快吗？—— 关键差距雷达**：
- **不能白得**：OpenClaw 2.0 自带的"快"是**打字指示器**（先显示"对方正在输入"）+ **草稿消息**（边生成边编辑预览）+ 工具进度提示——这些是**"看起来快"**的障眼法，真正让模型出第一个字的那几次调用，速度和现在一样的。
- 真正对标 WorkBuddy 的秒回（输入到达立即有内容），**必须我们自己加**：让模型常驻待命、提前把对话上下文准备好、缓存加速。见下节优化表。

---

### 🟡 P2-1 客户端（App 网关链路）附加延迟 ~1.3s

> **领导视角一句话**：软件界面层（我们的 App）本身还会额外拖慢 **1~2 秒**。同样的任务，跳过 App 直连引擎要快一些。

**现象**：同用例直连引擎出首字 4~5.6s vs 通过 App 出首字 5.8~10.6s——App 链路平均多 ~1.3~2s。

**建议**：先以「直连引擎」数据为引擎本身的能力基线，以「通过 App」为用户真实体感。换引擎后如果直连快了、App 还是慢，就专项优化我们 App 的连接转发层。

### 🟡 P2-2 冷启动慢（打开软件后启动引擎 ≈ 9s）

> **领导视角一句话**：软件启动后，后台的"大脑"（引擎）要 **约 9 秒**才就绪——和用户首启时的白屏等待直接相关。

**现象**：直连测量引擎从启动到可服务约 9031ms。用户**第一次**打开软件时，从点开图标到能用，这部分是主要等待之一。

**建议**：换 OpenClaw 2.0 时验证它启动期的"预热侧车"（提前加载鉴权/插件）能否覆盖这段；首启加载怪链单独压测。

### 🟢 P3-1 数据不足待补测

- 30 次运行里几次出现「转圈半天最后结束/超时但什么都没输出」，疑似模型偶发无响应，发生率约 6.7%~10%（样本太小，需跑 10 次以上确认）；
- **准确率还没法下结论**：脚本目前只能判断"有没有跑完"，不能判断"答案对不对"——数学题的答案、工具用没用对都还没自动验证；
- 同一对话里连续追问（应该比新开会话快）和每次新开会话的差距还没量化。

### 🟢 P3-2 待验证根因（需要一次开 debug 日志的复跑确认）

> 大白话：下面这些是工程师根据源码推断的"病因判断"，还要再跑一次带详细日志的测试来拍板。翻到[第五节](#五后续行动清单建议)看怎么执行。

以下结论来自源码级分析，尚未用引擎 debug 日志逐段证实（分析师判断「可能」而非「确证」）：

| # | 待验证项 | 当前证据 | 验证方法 |
| --- | --- | --- | --- |
| 1 | 新会话首响应 5s+ 里「存储写 vs 懒加载 JIT vs 模型发现」哪段是大头 | 源码列出的候选段 | 开引擎 `measureDiagnosticsTimelineSpan` / `gateway.chat_send.*` span 输出，一次复跑分账 |
| 2 | 工具 28~47s 空窗 = thinking medium 深度推理 | 空窗内无 visible text，thinking 走 thinking_delta | 开 `NP_VERBOSE=1` 观察 thinking 事件是否持续到达 |
| 3 | 工具 hang = provider 流静默（for-await 无事件） | idle watchdog 120s/本地禁用 | run.ts idle-timeout 日志（`LLM_IDLE_TIMEOUT`） |
| 4 | exec 工具本身便宜（<100ms），不是工具调用拖慢 | bash-tools.exec-runtime 本地 spawn 数毫秒 | 看 tool:start→tool:result 间隔（实测 1s） |
| 5 | 事件重复推送 = 网关分发复制 | 三轮测试均复现 | 网关 debug 日志看事件是否单次发送 |

---

## 二、性能基线（对照表）

### 附着生产链路（App 网关 ws://127.0.0.1:18791，18 用例，修正后）

> 大白话：这是**用户实际感受到**的速度。列名含义——「总耗时」=从发任务到全部结束；「受理」=系统接收任务；「受理→要开始干活」=准备阶段；「首字」=看到第一个字。

| 阶段 | 次数 | 中位 | 九成 | 最慢 | 平均 |
| --- | --- | --- | --- | --- | --- |
| **总耗时**（整个任务） | 18 | 9.15s | 57.7s | **180s** | 23.9s |
| 受理（系统接收任务） | 18 | 70ms | 117ms | 262ms | 74ms |
| 受理→要开始干活（准备） | 18 | **3.27s** | 5.6s | 9.4s | 3.7s |
| 首字时间 | 17 | **8.56s** | 28.8s | **51.6s** | 13.2s |

失败 1/18（工具用例超时）。慢用例(>30s) 3 个，全是 L3-tool-sum。

### 直连引擎基线（独立网关，12 用例）

> 大白话：**不经过我们 App、直接测引擎本身**。和上面那张表对比，中间差出来的就是"我们 App 额外搭的路"（约 1~2s）。

| 阶段 | 次数 | 中位 | 九成 | 最慢 | 平均 |
| --- | --- | --- | --- | --- | --- |
| **总耗时**（整个任务） | 12 | 7.68s | 48.0s | **64.6s** | 16.4s |
| 受理（系统接收任务） | 12 | 3ms | 4ms | 4ms | — |
| 受理→要开始干活（准备） | 12 | **2.00s** | 2.4s | 9.3s | 2.6s |
| 首字时间 | 11 | **7.13s** | 12.3s | **47.3s** | 11.0s |

失败 1/12（工具用例静默 hang）。慢用例(>30s) 2 个，全是 L3-tool-sum。
引擎冷启动约 9s（从启动到可服务）。

### 基线结论一句话

> 无工具的普通问答：首字 **4~8s**、完成 **6~10s**（headless ~4s/6s，生产链路 ~8s/9s）。
> 工具调用任务：首字 **28~47s**、完成 **34~180s**，且**每 2~3 次就 hang 一次**。
> 首字延迟 = 最大瓶颈，工具决策 = 最大缺陷，事件重复推送 = 必须修的协议缺陷。

---

## 三、测试方法（客户端的同学怎么复现）

### 复现核心问题（工具链路）

```bash
# 自动拉独立网关（不动真实配置），只跑工具用例，重复 3 次
NP_REPEAT=3 node scripts/perf/np-perf.cjs
# 直接看报告里 L3-tool-sum 的 TTFB / 耗时 / 是否 silent
```

### 复现事件重复推送

```bash
# 关掉网关后自己起一个（或直接跑 headless），对 L3 用例开 verbose 看原始帧
NP_VERBOSE=1 node scripts/perf/np-perf.cjs
# 关注同一 toolCallId 的 tool:result 出现几次
```

### 跑全量基线

```bash
node scripts/perf/np-perf.cjs                       # headless 纯引擎（推荐先跑这个）
NP_ATTACH=1 NP_GW_URL=ws://127.0.0.1:18791 \       # 附着正在运行的 App 网关（真实体感）
NP_GW_TOKEN=$(cat "$APPDATA/NextWorkDev/openclaw/state/gateway-token") \
node scripts/perf/np-perf.cjs
```

> 注意：App 网关端口在 `%APPDATA%\NextWorkDev\openclaw\state\gateway-port.json`。

### App 侧节点（源码埋点 → 日志解析）

App 主进程已埋 `[OpenClawRuntimeTiming]`（见 `src/main/libs/agentEngine/openclawRuntimeAdapter.ts`）。让客户端同学开 App 做几次任务后收集日志：

```bash
node scripts/perf/np-log-timings.cjs main-xxxx.log
```

---

## 四、换 OpenClaw 2.0 可行性结论（决策参考）

### 已确认的事实

1. **当前 vendored 引擎就是 OpenClaw v2026.6.1**（`vendor/openclaw-runtime/win-x64`，commit `2e08f0f4`）。
2. **协议 v4 无缝兼容**：`connect.challenge → connect{token} → hello-ok`、`chat.send`、agent 事件 schema 均未变，
   App 适配层 `openclawRuntimeAdapter.ts` 无需改协议（调研证实）。
3. **OpenClaw 2.0 的 "harness" 不是"秒回"**：在 OpenClaw 概念里 harness = **agent 执行器抽象**（内嵌 runner / Codex / Copilot），
   与响应速度无关。2026.6.1 **没有**「输入到达时预热模型 / 首帧预生成 / 网关回复缓存」这类秒回机制。
   - 它的"快"来自：typing 指示器、preview 流式（编辑草稿）、tool-progress 预览、启动期 prewarm 侧车、provider prompt-cache。
4. **要真正"秒回对标 WorkBuddy"，必须自己优化**（也是我们"不抄、部分借鉴"的差异化点：上游 openclaw 已经把能做的都做好了，秒回这块它没做，正是我们的机会）：

| 我们打算做的优化 | 大白话说明 | 工作量 |
| --- | --- | --- |
| 加"预热/回执"内部接口 | 像外卖提前备菜：收到输入前先把模型和上下文准好 | 小 |
| 让模型常驻待命（自建执行器） | 不让模型每次从零冷启动，随叫随到 | 大 |
| 上下文缓存预热 | 把常用的对话背景材料预先加载好，答得快 | 中 |
| 简单问题秒回通道 | 不用工具的问题直接快速应答，不绕弯 | 小 |
| 打字指示器 | 至少让用户先看到"正在输入"，心理上不卡 | 零 |

### 建议的迁移决策路径

1. 先用本次数据确认引擎性能是否达标（尤其**工具任务 30 秒~3 分钟 + 偶发卡死**这条——**不修它，换什么引擎都慢**）；
2. 换 OpenClaw 2.0（就是现在这套引擎的新版本）时：我们 App 的适配层不用改协议，只升级引擎本体；
3. 秒回能力**排期自己开发**，按上表从"打字指示器"→"简单问题秒回通道"→"上下文缓存预热"→"常驻待命"逐步上；
4. 每次优化后重跑一遍本测试，拿新旧数据对比（原始数据都留档）。

### 给领导的一句话总结

> 目前的问题可以量化：**普通问答 4~8 秒出字，工具任务 30 秒~3 分钟且偶尔卡死，成本/用量数据因重复上报不准确**。
> 这不是换一个引擎就能解决的——openclaw 2.0 把该做的都做了，但"秒回"它没做。
> 我们要对标 WorkBuddy，必须**自己加秒回机制**（文档第五节有具体手段和排期建议）。建议先修"工具任务卡死"，再逐级上秒回优化。

---

## 五、后续行动清单（建议）

> 按优先级排序，每条都有"谁来做、怎么做、怎么验收"。给领导排期参考。

| 优先级 | 做什么 | 为什么 | 怎么验证 |
| --- | --- | --- | --- |
| 🔴 P0 | 复跑一轮带 debug 日志的测试，把 P3-2 的五条病因挨个确认 | 现在原因还是"推断"，确认了才能动手修 | 参照第三节命令行，开 `NP_VERBOSE=1` |
| 🔴 P0 | 修"工具任务卡死/超时"（P0-1） | 最大口碑杀手，且拖累换引擎决策 | 重跑本脚本，L3 用例不再出现 30s+ 和无输出 |
| 🟠 P1 | 客户端按工具编号去重（P0-2），让记录/成本数据恢复正常 | 成本账对不上就无法运营 | 重跑，工具调用次数与实际一致 |
| 🟠 P1 | 给脚本加"答案比对"（P3-1），让准确率可量化 | 现在判定不了答案对不对 | 数学题加标准答案，跑分 |
| 🟠 P1 | 补测"同一对话连续追问 vs 新开会话"差异 | 决定秒回优化先做哪一段 | 脚本支持同会话多轮，加个参数 |
| 🟡 P2 | 开启动线优化：首启 9s 冷启动（P2-2） | 首启体验与换引擎前的铺垫 | 重复首启计时 |
| 🟡 P2 | App 连接层优化（P2-1）少花的 1~2s | 用户体感直降 | 对比两张基线表差距缩小 |
| 🟢 P3 | 秒回能力自研一阶段：打字指示器 + 简单问题秒回（详见表 §四） | 对标 WorkBuddy 的第一步 | 提问秒内见反馈 |

---

## 六、附：测试工具用法速查

同一套工具、两种跑法（详细见 [README.md](./README.md)）：

```bash
# A. 直连引擎（推荐先跑，10 分钟出结果）
node scripts/perf/np-perf.cjs

# B. 通过 App 测真实体感（App 需已登录在跑）
NP_ATTACH=1 NP_GW_URL=ws://127.0.0.1:<端口> NP_GW_TOKEN=$(cat "$APPDATA/NextWorkDev/openclaw/state/gateway-token") \
node scripts/perf/np-perf.cjs

# C. App 日志解析（统计客户端侧每段耗时）
node scripts/perf/np-log-timings.cjs <app日志文件>
```

---

## 七、OpenClaw 2.0（v2026.8.1）接入问题现状统计（2026-09-06）

> 本节只**定位并统计**现状，不做改动建议（引擎侧问题遵循「只写文档不改码」约定；接入侧该修的本次接入已修完）。
> 2.0 = 上游 openclaw **v2026.8.1** 品牌名，即当前 vendored 引擎（`vendor/openclaw-runtime/win-x64`），
> 已完整接入 Electron App 跑通（不白屏、schema 库正常）。以下为接入至今暴露的全部问题。

### 7.1 接入侧问题（本次接入已修复，验证通过）

| # | 问题 | 现象/根因 | 严重度 | 现状 |
| --- | --- | --- | --- | --- |
| 1 | App 白屏 | 用户环境 `DEEPSEEK_API_KEY` 被 v2026.8.1 按 env 推断为已配置 provider → capability consent 校验失败 → 网关启动 blocker → 拒绝 ready | 严重 | 已修（`openclawEngineManager` 剥离 50 个 provider 推断 key，仅显式配置才保留） |
| 2 | App 白屏 | preload 路径 `dist-electron/dist-electron/preload.js` 双目录（dev tsc 产物在 `dist-electron/main/`）→ preload 加载失败 → renderer 读 `preload.platform` 崩溃 | 严重 | 已修（`main.ts` 4 处 dev 相对路径） |
| 3 | 引擎拒绝启动 | `OPENCLAW_STATE_DIR` 语义变化（v2026.8.1 库放 `<STATE_DIR>/state/`）→ 拼出 `state/state` 双目录；且 v2026.6.1 旧库 schema 15 与 v2026.8.1 schema 1 体系不兼容 | 严重 | 已修（engine manager 传 owner 目录；旧库备份 `openclaw-state-backup-2026.6.1-schema15/` 后重建 schema 1） |
| 4 | `electron:dev:test` 起不来 | `electron-dev.cjs` 等无人写入的 `.electron-ready` 文件死锁超时 + vite 端口 5175 残留静默失败 | 中（开发态） | 已修（改等 vite bundle 产物；启动前 fail-fast 端口检查） |

### 7.2 引擎侧现状问题（确认存在，不动）

| # | 问题 | 现状数据（v2026.8.1 实测） | 关联 2.0 特性 |
| --- | --- | --- | --- |
| 1 | 🔴 P0 工具事件重复推送 | 同一 toolCallId 的 tool result 推 4 次（`builtin-openclaw` 双 emit 点）；v2026.6.1 → v2026.8.1 **未变** | 引擎网关事件分发层行为未改 |
| 2 | 🟠 P1 App 启动引擎加载慢 | cold start 13–15s full ready（headless 实测 spawn→ready 14.263s）；conf 解析/plugins 加载/sqlite 初始化占大头；**v2026.6.1 → v2026.8.1 未改善** | 与首启白屏感知直接相关 |
| 3 | 🔴 P0 LLM 活动窗口主导（引擎价值/性能核心） | 六类用例 88–96% 耗时在 LLM/Agent Loop（工具用例 95%）；复杂任务 16 次工具 67.2s 中 LLM 占 99.5%；真实天气 PPT 任务 648.6s 中 **99.9%** | 工具执行本身仅 ~300ms（3 次 exec），多轮模型循环 = 唯一大头 |
| 4 | 🟠 P1 首轮 Context 体量大（规模可复测，token 精度不可复测） | 33 Skills + 15 插件 tools + MCP + 系统 prompt，与 v2026.6.1（41 Skills/30 Tools）同量级；v2026.8.1 网关日志无 prompt token 出口 | 精确 token 数在 App 适配层埋点才可测 |
| 5 | 🟡 Gateway Prep 固定耗时 | ack 19–33ms（较 6.1 的 5–148ms 反而更稳）；ack→agent 生命周期 start 385–2177ms（首用例偏冷） | 亚秒级，非主瓶颈 |

### 7.3 相较 v2026.6.1 已消除/改善项

| 项 | v2026.6.1 | v2026.8.1（2.0） | 结论 |
| --- | --- | --- | --- |
| 工具调用 hang | 34s / 57s / **180s 超时**，偶发静默无输出 | 3.8–7.9s 全部正常完成 | 已消除 |
| TTFB / 首文本 | 4–47s | 2.5–8.5s | 明显改善（LLM 侧、注入侧共同作用） |
| 网关 ack | 5–148ms | 19–33ms | 稳定 |
| 普通对话流式更新（用户实测，2026-09-06） | — | **毫秒级推送**（确认后无感知延迟） | 已确认正常 |

### 7.4 一句话结论

> **2.0 拿掉了 v2026.6.1 的硬伤（工具 hang、首文本 4–47s），但"慢"的根因没变**：
> 仍是模型多轮循环主导所有任务耗时（88–99.9%），且 App 启动引擎加载慢（13–15s）、
> 工具事件重复推送（4 次）两个问题在 2.0 上原样存在——都不是换引擎能自动解决的，
> 分别属于引擎侧结构与行为特性。「秒回对标 WorkBuddy」仍需自研，2.0 自身不提供（harness ≠ 秒回，见第四节 v2026.6.1 调研，结论依然成立）。

### 7.5 数字员工会话生图流程问题（用户实测，2026-09-06）

> 现象：在数字员工会话里请求「生成小老鼠的图片」，出现**两次确认弹窗**，其中一次问**「要图片还是视频」**，生图最终失败（服务端无可用图片生成模型）。

| # | 现象 | 定位（代码级） | 严重度 | 状态 |
| --- | --- | --- | --- | --- |
| 1 | 被问「图片还是视频」 | 该会话**未选中媒体模型**（`mediaSelection.mode = none`，[CoworkPromptInput.tsx:1575](src/renderer/components/cowork/CoworkPromptInput.tsx#L1575) 仅 `mode !== 'none'` 才透传 selection）→ `buildMediaGenerationTurnInstruction` 在无选中态下返回空指令（[mediaGenerationTurnInstruction.ts:65-85](src/main/libs/agentEngine/mediaGenerationTurnInstruction.ts#L65-L85)，仅当系统提示含 seedream/seedance 才提示用 skill），模型没有明确的图片/视频路由指引，只能自己用 `AskUserQuestion` 澄清 → 弹窗问「图片还是视频」 | 中 | ✅ 已修：无选中态下若用户本轮明确请求**媒体生成**（图片/视频/生图等意图词），注入「禁止问图片还是视频、有工具则用、否则直告不可用」的兜底指令（[mediaGenerationTurnInstruction.ts:77-84](src/main/libs/agentEngine/mediaGenerationTurnInstruction.ts#L77-L84)，[openclawRuntimeAdapter.ts:5594](src/main/libs/agentEngine/openclawRuntimeAdapter.ts#L5594) 透传 userPrompt）；普通对话零注入不受影响。vitest 7/7 通过（2026-09-07） |
| 2 | 两次确认弹窗 | renderer 已按 requestId 去重（[coworkSlice.ts:1282-1284](src/renderer/store/slices/coworkSlice.ts#L1282)），故两次弹窗 = 模型**发起了两次独立确认**（非事件重复推送）：一次澄清「图片还是视频」，一次在你选择后确认/上报生成方式；若模型随后真正调用 `lobsterai_image_generate`，还会被媒体门禁以 `MediaNotEnabled` 拦截（[mediaGenerationPolicy.ts:47-53](src/main/mediaGenerationPolicy.ts#L47-L53)）并返回错误文本 | 中 | ✅ 部分已修：无选中态下「澄清图片还是视频」的那次确认随 #1 指令落地而消失（模型不再主动问类型）；选媒体后的确认/上报为设计行为，保留 |
| 3 | 生成最终失败 | 媒体服务端只注册了视频模型（happyhorse / seedance / minimax-hailuo），没有注册可用图片生成模型；`list` 接口返回空图片模型列表（[main.ts:5764-5803](src/main/main.ts#L5764-L5803)） | 高（能力缺失，非代码 bug） | ⏳ 待服务端：需在媒体服务端注册图片生成模型；App 侧无代码可改 |
| 4 | 视频产出（用户实测，2026-09-06） | 与图片同源：视频模型虽在服务端注册（seedance 系列），但会话侧「图片还是视频」确认+生成链路同样走不通；用户判断视频产出「一样坏了」 | 高（与 #3 同根因——媒体链路/模型注册不完整） | ⏳ 待服务端：补充完整媒体链路/模型注册；App 侧已由 #1 修复消除「图片还是视频」的误导询问 |

**根因归纳（推断，未复跑）**：无媒体选中的数字员工会话在生图请求上没有指令路由 + 确认机制使模型先澄清后生成（两弹窗 = 两次独立确认请求）；服务端缺图片模型导致最终失败——三者叠加构成本次体验。App 侧弹窗去重正常，非事件重复推送复现。
**✅ 2026-09-07 修复**：App 侧「无选中态无指令」这段已修——`buildMediaGenerationTurnInstruction` 在无媒体选中且无技能时返回明确指令（禁止模型问「图片还是视频」，工具可用则用、否则直告不可用），消除了 #1/#2 中「澄清图片还是视频」的误导弹窗。#3/#4 服务端缺图片模型/链路不完整为能力缺失，待服务端补充，App 侧无代码可改。

---

## 八、领导评审反馈与决策方向（2026-09-06）

> 来源：领导（曹旭阳）与评审（霍佳彤）对话记录。**本节点仅记录问题与决策，不深度展开确认。**

### 8.1 领导点名的文档缺口（本文档待补内容）

| # | 条目 | 领导反馈 | 缺口性质 |
| --- | --- | --- | --- |
| 1 | P0-1 工具链路长尾+hang | **没有修改建议**；文档应包含「可优化方向 + 可优化方向的架构思路」——这是文档任务的关键项 | 缺建议/架构思路 |
| 2 | P0-2 工具事件重复推送 | 需**调研为何出现多次工具调用**：是失败后重试？是大模型返回的？目的何在 | 缺根因深挖 |
| 3 | P1-1 新建对话首响应 ≥5s | **没给修改建议**；根因内容有缺——已知耗时点如「每次开启新会话要往磁盘写文件」等未列入 | 缺建议 + 根因不完整 |
| 4 | P1-2 首字时间偏慢 | **无修改建议** | 缺建议 |
| 5 | P2-2 首次冷启动 | **需要 2.0（v2026.8.1）的实际数据**（本表 7.2#2 已有 headless 14.263s，需补 App 正式环境首启实测） | 缺 2.0 实测数据 |
| 6 | P3 数据不足/待验证根因 | **无结论无建议** | 缺结论与建议 |

### 8.2 决策方向（领导拍板）

1. **不基于网易 openclaw 2.0 代码做深度优化改造**——理由：
   - 引擎启动慢（网关 2s+ / 首启 13–15s）与复杂工作流慢，在 2.0 上实测未改善（见 7.2、7.4）；
   - 网易源码与自研/WorkBuddy 架构不同，直抄无法实现对标，改造结果不可控（「烂泥里打滚」）；
   - 「基本对话毫秒级反应」已实测可利用（见 7.3 新增项），但不足以支撑整体。
2. **方案转向**：引入/选择一个**现成已规避上述问题的开源引擎**，与网易 2.0 代码二次合并，接入 NextWork 壳。
3. **目标**：启动快、问题处理快，对标 WorkBuddy（启动块/问题处理块）。
4. **下一步（待办）**：评估候选开源引擎的接入难度，确认「直接复用 vs 二次开发」；复杂工作流用 prompt 工程方式指导 agent 工作（评审已见实证，待验证）。

---

## 九、2-2 实测：v2026.8.1 网关每轮耗时逐段分布（2026-09-07）

> 目的：对齐 P1-1/领导「网关每轮固定 ~2s」的判断——用网关内建 diagnostics timeline 抓每轮真实分布，**决定逐段后台化/懒触发改造目标**。
>
> 方法：独立临时 state + 清洗过的 6.1→8.1 配置（`plugins.enabled=false` 短路 startup-plugin-convergence 跳过 deepseek consent 门槛，见 `probe5-gw.cjs` / `probe-multi.cjs`），
> 同一 gateway 连跑多轮 agent turn，模型指向本地 mock（127.0.0.1:53780）排除模型时延；打开 `OPENCLAW_DIAGNOSTICS=reply.profiler,timeline` + `OPENCLAW_DIAGNOSTICS_TIMELINE_PATH`。
> 注意：App 真实链路走的是 **ws/`agent` 方法与网关内嵌 run-loop**（Electron → gateway-bundle），**不走 `getReplyFromConfig` 的 14 段 reply.* resolver**——
> 因此 reply.profiler 在 App 路径不触发，真正的分布落在 `agent.startup`（3 段）与 `agent.prepare`（attempt.* 11 段）两个 phase。

### 9.1 实测数据（同一 gateway，同会话，mock 模型 55ms）

| 段（phase.stage） | 冷轮(ms) | 暖轮(ms) | 归因（源码对照） |
| --- | --- | --- | --- |
| agent.startup.session-state | **1058** | **7** | 技能快照构建/校验（`prepareEmbeddedSessionState` → `resolveReusableWorkspaceSkillSnapshot`，版本+filter 变更才重建，命中即 7ms） |
| agent.prepare.attempt.bundle-tools | **637** | 49 | MCP 会话运行时创建 + 工具 schema 物化（`prepareEmbeddedAttemptBundleTools`；冷轮含 dsh-code MCP 连接失败 ~600ms，命中 `getOrCreateSessionMcpRuntime` 缓存后 49ms） |
| agent.prepare.attempt.setup | **291** | 42 | fs/sandbox 解析 + 插件元数据冷载 + 技能 prompt 解析（`prepareEmbeddedAttemptSetup`，源码注释明示 "cold-load plugin metadata"） |
| agent.prepare.attempt.session-runtime | 120 | 52 | run context 注册/状态装载 |
| agent.prepare.attempt.tool-base | 64 | 47 | 核心工具栈构建 |
| agent.prepare.attempt.bootstrap | 58 | 51 | 工作区/bootstrap 准备 |
| agent.prepare.attempt.runtime | 42 | 35 | 运行时段 |
| 其余 system-prompt / tool-catalog / skills / transcript-lifecycle | ~42 | ~42 | 稳定小段 |
| **lane 任务总时长**（`lane task done: lane=main durationMs=`） | **1203–2349** | **621** | 含以上全部 + mock 模型 |

### 9.2 结论（“网关每轮固定 2s”修正）

1. **不是每轮固有 2s**：同进程同会话续聊，暖轮 **lane 仅 621ms**（含模型 mock 55ms；真实模型叠加其 TTFB 1.6–6.3s）。
2. **冷轮/新会话的 ~2s 集中在上表前三行的一个性成本**：技能快照(46%) + MCP/工具 bundle(28%) + setup 冷载(13%)。膨胀到 2.3s 的 180ms×4 是 dsh-code MCP 连接超时；真实环境若 dsh-code 已起，冷轮约 1.6–1.8s。
3. **App 侧 5s+ 新会话首响 = 上面冷轮 ~2s + 模型首 token 1.6–6.3s + App/ws 例行开销**，与 8.1#3 P1-1 现象吻合。
4. **三项冷成本全部可缓存或预热**：技能快照已有 version/session 缓存（暖 7ms）；MCP runtime 已有 getOrCreate 会话缓存；plugin metadata 冷载即一次。→ 改造抓手明确，见 9.3。

### 9.3 逐段后台化/懒触发改造计划（2-3，方案 A 已实施）

| # | 手段 | 落点 | 状态 |
| --- | --- | --- | --- |
| A | **网关启动后后台预热默认 agent 一次空转**（技能快照 + MCP bundle + 插件元数据预热），首轮真实用户 turn 不再承担冷成本 | newElectron1 主进程（gateway ready 后发预热 turn/预热 IPC） | ✅ 已实施（见下） |
| B | **技能快照预热跨进程持久化**（把 compute 好的 snapshot 落盘，gateway 重启后直接 load） | 引擎侧 loadSkillsRuntime / session-snapshot 增加持久化缓存（自研轨道） | ⏳ 待用户定时机 |
| C | **MCP 服务器启动延迟化/失败不重试**: dsh-code 未就绪时快速跳过并把 600ms 连接等待移出每次冷轮 | App 启动顺序 + 引擎 MCP 连接策略 | ⏳ 待用户定时机 |
| D | 真实模型 TTFB 与 reasoning 空窗（P0-1）单独轨道，不在此列 | 引擎模型循环 | 另行跟踪 |

**方案 A 实施记录（2026-09-07）**：`openclawRuntimeAdapter.prewarmGatewayTurn()` + `main.ts scheduleGatewayTurnPrewarm()`（gateway ready 后延迟 4s，用 `skipInitialUserMessage` 空转 turn，4s abort 守卫防与用户首轮撞车，单飞语义）。实测（`d:/tmp/probe-prewarm.cjs`，mock 模型）：
- PREWARM turn 吃掉全部冷段：session-state 699.8ms + attempt.setup 60.6 + bundle-tools 95.6 + session-runtime 108.5，lane≈990ms；
- REAL turn 无 prepare 段重跑（三大冷缓存进程级共享），exit=0；
- 对照无预热基线（冷轮总 2738ms / 首响 1840ms）：首响冷成本 1.6–1.8s 后置到启动后台。

> 备注：改造归属——用 8.2 领导决策，网易 2.0 不做深度改造；A 属 **App 侧（newElectron1 主进程）**可先动，B/C 记入自研引擎轨道待用户定时机。

---

*本文档由 `scripts/perf/` 工具链生成，可持续更新。每次迁移/优化后重跑基线并刷新对照表。*