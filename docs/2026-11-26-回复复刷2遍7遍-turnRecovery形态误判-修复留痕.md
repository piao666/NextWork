# 2026-11-26 修复留痕：回复复刷 2 遍 / 7 遍（CoworkTurnRecovery 形态误判）

诊断包：`小明最喜欢吃什么-9295564f-20261125-205907.zip`（问题一，刷 2 遍）、
`小明最喜欢吃蛋糕-e729abdd-20261125-211853.zip`（问题二，刷 7 遍）、
`生成一张再海边玩水的照片-cb50f639-20261126-112905.zip`（追加案，媒体轮刷 4 遍）。
前两包同一台测试机（NextWork Test，zskjyxgs）。引擎侧全程正常
（memory_write / memory_search / 媒体生成都对），重复**全部**是客户端自愈链误判造成的 re-drive。

---

## 症状一：NUM-001 问一轮回 7 遍（会话 e729abdd）

**判据串**：`terminal chat received: state=final` → 3ms 后
`[CoworkTurnRecovery] turn failed (error=); waiting ~1s before re-driving (model retry 1/3, session step 1/6)`
→ 每隔 5~10s 一次共 6 次重驱（`app/routing-ledger.jsonl` 21:16:05~13:16:49 恰好 7 条
steer 记录；转录 21:16:13~21:16:54 七条终稿，第 5 条起模型还从 deepseek-v4.1-flash-1017
换到 deepseek-v4-flash-0731）。

**根因**：每轮回复的收尾是 memory_search 的引擎标准来源引用行
`Source: MEMORY.md#L37-L42` —— 末字符 `2` 是裸数字，不在
`MID_SENTENCE_TRUNCATION_ACCEPTABLE_ENDINGS` 合法收尾表里 ⇒ `looksLikeMidSentenceTruncation`
判「半句截断」⇒ re-drive；重驱后模型复刻同款收尾 ⇒ 每轮再命中 ⇒ 6 步预算烧尽
（1 正常 + 6 重驱 = 7 遍）。已有的四道误伤闸全漏放：1123 加的 URL 闸只认
`https?://`，本地记忆引用行不带 http 前缀。模型 thinking 自己都在说
「用户已经连续多次问同一问题……可能是客户端自动重试」。

**落点**：`src/main/libs/agentEngine/coworkTurnRecovery.ts` ——
`looksLikeMidSentenceTruncation` 新增第六道误伤闸
`MID_SENTENCE_TRUNCATION_SOURCE_CITATION_LINE`：末行以来源标签
（`Source / 来源 / 出处 / 引用 / 摘自`，大小写不敏感）+ 冒号 + 非空内容开头 ⇒ 合法收尾。

**别再改回去的原因**：`Source: MEMORY.md#Lxx-Lyy` 是引擎 memory_search 的标准输出
格式，所有带来源引用收尾的记忆问答轮都会命中；闸不补，这类轮次全部复刷到预算烧尽。
与 1116 倒计时 / 1123 URL / 1124 无句号列表同族第六案，取舍口径一致：宁可漏判
少追一轮（正文真在 `Source: MEMORY.md#L3` 中间掐断会被放过），不可给完整答案白追一轮。

## 症状二：「记住小张的喜好」回 2 遍（会话 9295564f，数字员工 111）

**判据串**：第一遍是用户手点停止（`stop requested` → `This operation was aborted`），
46s 后用户手动重发；20:56:56.489 `handleChatFinal: textLen=107 finalTextLen=107`
正常落库 → 20:56:56.567 `turn failed (error=)` 误判 → re-drive → 3s 后第二遍。
`run end diagnostics` 里 `turn.currentText`（131 字）以过渡句开头：
`用户明确要求记住，我来把这条偏好持久化保存。`

**根因**：承诺句判定的入参是 `visibleFinalTextForDecision = turn.currentText`——
managed session 在判定前已被 `syncFinalAssistantWithHistory` 洗成**整轮 canonical 全文**
（131 字，history 回灌投影，含工具调用前的过渡句），160 字尾窗把过渡句整个圈进来。
过渡句里的「我来」命中 `DEFERRED_PROMISE_MARKERS`（该句无 你/您/条件词，
`USER_FACING_SIGNALS` 排除不掉）⇒ 误判「只承诺不执行」⇒ re-drive。而 memory_write
早已跑完（「Memory saved.」）、最终回复段（107 字，「已经记住了 ✅…」）是完成态收尾。
重驱后的回复不含承诺词，所以停在 2 遍。

**落点**：`src/main/libs/agentEngine/openclawRuntimeAdapter.ts`
handleChatFinal 后半段（`deferredPromiseProbeText` 定义处）——
`looksLikeDeferredExecutionPromise` 的入参改用**最终回复段**
`turn.currentAssistantSegmentText.trim() || visibleFinalTextForDecision`（syncFinal 洗出的
canonicalSegmentText / chat.final 的 finalSegmentText，均不含工具前过渡句）。
**长度下限刻意维持 `visibleFinalTextForDecision`**：承诺词真落在最终段时
（10-22 PPT 形态）该轮必须被追上，不能因段切分变短而漏。

**别再改回去的原因**：「收尾形态」语义只该看最后一段；canonical 全文是整轮投影，
工具调用前的过渡句（「我来把…保存。」）本来就是每轮都有的正常自述，混进尾窗
必然连环误命中。所有真案回归验证：1022 零工具单段（probe=全文，命中不变）、
10-22 有工具承诺句（probe=最后段=承诺句，命中不变）、1116 客套案
（probe=最后段含「我来帮你分析」，仍被 USER_FACING_SIGNALS 排除，行为不变）。

## 症状三（同日追加）：「生成一张再海边玩水的照片」回 4 遍（会话 cb50f639）

