# 进化工坊自动扫描「扫不到刚才那段对话」——根因与修法

日期：2026-10-26
范围：**引擎侧**（`openclaw/src/skills/workshop/`）。客户端侧已改的见文末「客户端已做」。
状态：**A 已修（源码已改，待重建 runtime 生效）**；**B 未修**（已记录，见下）。

> 2026-10-26 追加：需求方口径明确为「**只要对话时用了技能，扫描就必须扫到它，跟轮数无关**」，
> 故 A 不再按「调小常量」处理，改为**技能调用优先**的准入判据 —— 见下方「A 的落地」。
> ⚠️ 源码改动需重建 runtime（`openclaw/` 构建）才在应用里生效。

---

## 一句话

引擎对每个会话有一条**「≥6 条 assistant 消息」的准入门槛**，而用户「随便试一下技能」的对话
通常是 1 轮 —— 直接进不了扫描；更糟的是**被门槛刷掉的会话，游标照样越过它**，
所以在历史方向上它们**不可恢复**。

实测：该用户 513 个用户可见会话窗口里，**345 个（67%）过不了这道门槛**。

---

## 现象（用户口径）

> 「我现在就想点击开启的时候能扫描到我刚才对话的技能啊？……为啥我的 docx 出不出来啊」
> 「我就要点击扫描能触发我这块之前对话，你说的技能，现在没显示。」

2026-10-26 19:07 用户用 docx 技能聊了一段，随后把「自主进化」开着、周期选「1 天」，
工坊页始终不显示该会话里的技能。

---

## 证据链（逐层排除）

### 1. 客户端那一枪打出去了，引擎也接受了

客户端在 19:37:34 发 `skills.proposals.historyScan`，显式传 `direction: "newer"`
（引擎接受传入值，见 `history-scan.ts` 的 `const direction = params.direction ?? "older"`）：

```
[workshop:scan-trace] switch-on:trigger {"lastScanAt":"2026-10-26T10:35:44.436Z"}
[workshop:scan-trace] once:send {"direction":"newer","threeState":"older","hasScanned":true,"hasMore":true}
[workshop:scan-trace] once:response {"success":true,"data":{ ... "lastScanReviewed":0,
  "newestReviewedAt":"2026-10-26T06:55:13.664Z", ... }}
[ws] ⇄ res ✓ skills.proposals.historyScan 193ms
```

⇒ **方向不再是问题**（此前 `older` 只取比 `oldestCursor` 更旧的会话，够不着刚聊的）。
但 `lastScanReviewed: 0` —— 一个新会话都没审阅，`newestReviewedAt` 仍停在 14:55。

### 2. 那段会话本身完全合格，而且游标正好停在它身上

引擎 state（`plugin_state_entries`，`namespace='history-scan'`）：

```
newestCursor = {"instanceId":"876fdab9-db36-4783-b8cf-1fcc8ca96637","updatedAtMs":1793012828075}
             → 2026-10-26 19:07:08
oldestCursor = {"instanceId":"b2fc9136-…","updatedAtMs":1792638094784}  → 2026-10-22 11:20
hasScanned=true  reviewedSessions=8  hasMore=true
```

按 `isSkillHistoryScanSessionEligible` 的每一条（`provenanceKnown` / `acpOwned` / `sessionKey` /
`sessionId` / `spawnedBy` / `spawnDepth` / `pluginOwnerId` / `hookExternalContentSource` /
cron / subagent / acp / blocked-segments）逐项核对，`876fdab9…`（`agent:main:lobsterai:d4dfa0e3-…`）
**全部合格**。而它正是 `newestCursor` 指向的那一条。

⇒ 结论：**它被「考虑过」，但没被「审阅」**。

### 3. 为什么没被审阅：assistant 消息只有 1 条

`readHistoryScanSession`（`history-scan-transcript.ts:21-64`）有三个 `return undefined` 出口，
逐个排除后只剩最后一个：

```ts
const review = prepareSkillHistoryScanReviewMessages(allMessages, params.heartbeatPrompt);
if (!review || review.modelIterations < HISTORY_SCAN_MIN_MODEL_ITERATIONS) {
  return undefined;                     // ← 命中这里
}
```

`experience-review-prompt.ts:26` 的 `countSkillModelIterations` = **数 `role === "assistant"` 的消息条数**，
门槛常量 `HISTORY_SCAN_MIN_MODEL_ITERATIONS = 6`（`history-scan-transcript.ts:19`）。

直接数 `transcript_events`：

