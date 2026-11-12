# 2026-11-07 修复留痕与判据索引：引擎降级占位符被当权威正文，已落库的完整回复被改写

来源诊断包：`比赛助手-3feff769-20261107-175944.zip`（会话 3feff769，项目根目录）。
提交：`4d71dda7d`。

---

## 1. `chat.history omitted: message too large` —— 完整正文被换成 41 字符占位符

**症状**：
用户看到报错串 `chat.history omitted: message too large`。界面上一条本应很长的回复
变成 `[chat.history omitted: message too large]` 这 41 个字符；`messages.jsonl`
里落库的 content 就是这串占位符，原文在界面上无法恢复。

**判据串**（按出现顺序即可锁定现场）：

```
chat.final textLen=182632
persisting assistant segment at chat.final ... persistedLen=182632        ← 已正确落库
[Debug:syncFinal] canonicalSegmentText length: 41 committed.length: 0
  segment: [chat.history omitted: message too large]
[Debug:syncFinal] updating last segment: 182632 -> 41                     ← 被覆盖
```

`main-*.log` 里 `updating last segment: <大数> -> 41` 这个形状就是本问题的签名。
41 = 占位符长度，永远固定。

**根因**：
引擎 gateway 的 `chat.history` 有一套单条字节闸
（`openclaw/src/gateway/server-methods/chat-history-budget.ts`）：

- `CHAT_HISTORY_MAX_SINGLE_MESSAGE_BYTES = 128 * 1024` —— 单条消息 UTF-8 字节数上限；
- 超限时整条替换成 `CHAT_HISTORY_OVERSIZED_PLACEHOLDER`：
  `[chat.history omitted: message too large]`，保留 role/timestamp/`__openclaw`
  元数据，只把正文换掉；
- 连占位符都塞不下时用兜底哨兵 `CHAT_HISTORY_UNAVAILABLE_SENTINEL`：
  `[chat.history unavailable: transcript too large to display; the full history is preserved on disk]`。

这套闸是**上游 v2026.8.1 初始 import 自带**（commit `a5e239430`），
`grep -rln "message too large" scripts/patches/` 为空，不是我们的 patch。
它本身是正当的 WS 单帧保护，整页另有 6MB 的 `DEFAULT_MAX_CHAT_HISTORY_MESSAGES_BYTES` 兜底。

**真正的缺陷在客户端**：`syncFinalAssistantWithHistory` 把降级后的 history 当成权威正文，
不做任何识别就覆盖本地段落。`openclawHistory` 是**所有** `chat.history` 回灌链
（cron 对账、子代理 backfill、渠道对账、syncFinal）的公共取字口，此前对这两条哨兵零防护。

注意这是**字节闸不是字符闸**：调 `CHAT_HISTORY_TEXT_MAX_CHARS` 挡不住。
本次现场是 182632 字符 / 280446 UTF-8 字节（中文占 3 字节），字符数远没到 50 万上限，
字节数却早过了 128KB。

**落点**：

`src/main/libs/openclawHistory.ts`
- 新增 `CHAT_HISTORY_DEGRADED_SENTINELS`（两条哨兵常量）与 `isChatHistoryDegradedSentinel`
- `extractGatewayMessageText`（公共取字口）命中哨兵返回空串 —— 一处收口覆盖全部回灌链
- 新增 `isGatewayMessageDegraded(message)`：判定消息**原始正文**是不是哨兵。
  必须看原始正文：`extractGatewayMessageText` 返回空串之后，
  「取最后一条 assistant」语义会顺着退回更早的段，拿中间工具轮的话冒充本轮正文。

`src/main/libs/agentEngine/openclawRuntimeAdapter.ts`
- `historyHasDegradedAssistant(messages)` / `currentTurnHasDegradedAssistant(messages)` 两个判据 helper
- `syncFinalAssistantWithHistory`：本轮见降级 → `canonicalText = ''` → 走既有
  `if (!canonicalText) return` 早退，**保住已落库原文**；同时把
  `finalHistorySawAssistantText` 置真，否则 cron 会把这轮判成「静默完成」并把回复删掉
- `extractLastAssistantSegmentInTurn`：最后一条 assistant 降级时返回空串，防止退回更早的段
- `syncCronRunHistory`：整窗见降级 → 更新 cursor **之前** return，整趟跳过
- `reconcileWithHistory`：同上

**别再改回去的原因**：
- 降级不是「少一条正文」这么简单。对 `syncCronRunHistory` / `reconcileWithHistory`
  这类整段对账，权威条目少一条会让 `findTailAlignment` **整体错位**，
  退到 -1 就触发 full replace，把本地**已正确落库**的正文连同相邻条目一起抹掉。
  命中就该整趟放弃——history 不可信，宁可不写也不能写坏。
- `finalHistorySawAssistantText` 置真是必须的。不置真，cron 那条「静默完成 → 删回复」
  的路径会把用户看得到的回复删掉，比截短更糟。
- 判定必须看原始正文（`isGatewayMessageDegraded` 用 `extractGatewayMessageTextRaw`），
  **不能**复用 `extractGatewayMessageText` 的结果：剥离逻辑一旦改动，空串就分不清
  「哨兵」和「正文本来就空」。
- 反例边界：正文只是**引用**了哨兵字符串（例如用户在讨论这个占位符）不算降级，
  判据是 trim 后**全等**，不是 includes。

**测试钉住的点**（`src/main/libs/openclawHistory.test.ts` → `rejects gateway degraded sentinels`）：
- `extractGatewayMessageText` 对两条哨兵都返回空串（string content / block content 两种形态）
- `extractGatewayHistoryEntry` 把降级 assistant 整条丢掉，同窗其它条目不受影响
- `isGatewayMessageDegraded` 看原始正文（含字符串入参）
- 「正文引用哨兵」不误判

---

## 本轮没有覆盖

1. **模型跑飞本身没有任何闸**。那 182632 字符的正文是 kimi-k3 的失控输出
   （大段乱码，结尾「（现在不理你了，我跑死了）」，output 63627 tokens）。
   本次的占位符「碰巧」挡住了这坨垃圾，但客户端对**可见正文长度**仍然零上限——
   下次同样的跑飞如果只吐 100KB（刚过不了 128KB 字节闸）就会原样落库上屏。
   方向：在落库前给可见正文加一道上限判断 + 明确提示，需产品拍板阈值与文案。**未动手。**
2. **已损坏的那条消息没有重刷入口**。完整原文还在
   引擎侧 `engine/transcript-events.jsonl`（seq 3056，182632 字符），但客户端没有任何
   从转录重建单条消息的路径。本次只保证「不再覆盖」，不保证「修回」。**未动手。**
3. 同一现场第三次 omit（17:53:55）命中了一条 **user** 消息
   （Local Time Context，333400 字节）。user 正文被降级同样会让对账条目缺失，
   本次的整窗跳过闸已顺带覆盖（`historyHasDegradedAssistant` 只看 role=assistant，
   **user 侧未单独加判据**）——如果后续出现 user 消息降级导致的错位，从这里接手。