**与上两案的关系**：同一根因族（形态误判 → re-drive → 复刻 → 再命中 → 烧尽），
但触发判据是**第三个**——「谎称落盘」（looksLikeUnbackedFileWriteClaim），且媒体
轮护栏（`turn.mediaGenerationTurn`）本应兜底却失守。

**判据串**：11:23:57.348 `handleChatFinal: textLen=133`（回复正常落库，末尾
markdown 链接 `)` 是合法收尾，半句截断/承诺句都不命中）→ 11:23:57.401
`turn failed (error=)` → 11:24:44 / 11:25:13 两次同款（model retry 2/3、3/3）→
11:25:46.920 `not auto-retrying (reason=switch-not-allowed)`（手选模型不许换，
烧尽落中性提示）。模型 thinking 印证：「repeated because recovery」「Fourth
repeated recovery. Something wrong likely final response lacking MEDIA directive」。

**根因（三层叠加）**：
1. 回复「**已生成**一张写实风格的海边玩水照片。……「海边玩水照片**.png**」」命中
   谎报判据（VERB「已生成」裸形态 + TARGET `.png`）；
2. `nextclaw_image_generate` 不在 `DISK_WRITE_CAPABLE_TOOL_NAMES`——但它的产出
   **就是磁盘文件**（`filename: 海边玩水照片.png` 进 toolInput、产物路径进
   tool_result）。于是本轮核对 `hasTurnDiskWriteCapableToolCall` 判 false、全历史
   证据兜底 `hasSessionWriteEvidenceForClaimedFile`（同样只认该集合）也找不到证据
   → 误判「谎称落盘」→ re-drive 3 次 → 复刷 4 遍；
3. 媒体轮护栏失守的旁因：`isMediaGenerationTurn`（= hasMediaGenerationIntent）词表
   `MEDIA_OUTPUT_PATTERN` **没有中文「照片」**（只有英文 `photo`）——「生成一张再
   海边玩水的照片」ACTION「生成」命中但 OUTPUT 不命中 → 媒体轮判定 false →
   maybeAutoRetryTurn 的 media-generation-turn 护栏放行。（词表**刻意不修**：那张
   词表是「用户手选被悄悄换掉」的高危路径，文件头纪律明令「词表也不要加词」；
   写盘口径修好后不再依赖这道护栏。）

**落点**：`src/main/libs/agentEngine/openclawRuntimeAdapter.ts` —— 新增
`MEDIA_GENERATION_TOOL_NAME_PATTERN`（三品牌前缀 lobsterai/nextclaw/nextwork ×
image/video，与渲染层 getMediaToolKind 全集同口径）+ `isDiskWriteCapableToolName`
helper；`hasTurnDiskWriteCapableToolCall` 与 `hasSessionWriteEvidenceForClaimedFile`
两处判定统一换用。

**别再改回去的原因**：①媒体生成工具的产出就是 png/mp4 磁盘文件，语义上本来就属于
「跑过它就有可能真的产生了文件」这个集合，比 shell 还确定；②护栏方向分析无退化——
两道判定查的都是**实际调用记录**（tool_use 行的 metadata.toolName）：媒体轮真调过
工具 → 宣称产物不算谎报；没调过（真谎报）→ 仍判 false，闸门照旧接住；证据兜底按
文件名精确比对（claimedNames ∈ toolInput/tool_result），宣称别的文件不误放；
③用正则而非往 Set 加字符串：三品牌前缀逐个枚举会在下次品牌更名时再漏一批
（1126 媒体工具品牌分裂同款事故）。

## 测试

`coworkTurnRecovery.test.ts`：
- 「1126 现场：以本地记忆来源引用行收尾不算半句截断」（含大小写、中文标签、
  引用行后还有正文、空标签行四个边界）
- 「1126 现场：工具前过渡句带『我来』，最终回复段不带」（canonical 判 true 的
  误判复现 + 107 字段判 false 的 probe 依据，两行都钉死）
89 用例全绿。

`openclawRuntimeAdapter.test.ts` 489 用例全绿（487 + 症状三新增 2 条）：
- 「media generation tool calls count as write evidence for claimed output files」
  （现场原文复述产物 → 证据认领；宣称没生成过的文件 → 照旧不认）
- 「a turn that called a media generation tool counts as disk-write capable」
  （三品牌 6 个工具名全认；零工具轮反向保底仍 false）

## 本轮没有覆盖

- **每次重驱仍会真实烧一次模型调用**（重复扣费）：本次只治「误判发起」，若将来
  出现新的误判形态，重复计费照旧发生。这个闸门族已是第六案，每案都在补窄闸——
  若再出新形态，值得考虑结构性方案（如 re-drive 前对「上一轮正文与上上一轮正文
  高度相似」的轮次直接放弃重驱）。
- **`MEDIA_OUTPUT_PATTERN` 词表没有中文「照片」**（症状三的旁因③）：导致
  isMediaGenerationTurn 漏判、媒体轮护栏与媒体路由对「照片」措辞不生效。**刻意
  不修**——那张词表决定「用户手选模型是否被换成 agent 默认」，是已翻车三次的高危
  路径（mediaTurnModelRouting.ts 文件头纪律：词表不加词）。症状三修好后本 bug 不再
  依赖该护栏；若将来要加，先看文件头 2026-11-10 一节。
- 第一遍「用户点停止」→ 46s 手动重发的链路本身正常（非 bug）。
- 测试机环境根因（欠费 403 日志、断网探测）不在本次范围。
- 全量 tsc 在 renderer 层有 codemirror / dnd-kit 依赖缺失报错（.bin 误删事故遗留，
  与本次无关，改动两文件零报错）。