| session_id | 时间 | assistant 条数 | 过门槛？ |
|---|---|---|---|
| `876fdab9-db36-4783-b8cf-1fcc8ca96637` | 10-26 **19:07:08** | **1** | ❌ ← 用户说的那段 docx |
| `45ab997d-6606-4147-b3d5-2ba4ddfab884` | 10-26 19:07:03 | 1 | ❌ |
| `fd26526a-8ed8-49bf-b8a8-5df8e137d957` | 10-26 19:07:03 | 1 | ❌ |
| `b7719a6a-ea82-4e84-a3c6-0cb6c9562721` | 10-26 17:26:09 | 3 | ❌ |
| `870ada2e-1ed0-485d-a9a0-de8f5dd301b2` | 10-26 16:27:37 | 3 | ❌ |
| `1966d2f0-365f-47ad-b139-5743b7d1884e` | 10-26 15:32:57 | 4 | ❌ |
| `7c71d837-40d9-46fb-b87a-7334e5c033c8` | 10-26 14:55:17 | **8** | ✅ ← `newestReviewedAt` 的由来 |

**影响面**（`session_windows` 全量，已排除 cron / subagent / acp / blocked-segment）：

```
用户可见会话窗口总数 = 513
  过门槛（assistant>=6）= 168
  被挡下                = 345      ← 67%
```

10-25 之后被挡下的 **10 条全部是用户会话**，assistant 数 1~4。用户「随便用几个技能对话」
恰好就是这一档。

---

## 根因（两半，同一个病灶）

### A. 准入门槛 ≥6 轮 —— 「扫不到」的直接原因

判据是 `countSkillModelIterations < 6`，即**assistant 消息条数**。
短对话（一问一答、或几轮就收）永远进不来，无论方向怎么改。

⚠️ 这条门槛与需求方的另一条要求直接冲突，**要一起定口径**：
钉钉转述的新需求是「**调用次数 ≥3 次**以上的 skill 才纳入扫描」（见
`docs` 侧记录的「工坊扫描要按技能调用次数门槛筛」）。两条门槛的语义不同：
- 现有：**会话**要有 ≥6 个 assistant 轮次（量的是「这段对话有多长」）
- 新需求：**技能**要被调用 ≥3 次（量的是「这个技能被用得多不多」）

用户要的「点开启就扫到刚才那段对话」，两条都不满足。

### B. 游标越过「考虑过但没审阅」的会话 —— 让它不可恢复

`collectSkillHistoryScanBatch` 里，**候选先入 `considered`，再判能不能读**：

```ts
// history-scan-transcript.ts:103-106
considered.push(candidate);
if (!session) {
  continue;            // ← 被门槛刷掉的会话已经进了 considered
}
```

而游标取的是 `considered` 的最后一个，**不是 `sessions` 的**：

```ts
// history-scan.ts:92-104
const lastConsidered = params.considered.at(-1);
const oldestCursor =
  params.direction === "older" && lastConsidered ? { ...lastConsidered } : previous?.oldestCursor;
const newestCursor =
  params.direction === "newer" && lastConsidered
    ? { ...lastConsidered }
    : (previous?.newestCursor ?? (firstConsidered ? { ...firstConsidered } : undefined));
```

并且 `sessions` 为空时**照样把推进后的 state 写回去**：

```ts
// history-scan.ts:282-288
if (batch.sessions.length === 0) {
  if (resumedPending) throw new Error("Interrupted Skill Workshop history scan has no readable settled sessions.");
  store.register(stateKey, provisionalNext);   // ← lastScanReviewed=0，但游标已经前进
  return provisionalNext;
}
```

两半合起来的后果：
- **`newer` 方向**：影响有限 —— 游标是**时间游标**，用户只要再回到那个会话继续聊，
  `updated_at` 就会超过游标、重新进窗。（实测：608 个 session_key 里只有 4 个是多窗口的，
  且都是 heartbeat/cron ⇒ 用户会话基本不会换 `session_id`，同一个会话是会被重新捞起的。）
- **`older` 方向**：**这是真损失**。历史扫描每次跳 `HISTORY_SCAN_MAX_CANDIDATES = 60` 个候选
  （`history-scan-transcript.ts:15`），其中过关的才 ≤ `HISTORY_SCAN_MAX_SESSIONS = 20`，
  剩下 40 个**被 `oldestCursor` 一次性越过**。老会话不会再被 touch ⇒ **永久跳过**。
  这与实测吻合：`oldestCursor` 已经走到 10-22，而 `reviewedSessions` 只有 **8**。

---

## 修法建议

### B（建议先修，改动小、语义明确）

游标只应越过**真正审阅过的**会话。两个改法二选一：

1. **`considered` 不收「读不出来」的候选** —— 把 `considered.push(candidate)`
   移到 `if (!session) continue;` **之后**。
   代价：被门槛刷掉的会话每轮都要重新读一次 transcript（可加「拒绝原因 + 时间」缓存）。
2. **游标改取 `sessions.at(-1)`**，且 `sessions` 为空时**保持 `previous` 游标不动**。
   语义最直白：「走到哪儿 = 审到哪儿」。

⚠️ 两个改法都要同步处理 `blockedByActive` 那条：它在 `push` 之前 `break`，
   **不**进 `considered`（现状是对的，别改坏）。

### A（口径 → 已按「技能调用优先」落地）

原候选方案（调小常量 / 改用技能判据 / 与「≥3 次」合并）里，**采纳第 2 条**：
需求方口径是「对话时用了技能就必须扫到，跟轮数无关」，所以不是把 6 调小，而是让
**技能调用本身成为充分条件**。

**A 的落地**（`history-scan-transcript.ts`）：

```ts
// 技能实际被调用过（多短都收），或会话长到值得试读一次
if (
  review.modelIterations < HISTORY_SCAN_MIN_MODEL_ITERATIONS &&
  !sessionUsedSkill(allMessages)
) {
  return undefined;
}
```

新增的 `sessionUsedSkill(messages)` **镜像运行时判据** `findSkillUsageMatch`
（`agents/agent-tools.before-tool-call.diagnostics.ts:384-423`）：
即「一个 `read` 工具调用，其参数路径是某个技能的 `SKILL.md`」。
历史 transcript 里带的是同一套结构化 tool-call block（`toolCall` / `tool_use` / `function_call`），
所以**不需要 hook ctx 就能重建**这个判断。

两个实现细节：
- 判据跑在 `allMessages`（**全量**）而不是 `review.messages`（最近 80 条切片）上 ——
  否则会话早期的技能调用会被窗口切掉，又变成「用过技能却没进扫描」。
- `HISTORY_SCAN_MIN_MODEL_ITERATIONS` 保留作为兜底：没用过技能但聊得够长的会话照旧进。

**未覆盖**：`findSkillUsageMatch` 还有一条 `activation: "command"` 分支
（斜杠命令 `/skillname` 直接激活技能，走 `ctx.skillCommand`），历史扫描**暂时判不了**这条 ——
它不在 tool-call block 里，得另找 transcript 里命令激活的痕迹。

**与本条相关但未做**：`skill.used` diagnostic 事件里已有 `sessionId` / `sessionKey` / `agentId`
（`emitSkillUsedDiagnostic`），只是 `curator.ts` 的 `recordSkillUsage` 落库时丢掉了，
只留 `last_agent_id`（`skill_usage` 表）。若日后要做「**调用次数 ≥3 次**才扫」这条新需求，
**先补会话维度的落库**，否则判不出来。

---

## 判据（修完怎么验）

1. `plugin_state_entries` 里 `namespace='history-scan'` 的 `lastScanReviewed > 0`，
   且 `newestReviewedAt` 随新对话推进。
2. 找一个 assistant 条数 < 6 的近期会话，确认它出现在扫描产出的提案来源里
   （或按新口径确认「该会话确实调用过技能」）。
3. `older` 方向：`reviewedSessions` 的增长应≈走过的候选数，而不是像现在这样 8 / 已走到 10-22。
4. 复现配方的关键量：`session_windows` 计数 assistant 的 SQL 见下。

```sql
-- 每个会话的「轮次」（= 引擎的 countSkillModelIterations）
SELECT session_id, COUNT(*) c
FROM transcript_events
WHERE json_extract(event_json,'$.type') = 'message'
  AND json_extract(event_json,'$.message.role') = 'assistant'
GROUP BY session_id;
```

---

## 客户端已做（2026-10-26，本轮已改，未提交）

`src/renderer/components/workshop/WorkshopView.tsx`：

- 触发从「拨开关那个**动作**」改成「开关处于**开着**这个状态」——带开关启动 / 重进工坊页也补一枪。
  闸用「引擎已同步值」而非乐观值，避开引擎**硬重启（实测 48.6 秒）**把这一枪掐死。
- 扫描方向**固定 `newer`**（原来跟引擎三态走，`hasMore=true` 时给 `older`，够不着刚聊的）。
- 周期选「1 天」时，工坊页挂载期间**每 5 分钟**自动补一枪（静默，不弹 toast）。
  空扫免费：`batch.sessions.length === 0` 处 early return，不解析模型、不产生 LLM 调用。
- 兜底：方向被引擎拒（存在中断批次时 `history-scan.ts:161-163` 会 throw）就退回三态方向重发一次。

⚠️ **客户端改完也仍然扫不到短对话** —— 卡在本文的 A。上面这些只是把「能扫到的」扫到。

---

## 真机验证（2026-10-26 晚，门槛 A 已生效）

**配方**：dev 带 CDP（`ELECTRON_REMOTE_DEBUGGING_PORT=9222 npm run electron:dev:test`），
用 `window.electron.cowork.startSession({ prompt, cwd, activeSkillIds: [技能], agentId: 'main' })`
造一条只会 `read` 一次 SKILL.md 的短对话（自然产出 assistant = 2~3 条），
再调 `window.electron.skillWorkshop.historyScan({ direction: 'newer' })` 看游标。

| 扫描 | `reviewedSessions` | `lastScanReviewed` | `newestReviewedAt` |
|---|---|---|---|
| 基线（改动前） | 8 | 0 | 10-26T06:55:13Z |
| 第 1 枪：assistant=6 的会话 | 9 | 1 | 14:19:46Z |
| **第 2 枪：assistant=3 的会话** | **10** | **1** | **14:31:49Z** |

第 2 枪的 `newestReviewedAt`（`14:31:49.506Z`）与该会话 `session_windows.updated_at`
（`14:31:49.802Z`）对得上 —— **一条只有 3 条 assistant 的会话进了审阅**，
旧门槛下必被拒收 ⇒ 门槛 A 的改动确认生效。
（第 1 枪 assistant 恰好 = 6，卡在旧门槛线上，**不能**作为证据 —— 别拿它当验证。）

**自动触发同样确认在工作**：`lastScanAt` 出现了一次**非人工**推进（`14:41:08`，
此前一次人工扫描是 `14:32:30`），一次审了 7 个会话 —— 「开关开着 + 新建对话就触发」这条链成立。

---

## ⚠️ 关键区分：**扫到 ≠ 出提案**

同一晚实测：造了 **17 条**「请先阅读 X 技能的 SKILL.md，用一句话概括能力，不要执行脚本」的对话，
全部被自动扫进审阅（`reviewedSessions` 8 → 17、`lastScanReviewed = 7`、审阅 run 跑满 17 秒
且 `aborted=false` 无报错），但 **`lastScanIdeas = 0`、一条提案都没产出**。

原因不是闸门，是**材料**：审阅官（`history-scan-review.ts:69-70` 起的 incognito run，
`skillsSnapshot: { prompt: "", skills: [] }`、`toolsAllow: ["skill_workshop"]`）拿到的
只是「读了一遍说明书」的文本，**里面没有任何「技能不好用」的经验**，自然提不出改进。

**要产出提案，对话必须真的干活** —— 实测对照：

| 对话形态 | 时长 | assistant | 工具链 | 产物 |
|---|---|---|---|---|
| `diagram-maker`「读一下说明并概括」 | 45s | 3 | `read,read,read` | 无 |
| `xlsx`「生成带公式的销售表」 | **165s** | 6 | `read,read,exec,write,exec,exec` | **sales.xlsx 17KB** |

后者才是能喂出提案的材料。**排查「为什么技能没进化」时，先看对话有没有真实执行痕迹，
再看闸门** —— 否则会在闸门上空转（本轮我就先误判过一次）。

**另一个把排查带偏的噪音日志**：审阅 run 跑完，收尾钩子会再调度一次
「对审阅 run 自己」的 experience review，日志形如

```
[skills/workshop] experience review skipped: reason=below-depth-bar iterations=2 \
  session=agent:main:skill-workshop-history-scan:incognito-…
```

其中的 sessionKey **就是审阅 run 自己**（不是你的用户会话被深度门槛拒了）。
实时那道的门槛常量是 `EXPERIENCE_REVIEW_MIN_MODEL_ITERATIONS = 10`
（`experience-review.ts:31`），比本文的 6 还高一档，**但那条日志与「扫不到会话」无关**。

---

## 尚未修

- **B（游标越过）**：已掉进 `newestCursor` / `oldestCursor` 之间的历史会话**永久捞不回来**
  —— 修完 A 只保证**新发生**的会话能扫到。实测 `b7719a6a`（17:26，assistant=3、
  确有 `read` SKILL.md）就夹在两个游标之间，两个方向都够不着。
- **`activation: "command"` 分支**（斜杠命令 `/技能名` 激活）判不了 —— 它不在 tool-call block 里，
  `sessionUsedSkill` 抓不到。