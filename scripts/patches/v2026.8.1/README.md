# OpenClaw v2026.8.1 patch notes

## NextWork 产品身份与第三方内容边界

`zzz-openclaw-nextwork-product-identity.patch` 在 `NEXTWORK_RUNTIME_IDENTITY=1`
时使用产品身份，移除把依赖项目文档和仓库默认为本产品资料的引导；不改工具协议、
真实路径、用户提供的第三方内容。全量、精简及空提示词模式均覆盖，缓存键区分运行身份。
未设置此变量时保留上游行为。桌面端启动网关时设置变量，同一网关的 IM 回复也使用它。

该补丁在任务 cwd 等提示词补丁之后应用，因此使用 `zzz-` 前缀。应用器有强校验，
升级清单已登记；源码测试覆盖身份、缓存、真实路径与发送给模型的请求结构。
必须重建 runtime 并在任务结束后重启应用才会启用，不能只热更新 renderer。
不代表模型请求中的所有技术标识都消失，也不修改钉钉注册服务主动发送的欢迎消息。
配置与验收边界见 `docs/2026-10-20-product-identity-and-dingtalk-registration.md`。

## ⚠️ 6.1 有、8.1 未落地且未退役的 3 个 patch（2026-10-13 核实）

这三条 patch 在 `scripts/patches/v2026.6.1/` 里存在，8.1 树里**没有**，而且**既不在
`RETAINED_PATCHES` 也不在 `RETIRED_PATCHES`**。没有任何机制会发现这件事 ——
`v20260801UpgradeDecisions.test.ts` 的 `ships exactly the reviewed patch set` 只把 **8.1 目录**
与白名单做集合相等，「6.1 目录里有没有 patch 没被处置」不在检查范围内，漏掉不报错。
本节存在的唯一目的：**别让下次升级的人把它们当「疑似缺失」从头再查一遍。**

**完整判据**（复核用）：

```sh
comm -23 <(ls scripts/patches/v2026.6.1/*.patch | xargs -n1 basename | sort) \
         <(ls scripts/patches/v2026.8.1/*.patch | xargs -n1 basename | sort)
```

17 个差集里 13 个在 `RETIRED_PATCHES`（明确退役），1 个是 1013 当天的
`zz-openclaw-cjk-billing-failure-copy.patch`（已由 `openclaw-cron-failure-copy-zh.patch`
重新落地，见下一节），剩下就是本节这三条。

**定性方法**（三步，缺一不可）：① 反向 `git apply -R --check --directory=openclaw` ——
能打上说明树里已有等效 post-image；② 把 patch 里新增的**特征符号**在 `openclaw/src/` 里 grep
—— 零命中说明上游没有原样保留；③ 逐条读语义比对，因为上游可能换了实现形态。
⚠️ 第②步必须有对照组：这三条查的时候，同批查的 `REASONING_ONLY_RETRY_INSTRUCTION` 与
`hasAttemptTerminalState` 在 8.1 树里**都有**，证明 grep 不是假阴性。

### `openclaw-cron-yield-descendant-finalization.patch` —— 部分吸收，残留风险小

- **已吸收的那半**：「后代结算」。8.1 的
  `cron/isolated-agent/delivery-dispatch-policy.ts:119-175` 的 `resolveDescendantSubagentFollowup`
  + `spawnOnlyHandoff` 门禁 + `CronRunContinuationSession`（`run-session-state.ts:70`）配合
  `agents/subagents/completion/subagent-completion-delivery.ts:113-158` 的 agentTurn 恢复父会话，
  **形态比 patch 更宽**。patch 里只被 mock 的两个函数在 8.1 是真实代码：
  `cron/isolated-agent/subagent-followup.ts:25` `readDescendantSubagentFallbackReply`、
  `:92` `waitForDescendantSubagentSummary`。
- **缺的那半**：显式 yield 续跑循环 —— `MAX_CRON_YIELD_CONTINUATIONS = 6`、
  `buildCronYieldContinuationPrompt`，以及 `attempt.ts` 的排队 steering 守卫（8.1 改成
  `sessions_yield` 立即 abort 当前 run）。
- **影响**：小。8.1 靠「每次子代完成 → enqueue agentTurn」覆盖了「恢复同一 run 继续干活」，
  只是没有 6 次的封顶循环；**没有实证缺陷**。唯一残余不确定：8.1 剩的那条 interim 重试明确
  排除有后代的 run（`run-executor.ts:1037-1090`，`!hasFreshDescendants && !hasActiveDescendants`）。

### `openclaw-dashscope-context-cache.patch` —— 部分吸收，**有实际影响**

- **能力本体还在**：把 `cache_control` 打到 openai-completions payload 的逻辑搬到了
  `packages/ai/src/transports/openai-completions-params.ts:300-384`
  （`resolveAnthropicCacheControl` / `applyAnthropicCacheControl`，在 `:504-506` 调用）。
- **缺口 1**：运行时开关 `contextCacheProvider` / `contextCacheMode` 消失（全树 grep 不到）。
  8.1 里等价声明只能靠 **config 级**的 `model.compat.cacheControlFormat: "anthropic"`
  （`src/config/zod-schema.core.ts:354`）—— per-model，不是运行时 params。
- **缺口 2（致命）**：`src/agents/embedded-agent-runner/prompt-cache-retention.ts:49` 的显式旁路
  没了，仍是 `if (!family && !googleEligible && !cacheKeyEligible) return undefined;`，末尾 `:66`
  也只 `family === "anthropic-direct"` 才返回 short。**自建 openai-completions provider 的
  `cacheRetention` 仍会被直接丢弃** —— 这正是该 patch 当初存在的理由。
- **影响**：lobsterai-server 上的 DashScope/Qwen 与 `claude-sonnet-4-6-YoudaoInner` 代理
  **拿不到 prompt 缓存**（成本 / 延迟，不是故障）。8.1 仅有的两条自动 anthropic 标记路径
  （OpenRouter 的 `openai-completions-compat.ts:161-164`、各 extension 自建 wrapper）都命中不了
  这两个场景。

### `openclaw-kimi-k3-length-continuation.patch` —— 部分吸收，**且上游反向变了**

- **已吸收**：config `thinkingLevelMap`（`src/config/zod-schema.core.ts:465-478`，连注释都逐字
  相同）、`hasAttemptTerminalState`（重构进
  `run/attempt-terminal-evidence.ts:76-98`）、incomplete-turn 的可见性分类。
- **缺的**：length 截断后的**自动续写重试**（`DEFAULT_LENGTH_LIMITED_RETRY_LIMIT = 1`、
  `LENGTH_LIMITED_RETRY_INSTRUCTION`、`resolveLengthLimitedRetryInstruction`）——
  `run.ts` 里没有任何 length 续写计数。
- **上游是反向选择的**（这条最关键）：8.1 的
  `run/incomplete-turn-classification.ts:65-68` 判 `stopReason === "length" && !hasTerminalOutput
  && !hasAssistantVisibleText` —— 比 6.1 patch 版多了 `&& !hasAssistantVisibleText`。即
  **6.1 patch 认为「length + 有可见文本」仍是 incomplete（该续写）；8.1 认为那是已完成的半截
  答案，直接投递并附 `TRUNCATED_REPLY_NOTICE_TEXT`（`run/incomplete-turn-resolution.ts:251`），
  不重试。** `run/terminal-resolution.ts:605` 就是「投递半截文本 + 截断提示」那条分支。
- ⚠️ 因此 patch 里那条测试（`surfaces token-limited partial text as an incomplete turn after
  retries`）在 8.1 的语义下**不成立** —— 若要迁这条，是在推翻上游的取舍，以后每次合上游都要对拉。

**处置（用户 2026-10-13 拍板）**：**先记档，不迁移、不标退役**。日后要处理时的落点分别是 ——
dashscope 那条收益最实（重加运行时开关 + retention 旁路）；kimi 那条需要产品先确认「确实要
截断后自动续写」；cron yield 那条基本不用动。

## 本地 skip-worktree 标记（0920）

`openclaw-antml-tool-call-sanitizer.patch`、`openclaw-chat-send-tools-allow.patch`、
`openclaw-weather-ip-curl.patch` 应用到平级引擎树后，工作副本会常年处于已修改状态
（构建链 apply patch 的痕迹，运行时生效但不需要提交）。这些文件已在本地打了
`git update-index --skip-worktree`，`git status` 不再显示：

- `openclaw/packages/gateway-protocol/src/schema/logs-chat.ts` + `.test.ts`
- `openclaw/skills/weather/SKILL.md`
- `openclaw/src/agents/embedded-agent-helpers.sanitizeuserfacingtext.test.ts`
- `openclaw/src/agents/embedded-agent-runner/run/attempt-system-prompt-prepare.ts`
- `openclaw/src/gateway/server-methods/chat-send-handler.ts` + `chat-send-request.ts`
- `openclaw/src/shared/text/assistant-visible-text.ts`
- `openclaw/src/agents/sessions/tools/read.ts`（0923 的 `openclaw-read-binary-guard.patch` 引入）

注意：标记是本地索引态，不随仓库分发；pull/merge/cherry-pick 若同时改动这些文件，
git 会以 "would lose skipped worktree changes" 拒绝——先
`git update-index --no-skip-worktree <file>` 解标记，更新后由构建链重新 apply 即可。

## Auth migration config commit

`openclaw-auth-migration-config-commit.patch` adds an optional
`persistConfig(cfg): Promise<void>` callback to the upstream auth migration
owner. LobsterAI uses it to persist migrated auth metadata before the owner
archives the original credential files. This boundary is internal to the owner;
writing configuration after the function returns is too late to preserve retry
behavior when the config write fails.

The callback runs only when the current candidate changes configuration, after
any required SQLite import has been verified. It also covers AWS SDK markers
that have no credential rows and config-only credentials that have no source
JSON files. The original source and its existing archive history remain intact
if the callback rejects. Existing callers without the callback are unchanged.

The host callback must persist with optimistic concurrency checks, surface a
failed commit, and retry with freshly loaded configuration. It must not replace
the owner's credential parser or write authentication SQLite tables itself.
LobsterAI holds the upstream stopped-Gateway maintenance lock around this work.

Validation from the LobsterAI checkout, after applying patches and rebuilding
the startup migration helper:

```sh
OPENCLAW_STARTUP_MIGRATION_RUNTIME=<runtime-dir> npm test -- openclawAuthProfileMigration
```

Fixtures use temporary state and synthetic credentials. Required cases include
ordinary non-main-agent migration, marker-only config persistence, failed config
commit followed by retry, and repeated startup without unrelated config changes.
Remove the patch once the pinned upstream owner provides an equivalent commit
boundary.

## 定时任务无人值守前言中文化（0921）

`openclaw-cron-unattended-preamble-zh.patch` 把定时任务注入的无人值守前言
（`src/cron/isolated-agent/run-prepare-runtime.ts` 的 `appendCronUnattendedRunPreamble`）
改写为中文。这段文本会拼进每个 cron 任务轮次的用户消息，直接显示在会话里，用户在界面上
看到的就是它。

翻译只动文案：`${SILENT_REPLY_TOKEN}` 占位符、`opts.externalHook` 分支、拼接顺序
（`commandBody\n\n` + core + trustedExtra）全部保持原样，所以静默回复识别（NO_REPLY）
与外部 hook 的安全包裹行为不受影响。`run.message-tool-policy.test.ts` 里逐字断言这段
前言的用例同步改为中文片段，其中 external-hook 分支的「不包含 trustedExtra」断言改查
中文短语。

运行时产物（`gateway-bundle.mjs` 与 `dist/` 下的 isolated-agent、worker chunk）已按同一
文案热修，重启引擎即生效；重新构建引擎时由本补丁重新写入。

## 侧边聊天 owner 对齐已发布 generation（0923）

`openclaw-btw-published-runtime-parity.patch` 修的是侧边聊天（`/btw`）的持久性失败：

```
⚠️ /btw failed: prepared model runtime owner was not published for <stateDir>/agents/main/agent
```

同一时刻主对话完全正常，所以这不是 owner 缺失，而是**唯一匹配的 configured owner 对不上**。

机制：`/btw` 走只读路径 `loadPreparedModelRuntimeSnapshot`（`src/agents/btw.ts`），gateway
生命周期一旦激活，`activateStandalonePreparedModelRuntime` 就拒绝为它自建 owner
（`src/agents/prepared-model-runtime.ts` 的 `gatewayLifecycleActive` 判断），因此它只能命中
gateway 发布的那个 configured owner，而且不会自愈；主对话走 run/lease 路径，生命周期活跃时
会静默 rebind 到已提交的 configured owner（`src/agents/prepared-model-runtime-lease.ts`），
所以同一份错配在主对话里是不可见的。

回退匹配（`resolvePublishedOwner`，`src/agents/prepared-model-runtime.owner.ts`）里
`agentDir`、`inheritedAuthDir`、`workspaceDir` 三项是**严格相等**（只有请求侧为 undefined 时才
通配），而 gateway 发布 owner 时捕获的是**启动那一刻**的 `agentDir`、legacy 继承鉴权目录和
工作区。原实现让 `/btw` 用当前 config 把这三项重新推导一遍，一旦运行期 config 变化
（换 home、workspace 配置下发、鉴权所有权从 legacy-main 翻转为 state-db 等），推导值与 owner
上冻结的值发散 → 回退筛出 0 个候选 → 抛上面那条错。

修法：`/btw` 先经 `loadPublishedGatewayReplyDispatchRuntime({ agentId })` 借用已发布 generation
的身份（`agentDir` / `workspaceDir` / `inheritedAuthDir`）再请求，与主对话同源；拿不到发布
generation 时（未激活 gateway 的直接内嵌调用方，例如 TUI）原样回退到 config 推导值，行为不变。
`PreparedReplyDispatchRuntime` 因此多一个 `inheritedAuthDir?` 字段——它是 owner 发布时冻结的
值，无法从后续 config 重新推导。

配套注意：`/btw` 从不传 `runtimePluginSelections`，所以它 100% 走的是回退分支而不是精确键；
这条路径上的严格字段任何一项发散都会直接表现为用户可见的失败，后续再动
`btw.ts` 的请求参数时要保持与已发布 owner 同源。

## read 工具二进制文件守卫（0923）

`openclaw-read-binary-guard.patch` 修的是 `read` 工具把二进制文件当 UTF-8 文本内联，
导致整轮对话被上游拒掉：

```
请求内容异常，请重新发送或新建对话后重试。
rawErrorMessage: LLM request failed: provider rejected the request schema or tool payload.
```

复现输入是 10 个附件（3 docx + 7 pdf）的一轮。上游 provider 返回 400/422 且响应体无法
归类时，`src/agents/failover/classification-rules.ts` 归类为 `format`，
`src/agents/failover/user-copy.ts` 的 `PROVIDER_SCHEMA_REJECTION_USER_TEXT` 就产出上面那句
兜底文案——字段级原因在这一层被丢弃，所以 UI「技术详情」看不出真因。诊断包取证：
7 条 tool_result 各 8014 字符，docx 以 `PK\u0003\u0004` 开头（ZIP）、pdf 以 `%PDF-1.4`
开头，NUL 字节计数 46-124，全部是原始二进制；模型当轮还自述"我看到这些文件是二进制
格式（docx）"，证明它看到的是乱码。

`src/agents/sessions/tools/read.ts` 的文本分支此前唯一的守卫是 `image/*`：docx 与 pdf
既不是图片、又不是合法的 UTF-8 文本，却直接走 `buffer.toString("utf8")`。同一引擎别处
都有防护，只有 read 漏了——`src/gateway/server-methods/workspace-fs.ts` 的
`decodeUtf8Strict()` 早就写着 "NUL bytes are valid UTF-8 but mark binary payloads we
refuse to inline"，`src/agents/shell-utils.ts` 的 `sanitizeBinaryOutput` 也在 exec 输出侧
剥过 `\p{Format}`/`\p{Surrogate}`；`read.ts` 自己那条 `File contains no readable text`
挂在 `totalFileLines === 0` 上，而二进制 split 出的"行"很多，永远走不到。

判据**只认 NUL 字节**（`buffer.includes(0)`），刻意不叠加 fatal UTF-8 解码：Windows 上
GBK 编码的文本文件经 `ops.decodeText`（`decodeWindowsTextFileBuffer`）解码本就合法，用
严格 UTF-8 判定会把它们误杀成二进制。命中后解码短路为空串，并由新增的
`if (isBinaryPayload)` 分支输出
`Binary file (N bytes) is not inlined as text. Extract its contents with a command instead
of read.`——文案不写死平台命令（引擎跨 macOS/Windows/Linux），只把模型从"重试 read"引向
"用命令提取"，这正是复现会话里模型后来自己走通的那条路。

既有测试不受影响：`read.test.ts` 里 `File is empty (0 bytes).` 与
`File contains no readable text (3 bytes).` 两条断言分别用空 buffer 与 BOM-only
`Buffer.from([0xef,0xbb,0xbf])`，都不含 NUL。

该补丁已在 `scripts/apply-openclaw-patches.cjs` 的 `v20260801StrongPatchValidators`
登记强校验（断言 `read.ts` 含 `const isBinaryPayload = buffer.includes(0);` 与上述文案
片段）。登记的必要性在于：补丁应用失败时该脚本有一条"双向 dry-run 都失败即静默当已
应用"的容忍分支，而这里漏修的表现是整轮对话失败，必须让它硬失败而不是被静默吞掉。

## edit 工具 no-op 不再终止整轮（0924）

`openclaw-edit-noop-no-terminate.patch` 修的是「对话任务自动中断」——模型用 `edit` 修
一处**归一化后看不出差别**的文本时，整轮对话被静默掐断，用户看到任务做一半停了。

复现（2026-09-24 客户机诊断包，任务=生图 + 写 docx）：模型写 `make_docx.js` 时中文正文
用了 ASCII 双引号，`p("……AI 正从"可选"能力演变为……")` 把 JS 字符串截断，脚本报
`SyntaxError: missing ) after argument list`。模型判断正确、随即调 `edit` 把这两个 ASCII
引号改成全角 `“可选”`——**这是修复该 SyntaxError 的正解**。工具却回
`No changes made to .../make_docx.js. The replacement text is identical to the original.`
（`details: {changed:false}`），一条 111 字符的收尾语之后本轮结束，docx 从未生成。

机制：`src/agents/sessions/tools/edit-diff.ts:690` 的 `splitNoOpEdits` 用
`normalizeForFuzzyMatch` 比较 oldText/newText，而该函数经 `foldFuzzyCharacters`
（`:32-38`）把 smart quotes 折成 ASCII `"`：

```
"\u201C" → '"'，"\u201D" → '"'
```

于是 `"可选"` 与 `“可选”` **字面不同、归一后完全相同** → 判为 noOp →
`realEdits.length === 0`。该分支原本返回

```ts
return {
  ...textResult(`No changes made to ${path}. ...`),
  terminate: true,          // ← 上游 v2026.8.1 原生，非我们引入
};
```

而 `terminate: true` 在 runner 侧的语义是「这个工具批次有意结束了本轮」：
`embedded-agent-runner/run/incomplete-turn-recovery.ts` 的 `resolveSettledToolBatchEvidence`
据此置 `intentionalTermination`（要求 `stopReason === "toolUse"` 且全部工具
`terminate === true`），`resolveSettledToolTerminalContinuationInstruction` 随即
`return null`（`:347`）→ **不生成续跑指令，本轮直接收尾**。

也就是说「这次编辑没产生变化」被升级成了「整个任务结束」。而 noOp 判定本身对中文写作
是结构性误伤：ASCII 引号与全角引号混用极常见，引号互相转换又恰好是 JS/JSON 字符串里
最常见的一类修复，命中即中止，不是偶发。

补丁删掉 **两处** `terminate: true`，它们的语义是同一类：

1. `realEdits.length === 0` 的 fuzzy no-op 返回（`edit.ts:450-458`）；
2. `EditNoChangeError` 的 catch 分支（`edit.ts:529-538`）——`getNoChangeError`
   （`edit-diff.ts:465`）只在「替换后内容与原文完全相等」时抛，其自带文案就写着
   `This might indicate an issue with special characters or the text not existing as
   expected`，即工具自己也不确定改动是否落地。

两处都改成只回报 no-op、让**模型**另选路径（复现会话里模型本来就会改用 write 或引号
转义），而不是让 **runner** 结束任务。

**刻意不改的**：`splitNoOpEdits` 的 fuzzy noOp 判定本身。它服务于 `edit` 的模糊定位与
`applyEditsPreservingNormalizedContent`，收紧（例如「引号折叠不算 noOp」）会波及整条
fuzzy 匹配链，风险远大于收益。**已知限制**：本补丁只是把后果从「整轮终止」降级为
「本次编辑无效」，模型需自己发现 noOp 并换招；上游 `foldFuzzyCharacters` 对
U+201C/U+201D/U+201E/U+201F 的折叠仍在。

该补丁已在 `scripts/apply-openclaw-patches.cjs` 的 `v20260801StrongPatchValidators`
登记强校验：断言两处哨兵注释存在，且以 `forbiddenSnippets: ['terminate: true,']`
禁止该模式回潮——只断言注释的话，「回退一个分支、留一个分支」这种半吊子改动仍会漏过，
而它的表现依旧是整轮中断。

**当时刻意保留的同类出口（1010 已被推翻，见下一节）**：`src/agents/sessions/tools/write.ts`
原有第三处 `terminate: true`（`precheck.state === "same"`，文案
`No changes made to ${path}. The file already has identical content.`），0924 当时**不动它**。
理由是判定方式不同类：`readOriginalWriteState` 做的是**精确逐字节比较**，工具确定无疑
"文件已经是你要的样子"，此时模型继续对同一文件写同样内容通常意味着它在原地打转，
终止反而是保护；而 edit 的两处（fuzzy 归一比较、`getNoChangeError`）都是**工具自己
看不清**改动是否落地，模型有正当的下一步（换改法），终止才是误伤。

这个理由只回答了「比较是否确定」，漏掉了「工具结果是否等于任务结束」——
2026-10-10 的客户诊断包（`对对对.zip`）证明它同样会吞掉整轮，现已删除。

### 运行时产物热修（dev 立即生效）

dev 跑的引擎在 `vendor/openclaw-runtime/win-x64/`（`openclaw/dist/` 是同一份 build 的
复制）。**当前需要热修的完整清单见下一节**；下表是 0924 edit 那轮的形态，文件名里的
hash 会随 build 变化：

| 产物 | 形态 |
| --- | --- |
| `openclaw/dist/sessions-*.js` | 未 minify，`{ changed: false }),\n…terminate: true` |
| `vendor/openclaw-runtime/win-x64/dist/sessions-*.js` | 同上 |
| `vendor/openclaw-runtime/win-x64/dist/worker/worker.mjs` | minified，`{changed:!1}),terminate:!0};` |
| `vendor/openclaw-runtime/win-x64/gateway-bundle.mjs` | minified，同上 |

两个 minified 产物里 `{changed:!1}),terminate:!0};` 共出现 **3 次**（edit 两处 + write
一处），热修必须按各工具独有的文案锚定，否则会误删别处。`gateway.asar` 属发版布局，
不在此列。

## write / apply-patch 的 no-op 也不再终止整轮（1010）

`openclaw-write-noop-no-terminate.patch` + `openclaw-apply-patch-noop-no-terminate.patch`
补的是同一个 root cause 的另外两条出口：**no-op 被 runner 读成「任务结束」**。

**复现（2026-10-10 客户诊断包 `对对对.zip`，会话 `f145df02-2a1a-4477-9f95-1ba0061f4c32`，
标题「你是谁？」）**：用户发「比例不行，而且层级不明显」，模型思考后调 `write` 重写
`/Users/limengke/NextWork/project/js/level.js`，内容与磁盘**逐字节相同**，工具回
`No changes made to js/level.js. The file already has identical content.`。此后 runner
直接收尾：整轮 1m43s，**没有任何可见回复**，用户看到的是
`[模型未输出内容] 模型已完成思考但未生成可见回复。`

**链路**（引擎日志 `openclaw-2026-10-10.log`，UTC 08:17:44–08:18:24）：

```
08:18:24 embedded run tool start: runId=f143a195… tool=write
08:18:24 embedded run tool end:   runId=f143a195… tool=write
08:18:24 embedded run agent end:  runId=f143a195… isError=false   ← 工具后直接收尾
08:18:24 embedded run prompt end: durationMs=39394               ← 没有第二轮 prompt start
```

工具结果 13ms 就回来了（`readOriginalWriteState` 判定 `same`），**没有第二次 LLM 调用**。
客户端侧 `main-2026-10-10.log:22835` 记的正是兜底出口：
`[OpenClawRuntime] thinking-only response detected after waiting for follow-up`。

机制与 edit 那节完全同源：`terminate: true` → `resolveSettledToolBatchEvidence` 置
`intentionalTermination`（`stopReason === "toolUse"` + 全部工具 `terminate === true`，
本轮两条都满足）→ `resolveSettledToolTerminalContinuationInstruction` 在
`incomplete-turn-recovery.ts:388` `return null` → 不生成续跑指令。

**加重因素（不是根因）**：该会话上下文已近满窗，引擎把输出预算夹到极小——
`[completions] clamp_max_tokens provider=lobsterai-server model=qwen3.6-flash
requested=32768 output=3758 effectiveContext=200000 estimatedInput=196241`。即使不
`terminate`，3758 tokens 也被长思考吃掉大半。但「整轮一个字都没吐」是 `terminate`
造成的：没有它，模型至少能拿到一次续跑机会说话。

**`apply-patch` 同类**：`src/agents/apply-patch.ts` 原来也在 `result.noOp` 时返回
`...(result.noOp ? { terminate: true } : {})`，其 noOp 判据是
`normalizeUpdateComparison`（只把 CRLF 折成 LF、补一个尾换行）——比 write 的逐字节
更"宽容"，属于"工具看不清这次 patch 是否真的落地"，与 edit 的两处同性质，一并删除。

**为什么删掉 terminate 不会让模型原地打转**：重复写同样内容本来就由
`tool-loop-detection` 独立承担——它把内置 write 的 no-op 结果规范化成 `noProgress`
（`tool-loop-detection.test.ts` 的 `normalizes built-in write no-ops that only differ
by echoed path`），走 `argument_churn` 警告，且明确 `tool call remains allowed`。
「防打转」不需要靠 `terminate` 这条把整轮判死的高压手段。

**落盘**：
- `scripts/patches/v2026.8.1/openclaw-write-noop-no-terminate.patch`（`write.ts` + `write.test.ts`，2 文件）
- `scripts/patches/v2026.8.1/openclaw-apply-patch-noop-no-terminate.patch`（`apply-patch.ts` + 两个测试，3 文件）
- `scripts/apply-openclaw-patches.cjs` 的 `v20260801StrongPatchValidators` 各加 entry：
  write 那处用 `forbiddenSnippets: ['terminate: true,']`，apply-patch 那处原文是 spread，
  探针用 `forbiddenSnippets: ['{ terminate: true }']`（注释里只写作 `` `terminate: true` ``，
  不会被误判）
- `RETAINED_PATCHES` 登记两条；复跑 `Applied: 0, Skipped: 84` 幂等

**运行时产物热修（dev 立即生效，重启引擎后起效）**：这次共 **7 个文件 / 10 处**。
未 minify 的那处必须注意——`)` 要留在捕获组内，否则 `textResult(...)` 会丢掉闭括号
（本轮踩过一次，靠 `node --check` 抓出来）：

| 产物 | 处数 | 形态 |
| --- | --- | --- |
| `openclaw/dist/sessions-BLtbL3p7.js` | 1 | 未 minify，write |
| `openclaw/dist/core-coding-tools-9WWCZXPY.js` | 1 | 未 minify，apply-patch |
| `openclaw/dist/worker/worker.mjs` | 2 | minified，write + apply-patch |
| `vendor/openclaw-runtime/win-x64/dist/sessions-BLtbL3p7.js` | 1 | 未 minify，write |
| `vendor/openclaw-runtime/win-x64/dist/core-coding-tools-9WWCZXPY.js` | 1 | 未 minify，apply-patch |
| `vendor/openclaw-runtime/win-x64/dist/worker/worker.mjs` | 2 | minified，write + apply-patch |
| `vendor/openclaw-runtime/win-x64/gateway-bundle.mjs` | 2 | minified，write + apply-patch |

`gateway.asar` 属发版布局，不热修。**同一文件内多条规则必须串行累积**，不能都用原始
内容 replace——否则后写覆盖前写，只生效最后一条（本轮也踩过）。改完 7 个文件全部跑过
`node --check`。

## 入站元信息不再外泄渠道原生用户标识（0924）

`openclaw-inbound-meta-hide-native-ids.patch` 收敛 `src/auto-reply/reply/inbound-meta.ts`
里**模型可见**的渠道原生用户标识。

**症状**：在钉钉单聊里问机器人「你的对话 id 是多少」，机器人报出一串 18 位数字；
两个不同的机器人（不同钉钉账号）报出一模一样的数字。

**根因**：钉钉单聊没有独立的会话标识，插件把发送者 ID 同时当作 envelope 的 `from` 与
inbound context 的 `To`/`OriginatingTo`/`SenderId`（插件里那行注释就是「✅ 修复：单聊用
senderId」）。`buildInboundUserContextPrefix` 再把这些渲染成模型可见的
`Conversation info` JSON 块，于是同一个提问者在两个机器人那里得到同一个「对话 ID」——
模型答的其实是**提问者本人的 userId**，不是会话。

**修法**（`inbound-meta.ts` 五处出口）：

| 出口 | 改法 |
| --- | --- |
| `senderIdentity.id` | 删除（原 `ctx.SenderId`） |
| `senderIdentity.e164` | 删除（连同 `senderIdDigits`/`senderE164Digits` 两个局部量） |
| `conversationInfo.chat_id` | 仅**群聊**保留 `OriginatingTo`；单聊的 `OriginatingTo` 就是发送者 ID，不再注入 |
| reply chain `sender_id` | 删除（原 `entry.senderId`） |
| reply chain `forwarded_from_id` | 删除（原 `entry.forwardedFromId`） |
| `mentioned_user_ids` | 删除（原 `ctx.MentionedUserIds`） |

`senderIdentity` 只余 `{ name, username, is_bot }`，即模型侧只知道「谁说的」，不知道
「他的渠道 uid 是什么」。同批同步改掉自带测试 `inbound-meta.test.ts` 的对应断言。

**刻意保留的**：`ctx.SenderId`/`SenderE164`/`MentionedUserIds` 这些字段本身一个没删——
权限判定、审计、外发投递、命令授权都还在用它们，本补丁只改**渲染进模型上下文的那个
投影**。

**插件侧配套**：钉钉插件 envelope 的发送者标签另由
`scripts/openclaw-plugin-patches/dingtalk.cjs` 的 `patchDingtalkSenderLabel` 改成昵称
（单聊取 `senderNick`，群聊取 `${conversationId}:${senderNick}`）。插件那侧只动
envelope 的 `from`，`To`/`OriginatingTo`/`SenderId` 一律不碰，理由同上。两处一起才
堵住「模型被问对话 id 时答出 userId」这条链。

该补丁已在 `scripts/apply-openclaw-patches.cjs` 的 `v20260801StrongPatchValidators`
登记强校验：两个哨兵注释 + `forbiddenSnippets` 逐条禁止上面六个出口的旧形态回潮——
只断言哨兵的话，「改回其中一处」这种半吊子改动会照样把 userId 泄回模型。

### 运行时产物热修（dev 立即生效）

形态与「edit no-op」那节同类，`dist/inbound-meta-<hash>.js` 未 minify，另两处
minified。可锚定的稳定字面量是**属性名**（不会被 mangle）：`is_bot`、`chat_id`、
`originating` 段。chunk 文件名的内容哈希每次重建都变，热修脚本要 glob 不能硬编码。
`gateway.asar` 属发版布局，不在此列。

**落盘方式**：与 `openclaw-edit-noop-no-terminate.patch` 同一惯例——补丁本体 +
`openclaw/src/auto-reply/reply/inbound-meta.ts` + `inbound-meta.test.ts` 一起提交
（不做 skip-worktree）。

## tool_call 参数里字符串化 JSON 的宽容解析（0924）

`openclaw-tool-call-stringified-json-args.patch` 修的是「交互选择卡片退化成纯文本反问」：
模型该弹卡片却只回一句文字问句，客户端永远等不到 `ask_user` 的工具调用。

**症状**：输入「帮我做一份调查问卷」，模型回「这份调查问卷的主题是什么？（比如：产品满意度、
员工调研、市场调研、培训评估等）」——正文里一个纯文本问句，没有任何卡片。

**根因不在提示词，在参数校验**。这一版引擎开着 Tool Search 的 directory 模式，`ask_user`
被收进 deferred 目录，模型要先 `tool_describe` 再用 `tool_call` 间接调用。弱模型（复现是
qwen3.6-flash）走这条路时把 `questions` 数组序列化成了 JSON **字符串**，引擎在工具真正执行
之前就按 JSON Schema 拒掉：

```
Invalid arguments for tool "openclaw:core:ask_user": questions: must be array.
raw_params={"id":"ask_user","questions":"[{\"id\": \"survey_topic\", ...
```

模型重试若干次（含改试 `AskUserQuestion`；两者报错同源，但**并不是**同一个工具，见下文
「两者的真实差异」）后放弃，退回纯文本反问。

**修法**（`src/agents/tool-search-runtime.ts`）：`assertCatalogInputMatchesSchema` 抛错前加
一次宽容尝试——`relaxStringifiedJsonArguments` 只对「schema 期望 array/object、当前值是
字符串、且该字符串能 parse 成对象」的属性**原地**写回解析结果，然后重新校验一次，通过就继续
执行。真类型错误与解析不了的字符串原样放过，仍按老路失败。JSON 外面包了 markdown 围栏
（```` ```json ````）的也一并剥掉——这是弱模型另一种常见包法。

能「原地」改写就生效，是因为 `agent-tools.execution-validation.ts` 的
`runWithToolExecutionValidation` 把校验器存进 ALS，`validateToolExecutionParams` 在**执行
边界内**拿同一份 params 再调一次；改写后的值会落到真正执行上。

**覆盖面**：凡属性 schema 是 array/object 的，所有经 `tool_call` 进来的同类参数都受益，不限
于 `ask_user`；`dist/` 下的 `dynamic-tools-*`、`local-model-lean-*` 有同一份代码的副本，但
dev 与发版的主路径都走 bundle 内联的那份。

**配套（app 侧，不在本补丁内）**：`src/main/libs/agentEngine/turnCapabilityPrompt.ts` 的
`ASK_USER_INTERACTION_PROMPT` 从「按 capability 注入」改成每轮无条件注入。两处缺一不可：
提示词只管让模型**去调**（改前那轮 `hadToolCall: false`，压根没调工具），本补丁管让调用
**别被参数校验打回**。

**已知限制**：宽容只覆盖「schema 要 array/object、模型给了字符串」这一种偏差。模型把数组
塞进错误字段名、或数组结构对但内容不合 schema（例如 options 少于 2 项）时照旧失败，这是有
意的——那类错误继续硬失败比猜用户意图安全。

该补丁已在 `scripts/apply-openclaw-patches.cjs` 的 `v20260801StrongPatchValidators` 登记强
校验：断言 helper 存在**且**调用点存在。半吊子改动（原地写回了却没重新校验）在源码里看不出
来，表现依旧是同一条报错，所以不能只断言 helper。

### 运行时产物热修（dev 立即生效）

dev 引擎跑的是 `vendor/openclaw-runtime/win-x64/gateway-bundle.mjs`（32MB minify 单文件，
`current` 软链指向它）。可锚定的原文是一整行函数：

```js
async function EpA(e,t){let n=await aGc(e,"inputSchema",t);if(n&&!n.ok)throw new _o(IpA(e,n.errors,t))}
```

`EpA` 即 `assertCatalogInputMatchesSchema`，`ae` / `_o` / `IpA` 分别是 bundle 内的 isRecord、
ToolInputError 与报错格式化函数。热修脚本 `scripts/patch-gateway-bundle-tool-json-args.cjs`
（Patch D）按 `patch-gateway-bundle-fileurl.cjs`（Patch C）的同一惯例写成**锚定式 in-place
patch**：锚点不唯一即 exit 1、已含 helper 名则 no-op、`--dry-run` 只验不写、写前留
`.bak-tool-json-args-<stamp>` 备份。**win-x64 没有 `gateway-bundle.mjs.orig`**
（`patch-gateway-bundle.cjs` 那条「从 pristine .orig 重新派生」的路径在这里走不通），所以只能
就地打；bundle 重建后需重跑本脚本。`gateway.asar` 属发版布局，不在此列。

**落盘方式**：与 `openclaw-edit-noop-no-terminate.patch` 同一惯例——补丁本体 +
`openclaw/src/agents/tool-search-runtime.ts` 一起提交（不做 skip-worktree）。

## `ask_user` 的可见性：第三层根因（0926）

上面 0924 那节把「卡片退化成纯文本」归到**参数校验**，并配套改了提示词。两层修完后用户
仍在 0.3.4 上遇到同一症状（「帮我做一个ppt，介绍中秋节月饼」→ 模型列了 6 个风格的纯文本
反问，没有卡片）。实测下来还有**第三层：工具可见性**。

**根因**：`ask_user` 从来没进过发给模型的 tools 数组。desktop 把 `tools.toolSearch.mode`
钉成 `directory`，且 `forceDirectMessageTool` 恒为 false ⇒ `directToolNames` 为空
（`src/agents/tool-surface-plan.ts`）；`ask_user` 的 family 是 `"openclaw"`，不满足
`isCoreCodingSurfaceToolName` 只认的 `base-coding` / `shell` ⇒ `isDirectVisibleCatalogTool`
恒 false（`src/agents/tool-search-catalog.ts`）。于是它只进 catalog、不进 `visible`，模型
必须走 `tool_search` → `tool_describe` → `tool_call` 三步才能触达。弱模型走到一半放弃。

**两条佐证**：

1. 目录渲染把描述**截到 180 字符**（`src/agents/tool-search-directory.ts` 的
   `compactDirectoryDescription`）。`describeAskUserTool()`（`tool-description-presets.ts`）
   全文 8 句，截断后模型看到的信息里**「Put every selectable choice in `options`」被整句切
   掉**——而这正是「选项要放进 options 才会渲染成卡片」的唯一直接指令。
2. 插件 `AskUserQuestion` 的描述（`openclaw-extensions/ask-user-question/index.ts`）还是
   删除确认时代的遗留：「Use this tool BEFORE executing any delete operation… Do NOT use
   this tool for non-delete commands.」它也进目录，截断后剩下的是「删除确认器」语义。

**修法**（本补丁 `openclaw-ask-user-direct-only.patch`）：给 `createAskUserTool` 的返回对象加
`catalogMode: "direct-only"`。这是引擎既有范式（`computer` / `view_image` /
`structured_output` / `sessions_yield` / `heartbeat_respond` / `system_agent` 共 6 处），字段
注释原话是 *"Keep this tool model-visible; hidden catalog bridges cannot preserve its result
contract."*——语义精确对上：`ask_user` 的执行依赖进程内的 `askUserQuestions` registry，走
catalog 桥接本就可能丢契约。落地效果是 `shouldCatalogTool` 返回 false ⇒ 不进目录 ⇒ 直接进
`visible`，**完整 schema 与未经截断的完整描述**都到模型面前。

### 两者的真实差异（纠正上一节的断言）

0924 那节写的「两者是同一个工具的两个名字」是**错的**，实测 schema 不同：

| | 内置 `ask_user` | 插件 `AskUserQuestion` |
|---|---|---|
| `questions` 上限 | **3** | **4** |
| `id` 字段 | **必填**（`^[a-z][a-z0-9_]*$`） | 无此字段 |
| `header` | 必填 | 可选 |
| `additionalProperties` | **false**（严格） | — |
| `timeoutSeconds` | 有 | 无 |

内置 schema 是 `additionalProperties: false` 的严格对象，**按插件形状传参会硬拒**。这个错误
认知会误导后续维护者继续往「参数校验」方向修，所以在此纠正。

**配套（app 侧，不在本补丁内）**：

- `src/main/libs/agentEngine/turnCapabilityPrompt.ts` 的 `ASK_USER_INTERACTION_PROMPT`：
  「先 `tool_describe` 再 `tool_call`」的两步指引对直出后的新引擎已不成立，改成先直接调用、
  仅在延迟目录下才回退两步（已发布的旧引擎仍是 deferred，两种措辞都要对）。
- 插件 `AskUserQuestion` 的描述改成通用提问语义，并把「把选项放进 `options` → 卡片」这句放进
  **第一句**——它同样受 180 字符截断约束。
- `ASK_USER_INTERACTION_PROMPT` 补「混合缺失项」规则，见下节。

### 真机验证与第四层：`options` 必填导致「混合缺失项」退回纯文本（0926）

直出修复在 dev 真机上**已经生效**，两条日志证据：

| 轮次 | 输入 | 结果 |
| --- | --- | --- |
| 15:43:58 | （多步任务，中途遇到纯可枚举的决策点） | `embedded run tool start: tool=ask_user`（**直接调用**，非 `tool_call` 包装），104 秒后 `question.waitAnswer` + `human_input_resolved` = 卡片弹出并被点选 ✅ |
| 16:01:21 | 「帮我把这个通知发出去」 | 整轮仅 1 次 `model-fetch`、**0 次 tool start**，4 秒输出纯文本「请告诉我：通知的具体内容是什么？要发到哪里？（钉钉群、邮件、或其他渠道）」 ❌ |

两轮跑的是同一份 bundle（`vendor/openclaw-runtime/win-x64/gateway-bundle.mjs`，mtime 15:14:13，
含 `catalogMode:"direct-only"`；之后每次 launcher 日志都是 `bundle size=30.5MB` 与之吻合），
所以**不是可见性问题**。

**第四层根因是 `options` 必填**。`AskUserToolSchema`（`ask-user-tool.ts:46-60`）里 `options` 是
`{ minItems: 2, maxItems: 4 }` 且**没有 `Type.Optional`**，question 的 description 原话就是
*"Single-sentence question only. Put all selectable choices in options."* —— 这个工具从 schema
上**问不了任何自由输入型问题**。

于是「发通知」这种「既缺内容（自由输入）、又缺渠道（可枚举）」的混合场景，模型没法用一次
`ask_user` 表达，就整组退回纯文本（并连带违反「不要把选项写进正文」「不要自造『其他』选项」
两条禁令）。提示词原先把「可枚举 → 工具」与「不可枚举 → 纯文本」拆成两条独立规则，
**没有覆盖两者同时出现**的情况。

**修法（app 侧）**：`ASK_USER_INTERACTION_PROMPT` 增加一条混合场景规则——可枚举的那部分必须走
提问工具，自由输入的那部分在正文里一并问或等选项卡答复后再追问；不能因为有一项做不成选项就
把整组退回纯文本。

**已知限制**：schema 层的「自由输入」能力（`options` 可选 + 卡片带输入框）本次未动，那会牵连
`AskUserQuestion` 卡片渲染与 UI 组件，留待接口设计后再做。

### 卡片的触发权：模型的「可默认」豁免（0926）

即使工具已直出、schema 与提示词都就位，卡片仍可能不出现——因为**模型可以选择不问**。

真机证据（同一句「帮我做一个ppt，介绍中秋月饼」）：

| 版本 | 模型行为 | 结果 |
| --- | --- | --- |
| 0.3.4（工具未直出） | 纯文本「请确认使用的风格」+ 列 6 个风格 | 无卡片，但它**想**问 |
| dev（工具已直出） | 读 `pptx` 技能 → 写脚本 → 生成 7 页 PPT（16:13:11–16:16:24，3m13s，日志全程 `read`/`write`/`exec`/`edit`） | **零提问**，`ask_user` 调用次数 0 |

两处提示词的门槛都不够严：

- `resources/SYSTEM_PROMPT.md`：只在缺失项「会**实质阻碍任务继续**」时才提问——PPT 风格不阻碍
  任务继续（模型能默认），所以被放过。
- `turnCapabilityPrompt.ts` 的 `ASK_USER_INTERACTION_PROMPT`：写的是「会实质改变交付结果」，但同段
  末尾紧跟一句「**能按惯例安全默认时直接推进，也不要问**」，正好把前面的「必须问」架空——模型
  借这个豁免直接开干。

**修法（app 侧，两处一起）**：

1. `ASK_USER_INTERACTION_PROMPT` 明确「能按惯例安全默认」**只适用于有公认唯一答案的维度**
   （技术格式、接口约定、行业惯例）；外观风格、配色、输出格式、篇幅页数这类**没有唯一默认值、
   定稿后再改等于整份返工**的维度不在其列，必须先问。
2. `SYSTEM_PROMPT.md` 的门槛从「会实质阻碍任务继续」改成「会实质改变交付结果」，并补上
   「外观风格、输出格式、篇幅这类无唯一默认值、改起来要返工的维度必须先问」。

⚠️ **`SYSTEM_PROMPT.md` 有字符数契约**：`tests/promptContent.test.ts:29` 断言
`core.length <= 1500`（`core` = 整个 `resources/SYSTEM_PROMPT.md`）。本次改动前 1428、改后 1463，
**余量只剩 37 字符**——后续再加字必须先删等量内容，或与维护者确认放宽阈值。

**仍未解**：`pptx` 这类技能链本身可能也在推「直接做完」——命中技能时模型会读 `SKILL.md` 并按
其流程执行，而该流程里没有「先问风格」这一步。技能文件是商店下游副本（见 `AGENTS.md`），
改它会被打回，故本次未动。

**已知限制**：插件 `AskUserQuestion` **本次没有**加 `catalogMode`。两个功能重叠的工具同时直出
会互相干扰（且 schema 不同），是否也直出留待真机验证后再定。

### 关闭卡片 = 终止本轮：`no_answer` 曾经等于「请自便」（0926）

工具能出卡片之后暴露的下一层：**用户把卡片关掉，模型自己拍板把活干完了**。

真机证据（同一句「帮我做个ppt，介绍中秋月饼得」）：模型读 `pptx` 的 `SKILL.md` → 调 `ask_user`
弹卡片 → 用户**直接关闭** → 模型自述「用户取消了提问，那我需要根据最佳判断来决定」→ 自定
7 页 / 传统中式 / 深红金配色 → 开始写 `slide1.html`、`slide2.html`。任务**没有停**。

**链路**（关闭卡片为什么等于「继续」）：

```
卡片 X 按钮  CoworkQuestionWizard.tsx handleDeny
  → { behavior: 'deny' }                          （不带 resolvedBy）
  → openclawRuntimeAdapter.resolveNativeQuestion  else 分支
  → gateway question.resolve { id, cancel: true }
  → question-manager.cancel() → status "cancelled"
  → ask-user-tool.ts finishWait → noAnswerResult("cancelled")
  → 文案 "The question was cancelled; proceed with best judgment."   ← 病灶
```

`noAnswerResult` 把 `cancelled` 和 `pending`（等待超时）/ `expired`（过期）归为一类，都让模型
「按最佳判断继续」。但取消是**用户说了话**，超时只是**用户还没答**——前者必须停，后者必须活。

**修法**（本补丁 `openclaw-ask-user-cancel-ends-turn.patch`）：只改 `cancelled` 分支——

1. 文案改成明确的停止指令（「不要假设答案、不要继续任务、用一句话收尾并等用户下次发言」）；
2. 附 `terminate: true`。这是 runner 的**有意终止**标记（`incomplete-turn-recovery.ts` 的
   `intentionalTermination`），本轮就此结算，不触发续跑。既有的 prompt-delivery-failed 分支
   （`ask-user-tool.ts:694` 附近）早有同样的用法，本次是照它对齐。

**`pending` / `expired` 不动**——超时或过期不是「不」，掐掉任务比继续更糟。

**同类出口一并过闸**：

- `secrets-tool.ts` 的 `noSecretAnswerResult` 有逐字相同的问题（凭证卡片被关 → 「proceed with
  best judgment」）。猜一个凭证比猜一个配色更糟，同样只在 `cancelled` 分支终止。
- 插件链路的 `openclaw-extensions/ask-user-question/index.ts`（**不在 vendored 树内，直接改源码，
  不需要 patch**）：`behavior === 'deny'` 时返回的是删除确认时代的遗留文案 "User denied the
  operation."，且没有终止标记。改成同一条停止文案 + `terminate: true`（工具结果上的 `terminate`
  由 `embedded-agent-subscribe.handlers.tools.completion.ts` 以 duck-typing 读取，插件结果同样
  生效）。

**注意**：`terminate` 要被 runner 认作「有意终止」，要求**该批工具调用全部**带这个标记
（`incomplete-turn-recovery.ts` 的 `every(...)`）。模型把 `ask_user` 与别的工具放在同一批里调时
不成立——真机上 `ask_user` 单独成批，故实际命中。

**仍未解**：卡片关闭后 app 侧只负责让卡片消失，本轮状态由引擎结算；用户看到的是一句收尾话 +
会话回到等待态，与「已停止」按钮的语义尚未统一。

## 钉钉发消息禁走 dws 的硬闸门（0926）

`openclaw-dingtalk-send-via-dws-hard-gate.patch`：模型用 `exec` 跑 `dws chat` 把钉钉消息发出去
时，在命令真正执行前拒绝，并把改道指引（走 MCP 三件套 + `clawType: "ai"`）回给模型。

**现场**（2026-09-26 用户实测上报）：同一台机器、同一个 `qwen3.6-flash` 会话设置下，两条链路的
结果完全不同——

- 走 MCP 的一轮（23:43 私聊）：回执是「消息已成功发送到曹旭阳。」+ `- 收件人/消息内容/发送状态/
  发送者/AI标识` 五行，**格式完全正确**；
- 走 dws 的一轮（22:52 群发）：thinking 第一步就是 `read` dingtalk-chat 技能，随后
  `exec → dws chat +send-to-group`，回执退化成「已在 X 发送：> 内容 / 发送成功 ✅」，而图片里
  那条「发送详情 + 消息ID: card_…」也是 MCP 路径（`card_` 是 MCP 的 messageId，dws 给的是
  `openTaskId`）。

根因不是「格式规则失效」，而是**路径走错**：`dingtalk-chat` 技能文档（由 dws 装到
`~/.agents/skills`，再同步进 userData/SKILLs）通篇教 `dws chat +dm/+send-to-group/+messages-send`，
弱模型读了就照做；AGENTS.md 托管节里「发消息禁走 dws CLI」的约束被技能文档盖过去。而 dws 发出的
消息既没有「通过AI发送」角标，返回里也没有桥侧补的「发送者：」「群成员数：」字段，模型回执拿不到
内容只能自由发挥。

**修法**：`src/agents/bash-tools.exec-run.ts` 在 host 分支（`host === "node"` 会提前 return）**之前**
调 `resolveDingTalkSendViaDwsDenial`，命中即 `throw new ExecProcessPreflightError(结果)`——模型读到
的是可读的拒绝文案而不是内部异常。闸门本体在 `src/agents/bash-tools.exec-dingtalk-send-guard.ts`：
按 shell 分隔符切段后判定段首是否为 `dws`/`dws.cmd`/`dws.exe`，服务名为 `chat`，子命令命中
`+dm` / `+send-to-group` / `+messages-send`（含 `…-card`）或 `emotion send`。查询类命令
（`+chat-messages` / `+conversation-list` / `+search-msg` / `+chat-members-list` 等）不受影响。
逃生门：`OPENCLAW_ALLOW_DWS_DINGTALK_SEND=1`，仅本地诊断用。

**生效方式**：patch 文件新增后 `patches/*.patch` 的 sha256 变化，会让
`scripts/build-openclaw-runtime.sh` 的 patchHash 比对触发重建——跑
`npm run openclaw:runtime:win-x64`（或 `npm run electron:dev:openclaw`）即生效。

## 钉钉消息禁走内置 `message` 工具的硬闸门（0927）

`openclaw-message-dingtalk-connector-routing-gate.patch`：模型用引擎内置的 `message` 工具把消息
投向钉钉渠道时，在工具真正执行前拒绝，并把改道指引（走 MCP 三件套 + `clawType: "ai"`）回给模型。

**现场**（2026-09-27 客户机实测上报，用户原话「消息没收到，而且发送者没显示该账号的人，有时候有
有时候没有」）：同一台机器、相隔两分钟的两轮，输入都是「打开钉钉，给陈京发消息说，京京中午吃点
好的」——

- 11:44 一轮：先 `tool_call` 做工具搜索 → 选中 `dingtalk-mcp-gateway__dingtalk_call` →
  `POST /dingtalk/token` → `identity resolved via get_current_user_profile: userName=吴慧丽`，
  **真发出去**，回执带桥侧补的「发送者：吴慧丽 · 卓世科技（海南）股份有限公司」；
- 11:46 一轮：同样先 `tool_call` → 这次选中内置 `message` → 引擎把「陈京」解析成**群**会话
  `agent:main:dingtalk-connector:group:陈京`，投到一个不存在的群，而 `outbound/deliver` 仍然报
  `failed to mirror outbound delivery into session transcript; channel send already succeeded`
  ——**对方没收到，模型照抄「发送状态：成功」**（这句不是撒谎，是引擎给的信号）。

三个症状同一个根因：没走 MCP ⇒ ①消息没送达；②返回文本里没有桥侧补的「发送者：」行 ⇒ 回执退化成
提示词兜底文案「当前连接的钉钉账号」；③工具搜索命中哪个工具不稳定 ⇒「有时候有有时候没有」。

AGENTS.md 托管节与回执提示词早就写着「禁止用内置 `message` 发钉钉」，但弱模型每轮是**先搜再选**，
搜出谁顺手用谁，纯提示词约束守不住，所以在工具执行前加闸门。

**修法**：闸门本体 `src/agents/tools/message-tool-dingtalk-routing-guard.ts`，在
`src/agents/tools/message-tool-execution.ts` 的 `createMessageTool` 里、账户授权边界
（`enforceTrustedTurnExplicitAccount`）之后调 `resolveDingTalkConnectorOutboundDenial`，命中即
`throw`。判据用引擎解析后的最终渠道 `scope.channel`（已涵盖模型传的 channel、target 前缀与
fallback），另传本次运行所在会话的渠道 `effectiveCurrentChannel.currentChannelProvider`——
**在钉钉会话里回复用户（@机器人）走的就是这条 `message` 通道，必须放行，否则机器人直接哑掉**。
只拦 `dingtalk-connector` / `dingtalk` 两个渠道 id，企微、飞书、微信等不受影响。逃生门：
`OPENCLAW_ALLOW_MESSAGE_TO_DINGTALK=1`，仅本地诊断用。

配套提示词修正（`src/main/libs/openclawConfigSync.ts`，不在 patch 内）：回执模板里「发送者」字段
原来的兜底是「没有该行就写『当前连接的钉钉账号』」——那等于把「没走对通道」粉饰成一份完整成功
回执。现在改成「返回里没有这一行 = 本次发送根本没走钉钉 MCP 通道」，要求模型停下如实告知用户
消息可能未送达、去「连接器」页确认连接后重发，不得把发送状态写成「成功」。

**生效方式**：patch 文件新增后 `patches/*.patch` 的 sha256 变化，会让
`scripts/build-openclaw-runtime.sh` 的 patchHash 比对触发重建——跑
`npm run openclaw:runtime:win-x64`（或 `npm run electron:dev:openclaw`）即生效。

## Windows PowerShell 重定向落盘的编码（0927）

`openclaw-windows-shell-redirect-utf8.patch`：模型用 `exec` 把命令输出重定向落盘
（`dws attendance … --format json > check-result.json 2>&1`）后，按 utf-8 读回来是乱码，
于是换编码反复重读同一个坏文件直到整轮卡死。

**现场**（2026-09-27 用户实测上报）：三轮考勤问答，前两轮成功，第三轮「查看上面是哪天缺卡」
卡死。模型先落盘，随后依次用 utf-8 → gbk → latin-1 → binary 读同一个文件全败；它甚至**认出
了 BOM**（thinking 原文「啊，这是 UTF-16 LE 编码」）改用 utf-16 读，却又报「JSON 中有控制字符」，
再换 gbk / latin-1 / binary / utf-8-sig 重读十几轮，最后放弃并向用户报告「文件因 PowerShell
重定向产生了编码问题」，任务未完成。它的 thinking 里早就写下 `Let me use the raw JSON output
from the previous command instead`（工具结果里确有完整数据），但没有真去做。

**根因：输出被破坏两次，两层都必须修，缺一层中文就是坏的。**逐层实测排除过：

| 层 | 机制 | 默认值 | 症状 |
| --- | --- | --- | --- |
| **解码** | `>` 走**文本**路径，PowerShell 先用 `[Console]::OutputEncoding` 解码 native 命令的 stdout | 5.1 上是 OEM 代码页（中文机器 936/GBK） | `dws`/`node` 输出的 UTF-8 中文被按 GBK 误解，`"弘源·总部广场A座"` → `"寮樻簮路鎬婚儴骞垮満A搴?"`（模型实测报出的原话） |
| **写入** | `>` 是 `Out-File` 的语法糖 | 5.1 上是 UTF-16LE | 落盘文件头两字节 `FF FE`，正文每个 ASCII 字符后跟 `\x00` |

**关键点：不落盘时 PowerShell 直接透传字节、不解码**，所以只有落盘路径中招——这解释了为什么
前两轮（数据小、模型直接读工具结果）成功，而第三轮（数据大、必须落盘）失败。

实测四组对照（`node -e` 输出含中文的 JSON，逐字节 `od` 比对）：

| 场景 | 结果 |
| --- | --- |
| 不落盘 | `e5 bc 98 e6 ba 90` = 弘源 ✅ 正确 UTF-8 |
| 落盘，无 prelude | `ff fe` + `ee 5b 3b 6a` ❌ UTF-16LE **且中文已坏** |
| 落盘，只修写入层 | `ef bb bf` + `e5 af ae e6 a8 bb` = **寮樻** ❌ UTF-8 但中文仍坏 |
| **落盘，两层全修** | `ef bb bf` + `e5 bc 98 e6 ba 90` = **弘源** ✅ 读回 `弘源\xb7总部广场A座` |

**回归**：设 `[Console]::OutputEncoding` 后，不落盘路径的输出字节与设置前**逐字节相同**（实测
对比过），因为那条路走字节透传、不经过解码。

**修法**：`src/agents/shell-utils.ts` 新增 `getShellEncodingPrelude(shell)`——仅在 win32 且
shell 是 `powershell.exe`/`pwsh.exe` 时返回一段 prelude；`src/agents/bash-tools.exec-runtime.ts`
把它拼在整个命令最前面（`prelude; 原命令`），脚本里任意位置的 `>` 都受它支配。PTY 与 child
两条路径共用同一份拼好的命令，`supervisor` 拿到的 `ptyCommand` 也随之生效；其它平台函数返回
undefined，命令原样透传。

prelude 六项，顺序有意义（`[Console]::OutputEncoding` 必须在任何命令执行之前生效）：

```
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
$OutputEncoding=[System.Text.UTF8Encoding]::new($false)
$PSDefaultParameterValues['Out-File:Encoding']='utf8'        # `>`
$PSDefaultParameterValues['Set-Content:Encoding']='utf8'
$PSDefaultParameterValues['Add-Content:Encoding']='utf8'
$PSDefaultParameterValues['Export-Csv:Encoding']='utf8'
```

**注意两类取值的机制不同、不可互换**：`Console.OutputEncoding` 是 **Encoding 属性**，接受
`[System.Text.UTF8Encoding]::new($false)` 对象；而 `$PSDefaultParameterValues` 走 cmdlet 参数
绑定，有 **ValidateSet**，只吃字符串。写入层用 `-Encoding utf8` 而不是传 Encoding 对象，是因为
后者会被参数校验**直接拒绝**（实测「无法对参数 Encoding 执行参数验证」），而
`unknown/string/unicode/bigendianunicode/utf8/utf7/utf32/ascii/default/oem` 这个集合在 5.1 里
**根本没有"无 BOM"的取值**——这是 PowerShell 5.1 的已知缺陷。显式传了 `-Encoding` 的调用不受
影响；PowerShell 自身先写后读的闭环也不会被破坏（读写编码一致，`Get-Content` 会自动吃掉 BOM）。

**已知限制（重要）**：落盘文件仍带 **UTF-8 BOM**。另测过用同名函数劫持 `Out-File` 来自己写
无 BOM 文件，**失败**：`>` 是语法级重定向，不走命令解析，函数不会被调用（实测文件根本不生成）。
要彻底无 BOM 只能装 PowerShell 7（`resolvePowerShellPath()` 会优先用它），或改由引擎侧接管
落盘（不现实——命令是模型生成的）。

BOM 相比原来的 UTF-16LE 仍是决定性改善：UTF-16LE 下按任何编码读都是满屏 `\x00`，报错毫无线索；
BOM 下第一次按 utf-8 读就会拿到 `Unexpected UTF-8 BOM (decode using utf-8-sig)`，**直接给出
解法**（Python/Node 两侧都已实测确认）。

### 运行时产物热修（dev 立即生效）

`scripts/patch-gateway-bundle-powershell-utf8.cjs`（**Patch E**），按 Patch C/D 的同一惯例写成
锚定式 in-place patch：两个锚点各自唯一性检查、已含 helper 名则 no-op、`--dry-run` 只验不写、
写前留 `.bak-powershell-utf8-<stamp>` 备份。锚点是 `let{shell:ne,args:ce}=bRi(),ve=await TPS(`
与 `le=[ne,...ce,ve];return o.usePty?`（`ne`/`ce`/`ve`/`le` 分别是 shell / shellArgs /
已包装命令 / argv 尾部，**这些 minified 名是当次 build 特有的，bundle 重建后要重新推导**）。
`ve` 在 `le` 里也被引用，所以两处一起刷新——否则 PTY 失败回退用的 argv 仍是不带 prelude 的版本。
应用后跑 `node --check` 验过 32MB bundle 语法。`gateway.asar` 属发版布局，不在此列。

⚠️ **改 prelude 内容后必须先从备份恢复 bundle 再重打**：脚本的幂等检测只看
`__lobsterUtf8FileEncodingPrelude` 这个名字在不在，所以在**已打过的 bundle** 上重跑会直接
no-op 并保留旧内容。恢复命令：`cp gateway-bundle.mjs.bak-powershell-utf8-<stamp> gateway-bundle.mjs`
然后重跑本脚本。

**落盘方式**：与 `openclaw-edit-noop-no-terminate.patch` 同一惯例——补丁本体 +
`openclaw/src/agents/shell-utils.ts` + `openclaw/src/agents/bash-tools.exec-runtime.ts`
一起提交（不做 skip-worktree）。

## 空 `arguments` 的无参调用被误判为 malformed（0927）

`openclaw-openai-completions-empty-tool-call-args.patch`：模型经网关以 legacy
`function_call` 帧返回**空 arguments** 的无参工具调用时，引擎把整个 tool call 判为不完整
并丢弃，整轮对话以一句无法诊断的报错收尾。

**现场**（2026-09-27 dev 本机复现）：定时任务「小妙招分享」（模型
`lobsterai-server/kimi-k2.5`、`sessionTarget: isolated`）第 3 轮——已拿到
`dingtalk_get_tool_schema` 的结果后继续跑——在 `09:21:44.845` 报：

```
rawError=Provider returned an incomplete or malformed tool call
```

**链路**（`packages/ai/src/providers/openai-completions-tool-calls.ts`）：

1. kimi-k2.5 经 NewAPI 网关以 legacy `function_call` 帧返回工具调用，`arguments`
   为空串。这是**合法的无参调用形态**——OpenAI 协议允许 `arguments` 整体省略；
2. `createOpenAICompletionsToolCallDeltaNormalizer` 在 `finishReason === "function_call"`
   时确认该 call，其 `function.arguments` 仍为空；
3. `transports/openai-completions-stream.ts:633` 的 `if (toolArgumentsDelta)` 为假，
   于是 `block.partialArgs` 保持 `""`；
4. `mapOpenAIStopReason("function_call")` = `toolUse` ⇒ 成功路径上的
   `finalizeOpenAICompletionsToolCalls` 走到 `partialArgs.trim().length === 0`
   判定 ⇒ `rejectToolCalls()`。

`rejectToolCalls()` 当时做两件坏事：把 `stopReason` 打成 `error`，并把**已有的**
`errorMessage` 覆盖成通用文案，再把所有 toolCall 从 content 里删掉。于是
`packages/ai/src/providers/openai-completions.ts:219-226` 抛出那句 "malformed tool call"，
**真因（空参数字段是合法形态）被这句话盖掉**。

`openai-completions.legacy-function-call.test.ts` 里已有用例断言这条 message 形态，
佐证空 `arguments` 走 legacy 帧是引擎**预期内**的输入。

**修法**（三处配合，缺一不可）：

1. 空/非字符串的 `partialArgs` 规范化为 `"{}"`——`{}` 能正确执行无参工具；
2. 校验只保留 **name 为空**才 reject；
3. `rejectToolCalls` 只在 `errorMessage` 为空时才写通用文案，**不再覆盖真因**。

**排除的线**：`allowSingularToolCall` 在流里已传 `true`（单数 `tool_call` 不是真凶）；
token proxy 只被动记录；`kimi-compat`（`openclawConfigSync.ts:1972`）属 `MoonshotKimiK3`，
与 k2.5 无关。**偶发性已证**：同日 12:31 那轮 kimi-k2.5 连跑 4 次请求全部成功。

### 运行时产物热修（dev 立即生效）

dev 引擎跑 `vendor/openclaw-runtime/win-x64/`。**0927 起该目录已无 `gateway-bundle.mjs`**
——`resolveOpenClawEntry` 的 bundle 快路径（`openclawEngineManager.ts:1977`）不再命中，
改走 `openclaw.mjs` ESM 入口 ⇒ `dist/worker/worker.mjs`。所以热修落点只有两处：

| 产物 | 形态 |
| --- | --- |
| `openclaw/dist/worker/worker.mjs` | minified，单行 |
| `vendor/openclaw-runtime/win-x64/dist/worker/worker.mjs` | 同上（构建时由 openclaw/dist 复制） |

锚点是 `rejectToolCalls` 那一段的旧形态
（`` Ot.stopReason=`error`,Ot.errorMessage=`Provider returned an incomplete or malformed tool call`, ``），
改后为 `typeof` 判空守卫 + `for(let _tc of Dn)...(_tc.partialArgs=`{}`)` 的规范化循环。
`_tc.partialArgs` 是本次热修独有标记，可作幂等检测。**`gateway.asar` 属发版布局，不在此列。**

**落盘方式**：补丁本体 +
`openclaw/packages/ai/src/providers/openai-completions-tool-calls.ts` 一起提交
（不做 skip-worktree）。

## ping_pong 的熔断晚于上游风控（0927）

`openclaw-ping-pong-critical-threshold.patch`：模型陷入 ping-pong 死循环时，引擎要等到
`count >= 20` 才 block，而上游 NewAPI 在此之前就把请求拒了——一轮对话被拖到 237 秒、
51 轮后以 400 收尾。

**现场**（2026-09-27 dev 本机）：普通对话会话 `agent:main:lobsterai:6cae1cad-…`、
模型 `qwen3.6-flash`：

| 时刻 | 事件 |
| --- | --- |
| 09:41:03 | `detector=ping_pong level=warning action=warn count=10 pairedTool=exec` |
| 09:41:03–09:41:40 | 每约 4 秒一轮，`warn` 一路涨到 `count=19`，**每轮照常执行** |
| 09:41:47 | `count=20` ⇒ `level=critical action=block` |
| 09:41:50 | 上游 400：`InternalError.Algo.InvalidParameter: Repetitive tool calls detected…` |

`durationMs=237319`、`iterations=51`。

**根因不是「没有熔断」，是熔断来晚了**。机制本身是对的：`packages/agent-core/src/agent-loop.ts:686`
把 `criticalToolLoopSeen` 作为 `terminal` 传入，**第一次 critical 只 deny 并提示模型
「不要重复这个动作」**，第二次 critical 才附 `terminate: true` 结束整轮
（`completeToolLoopInterventionBatch`，`agent-loop.ts:1709-1731`）。问题在第一次 critical
的阈值 `CRITICAL_THRESHOLD = 20` 与上游容忍度撞在一起——`count=20` 时交替尾巴里两种签名
各出现约 10 次，上游正好在这时拒掉，而 deny **之前**那一轮请求已经带着这 20 条重复历史
发出去了。

**修法**：新增专属常量 `PING_PONG_CRITICAL_THRESHOLD = 12`，只改 ping_pong 那一处判定。
**刻意不动 `CRITICAL_THRESHOLD`**——它同时被 `known_poll_no_progress`（`:675`/`:687`）与
`generic_repeat`（`:740`）使用，统一降低会缩短无关检测器的判决线。`12` 的余量：交替尾巴里
单签名的出现次数约 6，远低于上游阈值（≈10）；且 warning（10）到 critical（12）仍留 2 轮
自主窗口，不改变 warning 分支的语义。

`noProgressEvidence` 条件保留——它要求交替尾巴里两侧的 `resultHash` 都稳定不变，
正常的「读→改→读→改」（结果每次都不同）不满足，不会误伤。

**同类机制参考**：`openclaw-aborted-tool-loop-breaker.patch` 已经用同一思路给 aborted
结果加了低阈值（warning 5 / critical 8），本补丁只是把 ping_pong 也拉齐。

### 运行时产物热修（dev 立即生效）

同上一节：两处 `dist/worker/worker.mjs`（`openclaw/` 与 `vendor/openclaw-runtime/win-x64/`）。
锚点（唯一）：`Pr.count>=CRITICAL_THRESHOLD&&Pr.noProgressEvidence`，改后为
`Pr.count>=12&&Pr.noProgressEvidence`。`CRITICAL_THRESHOLD=20` 的 const 定义**保持不变**
（另外两个检测器继续用它），所以**不能**用「把 20 改成 12」的方式热修。

**落盘方式**：补丁本体 + `openclaw/src/agents/tool-loop-detection.ts` 一起提交
（不做 skip-worktree）。

## ping-pong 交替被固定验证步骤打断（1009 落盘）

**现象**：卓世科技 c1 原型任务（session `96e91139`，run `544a4943`）跑了 34 分钟未收敛，
最终撞输出上限（`stopReason: "length"`，`maxTokens: 32768`）。诊断包 `messages.jsonl`
取证：72 次 `edit` 全打在同一个 `maintenance.html` 上，第 8 次起退化为 A↔B 震荡——删掉
Logo 里重复的「卓世科技」文字 → 渲染截图 → 又加回 → 再删……

**根因不是「偶尔漏检」，是结构性漏检**。从第 32 个调用起模板固定为
`[EDIT(A)] [EDIT(B)] exec read` 无限重复，三个检测器全部失效：

| 检测器 | 失效机制 | 实际 vs 阈值 |
|---|---|---|
| `ping_pong` | 旧 `getPingPongStreak` 只扫**严格连续尾部**，并把「最近的异签名」当搭档——夹在中间的 `read` 顶替了真正的搭档，倒扫第三格就断 | count ≈ 3 ≪ 12 |
| `generic_repeat` | 窗口 30 ÷ 阈值 10：窗口里 `edit(A)` 只出现 ≈7–8 次 | ≈7–8 ≪ 10 |
| `argument_churn` | 遇 `toolName !== "edit"` 直接 break，且 warning-only | 恒 0 |

**修法**：把 `getPingPongStreak` 从 `tool-loop-detection.ts` **搬进新模块**
`src/agents/tool-loop-ping-pong.ts`，并把交替识别从「扫尾部」改成「**过滤法**」：

1. 候选签名 = 窗口内出现 ≥2 次的 `argsHash` ∪ `{currentSignature}`
2. 对每个无序对 `(X, Y)`：从 history 过滤出只含 X/Y 的子序列，要求长度 ≥2 且
   **严格交替**，同时 `currentSignature ∈ {X, Y}` 且末尾签名 ≠ `currentSignature`
3. 无进展证据：X 类 `resultHash` 各自全同、Y 类各自全同（沿用原语义）
4. 取「**优先 `noProgressEvidence === true`，其次 count 大**」的那一对

本案过滤后 = `A B A B …`（15 条）严格交替 ✓，`count = 16 ≥ 12` → **critical 阻断** ✓；
`(exec, read)` 对因 `currentSignature = edit` 不在其中被自动排除，不会误报。

**为什么拆模块**：`tool-loop-detection.ts` 已 768 有效行 > 700（`max-lines`），且不在
`config/max-lines-baseline.txt`，而 ratchet 只允许 baseline 收缩、禁止新增——**拆分是该文件
唯一合规的出路**（目录本就按检测器分文件：`tool-loop-no-progress.ts` / `-argument-churn.ts` /
`-thresholds.ts` 等）。拆完 detection.ts 降到 677 行，顺手修掉既有 lint 红。

**与既有测试的等价性**：连续交替场景下 `filtered.length == alternatingTailCount`，`count`
语义完全一致；`does not flag ping-pong when alternation is broken` /
`does not block a legitimate two-pass batch` / `does not block argument churn…` 三条靠
「`currentSignature` 必须是这一对的一员」这一闸排除。单测 276 条全绿。

**落盘方式**：补丁本体 + `openclaw/src/agents/tool-loop-detection.ts` + 新模块
`tool-loop-ping-pong.ts` + 测试一起提交。

**生效前提**：引擎跑的是编译产物（`dist/worker/worker.mjs`），本次是**函数重写 + 新模块**，
无法用旧的字符串热修锚点方式，**必须重建 runtime**
（`npm run openclaw:runtime:win-x64`）。

## 重新出现的 workspace setup marker 夺权（0918 上游 / 1001 落盘）

**上游 commit**：`36454575c`，patch 名 `openclaw-workspace-setup-recovery.patch`。

**现象**：一次已完成的 workspace 迁移之后，被淘汰的 setup JSON 又被重新生成出来，并重新拿到
权威，导致启动迁移和 Doctor 同时报 `legacy workspace setup conflicts with canonical SQLite
state`——**即使 canonical 的 setup 状态与上一次迁移 receipt 仍然吻合**。用户侧表现为启动迁移
反复失败、一键修复也修不动。

**根因**：`state-migrations.workspace-setup.ts` 只按「源或 claim 可能存在」
（`sourceOrClaimMayExist`）决定要不要把 legacy 源纳入候选，不看它是不是「迁移已完成之后又冒出来
的新世代」。于是一个已经退休的文件只要重新出现，就会被当作待迁移的有效源，与 SQLite 里的
canonical 状态冲突。

**修法**（一个新模块 + 三处接线）：
- 新增 `state-migrations.workspace-setup-recovery.ts`，导出 `hasPendingWorkspaceSetupRecovery()`
  与 `recoverReappearedWorkspaceSetup()`。
- `workspace-setup.ts` 的候选收集里，`sourceOrClaimMayExist(sourcePath)` 之外**并上**
  `hasPendingWorkspaceSetupRecovery(source, params.env)`——先让它进入候选，才有机会被鉴别与归档。
- 同文件在 `receipt` 存在时调用 `recoverReappearedWorkspaceSetup(...)`，命中则**直接返回**恢复结果。
- `workspace-setup-store.ts` 的 `setupFingerprint` 由模块私有改为 `export`，供恢复模块比对指纹。

**放行三个前提缺一不可**：同一个 canonical workspace 身份、一份「上一份源已被删除」的已完成
receipt、以及匹配的 canonical setup 指纹。进来的文件还必须通过既有的版本/字段/时间戳校验，
且只包含 SQLite 里已经有的里程碑。

**归档而不是删除**：清理前先把原始字节存成独立普通文件
`OPENCLAW_STATE_DIR/workspace-setup-quarantine/<source-key-hash>/<sha256>.json`，校验大小和
SHA-256，再把路径与新源摘要记进一条**非权威**的迁移 receipt。备份拒绝符号链接/硬链接穿越，
保留 UTF-8 BOM 与空白字符。**只更新迁移账本，不动 SQLite 里的 workspace setup 事实**。

**我方落盘**：
- `scripts/patches/v2026.8.1/openclaw-workspace-setup-recovery.patch`（861 行，与上游逐字节一致）
- `scripts/apply-openclaw-patches.cjs` 的 `v20260801StrongPatchValidators` 加 entry（严格字母序，
  落在 `openclaw-windows-file-path-redaction.patch` 之后）
- `src/main/libs/openclawPatches/v20260801UpgradeDecisions.test.ts` 的 `RETAINED_PATCHES` 登记
- 引擎树落 4 个文件（2 改 + 2 新），洗回 LF；复跑 `Applied: 0, Skipped: 65` 幂等

**刻意未搬的两件**（承载件缺，且不属于运行时 bug 修复）：
- `scripts/bundle-openclaw-startup-migration.cjs`——上游的**构建期守卫**：打 bundle 时再校验一遍
  引擎源码里确实有 patch 痕迹（`await recoverReappearedWorkspaceSetup(`），没有就拒绝打包。我方
  没有这个脚本，也**没有任何等价的「patch 未应用就拒绝 bundle」检查**（`grep persistConfig scripts/`
  零命中）——我方流程是 `apply-openclaw-patches.cjs` → build，应用与打包本来就是前后两步。属
  防御性 fail-fast，不搬。
- `tests/openclawWorkspaceSetupRecovery.integration.test.ts`——依赖上游的
  `src/shared/openclawEngine/startupMigration.ts`（`OpenClawStartupMigrationOwner`）与
  `tests/helpers/openclawGatewayRepairSmoke`，这两个在我方**零命中**（我方启动迁移走
  `openclawConfigSync.ts` / `openclawEngineManager.ts`，没有这层抽象）。该测试本身是
  `describe.skipIf(!process.env.OPENCLAW_STARTUP_MIGRATION_RUNTIME)` 型，默认整组跳过，
  搬过来也跑不了。

## 模型调用已开始后不再整轮 replay（0918 上游 / 1001 落盘）

**上游 commit**：`3213ef065`，patch 名 `openclaw-skip-turn-replay-after-model-call.patch`。
（该 commit 在**孤儿分支**上、不在 `netease/main`，`%P` 为空；但 patch 本体与我方逐字节一致。）

**现象**：provider 真的报了错（HTTP 503、超时……），用户看到的却是通用的 `LLM request failed.`，
真实错因被吞掉。日志里真正的报错是 `Session transcript keyed user is outside the current turn`。

**根因**：一次已经**开始**的模型调用会把本轮的 keyed user 消息提交进 transcript。此后若整轮
replay，就会与这条已提交的记录相撞——replay 被引擎拒绝，**provider 的真错反而被 replay 失败
盖住**。

**修法**：给 `OverloadRetryState` 加 `modelCallStarted: boolean`。
- `agent-runner-execution.ts`：收到 `model_call_started` 相位时置 true；初始 state 置 false。
- `agent-runner-error-handler.ts`：**两处**外层 replay 门（overload 重试、transient HTTP 重试）
  各加一条 `!params.overloadRetryState.modelCallStarted`。
- 既有参数化测试把 `model_call_started` 并进「不 replay 的相位」用例集，另加 2 条直测。

**注意别混**：`tool_execution_started` / `assistant_output_started` 走的是另一条路
（`markOverloadRetryUnsafeToReplay`），本补丁**不动**它。两者语义不同：那条是「重放不安全」，
这条是「transcript 已经接管本轮」。

**我方落盘**：
- `scripts/patches/v2026.8.1/openclaw-skip-turn-replay-after-model-call.patch`（128 行，逐字节一致）
- `scripts/apply-openclaw-patches.cjs` 的 `v20260801StrongPatchValidators` 加 entry
- `RETAINED_PATCHES` 登记（`openclaw-skip-disabled-web-search-discovery.patch` 之后）
- 引擎树落 3 个文件（2 改 + 1 测试），洗回 LF；复跑 `Applied: 0, Skipped: 66` 幂等

## Windows / POSIX 路径被误当 AWS 密钥 redact（0914 上游 / 1002 落盘）

**上游 commit**：`6a6768bb4`（`fix(openclaw): strengthen windows file path redaction patch`），
patch 名 `openclaw-windows-file-path-redaction.patch`。

**现象**：文件路径被日志脱敏误伤。任何含 40 字符 base64 形态片段的**根路径**
（`/Users/tester/Library/Application Support/LobsterAI/.../gateway-token`、
`C:/Users/.../deck.pptx`）会命中 AWS Secret Access Key 启发式而被 mask，用户与模型看到的是
被打码的路径——**mac 上路径不可读就是这个**。

**两条路线的差别（本段重点）**：
- 我方旧 patch（28 行）在 `AWS_SECRET_ACCESS_KEY_VALUE_BOUNDARY` 上加
  `(?<![A-Za-z]:)` lookbehind，只挡「字母 + 冒号」紧跟 token 的盘符型路径。
- 上游强化版改用**路径感知判定**：新增 `src/logging/redact-file-path.ts` 的
  `isAwsSecretFilePathMatch(input, offset, token)`，按 `FILE_PATH_ROOT`（`file:///`、`X:/`、
  `\\`、`/`、`~/`、`$HOME/`、`./`）判根，按引号/参数边界判范围，且要求 token 有**文件名延续**
  （`.`/`-`/`_`/`\`）才豁免——完整 AWS token 永不豁免。
- **我方 lookbehind 是缺陷方案，必须移除**：它会让 `x:` + 完整密钥这类「冒号前缀」**漏 redact**；
  上游测试用例 `x:${secret}` 明确要求继续 mask。

**修法（上游强化版，6 文件）**：`redact-patterns.ts` 导出 `AWS_...REDACT_PATTERN`；新增
`redact-file-path.ts`；`redact.ts` 加 `bareAwsSecretPatterns` / `builtInPatternStarts` 两个
Weak 容器与 `mergeRedactPatterns`，在**两处**脱敏路径上对 bare-AWS 模式套用路径豁免（区分内置与
用户自定义规则，用户规则始终优先）；`redact.test.ts` 保留 windowsPath 断言；新增
`redact-file-path.test.ts`（14 case）；`embedded-agent-error-observation.ts` 改用
`redactToolPayloadTextWithConfig`。

**我方落盘**：
- `scripts/patches/v2026.8.1/openclaw-windows-file-path-redaction.patch`（**421 行**，上游强化版，逐字节一致）
- `scripts/apply-openclaw-patches.cjs` 的 `v20260801StrongPatchValidators` 条目换成上游 6 文件版；
  旧的 lookbehind 校验串同步删除
- 引擎树先手工回退两处旧痕迹（`redact-patterns.ts` 去 lookbehind、`redact.test.ts` 去 windowsPath
  断言），再由 applier 正向 apply 落 7 个文件（5 改 + 2 新），洗回 LF
- `RETAINED_PATCHES` 无需改（patch 文件名未变）
- 复跑 `Applied: 0, Skipped: 66` 幂等；`vitest run redact-file-path.test.ts redact.test.ts` = 213 passed

## Unix 根路径仍被误当 AWS 密钥 redact（1002 强化版漏网 / 1012 补充）

**现象**：上面的强化版只挡住了 Windows 盘符与 `file:///` 形态。**macOS/Linux 绝对路径**只要开头那段
`[A-Za-z0-9/+=]` 恰好 40 字符（实测 `/Users/wutata/NextWork/project/generated`，断开点正好是
`generated` 后的 `-`），仍会被 mask 成 `/Users…ated`。生图产物的 `MEDIA:<path>` 行与
`📁 文件链接：[x](/Users/...)` 因此都带 `…`，用户点击报「文件不存在，可能已被移动或删除」；而
**同一条消息**里 `file:///Users/...` 形态反而是完整的（两者豁免路径不同，照着日志会看岔）。

**为什么原测试没拦住**：`redact-file-path.test.ts` 里的 `macPath` / `linuxPath` 含空格与连字符，
40 字符段根本不会形成，正则压根不触发；真正命中正则的只有 `windowsPath`，而它靠盘符 `C:` 回退一格
豁免。**Unix 分支从未被测到**——文档里那句「mac 上路径不可读就是这个」当时并不成立。

**根因**：`isPath()` 的守卫 `start >= tokenStart` 要求候选起点**严格早于** token 起点，而线性扫描的
起点就是 `tokenStart`。Windows 靠盘符（`:` 不在 `PATH_ARGUMENT_DELIMITERS` 里）回退一格够得着根；
Unix 路径起于行首、`(` 或 `MEDIA:` 时无处可退 → 恒 false。另 `MEDIA:` 的冒号同样不是参数分隔符，
回退会把前缀拖进候选（`MEDIA:/Users/...`）导致 `FILE_PATH_ROOT` 匹配失败。

**修法（2 文件，均在既有 patch 内）**：
- `redact-file-path.ts`：新增 `PATH_OPENING_DELIMITERS = /[:(<[{]/`；`isPath` 守卫由
  `start >= tokenStart` 改为 `allowedStart`（`start < tokenStart`，或 `start === tokenStart` 且 token
  起于输入开头或紧跟 `:`/`(`/`<`/`[`/`{`）；线性扫描前先试一次 `isPath(tokenStart, stop)`。
- 同文件新增 `STRONG_FILE_PATH_ROOT`（**具名根白名单**）：`file://`、`~/`、`$HOME/`、`./`、`../`、
  盘符、UNC，以及 `/Users|home|root|tmp|var|opt|etc|usr|mnt|media|srv|data|run|bin|sbin|lib|boot|proc|
  sys|dev|Applications|Volumes|private|System|Library|Network|workspace(s)|work(s)|projects?|output|
  build|Downloads|Desktop|Documents/`。`isPath()` 里**候选起点恰为 token 起点**时（即没有前缀可作
  参数证据），额外要求候选命中该白名单。
- `redact-file-path.test.ts`：新增 `macMediaPath`（40 字符段路径）与正例 4 个——裸路径、`MEDIA:<path>`、
  markdown 链接 `[...](/Users/...)`、`MEDIA:C:/...`。

**为什么必须再收一道**：第一版把豁免放宽成「任意 `/` 开头的 40 字符 + 前导 `:`/`(`/行首」。但
`FILE_PATH_ROOT` 的 Unix 分支是 `\/(?!\/)`——只要求首字符是 `/`，而 base64 字符表**本来就含 `/`**，
于是 `api_key:/Ab7…（恰好 40 字符）`、行首 `/Ab7…` 这类会整条被放过。Windows 侧之所以宽松可接受，
是因为它要求**盘符根**（`C:` 后必须跟 `/` 或 `\`），base64 拼不出盘符；Unix 侧没有这个强结构，
必须用「具名根」补上。随机 40 字符 base64 恰好拼出 `/Users/` 这类词的概率约 `(1/64)^6`，可以忽略。

**刻意保留的边界**：
- token 跟在**空格、引号、反引号**后时维持原判（继续 mask）——`bare <secret>`、`x:${secret}`、
  `echo "/tmp/a" "${secret}"` 等既有安全断言全绿。
- **白名单外的具名根仍会被吞**（如 `/myapp/wutata/NextWork/project/generated-image-….jpg`）。这是
  主动取舍：路径里留个 `…` 是可见、可恢复的；密钥漏进日志/模型上下文不是。该取舍已写成 mask 断言
  （`still masks credentials` 最后一条），将来若有人想放宽，测试会先红一次逼他想清楚。
- **白名单判定放在 `isPath()` 内部**（而非新增的那次调用旁边），因此括号分支同样受约束：markdown
  链接 `(/Users/...)` 里 `(` 后就是 token 起点，走 `start === tokenStart` 这条，一样要过白名单。
  `(/Ab7…-x)` 已写成 mask 断言并实测为 mask。
- **候选起点早于 token 起点时（`start < tokenStart`）不查白名单**——这是本次**未改动**的既有行为
  （`/tmp/report-<40字符>.txt` 就靠它保留）。理论上 `/usr/local/<40字符base64>-suffix` 这种「密钥紧贴
  路径前缀」的形态仍会豁免，但它本来就是路径歧义形态，且不在本次放宽的范围内。

**我方落盘**：树内改动重建进 patch（421 → **486 行**）；`v20260801StrongPatchValidators` 里
`start >= tokenStart` 换成 `const PATH_OPENING_DELIMITERS = /[:(<[{]/`、
`const STRONG_FILE_PATH_ROOT =`、`if (start === tokenStart && !STRONG_FILE_PATH_ROOT.test(candidate)) {`、
`if (isPath(tokenStart, stop))` 四条；`Applied: 0, Skipped: 85` 幂等；
`redact-file-path.test.ts` 42 passed ＋ `redact.test.ts` 179 passed；`tsgo:core` 三处报错均在
`gateway/` `infra/` `plugins/` 的既有红基线上，`redact-file-path.ts` 无错。

## Active exec sessions 移出 system prompt 缓存边界（0922 上游 / 1002 落盘）

**上游 commit**：`1bc4d0930`（`fix(openclaw): keep active exec sessions below system prompt cache
boundary`），patch 名 `openclaw-active-exec-sessions-runtime-context.patch`。

**现象**：OpenAI Completions 路由下，整个 system prompt 是历史**前面的一条消息**。只要后台有 `exec`
进程在跑，每轮的 `Active exec sessions:` 快照就不同 → **请求首字节被改写** → provider 的前缀缓存
**整段 miss**，历史按全价重计。上游 2026-09-22 的账单显示每次 miss 约重算 850K tokens。

**修法**：把每轮的 `Active exec sessions:` 快照从 system prompt 的 `## Runtime` 段搬进**当前用户轮的
隐藏 runtime-context 载体**（对齐上游 `#140799`，v2026.9.3 发布）。稳定的指引行
（`Before input: process log; ...`）仍留在 system prompt（只要 `process` 工具可调用）。载体块仅当会话
作用域有运行中后台进程时才发出，空闲轮不增字节。另：`prepareEmbeddedAttemptPromptContext` 现在要求
`capabilityToolNames` 与 `sandboxSessionKey`，由 settled 阶段从 prepared tool catalog 与 attempt setup 供给。

**行为保留**：纯运行时轮（心跳/cron 无用户消息）在 v2026.8.1 不装载体，因此看不到进程列表；compaction
钩子仍保留结构化 `activeProcessSessions` 数据。

**范围**：14 文件——`runtime-facts-prompt.ts` 新增 `buildActiveProcessSessionRuntimeFacts` 与
`ACTIVE_EXEC_SESSIONS_HEADER`；`attempt-prompt-build.ts` 构造、`attempt-settle.ts` 传参；
`system-prompt.ts` / `attempt-system-prompt-prepare.ts` 去掉快照渲染。

**我方落盘**：
- `scripts/patches/v2026.8.1/openclaw-active-exec-sessions-runtime-context.patch`（574 行，逐字节一致）
- `scripts/apply-openclaw-patches.cjs` 的 `v20260801StrongPatchValidators` 加 entry（7 文件校验 +
  `forbiddenSnippets` 反查旧标识）
- `RETAINED_PATCHES` 登记（`openclaw-aborted-tool-loop-breaker.patch` 之后）
- `v20260801UpgradeDecisions.test.ts` 加 `expectPatchContains` 断言
- 引擎树落 14 文件（5 改 + 9 测试/新建），洗回 LF；复跑幂等 `Applied: 0, Skipped: 67`

## 插件不可用不再阻断整个 Gateway 启动（0918 上游 / 1002 落盘）

**上游 commit**：`835c4b750`，patch 名 `zzz-openclaw-plugin-degraded-startup.patch`。

**现象**：插件修复失败、或插件来源拿不到 doctor 载荷时，启动前置检查**直接抛异常**，
一个坏插件就能把整条 Gateway 拖下水 —— `doctor-config-preflight-startup.ts` 用
`blockingDiagnostic` 直接阻断启动。

**修法（上游 46 文件 / 2463 行）**：
- 新增 `collectPluginHealthAvailability(findings, pluginId, run)`：把每个插件的注册/加载异常
  **收敛成 `HealthFinding`**（带 `errorCode`）而不是让它冒泡。`registerBundledHealthChecks` 因此
  从 `void` 改为返回 `HealthFinding[]`，memory-core / codex / policy / cua-computer /
  worker-provider 五处注册全部套进它。
- `listExtensionHealthChecksForDoctor(coreChecks, unavailablePlugins)` 新增第二参数：对不可用
  owner 的 check **保留 id 选择能力但换成 stub**（`detect` 只回该 finding、`repair` 置空），
  既不执行陈旧回调，也不破坏健康轮次的注册。
- `doctor-config-preflight-startup.ts` 改走
  `setActiveDegradedPlugins(pluginConvergence.quarantinedPlugins)` + 启动迁移告警，
  `blockingDiagnostic` 退出；`doctor-config-preflight-plugin-verification.ts` 的失败改走
  `convergence.smokeFailures`。
- 新建 `src/flows/plugin-health-availability.ts`、`src/plugins/discovery-availability.ts`、
  `src/plugins/doctor-compatibility-migration.ts`、`src/flows/doctor-config-validation-findings.ts`。
- 顺带：`configValidationIssuesToHealthFindings` 从 `doctor-core-checks.ts` **移入**
  `doctor-config-validation-findings.ts`（原文件改 re-export）；
  `finalConfigValidationCheck.detect` 的早退条件由 `!snap.exists || snap.valid` 收窄成
  `!snap.exists`，并**新增消费 `snap.warnings`**。
- 顺带：`doctor-lint --json` 输出新增 `warnings` 数组与 finding 的 `errorCode` 字段。

**我方落盘（45 文件 / 2421 行）**：
- **剔除了上游 `src/cli/update-cli/post-core-plugin-convergence.test.ts` 的整段 hunk**：
  我方该文件是独立演进版（blob `a90f88df` ≠ 上游 pre-image `b619c024009`），整段打不上；
  剔除后其余 45 文件 `git apply --check` 全过。
- `scripts/apply-openclaw-patches.cjs` 的 validator 以**追加赋值**形式写入
  （`v20260801StrongPatchValidators['zzz-openclaw-plugin-degraded-startup.patch'] = [...]`，
  6 文件校验 + 3 处 `forbiddenSnippets` 反查旧标识）
- `RETAINED_PATCHES` 登记（`zz-openclaw-task-cwd-system-prompt.patch` 之后）
- 引擎树落 45 文件，洗回 LF；复跑幂等 `Applied: 0, Skipped: 68`
- **手工并合 1 处**：`post-core-plugin-convergence.test.ts` 的 guidance 断言改成
  `` `Fix file access for ${path.join("/p/brave", "package.json")} ...` ``（上游 hunk 3）。
  源码用 `path.join` 在 Windows 产反斜杠，测试硬编码正斜杠必红 —— 这是**既有红**、与 patch
  本体无关，但补上 hunk 3 才是上游完整形态。

**测试**：`post-core-plugin-convergence.test.ts` 32 passed。其余 11 个受影响测试文件
`1 failed | 114 passed | 3 skipped`；唯一失败是
`src/commands/doctor-lint.test.ts > reports disabled Codex plugin routes through doctor lint`
（`checksRun: 1` 但 `findings: []`、exitCode 0）。**已用探针证实与本次落盘无关**：
- 该用例的判定链 `codex-route-config-scan.ts` → `codex-route-model-ref.ts` →
  `codex-plugin-diagnostics.ts` → `openai-routing.ts` **全部不在本 patch 的 45 文件内**，
  `codexSessionRoutesCheck` 一字未改；
- 用一次性探针（不引入任何被 patch 管理的文件）直接调用
  `collectDisabledCodexPluginRouteIssues(用例 cfg, {...process.env})`，返回 **`[]`**。
  即该判定在 B7 落盘前后的输入与实现完全相同，属**环境相关的既有红**
  （`ctx.env` 取自 `{...process.env}`，本机环境下 `gpt-5.5` 未被判为 codex runtime）。

## SQLite 只读 worker 结果走 stdout 被原生钩子污染（0918 上游 / 1002 落盘）

**上游 commit**：`f6945a7c7`，patch 名 `openclaw-sqlite-readonly-result-file.patch`（397 行 / 3 文件）。

**现象**：只读快照的 worker 把结果 `JSON.stringify` 后写 stdout，父进程 `JSON.parse(stdout)` 严格解析。
Windows 上进程钩子／安全软件**在 worker 成功退出之后仍会往 stdout 追加诊断**（本机实测就会混入
`#< CLIXML ...>` 这类 PowerShell 进度流）→ 解析失败 → 整条只读快照链路报 "returned invalid JSON"。

**修法**：结果改走**每次调用的私有临时文件**
（`<private-tmp>/openclaw-sqlite-result-<pid>-<uuid>/result.json`）。父进程用
`readSqliteReadOnlyWorkerResult` 读：`lstat` 校验单硬链接、`≤64KB`、`O_NOFOLLOW` 打开后 `fstat`
比对身份；子进程 `writeFileSync(..., { flag: "wx", mode: 0o600 })` 独占创建。
**刻意不留 stdout fallback** —— patch 的提交信息原话是 "Rebuild the parent and worker together;
there is deliberately no stdout fallback"。worker 的「缺参」分支也从写 stdout 改成写 stderr。

**我方落盘**：
- patch 397 行（2 改 + 1 新）逐字节拷入
- validator 追加赋值：3 文件校验，含 `forbiddenSnippets: ['JSON.parse(stdout)']`（旧解析）
  与 `['process.stdout.write(JSON.stringify']`（worker 旧写法）反查
- `RETAINED_PATCHES` 登记（`openclaw-skip-turn-replay-after-model-call.patch` 之后）
- 引擎树落 3 文件，洗回 LF；复跑幂等 `Applied: 0, Skipped: 69`
- 主仓 patch 集合断言 19 passed

**测试**：`src/infra/sqlite-readonly-location.test.ts` = `22 failed | 23 passed | 3 skipped`。
**22 条全是 Windows 平台既有红、与本次落盘零关系**，三条判据：
1. 15 条集中在 `private cache allocation failure {ENOSPC,EDQUOT,EACCES,EPERM,EROFS} × 3 mode`
   —— 测试 mock `XDG_CACHE_HOME` 后断言错误消息含该路径，但 `tmp-openclaw-dir.ts` 写死
   `skipPreferredOnWindows: true` → Windows 上 preferredDir 被忽略、staging root 走 `%TEMP%` → 必红；
2. 3 条是 `expected 438 to be 448`（`mode & 0o777`，0o666 vs 0o700）—— Windows 无 POSIX 权限位；
3. 其余 4 条（错误对象不匹配 / `disk I/O error errcode=778`）同源。
   这些用例走 `prepareSqliteReadOnlyLocationInProcess`，而 B10 对
   `resolvePrivateSqliteSnapshotStagingRoot` / `sqliteSnapshotStagingError` / in-process 路径
   **只有 context 与引用行、没有修改**（grep 证实），patch 也不含任何测试文件。
- **反向验证修复确实生效**：失败里**没有一条**是 `returned no JSON result` / `invalid JSON`，
  且首个失败用例已拿到 `prepared.location` 才断在权限位上 → 新的结果文件协议在 Windows 上跑通。

## 私有 Windows 目录改走 koffi 原生，不再 spawn PowerShell（0918 上游 / 1002 落盘）

**上游 commit**：`3ed97da45`（backport 上游 `d1175e88b` / PR #140593，对应 v2026.9.3），
patch 名 `openclaw-windows-private-directory-native.patch`（888 行 / 6 文件）。

**现象**：v2026.8.1 用 `powershell.exe -EncodedCommand` + C# `Add-Type` 编译步骤创建私有 SQLite
暂存目录。安全软件或组策略一旦拒绝 `LobsterAI.exe → powershell.exe`（CreateProcess ACCESS_DENIED，
Node 报成 `spawn EPERM`），**老会话导入、设备身份迁移、Gateway write-admission 预检、Doctor 全部中断，
且一键修复与重装都救不回**。

**修法**：改用 koffi 调 Win32 安全 API —— `OpenProcessToken` → `GetTokenInformation(TokenUser)`
→ `ConvertSidToStringSidW` 取当前进程 SID，拼 SDDL
`O:<sid>D:P(A;OICI;FA;;;<sid>)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)`，
经 `ConvertStringSecurityDescriptorToSecurityDescriptorW` 转成 SECURITY_ATTRIBUTES 后由
`CreateDirectoryW` **原子创建**（protected + inheritable DACL，避免 create-then-ACL 的竞态）。
`sqlite-private-directory.ts` 由 211 行砍到 20 行、整段删除 PowerShell 实现，改为
`import { createPrivateWindowsDirectory } from "./windows-private-directory.js"`；
`windows-powershell-spawn.ts` 的 `sanitizePowerShellOutputText` 由 export 改私有（已无外部消费者）。

**LobsterAI 追加（上游 commit 里没有的一段）**：koffi 加载失败时（stub 包，或安全软件拦 addon），
**`%USERPROFILE%` 内的根目录回退到「独占 mkdir + 继承 owner/SYSTEM/Administrators ACL」**，
profile 之外的根仍 **fail-closed**。理由：`%USERPROFILE%`（含 `%LOCALAPPDATA%` 与用户 `%TEMP%`）
本身的 DACL 已等价；其余位置不接受降级。

**我方落盘（6 处；上游同一提交动 11 处）**：
- patch 888 行 / 6 文件（2 改 + 4 新增，其中 3 个是测试）逐字节拷入
- 新建 `scripts/openclaw-native-private-directory.cjs`（守卫，67 行逐字节）
- `scripts/prune-openclaw-runtime.cjs`：加 `resolvePackagesToStub(target)` /
  `trimKoffiBuildFiles` / `readRuntimeTarget` / `isWindowsRuntimeTarget`，Step 2 与 Step 2a 改走
  过滤后的列表 —— **Windows runtime 保留 koffi 真包**（当前产物里它是 stub，仅 3.0K），并裁掉
  `doc`/`vendor`/`CHANGELOG.md`/`cnoke.cjs` 这些构建期内容。顺带更新了 koffi 那行已经过时的注释
  （原文写「not needed in gateway mode」，B14 之后不成立）。
- `scripts/bundle-openclaw-gateway.cjs`：require 守卫 + 两处 `assertOpenClawBundleUsesNativePrivateDirectory`
  （up-to-date 早退分支 + 构建完成分支）
- validator 追加赋值（2 文件校验；`sqlite-private-directory.ts` 反查 `Add-Type -TypeDefinition` /
  `resolveSystemBin("powershell")` / `OpenClawPrivateDirectory`）
- `RETAINED_PATCHES` +1、新建 `tests/openclawNativePrivateDirectory.test.ts`、
  `tests/pruneOpenClawRuntime.test.ts` 补 3 个 koffi 用例
- 引擎树落 6 文件 → 洗 LF → 复跑幂等 **`Applied: 0, Skipped: 70`**

**我方刻意不落的 3 处（上游有、我方无对应文件）**：`scripts/openclaw-runtime-payload.cjs`、
`scripts/bundle-openclaw-startup-migration.cjs`、`tests/openclawWindowsPayload.test.ts`。
其中第一个是**等价满足**而非缺失：上游该脚本负责「koffi 是 stub 时把 `@koromix/koffi-*` 平台包一并
排除」，而我方 prune 的 Step 2a 只删**有作用域的**被 stub 包的平台兄弟目录，koffi 未加作用域前缀
→ `@koromix/koffi-win32-x64` **从来就没被剔除**（实测 runtime 里 1.1M 仍在），所以「保留真 koffi」
之后平台包天然齐备，不需要这一步。

**测试**：引擎 `windows-private-directory.test.ts` + `sqlite-private-directory.windows.test.ts`
+ `sqlite-private-directory.test.ts` = **15 passed**（含真跑 koffi 原生路径的
`creates protected directories without spawning PowerShell or a compiler`）；
主仓 `openclawNativePrivateDirectory.test.ts` + `pruneOpenClawRuntime.test.ts`（9）+
`v20260801UpgradeDecisions.test.ts` = **30 passed**。

**⚠️ 构建闸门（不是缺陷，是设计）**：守卫要求 bundle 里出现 NATIVE marker
`(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)`。落 B14 后**旧的缓存 bundle 会被 `bundle-openclaw-gateway`
拦下并 `exit 1`** —— 因为它的 mtime 比 entry 新但仍含 PowerShell 实现。正常构建流程
（patch → 重建 dist → bundle）不会命中；只有「dist 没重建、bundle 命中 cache」时才 fail-closed，
这是刻意的：宁可失败也不要发一个仍 spawn PowerShell 的包。

## IM 配对改走 Gateway RPC，客户端不再读写旧 JSON（0911 上游 / 1002 落盘）

**上游 commit**：`d79b4db6f`（`fix(im): manage pairing through OpenClaw gateway`，2026-09-11）。
patch 名 `openclaw-channel-pairing-list-details.patch`，**189 行 / 3 文件**：给 gateway-protocol 的
`channel-pairing.ts` 加可选字段 `allowFrom`/`code` 与入参 `includeCodes`/`includeAllowFrom`，
改 `src/gateway/server-methods/channel-pairing.ts` 及其测试；**默认响应与 `operator.pairing` 权限不变**。
上游另有设计说明 `specs/refactors/openclaw-upgrade/2026-09-10-im-pairing-sqlite.md`（我方无此文件）。

**为什么是我方真缺陷**：v2026.8.1 已把 IM 待配对请求与已批准名单搬进共享 SQLite，启动迁移只负责把旧
`credentials/*-pairing.json`、`*-allowFrom.json` **一次性导入**。而我方 `src/main/im/imPairingStore.ts`
（**187 行**）仍在**持续读写这些 JSON** → 新请求进 SQLite 不进旧 JSON（界面看不到）；界面批准写回旧
JSON（运行时读的是 SQLite，**授权不生效**）。取证：`git apply --check` **PASS** 且该文件仍是
fs/path/JSON 实现。

**引擎 patch 为什么不可省**：`channels.pairing.list` 默认**不返回配对码、不返回授权名单**（防越权泄露）；
客户端「让用户输码后按码定位请求」必须显式请求 → 没有这个 patch，界面拿不到码。

**我方落盘**：
- 新建 `src/shared/im/pairing.ts`（46 行）：IPC 名、`OpenClawPairingMethod`、5 个失败码、DTO
- `src/main/im/imPairingStore.ts` **整份覆盖**为 91 行版：不再碰 fs/path/JSON；
  list 调 RPC `{channel, accountId?, includeCodes: true, includeAllowFrom: true}` + zod 校验 +
  **scope 校验防串号**；`resolvePairingCode` **按码唯一匹配**后交 `{channel, accountId, requestId}` 给官方
  approve/dismiss（不重算身份、不复制 schema、不改写官方审批事务）；超时 10s
- `src/main/main.ts` 三个 handler 改走 `getGatewayClient() ?? null`，失败按 `IMPairingError.code` 回报
  （网关不可用明确报错，**不回退旧 JSON**）；**删掉批准后的 `syncOpenClawConfig` 与 `getStateDir()`**
- `preload.ts` / `renderer/services/im.ts` / `renderer/types/*` 三方法补 `accountId`；
  七个实例页传 `instanceId.slice(0, 8)`（与配置同步一致），企业微信的输入与反馈状态也按账号区分；
  `i18n.ts` zh/en 各 +6 键
- validator 追加赋值（1 文件 / 4 snippets）、`RETAINED_PATCHES` +1、renderer 10 文件
- **删除** `tests/imPairingStore.test.mjs`（测的是已不存在的 JSON 实现）；新建
  `src/main/im/imPairingStore.test.ts`（113 行）、`tests/imPairingStore.integration.test.ts`（162 行，
  `test.skipIf(!runtimeRoot)`，需 `OPENCLAW_PAIRING_RUNTIME` 指向带补丁产物）+ fixture 3 文件
- 引擎树落 3 文件 → 洗 LF → 复跑幂等 **`Applied: 0, Skipped: 71`**
- **NIM 实例页没有配对区，未改**

**测试**：主仓 `imPairingStore.test.ts` **21 passed**；引擎 `channel-pairing.test.ts` **6 passed**
（含新增「显式请求才返回码与账号级批准」）；patch 集合断言 **19 passed**。

**⚠️ 配对策略在部分渠道不是访问控制保障（我方实测，非照搬上游）**：

| 渠道 | 我方证据 | 结论 |
| --- | --- | --- |
| QQ | `vendor/openclaw-plugins/qqbot/package.json` = `@tencent-connect/openclaw-qqbot` **2.0.1**，与上游同版 | 上游「未注册 `pairing` adapter，官方 RPC 不接受该渠道」**直接适用** |
| 钉钉 | 我方 **0.8.23**（上游写 0.8.26）；`dist/message-handler-0NLKAqHU.mjs:1357` 明写 `dmPolicy === "pairing"` → `dmPolicy="pairing" 暂不支持，将按 "open" 策略处理` | **同病且我方实证**：钉钉 pairing 不得当访问控制 |
| POPO | `vendor/openclaw-plugins/` 与 `vendor/openclaw-runtime/win-x64/third-party-extensions/` 里**都没有 `moltbot-popo`**（但 `src/shared/platform/constants.ts:98-102` 已登记 `id: 'popo'` / `channel: 'moltbot-popo'`） | 上游那条限制**对我方当前产物不适用**（插件未随包），将来随包需重核 |

→ **B4 修好的是「客户端与引擎数据源不一致」，不等于「配对策略在所有渠道生效」**，两者分开验收。

---

## 微信扫码按 channel 选 provider，不再按加载顺序取第一个（0918 上游 / 1003 落盘）

上游 `81708519e`（2026-09-18，`fix(im): route Weixin QR login by channel instead of first-loaded
provider`），13 文件 / 474 insertions。patch 名 `openclaw-web-login-channel-routing.patch`，
**211 行 / 3 文件**。

**为什么是我方真缺陷**：我方引擎 `openclaw/src/gateway/server-methods/web.ts` 的
`resolveWebLoginProvider = () => listChannelPlugins().find(...)` **按加载顺序取第一个**注册了
`web.login.start/wait` 的插件，而取到的 `provider.id` 会直接进 `context.stopChannel` /
`context.startChannel`。我方**两个插件都注册了这两个方法**：

- `vendor/openclaw-plugins/qqbot/dist/index.cjs` 与 `src/channel.ts:76`：`gatewayMethods: ['web.login.start', 'web.login.wait']`
- `vendor/openclaw-plugins/openclaw-weixin/src/channel.ts:578/595`：`loginWithQrStart` + `loginWithQrWait`

→ **QQ + 微信并存时，微信扫码可能停掉 QQ 渠道、并调用 QQ 的 QR 实现**。取证：
`git apply --check --ignore-whitespace --directory=openclaw` **PASS**（我方仍是 `find()` 版）。

**上游改法**：`find()` → `listWebLoginProviders()`（`filter`）；`channel` 从 `rawParams` 取并 `trim()`；
`channel === undefined && providers.length > 1` → `INVALID_REQUEST`「channel is required when multiple web
login providers are available」；`channel` 指定但无此 provider → 「web login provider is not available
for channel …」；**单一 provider 时保持「不传 channel」兼容**。两个 schema 各加
`channel: Type.Optional(NonEmptyString)`。

**我方落盘**：

- 引擎树落 3 文件：`src/gateway/server-methods/web.ts`、`packages/gateway-protocol/src/schema/channels.ts`、
  新文件 `src/gateway/server-methods/web.channel.test.ts`（127 行）
- validator 追加赋值（2 文件；`web.ts` 带 `forbiddenSnippets: ['const resolveWebLoginProvider = () =>']`）、
  `RETAINED_PATCHES` +1
- 客户端 `src/main/im/imGatewayManager.ts`：`doWeixinQrLoginStart` 与 `weixinQrLoginWait` 的 params 各加
  `channel: WEIXIN_OPENCLAW_CHANNEL`（**该常量我方已有**，见 `:42`）；start 补**载荷防呆**
  （`qrDataUrl` / `sessionKey` 非字符串或空 → `throw`），catch 里对这条自家文案**透传不套 "Failed to start" 前缀**
- `src/renderer/components/im/IMSettings.tsx`：`sessionKey` 校验**前置**（不再先闪一下二维码再报错）；
  成功路径与 `finally` 各补 `await imService.loadStatus()`（重扫会停掉上一次的渠道连接）；
  错误块改为「本次扫码连接失败: <原因>」
- i18n 两处各 +`imWeixinQrInvalidResponse`；`imWeixinQrFailed` 由「连接失败」改「本次扫码连接失败」
- 插件侧：新建 `scripts/openclaw-plugin-patches/qqbot-qr-login.cjs`（47 行）并在
  `scripts/openclaw-plugin-preparers/qqbot.cjs` 接线；新建 `tests/fixtures/qqbot-2.0.1-qr-login.cjs`（62 行）；
  `tests/prepare-openclaw-qqbot.test.ts` 引入 `publishedRuntime` 并 +2 个 QR 用例（原 2 → **4**）
- 引擎树落 3 文件 → 洗 LF → 复跑幂等 **`Applied: 0, Skipped: 72`**

**测试**：引擎 `web.channel.test.ts` **6 passed**；主仓 `prepare-openclaw-qqbot.test.ts` **4 passed**；
`v20260801UpgradeDecisions.test.ts` **19 passed**；`src/main/im` **56 passed | 1 skipped**；
i18n **4 passed**；`electron-tsconfig` 与根 `tsconfig` 均无报错。

**⚠️ 上游同一 PR 里对我方无实效、刻意未搬的两项**：

1. `WeixinQrLoginTimeout`（`Start: 5min` / `Wait: 8min` / `RpcGrace: 10s`）与「客户端 deadline =
   插件 timeout + RpcGrace」。上游目的是让客户端别早于插件放弃。我方**已有更彻底的等价物**：
   `doWeixinQrLoginStart` 的 client opts 是 `{ timeoutMs: null }`（**直接关掉客户端计时器**，靠 params 的
   `timeoutMs: 300000` 约束）；`weixinQrLoginWait` 的 client opts 是刻意定的
   `WEIXIN_QR_LOGIN_WAIT_TIMEOUT_MS = 120000`（`imGatewayManager.ts` 的注释记着 2026-09-29 14:10 实测：
   引擎 31.2s 才返回而 client 默认 30s 提前放弃）。**搬上游会把「2 分钟收手、立刻恢复渠道」回退掉**。
2. 新建 `src/shared/im/weixin.ts`。我方**没有这个文件**也没有 `WeixinPlugin`（微信 QR 走**字面量**
   `'web.login.start'`）；channel id 常量 `WEIXIN_OPENCLAW_CHANNEL` 已内联在 `imGatewayManager.ts:42`。

**⚠️ 上游该测试文件里的三个 exit-hook 用例**（`flushes on %s...`、`keeps beforeExit flushing...`、
`rejects changed or missing shutdown hooks...`）依赖上游的 `patchQQExitHooks`（**我方 preparer 没有这个
机制**）→ 无实效，**未搬**；只搬 B9 的两个 QR 用例。

**qqbot 插件 patch 对我方的适用性（实测，非照搬）**：我方 `vendor/openclaw-plugins/qqbot/package.json`
= `@tencent-connect/openclaw-qqbot` **2.0.1**，与上游同版。锚点逐条命中：`startQrLogin`@`dist/index.cjs:10695`、
`parseChannelInput`@`:10747`，`credentialsReject = rej;`=1、`onFailure: (err) => credentialsReject(err)`=1、
`pendingSessions.delete(key);`=3；而补丁后的特征串 `void credentialsPromise.catch`=**0**、
`if (pendingSessions.get(key) === session)`=**0** → 我方产物**未打过该补丁，pre-image 成立**。

## IM/渠道会话拿不到原生定时任务（0918 上游 / 1003 落盘）

**上游**：`eb83958f1` — `fix(im): restore native scheduled tasks and Feishu delivery`（2026-09-21）。

**我方判据**（不是照抄上游阅读笔记，是逐条实测）：

- **缺陷真实存在**。`commands.ownerAllowFrom` 里写通配 `'*'` **没有任何效果**——引擎在
  `src/auto-reply/command-auth.ts:321` 用 `stripWildcardAllowFrom(configOwnerAllowFromList)` 把通配
  **显式剔除**后才是 `explicitOwners`（`:162-172` 的 `isWildcardAllowFromEntry`）。所以
  `MANAGED_OWNER_ALLOW_FROM = ['gateway-client', '*']` 里的 `'*'` 是**死项**：注释写着「让所有过了渠道
  allowFrom 闸门的发送者被认成 owner」，但引擎从来不认。IM 发送者因此永远不是 owner，owner-only 的
  调度工具对他们**不可见**——用户从钉钉/微信说「每天 9 点提醒我」，模型根本没有这个工具可调。
- **上游的修法不是「让通配生效」**，而是新增一个**范围受限的 opt-in**：`cron.allowChannelScheduling`
  让渠道准入的会话**用自己的工具权限**建任务，且 `createCronCreatorAuthorityCapability(..., { schedulingOnly: !command.senderIsOwner })`
  会把非 owner 的能力标成 scheduling-only，而 `bindActiveOperatorTurnAuthority` 又会
  `schedulingOnlyAuthorities.has(authority)` 短路 —— **拿不到 operator 权限**。安全上比通配克制得多。

**落盘内容**

- 引擎 patch `zz-openclaw-channel-scheduling-authority.patch`（**623 行 / 15 文件**，含 2 个新测试文件）。
  主线四处：①`cron-creator-authority-grant.ts` 的 `grantsByToken` 从**模块级 Map** 改到
  `resolveGlobalMap(Symbol.for("openclaw.cronCreatorAuthorityGrants"), …)`——bundled gateway handler 与
  插件 SDK chunk 是**两份模块拷贝**，单次使用的 grant 原来跨不过这道墙；②`cron-creator-authority-context.ts`
  引入 `schedulingOnlyAuthorities` + `shouldAdmitFreshChannelOwnerCronAuthority` 的
  `allowChannelScheduling` 分支（要求 `isDeliverableMessageChannel(messageProvider)`）；
  ③`attempt-tool-prepare.ts` 用 `runWithCronCreatorAuthorityCapabilityResolver` 包住
  `createOpenClawCodingTools`；④config schema 四处（`types.cron.ts` / `zod-schema.root-shape.ts` /
  `schema.labels.ts` / `schema.help.automation.ts`）登记 `allowChannelScheduling`。另含 `cron-tool.ts` 一处
  **独立的真修复**：显式带收件人时不继承 thread，但**继承当前账号 id**（`delivery.accountId`）。
- 客户端：`openclawConfigSync.ts` **删掉 `'*'`**（零行为变化，因为它本来就不生效；改的是**意图表达**
  与那句**说反了的注释**）+ `cron` 块加 `allowChannelScheduling: true`。
- 引擎树落 15 文件 → 洗 LF → 复跑幂等 **`Applied: 0, Skipped: 73`**（目录 patch 总数 71 → 72 → **73**）。

**⚠️ 上游同一 commit 里对我方无实效、刻意未搬的两项**：

1. `src/scheduledTask/enginePrompt.ts`（+10）与 `enginePrompt.test.ts`（+9）把提示词里的 `cron` 一律改成
   `automations`。我方**早已是 automations 版**（`enginePrompt.ts` 是我方自写的 6 条精简版），且
   `enginePrompt.test.ts` 的断言 `expect(prompt).not.toMatch(/\bcron\b/i)` **比上游更严** → 搬了是倒退。
2. `zod-schema.root-shape.ts` 里那条把 `import { TelemetryConfigSchema }` 从文件中段挪到顶部的 hunk，
   与本次修复无关（顺手 lint）。**照搬了**，因为拆 hunk 的风险高于收益，且它零行为影响——留此备注备查。

**⚠️ 落 schema 类 patch 的连带影响（本次首次遇到，记下来）**：`allowChannelScheduling` 是**配置 schema
里的新键**，而 `vendor/openclaw-runtime/current` 是**上次构建产出的 bundle**。于是
`openclawConfigSync.runtime.test.ts > passes validation from the pinned OpenClaw runtime` 会红：

```
× openclaw.json:N — cron: Unrecognized key: "allowChannelScheduling"
```

它用 vendor bundle 的 `openclaw.mjs config validate` 校验。**这不是代码缺陷**：打包链
（`dist:win:test` → `predist:win` → `openclaw:runtime:win-x64:pack` → `run-windows-openclaw-runtime.cjs:42`
→ `openclaw:runtime:win-x64`）里含 `npm run openclaw:patch`，**下次打包会重建 vendor 并自动带上本 patch**。
在此之前本地跑这条测试会红，属预期。此前 B12/B10/B9 没暴露这点，是因为它们**都没动 config schema**。

**测试**：引擎 10 文件 **61 passed**（含新 `zod-schema.cron-channel-scheduling.test.ts` 与
`attempt-tool-prepare.cron-authority.test.ts`）；`v20260801UpgradeDecisions.test.ts` patch 集合断言 passed；
`openclawConfigSync.runtime.test.ts` **115 passed / 3 failed**（1 条 = 上面那条 vendor bundle 未重建，
2 条 = 既有红基线 `maxTokens defaults` / `DingTalk policies`，`git stash` 对照逐条确证）；
`tests/openclawConfigSync.test.mjs` **6 passed / 7 failed**，**与 stash 掉本次改动的基线完全一致**（13 tests /
6 pass / 7 fail）→ 7 条全是既有红。`electron-tsconfig` 对我改动的文件无报错。

---

## OpenAI 兼容工具调用的畸形参数：修复 + 续跑（0923 上游 / 1003 落盘）

**上游**：`fb721a544` — `fix(openclaw): repair and continue malformed OpenAI-compatible tool calls`（2026-09-23）。

**上游要解决的两件事**（commit message 原文）：

> v2026.8.1 rejects a complete tool call whose arguments contain a raw control character or invalid
> escape, dropping side-effecting turns after tools already ran. Backport upstream string-literal
> repair to OpenAI-compatible completions and allow up to two internal continuations for a rejected
> call instead of failing the whole turn.

拆成两个 patch：

- **`openclaw-malformed-tool-call-continuation.patch`**（**807 行 / 7 文件**，含 4 个新文件）：被拒的工具调用
  **不再是整轮终结**——`malformed-tool-call-recovery.ts` 判定「这是一次被拒的工具调用轮」，
  `continueAfterMalformedToolCall` 在 `terminal-resolution.ts:268` 的终局解析里先给出 `retry`，
  跑满两次有界续跑后才回到原有的 incomplete-turn 错误路径。**7 文件全部落树**（`git apply --check`
  现在对每个文件都报 `patch does not apply` = 内容已在树里）。
- **`openclaw-openai-completions-tool-call-repair.patch`**（**554 行 / 5 文件**）：`transport-stream-shared.ts`
  引入 `finalizeTerminalToolCallArguments` 的 `repairStringLiterals` 选项 +
  `readMalformedToolCallArgumentsDiagnostics`，`json-parse.ts` 补字符串字面量修复。
  **我方版本不是上游原版**，见下。

**⚠️ 我方与上游在同一个函数上的语义分歧（本次唯一需要裁决处）**

上游 patch 的 `openai-completions-tool-calls.ts` 段与我方**已有的**
`openclaw-openai-completions-empty-tool-call-args.patch` 改的是**同一个函数的同一段**（两边 pre-image blob
逐字节同为 `3669e1018`），改动却**互相冲突**：

| | 上游 | 我方 |
|---|---|---|
| 空 `arguments`（`""` / 缺省） | 归为 `empty_arguments`，**拒绝**，靠续跑再问一次 | 规范成 `{}`，**当场执行** |
| 无效字符串转义 / 原始控制字符 | `repairStringLiterals` **修复后执行** | （我方原 patch 未涉及） |
| 被拒时的 `errorMessage` | 无条件覆盖 | **已更具体则保留** |

**裁决：保留我方语义。** 依据不是偏好，是**我方 patch 注释里记录的实测场景**：kimi-k2.5 走 legacy
`function_call` lane 时返回的就是**省略 `arguments` 的形状**，而它对每次重问都返回同样的形状——上游的续跑
**不收敛**，两次跑完照样整轮失败；填 `{}` 当场就把工具跑起来了。两者适用场景不重叠，因此：

- 上游的 diagnostics 机制（`malformed_tool_call_arguments`）**整份保留**——它让续跑不必靠匹配错误文本触发，
  且只记录形状、从不留参数正文。
- 空 `arguments` **不进** diagnostics，直接走 `{}`。
- 续跑机制**对真正畸形的 JSON 仍然生效**（`invalid_arguments`）。

**落盘内容**

- `openclaw-openai-completions-empty-tool-call-args.patch` **退役**，其语义并入
  `openclaw-openai-completions-tool-call-repair.patch`——后者从上游 6 文件裁成 **5 文件**，其中
  `openai-completions-tool-calls.ts` 的 hunk 用**我方并合版**重新生成（`git diff --no-index` 自上游 pre-image
  `3669e1018` 到我方并合态，blob `8f225eb9e`）。退役登记：`RETAINED_PATCHES` −1、`RETIRED_PATCHES` +1。
- `strongPatchValidators['openclaw-openai-completions-tool-call-repair.patch']` **新建**：`snippets` 钉上游三项
  （`readMalformedToolCallArgumentsDiagnostics` / `MALFORMED_TOOL_CALL_DIAGNOSTIC_TYPE` /
  `providerStopReason?: string;`），`forbiddenSnippets: ['rejectToolCalls();']`——**无参调用只存在于上游
  pre-image**，我方每一次都带显式 `details.reason`；`orderedSnippets` 钉我方「先补 `{}`、再查 name、再修复
  字符串」的顺序（只做一半会静默复现 kimi-k2.5 失败：只补不窄化仍会因空 `partialArgs` 被拒；只窄化不补会让
  空 body 落进 `finalizeTerminalToolCallArguments` 抛错）。
- `openai-completions.legacy-function-call.test.ts`（上游 6 文件里的第 6 个）**改的是我方版本**：
  `invalid string escape` / `unescaped control character` 两条**照搬上游**从「拒绝」移到「修复后执行」；
  `empty arguments` **不走上游的拒绝路**——从拒绝列表移除，改为我方独有的 `normalizes … to an empty object`
  用例（modern + legacy 两条 lane 各一，`{}` + `stopReason: "toolUse"` + 无 diagnostics）。
- 上游新测试文件 `terminal-resolution.malformed-tool-call.test.ts` 自带的
  `SETTLED_TOOL_TERMINAL_CONTINUATION_INSTRUCTION` 文案副本**改回我方版本**——我方在
  `incomplete-turn-recovery.ts:39-45` 刻意改写过这句（弱模型曾在停滞轮后承诺「接下来我试试…」，而该轮工具
  已禁用、什么都不会发生，读起来像承诺实则任务已放弃），照搬上游文案会把它退回去。
- 引擎树落 12 文件 → 洗 LF → 复跑幂等 **`Applied: 0, Skipped: 74`**（目录 patch 总数 73 → 75 → 退役 1 → **74**）。

**测试**：引擎 `packages/ai/src` **113 files / 2112 passed**；`src/agents/embedded-agent-runner` 的 7 个
malformed 相关文件 **77 passed**；`v20260801UpgradeDecisions.test.ts` patch 集合断言 **21 passed**（含新增的
`keeps our own empty-argument repair inside the upstream tool-call continuation patch`）。

## 可见输出退化防护（1008）

`openclaw-repetitive-output-recovery.patch` 修的是一轮回复**整段都是同一个字符**的问题——现场是 251 个 `!`。

先说性质，因为它决定了修在哪一层：诊断包 `messages.jsonl` 里 `content` 长 251、`!` 计数 251、
`outputTokens` 251，**字符/token 比 1.00**；同会话前一条正常中文轮的比例是 1.78。计费成功、有真实 usage。
所以 `!` 是**上游真实产出的 token**，不是本地替换、不是 markdown 渲染、不是前端显示问题。8 次重放
（含 106924 token 上下文 + 长图 + 流式 + 27 组结构化工具历史，全部超过现场的 85062）一律正常，说明根因是
「模型 + 该上下文」的偶发退化（repetition degeneration），**不在我方链路**。

**为什么现有重试闸一道都没拦下**

`incomplete-turn-recovery.ts` 的三道闸（silent-error / reasoning-only / empty-response）前提都是**没有可见
文本**；251 个 `!` 是可见文本，于是引擎把它判成**成功回合**（`embedded run agent end: isError=false`），
`resolveIncompleteTurnPayloadText` 的第一条守卫（`payloadCount !== 0 && !incompleteTerminalAssistant &&
!thinkingOnlyTerminal`）直接 `return null` 放行。缺口就在这里：**没有任何一道闸检查可见文本的质量**。

**判据**

- `isRepetitiveText`：`trim` 后长度 ≥ 100、去重后不同字符数 ≤ 2、单字符占比 ≥ 0.95，三条同时满足才命中。
  `≤ 2` 是防误杀的关键——ASCII art、分隔线、条形图边框的字符种类远超 2，一律进不来。**阈值不放宽**。
- `isRepetitiveAssistantTurn` 的辅助信号：有 usage 时要求 `outputTokens / 可见字符数 ≥ 0.85`（退化重复的比值
  贴近 1.0，正常中文是 1.5~1.9）；拿不到 usage 时不以此阻塞，靠上面三条文字判据。

**两段式防护**

1. `terminal-resolution.ts` 在 malformed 块之后、`emptyAssistantReplyIsSilent` 之前插入
   `continueAfterRepetitiveOutput`——与 malformed 续跑同构，`REPETITIVE_OUTPUT_RETRY_LIMIT = 1`，只重试一次。
2. 重试耗尽后，`incomplete-turn-resolution.ts` 的 `repetitiveVisibleOutput` 让「有可见文本就放行」的两条守卫
   同时失效，payload 被替换成 `⚠️ Agent couldn't generate a response. Please try again.`——**不让 251 个 `!`
   落到用户面前**。

副作用守卫全部沿用既有条件：`aborted` / `timedOut` / `terminal.kind === "failed"` / `clientToolCalls` /
`yieldDetected` / `didSendDeterministicApprovalPrompt` / `lastToolError` /
`replayMetadata.hadPotentialSideEffects` 任一命中都不续跑，避免在可能有副作用的轮次重复执行工具。

**落盘内容**：新增 `repetitive-output-recovery.ts` 与 2 个测试文件；`terminal-resolution.ts` /
`incomplete-turn-resolution.ts` / `terminal-retry-state.ts` 三处接线（`EmbeddedRunTerminalRetryState` 增
`repetitiveOutputAttempts`）。

**测试**：`repetitive-output-recovery.test.ts` **24 条** + `terminal-resolution.repetitive-output.test.ts`
**3 条**（含 `payloads[0].text` 等于 incomplete-turn 提示、`not.toContain("!")`、`meta.error.kind ===
"incomplete_turn"`）；`v20260801UpgradeDecisions.test.ts` patch 集合断言 **21 passed**；复跑 applier 幂等
**`Applied: 0, Skipped: 76`**（本 patch 走 `Already applied:` 反向 check，不是 `(forward check confirms)`
那一档）；`tsgo:core` 全量只剩 3 条既有红（`src/gateway`、`src/infra`、`src/plugins`，均不在本次改动面内）；
主进程 `electron-tsconfig.json` **exit 0 / 0 errors**。

## reasoning-only 续跑不再被工具副作用拦住（1009）

现场是用户截图那条「模型这一轮没有生成回复（思考已完成，但没有输出内容）」，副标题 `deepseek-v4-pro-0813`。
导出包 `messages.jsonl` 第 298 条 assistant 长 **16712 字符、纯 thinking、无正文无 tool call**，末尾断在
「6. 推广视频制作：数据」——这是一轮已经跑过 **111 次工具调用**、上下文 **79.5 万字符**的长任务。

**本该被救回，却死在第一道闸上**

`incomplete-turn-resolution.ts:80-84` 先把它判成 `thinkingOnlyTerminal`；`terminal-resolution.ts:312-324`
本有 `DEFAULT_REASONING_ONLY_RETRY_LIMIT = 2` + `REASONING_ONLY_RETRY_INSTRUCTION` 的可见答案续跑。但
`incomplete-turn-recovery.ts` 的 `resolveReasoningOnlyRetryInstruction` **首行**就被
`shouldSkipNonVisibleTurnRetry` 拦住，理由是 `replayMetadata.hadPotentialSideEffects`。

那个布尔来自 `attempt-terminal-evidence.ts:35-42`；五个来源里首先命中的是 `hadUnsafeTools`
（`toolMetas.some((entry) => entry.replaySafe !== true)`）——本轮只要调过 `exec`，哪怕只是 `dws doc read`
这种只读命令，它也为 `true`。于是引擎跳过续跑，直接把 incomplete-turn 错误落到用户面前。

**这条闸本来就该放行续跑**

续跑走的是 `activateInternalPrompt`（`session-prompt-state.ts:100-104`）：只往 transcript 追加一条内部控制
指令，**不重放用户请求、不重跑已结算的工具**。真正需要 `hadPotentialSideEffects` 保护的是
`shouldRetryMissingAssistantTurn`（`terminal-resolution.ts:328-347`）——那种同 prompt 重放会重跑工具。
同文件 `continueAfterMalformedToolCall`（`:268-271`）早就按这个口径放行，注释写得很直白：「A rejected
provider tool call never ran, so it continues even after committed side effects.」本次只是把 reasoning-only
与 empty-response 两条可见答案续跑对齐到这个既有口径。

**仍然拦截的两类副作用**

新增 `hasContinuationBlockingSideEffects`：**已通过 message 工具投递**（`hasMessagingToolDeliveryEvidence`，
粗粒度 flag 也算）和**已有 async 工具在跑**（`toolMetas[].asyncStarted`）继续拦截——这两种情况下这一轮已经
产生用户可见效果，再要一次「可见答案」会变成重复回复。`aborted` / `timedOut` /
`terminal.kind === "failed"` / `clientToolCalls` / `yieldDetected` / `didSendDeterministicApprovalPrompt` /
`lastToolError` / `hasAcceptedSessionSpawn` 全部沿用既有条件，未动。`shouldTreatEmptyAssistantReplyAsSilent`
（cron 无投递路由的静默判定）走的是同一个 `tolerateSideEffects` 参数，本次**不改它的语义**，避免影响
reply-optional 轮次。

**旁证**：第二个导出包（`...-113931.zip`）显示用户重发同一句后，第 302-327 条正常完成了数据看板重建——
说明这条错误本可被引擎自动救回。

**取证判据**：用户机器日志里搜 `reasoning-only assistant turn detected`（`terminal-resolution.ts:319`）。
本次必然搜不到——判定在闸门外就被 skip 了；修好之后同一现场应当出现 `retrying 1/2 with visible-answer
continuation`。

**落盘内容**：`incomplete-turn-recovery.ts` 新增 `hasContinuationBlockingSideEffects`，两处 resolver 改用
`shouldSkipNonVisibleTurnRetry({ ...params, tolerateSideEffects: true })` 并追加非工具副作用检查，
`tolerateSideEffects` 的 JSDoc 写清「只有不重放 prompt 的调用者才可置位」。

**测试**：`vitest.agents-embedded-agent-incomplete-turn.config.ts` **4 files / 75 passed**。
`incomplete-turn-recovery.test.ts` 一条改判（empty turn after side effects 由 `toBeNull()` 改为返回续跑
指令）+ 新增一条 reasoning-only 用例；`run.incomplete-turn.delivery-resolution.test.ts` 一条测试名与注释澄清
（拦截理由从 side effect 改为 message 投递）。复跑 applier 幂等 **`Applied: 0, Skipped: 77`**，
本 patch 走 `Already applied:` 反向 check，不是 `(forward check confirms)` 那一档。

**主仓两项验证**：`npm run compile:electron` → **0 条 `error TS`**（pre 钩子 `electron-builder
install-app-deps` 正常 rebuild 了 better-sqlite3 / bufferutil / utf-8-validate）；`v20260801UpgradeDecisions.test.ts`
→ **1 file / 21 passed**，集合相等断言在真跑环境下通过。

**踩到并已修的环境坑（1009）**：首次用 `pnpm compile:electron` 跑不通，报 `[EPERM] operation not
permitted, rename 'node_modules\electron' -> 'node_modules\.ignored\electron'`。根因**不是**本项目用 pnpm——
本项目是 **npm 管理**（只有 `package-lock.json`，没有 `pnpm-lock.yaml` / `pnpm-workspace.yaml`；`node_modules`
一直是 npm 布局，无 `.pnpm`、无 `.modules.yaml`）。是 **pnpm 11 默认开启的 `verify-deps-before-run`** 在
`pnpm run` 之前发现「lockfile 与 node_modules 对不上」，于是自动执行 `pnpm install`，把 npm 布局的包逐个移进
`node_modules/.ignored/`；搬到 `electron` 时撞上正在跑的 web-search MCP server
（`node_modules/electron/dist/electron.exe` 跑 `SKILLs/web-search/dist/server/index.js`）占用而中止，留下
**80 个条目（展开 98 项）**悬空，`.bin/*` shim 集体失效——症状就是成片的 `TS2307 Cannot find module
'<第三方包>'` 加连带 `TS7006 implicitly has an 'any' type`（`typescript`、`vitest`、`@types/node`、
`better-sqlite3`、`cheerio`、`tar`、`esbuild`、`electron-log/main`、`extract-zip`、
`@modelcontextprotocol/sdk` 等）。

**本仓一律用 `npm run`，不要用 `pnpm run`。** 恢复办法（不必让 pnpm 重装、零网络）：把 `.ignored` 下的
条目搬回 `node_modules` 顶层（顶层无同名，0 冲突），`.ignored` 随之清空。恢复后 `npm run compile:electron`
与 `v20260801UpgradeDecisions.test.ts` 立即全绿。

## Windows 安全软件拦子进程时，exec 不再只吐裸 `spawn EPERM`（1009）

现场是客户机 `LAPTOP-B1NG8CB8` 上「执行任务高频出现任务执行失败」：引擎日志里
`[process/supervisor] spawn failed: runId=... reason=Error: spawn EPERM` 与
`[tools] exec failed: spawn EPERM raw_params={"command":{"omitted":true,...}}` **成对出现**，连 `test`
（sha256 前 16 位 `9f86d081884c7d65`）这种最简命令都起不来——检索 / 下载 skill / 克隆 github 这类任务
**只有 exec 一条出口**，exec 全挂即任务 100% 失败，与模型、与上下文长度都无关。

**根因**：客户机装了 **360安全卫士**（`Get-CimInstance -Namespace root/SecurityCenter2 -ClassName
AntiVirusProduct` 查出），它拦 `NextWork.exe → powershell.exe` / `cmd.exe` 的 `CreateProcessW`（返回
`ERROR_ACCESS_DENIED`，libuv 映射成 Node 的 `EPERM`；`pty:true` 时报 `(Command exited with code 5)`）。
**不是** Windows 策略、**不是**权限等级、**不是** PowerShell 坏：同一标准用户（Medium Mandatory Level）
在 cmd 里手跑 `powershell -NoProfile -NonInteractive -Command "echo PS_OK"` 打印 `PS_OK`（拉它的是被信任的
explorer/cmd），换 `cmd.exe /d /s /c "echo ok"` 也成功——360 拦的是**按「父进程=NextWork」这条链的进程
创建行为本身**，所以换 shell 无用。

**为什么模型只会把用户带偏**：`spawn EPERM` 是裸 error message，`describeToolExecutionError`
（`agent-tool-definition-adapter.ts:90`）原样透传，模型据此编出「需要管理员权限」，让用户去查
`net localgroup administrators`、加杀软排除项——全是错路。

**修法**：在**所有工具失败的唯一汇聚点** `describeToolExecutionError` 里加一层判定——win32 且
（`err.code === "EPERM" && err.syscall === "spawn"`，或 message 含 `spawn EPERM`）时，往 message 追加
`WINDOWS_SPAWN_DENIED_HINT`：点明这是安全软件拦进程创建、不是权限问题，并给出两条动作——**关闭安全管家**，
或把 **NextWork 及其安装目录加入该安全软件的信任区**后重试。非 Windows、或非 spawn 的 EPERM
（如文件系统 `EPERM, Permission denied`）一律不动。

**落点**：`src/agents/agent-tool-definition-adapter.ts` 新增 `isWindowsSpawnDeniedError` /
`appendWindowsSpawnDeniedHint` 与 `WINDOWS_SPAWN_DENIED_HINT` 常量，`describeToolExecutionError`
两个分支改走 hint 包装。

**为什么只改错误文案、不做 shell 回落**：现场证据（cmd 也拦）表明换 shell 无收益；真正缺的是把哑巴报错
变成可读引导，客户能自助解决，换个客户换种杀软（火绒 / 金山 / 企业管控）也照样受益。

**客户侧交付口径**：加 360 **信任区**（程序 `NextWork.exe` + 安装目录），一次加完长期有效——**不是**
「装的时候关一下 360」，拦截发生在使用期间每次 exec，装完开回 360 就复现。

**测试**：引擎 `agent-tool-definition-adapter.logging.test.ts` **2 files / 22 passed**——新增
「explains a Windows spawn EPERM failure instead of leaving a dead end」（win32 + `spawn EPERM` → 出 hint）
与「leaves a non-spawn Windows EPERM failure untouched」（win32 + `syscall: rm` → 不加 hint）两条。复跑
applier 幂等 **`Applied: 0, Skipped: 78`**，本 patch 走 `Already applied:` 反向 check。

**主仓验证**：`npm run compile:electron` → **0 条 `error TS`**；`v20260801UpgradeDecisions.test.ts`
→ **1 file / 22 passed**（`RETAINED_PATCHES` +1、新增 `expectPatchContains` 断言）。`pnpm tsgo:core`
仍有 3 条既有红（gateway / infra / plugins），**不落本改动面**。

## macOS 音频后端探测不再调用 otool（1009）

`openclaw-macos-linked-libraries-no-otool.patch`：macOS 上探测 `whisper-cli` 的链接库时不再执行
`otool -L`，改为直接解析 Mach-O 的 load commands。

**为什么**：`otool` 属 Xcode Command Line Tools。没装 CLT 的 Mac 上 `/usr/bin/otool` 是个 stub，
一执行就打印 `xcode-select: note: No developer tools were found, requesting install.` 并退出非 0
——与 1009 那起自动更新事故里的 `lipo` 同类（见 `src/main/libs/appUpdateInstaller.ts` 的纯 Node
Mach-O 解析）。`catch` 只能吞掉退出码，**吞不掉它弹出的系统安装框**。

**触发条件（窄，但不为零）**：`inspectLocalAudioSelection` 只在机器上**存在 `whisper-cli`** 时才走到
这一步（`whisperCommand ? await inspectWhisperBackend(...)`）。多数 Mac 上 `whisper-cli` 来自
Homebrew，而 Homebrew 安装时会先装 CLT，所以这条路径通常只在已有 CLT 的机器上被走到。保留此修复是
因为它零行为风险、消除一类死路，**不是**为了救一个已证实的事故。

**修法**：新增 `src/media-understanding/macho-linked-libraries.ts`，导出
`readMachOLinkedLibraryPaths(filePath)`——读 Mach-O 头与 load commands，取出 `LC_LOAD_DYLIB` /
`LC_LOAD_WEAK_DYLIB` / `LC_REEXPORT_DYLIB` 的 install name；覆盖 thin / fat 两种形态与大小端，
fat 各 slice 合并去重。`local-audio.ts` 的 `inspectLinkedLibraries` 只在 darwin 分支改用它，
**linux 的 `readelf` 路径原样保留**。

**刻意不做「macOS 直接跳过探测」**：`inspectWhisperBackend` 拿这份链接库清单判**两件事**——CUDA
（`:272`）和 **Metal**（`:281`，`/(?:ggml[-_]?metal|Metal\.framework)/i`）。跳过探测会让 Apple
Silicon 上非 Homebrew 安装的 whisper-cli 丢掉 Metal 判定，在 `rank()` 里从 0 掉到 2。所以这里
**保留能力、只换实现**。

**测试**：`macho-linked-libraries.test.ts` **7 passed**——手搓 thin64 / 大端 thin32 / fat 去重 /
非 dylib 命令 / 非 Mach-O 文件，外加一条**真货回归**（读引擎树内真实 darwin arm64 二进制，断言含
`/usr/lib/libSystem.B.dylib`）。手搓字节极易把字节序写反（我方在 `parseMachOArchitectures` 上踩过
两次），所以另有一条断言 fixture 前四字节 == `cf fa ed fe` 的用例兜底。
`local-audio.test.ts` 9 passed / 1 failed，唯一失败是**既有红**：`path.join` 在 Windows 产反斜杠，
而该用例断言硬编码 `/opt/homebrew/share/whisper-cpp/...` 正斜杠。

**落盘**：patch **442 行 / 3 文件**（1 改 + 2 新）；validator 追加赋值（`local-audio.ts` 带
`forbiddenSnippets: ['? "otool" :']` 反查旧三元式——注释里也出现过 `otool` 字样，所以禁用串必须带上
三元式形态；新模块钉 `MACHO_LC_LOAD_DYLIB` / `MACHO_MAGIC_FAT` 常量）；`RETAINED_PATCHES` +1 +
`expectPatchContains` 断言；复跑幂等 **`Applied: 0, Skipped: 80`**，本 patch 走 `Already applied:`
反向 check。**正向可重建性单独验过**：临时仓库复位到 pre-image 后 `git apply` 成功，产物与引擎树
逐字节相同。

**⚠️ 生效条件**：引擎跑的是编译产物，本 patch 改的是源码 → 需**重建 runtime** 才对真机生效
（macOS 侧要重建 darwin runtime；win-x64 不走这条分支，重建与否无行为差异）。打包链
（`predist:*` → `openclaw:runtime:*` → 内含 `npm run openclaw:patch`）会在下次打包时自动带上。
**已发布的 1.0 / 1.0.1 不受本 patch 影响**——执行探测的是用户本机那份旧代码。

**无法在 Windows 验证**：本修复只作用于 darwin 分支，真机验收需 Mac（观察是否仍有 `otool` 调用与弹框）。

## 工具体校验报错点名合法字段名（1009）

`openclaw-tool-argument-validation-allowed-properties.patch` 让模型传错字段名时**当场看到**合法字段
清单，不再靠试错。

**现场**（2026-10-09 反馈包 `01a9b4bb`，Mac 用户，appVersion 1.0.1）：模型为查提案连调
`skill_workshop` 两次都被拒——第一次传 `id`，第二次仍传 `id`，第三次才改成 `proposal_id`。两次工具
返回值都是同一句：

```
Validation failed for tool "skill_workshop":
  - root: must not have additional properties
```

**根因**：这句报错由引擎通用 TypeBox 校验层产生
（`packages/llm-core/src/validation.ts` 的 `validateToolArguments`），模板原先只说
「must not have additional properties」，**一个字都不提该工具接受哪些字段**。而模型能看到的信息里
也没有清单：`skill_workshop` 的 schema（`src/agents/tools/skill-workshop-tool-schema.ts`）把字段名
分散在各字段自己的 `description` 里，工具级 description 是笼统一句。于是「字段名写错」对模型而言
没有可执行的纠正方向，只能穷举。

**修法**：只改报错消息，不改校验结果、不动任何工具 schema。校验错误里含 `additionalProperties`
（按 keyword 精确判定，不是匹配文案，locale 换语言也不影响）时，从 `tool.parameters.properties`
取出**声明过的**字段名，追加一行：

```
Validation failed for tool "skill_workshop":
  - root: must not have additional properties

Allowed properties for this tool: action, proposal_id, artifact_path, ...
```

新增 `formatAllowedPropertiesHint(parameters, errors)`；`validateToolArguments` 把
`validator.Errors(args)` 的返回值留存下来同时喂给它，throw 的模板多一段插值。无 `properties`、或
错误里没有 `additionalProperties` 时返回空串——**其他失败形态（缺字段、类型不符）的报错一个字都没
变**，它们各有针对性更强的既有提示。

**覆盖面**：所有工具经同一处校验（`packages/agent-core/src/agent-loop.ts` 的生产调用点唯一），任何
工具写错参数名都立即受益，不限 `skill_workshop`。

**为什么不动 `skill_workshop` 的 description**：模型在 schema 里看得到 `proposal_id` 的
description，却仍写成 `id`，说明加大段说明不是可靠手段；在犯错当场点名合法字段才是对症的。改共享的
llm-core 校验层比逐个工具补 description 更省、也更不漏。

**测试**：`packages/llm-core/src/validation.test.ts` **14 passed**（原 11 + 3）——新增「模型发明字段
时报出声明过的字段名」「`skill_workshop` 收到 `id` 时点名 `proposal_id`」「缺字段 / 类型不符**不**追加
这一行」三条。既有用例全部用子串断言（`toThrow(/Validation failed for tool .../)`），追加文本不打断；
`src/agents/agent-tools.schema.test.ts` **69 passed** 不受影响。`tsgo:core` 仍只剩 3 条既有红
（gateway / infra / plugins），`packages/llm-core/**` 零命中。

**生效条件**：引擎跑的是编译产物，本 patch 改的是源码（**新增函数 + 改 throw 模板**），无法用字符串
热修锚点方式处理，**必须重建 runtime**（`npm run openclaw:runtime:win-x64`；dev 侧重建前先关掉 dev
应用，避免 electron 占锁把产物留成空壳）。打包链（`predist:*` → `openclaw:runtime:*` → 内含
`npm run openclaw:patch`）会在下次打包时自动带上。

## 定时任务通知发不出去时，不再把整个引擎带走（1010）

`openclaw-cron-notification-best-effort.patch` 把 cron 安全通知改成 best-effort：通知投不出去只记
一条 warn，不再让进程退出。

**现场**（2026-10-10 反馈包 `ab55d160`，Mac 用户，appVersion 1.0.1）：用户看到红条「AI 引擎连接中
断，请重试。如果问题持续，请尝试重启应用。」日志实锤崩溃前一行是：

```
[openclaw] Unhandled promise rejection: Error: cron job agent is unavailable: b1739885-3ef7-4169-8d6b-c626cd7aa586
[GW-RESTART-DIAG] gateway process exited with code=1, signal=none
```

09:40:00.030 定时任务「[定时] 竞品雷达日报」触发；09:40:01.427 WS 第二次断开时进程已经不在
（`pid=null`，容忍模式判据失效）→ 本轮被 `rejectTurn`、session 置 `error`。09:40:03.498 supervisor
重新 spawn，11 秒后恢复，但本轮已经死了。用户 10:00 重试即成功——**与用户那个任务本身无关**（8 次
工具调用全部 exitCode:0，重试后 HTML 正常生成）。

**根因**：任务引用的 agent `b1739885-…` 在当前引擎配置里不存在。`src/gateway/server-cron.ts`
的 `resolveCronAgent` 对这种情况是**刻意**抛错的（`server-cron.test.ts` 断言
`toThrow("cron job agent is unavailable: ghost")`），而这个错误从 cron 通知路径一路逃逸：

```
enqueueCronNotification (src/cron/service/wake.ts)
  → resolveOriginDeliveryContext / enqueueSystemEvent / requestCronHeartbeat
    → resolveCronTarget → resolveCronAgent → throw
```

没有任何一处 catch，落到 `src/infra/unhandled-rejections.ts` 的
`process.on("unhandledRejection")`。逐条白名单（AbortError / `FATAL_ERROR_CODES` /
`CONFIG_ERROR_CODES` / 瞬时网络·SQLite·fileWatch）全部不命中，于是走默认分支
`console.error` + `exitWithTerminalRestore(...)` → `process.exit(1)`。`signal=none` 正是「自己退
的」而非被系统杀掉，DiagnosticReports 里也没有对应的 .ips。

**修法**：只把 `enqueueCronNotification` 整体包进 try/catch，catch 里
`state.deps.log.warn({ jobId, kind, err }, "cron: notification target unavailable, dropping the notification")`
之后静默返回。一次覆盖上面三条出口。catch 内**不重抛**——在这里二次抛错会变成新的 unhandled
rejection，等于没修。

**刻意不动的地方**：不改 `resolveCronAgent` 的抛错（那是它的既定契约，有测试锁着）；不改
`unhandled-rejections.ts` 的 fail-fast 默认分支（全局策略，动它影响面太大）。也试过
`--unhandled-rejections=warn`，已注册 handler 之后该标志不生效，排除。

**测试**：`src/cron/service.failure-alert-notifications.test.ts` **5 passed**（正常路径不受影响，
这个文件原本就覆盖 `enqueueCronNotification`）。主进程侧
`src/main/libs/openclawPatches/v20260801UpgradeDecisions.test.ts` **24 passed**（`RETAINED_PATCHES`
+1 并新增一条 `expectPatchContains`）。

**生效条件**：改的是源码（函数体包 try/catch，无法用字符串热修锚点），**必须重建 runtime**。
**已发布的 1.0 / 1.0.1 不受本 patch 影响**——执行那段代码的是用户本机那份旧代码，要发新包才生效。

**同期旁支（未处理）**：`b1739885-…` 这个 agent 为何在引擎里不存在，疑似老 home 的 cron 在 8.1
迁移时把旧 `agentId` 带了过来（最近一条 commit `d6b4d9366` 修的是同一片区域）。不影响本次崩溃修
复——修好之后这类任务只会静默失败，不会再拖垮引擎。

## 套餐 provider 的凭证冷却不再拖黑同 provider 的兄弟模型（0916 上游 / 1010 落盘）

`openclaw-lobsterai-provider-cooldown.patch`（**照抄上游** `ec08d9193`，merge `c270f921e`，PR #2688）
给 `isAuthCooldownBypassedForProvider`（`src/agents/auth-profiles/usage-state.ts`）的 provider-managed
名单加上 `"lobsterai-server"`。三个文件：源改 1 处 + 两个回归测试
（`usage.test.ts`、`model-auth.profiles.test.ts`）。

**现场**（2026-10-10 客户诊断包 `c4de398a`，appVersion 1.0.1，模型 `lobsterai-server/deepseek-v4.1-flash`）：
用户发「帮我制作一个关于具身智能机器人研学内容的ppt」，界面报「**当前余额不足，请企业管理员充值
后继续使用**」，而同一账号的企业算力余额是 **54,435.71**。落库的 errorDetail 原文：

```
Inline API key for provider "lobsterai-server" is temporarily disabled after a provider
auth/billing failure. Retry after about 297 minutes, or switch to a different auth profile/API key.
```

**根因**：我们的套餐 provider 用代理占位符 `apiKey: 'proxy-managed'`（`openclawConfigSync.ts`），
引擎的 `isConfigBackedInlineProviderApiKey` 判定它是字面量 inline key，于是**把它当凭证熔断** ——
冷却期内 `assertInlineProviderApiKeyUsable` fail closed，**这个 provider 下所有模型在出门前就被
拒**。297 分钟 = 300 − 3，对应 `DEFAULT_BILLING_BACKOFF_HOURS = 5`（首次即满额，errorCount 再涨
指数退避到 24h 上限）；豁免名单里只有 openrouter / kilocode，没有 `lobsterai-server`。
机制本身没错，是「代理占位符」没跟「托管 provider 的豁免名单」接上 —— 有道那边这个 provider 的
apiKey 是真凭证（登录 accessToken），熔断有语义；NextWork 迁到 token proxy 后占位符不是凭证。
（文案误报那一半在同批的 App 层修：`coworkErrorClassify.ts` 的 `ProviderCooldown`，
2026-10-10。）

**修法**：只改这一个谓词。上游 README 的原话——它是「失败持久化」与「auth 可用性」**共享**的
谓词，行程里包含已持久化的 `inline-api-key:lobsterai-server` 冷却，改一处两条路都通，
**不需要凭证或 SQLite 迁移**。

**刻意不动的地方**：其他 provider 的冷却照旧；真实的登录失败与配额耗尽**仍会**到达用户
（上游 README 明确保证，那两个测试就是钉这条的：冷却被绕过的同时，`hasAvailableAuthForProvider`
与 `resolveApiKeyForProviderCore` 仍返回可用凭证）。

**测试**：`npm run openclaw:patch` 后 `Applied: 1, Skipped: 84`；复跑 `Applied: 0, Skipped: 85`
（幂等）。引擎侧 `usage.test.ts` / `model-auth.profiles.test.ts` 各 +1 条（`it.each` 展开），
`v20260801UpgradeDecisions.test.ts` 的 `RETAINED_PATCHES` +1。

**生效条件**：改的是引擎源码（函数体，无法用字符串热修锚点）→ **必须重建 runtime**（
`openclaw:runtime:*`）。已发布的 1.0 / 1.0.1 不受本 patch 影响，要发新包才生效。

**退役条件**：上游 `isAuthCooldownBypassedForProvider` 自带 `lobsterai-server` 时删掉本 patch。

## 定时任务失败通报中文化 + 余额文案与 App 逐字对齐（1013）

`openclaw-cron-failure-copy-zh.patch` 把定时任务失败通报整条中文化，并让 `billing`
这一种原因的说法与 App 界面**逐字一致**。

**为什么需要**：失败通报由引擎直发渠道（钉钉），**完全不经过客户端**的
`classifyErrorKey` / i18n 链（2026-10-13 核对：`src/main/` 与 `src/common/` 里没有任何
拦截 cron 失败通报的出口，`sendCronFailureAlert` 只出现在两处无关的注释与日志串里）。
于是同一次失败在钉钉上是英文引擎原文，在对话页和运行历史上却是中文界面文案。
用户原话：「im报错信息跟定时任务报错信息统一一下」。

**两处同源病因**（2026-10-13 用户报告）：

1. **文案英文** —— 6.1 的 `zz-openclaw-cjk-billing-failure-copy.patch` 没有随 8.1 迁移
   （既不在 `RETAINED_PATCHES` 也不在 `RETIRED_PATCHES`），中文化整体丢失。8.1 的通报壳是
   `Automation "…" failed N times` / `Cause: …` / `Last error: …`（上游已把 6.1 时代的
   `Cron job` 改称 `Automation`），老 patch 的 hunk 上下文对不上，照搬打不上 —— 本次按 8.1
   结构重写。
2. **原因判错** —— 同一个 patch 给 `ERROR_PATTERNS.billing` 补的中文关键词也丢了。于是
   `403 预扣费额度失败, 用户剩余额度: ¥0.048022, 需要预扣费额度: ¥0.116437` 里的裸 `403`
   命中 `COMMON_AUTH_ERROR_PATTERNS`（`failover/classify.ts` 的 billing 车道在 154 行、auth 在
   206 行，billing 本应先判，但它的表里没有这条中文）→ 通报说「登录失败」，而客户端保留了
   判定、对话页说余额不足。**同一次失败，两处说法不同。**

**改动面**：

- `src/cron/failure-notification-text.ts` —— 新增原因短标签表、脚本文案表，
  `cronFailureDetailLines` 全中文化；`billing` 单独走 `formatFailoverReasonText` 的显式分支。
- `src/cron/service/failure-alerts.ts` —— `emitFailureAlert` 与
  `finalizeCronFailureNotifications` 的通报壳中文化，并向下透传上游原文 `rawError`。
- `src/cron/service/auto-disable.ts` —— 自动停用通知中文化。
- `src/gateway/server-cron-notifications.ts` —— `开始时间：` / `查看详情：`。
- `src/agents/failover/message-patterns.ts` —— `billing` 表补 `预扣费额度失败` / `额度不足`
  两条中文。**必须排在 rate-limit 车道之前**，那条也列了 `额度不足`。

**billing 逐字对齐**（本次核心）：通报的「原因」行不再说「额度不足」这类短标签，直接落 App
的两句原文之一：

- 预扣费「账上有钱、只是不够这一轮」→
  `本轮预计消耗超出当前余额，可改用消耗更低的模型继续，或请企业管理员充值。`
- 其余（真欠费，或拿不到上游原文）→ `当前余额不足，请企业管理员充值后继续使用`

这两句是 `src/common/coworkErrorClassify.ts` 的 `InsufficientBalanceForModelCost` 与
`InsufficientBalance` 在 App i18n（渲染侧 `src/renderer/services/i18n.ts`、主进程
`src/main/i18n.ts`）里的原文。**引擎侧是副本** —— 改那边必须同步改这边，否则又漂移，而漂移
正是本次要修的 bug（`failure-notification-text.ts` 的注释里点名了这三个文件）。

判据复刻了客户端那个**数值比较**（`isPreDeductionShortOfBalanceError`：`剩余 < 需要` 且
`剩余 > 0`），**不是**「认预扣费字样」—— 上游对真的没钱回的是同一段话术，认字样会把「该充值」
说成「该换模型」，而余额 0.11 时换成预扣 ¥3.9 的便宜档照样跑不动。两个金额缺任何一个时保守
落「请充值」，与客户端一致。

**范围边界**：只有 `billing` 逐字对齐。其余 failover reason（timeout / rate_limit / auth…）
仍是引擎自己的中文短标签 —— 全量搬成 App 原文等于把整张客户端 i18n 表变成引擎的第二份副本，
漂移面太大（本仓已有「客户端错误分类表落后引擎表」的先例）。若日后要求全量对齐，落点仍在这里。

**测试**：`failure-notification-text.test.ts` +3（预扣费换模型句 / 余额为零充值句 / 无原文兜底），
`classify.message-predicates.test.ts` +3（预扣费 403 判 billing、不被 rate-limit 抢答、通用
「额度不足」散文）。15 个既有 cron / gateway 测试文件里的英文断言同步成中文。

**逐字一致，所以刻意不写「额度不足」四个字**：本 patch 的文案与 App 文案是同一句话，
别为了通报「更像通报」把它改短。

**生效条件**：改的是引擎源码 → **必须重建 runtime**（`openclaw:runtime:*`）。已发布的包不受
本 patch 影响，要发新包才生效。

**退役条件**：上游自带中文失败通报，或 App 侧接管 cron 失败通报渲染时删掉本 patch。

## 手动触发定时任务 = 测试动作，按当前时间无条件实际执行（1110）

`zz-openclaw-cron-manual-run-test-override-20261110.patch` 让用户在界面点「立即执行」
的 cron run 不再被近史注入的频率闸压成 NO_REPLY 静默。

**为什么需要**（2026-11-09 客户机实证，job 955dccb3「娱乐新闻推荐」）：任务语义是
「每天」，用户手动点了两次「立即执行」，两次都 3~35 秒收场、界面只剩「模型判断无需
回复，已正常完成」。链路本身是好的——`cron.run` RPC 正常受理、embedded run 正常
跑完；静默的直接推手是 `run-recent-history.runtime.ts` 的 FOOTER 第 5 条：「当历史
里已有今天的产出、而任务要求每天一次时，直接只回复 NO_REPLY」。手动轮与自动轮走
完全同一条 isolated 链、注入同一份近史，模型严格照办。用户拍板：**手动触发属于测试
动作，应该按当前时间、不管频率规则、直接跑一次**。

**改法**（userInvoked 七层透传 + 两处 prompt）：

- `gateway/server-methods/cron.ts` 的 `cron.run` RPC 打 `userInvoked: true` ——
  **只在这条路上打**：fireOnExit / stream 恢复等调度侧虽也以 `mode:"force"` 直调
  `run()`，但那不是用户发起的；
- 沿 `ManualRunOptions` → `PreparedManualRun` → `CronCoreRunOptions` →
  `ExecuteJobCoreOptions` → `runIsolatedAgentJob`（state.ts 签名 + server-cron.ts
  实现）→ `RunCronAgentTurnParams` 逐层透传到 `run-prepare.ts`；
- 近史 FOOTER 手动版（`RECENT_RUN_FOOTER_MANUAL`）：前 4 条查重规则逐字保留，
  第 5 条整条换成「本轮是用户手动触发的立即执行（测试运行）……即使历史里已有今天
  的产出，也要照常完成本轮任务并交付结果」。**刻意整条替换而不是追加豁免句**：
  两条语义相反的规则并排只会让模型自己挑；
- 无人值守前言（`appendCronUnattendedRunPreamble`）手动轮追加一句「必须按当前
  时间实际执行任务并给出结果，不要回复 NO_REPLY」——core 首句的「没有需要做的
  事就回 NO_REPLY」在手动轮同样要解除，两处必须同步。

**排序**：动的是 recent-run-* / unattended-* / workspace-memory-inject /
skill-history-scan-cron 已动过的同一批文件，必须排在其后——`zz-` 前缀落位。

**测试**：`run-recent-history.runtime.test.ts` 8/8、
`run.message-tool-policy.test.ts` 59/59（前言文本锁）；tsgo 我方改动面零错
（仓内另有既有红基线，见 stash 对照）。

**生效条件**：改的是引擎源码 → **必须重建 runtime**（`openclaw:runtime:*`）并重启
引擎。vendor 运行态热修对这种多层透传改动不可行（minified bundle 手工改不动七层
签名），本轮只落源码 + patch，重建留给发版窗口。

**退役条件**：上游自带「手动 run 旁路频率闸」语义时删掉本 patch。

## 裸 413 收编为 context overflow：超大请求体不再原样重试三连败（1110）

`openclaw-413-context-overflow-classification.patch`（会话 465cc808，与 1106 的
10c9cb10 同源复发）。xjyh-ds-flash 对超过服务端 body 上限的请求回无 body 的
`"413 openai_error"`（elapsed 0.6–2s、`text/event-stream`，接入层拒收而非超时）。
引擎两处都不认它：

- `classifyFailoverClassificationFromHttpStatus` 状态表覆盖 402/429/401/403/408/
  410/404/503/499/500/502/504/529/400/422，**唯独没有 413** → null → unclassified；
- 溢出判词（`FAILOVER_EXPLICIT_OVERFLOW_PATTERNS`）认 `413…too large` 与
  `413 (no body)` 两种措辞，裸 `413 openai_error` 全不命中。

后果 = `unclassified` → `[empty-error-retry]` 原样重发 1/3–3/3 必然再败 +
`errorDetail.rawErrorMessage` 只剩合成的 "LLM request failed."（413 证据断在
failover 层，客户端 `coworkErrorClassify` 的 `\b413\b` 规则永远拿不到证据），
界面报「模型请求失败，可点重试」——重试 100% 再炸。

**修法（两处收编，语义都是 context_overflow）**：

- 状态表加 413 分支：message 已判 rate_limit / overloaded / billing / auth /
  auth_permanent 时让位（Groq 的 TPM 413 带限流措辞，保持 rate_limit 不变）；
  否则一律 `{ kind: "context_overflow" }`——含裸 `"413 openai_error"`。
- `FAILOVER_EXPLICIT_OVERFLOW_PATTERNS` 加 `/^413\b/`（裸 413 前缀）。TPM hint
  在 `isContextOverflowErrorFromTables` 里前置排除，不会被误伤。

**行为闭环**：context_overflow 不走 empty-error-retry（改走压缩/换模型恢复）；
`formatAssistantErrorText` 产出 `Context overflow: prompt too large for the model…`，
客户端命中 `prompt\s+too\s+large\s+for\s+the\s+model` → `coworkErrorContextOverflow`
（「当前对话内容已超出模型可处理的上下文……请新建对话重新开始」）。模型本身
（上下文/多模态能力弱、服务端 body 上限小）是上游认了的短板，引擎只能把死循环
换成正确指引——压缩后有 200 的机会（同会话 16–22.5 万 token 无图请求全成功，
只有 `view_image` 累积多图后炸），不行则明确让用户新建对话/换模型。

**测试**：corpus 新增 row `billing-context-413-openai-error`（failoverRetryExpectations
同步登记 `false`）；`context-overflow.test.ts` 13/13、`formatassistanterrortext`
112 项全绿、`retry.test.ts` 631/631、overflow-compaction 全绿；Groq throttled TPM
413 实测仍判 rate_limit。tsgo 改动面零错（仓内另有既有红基线 7 处，均不在改动文件）。
corpus 既有红一条 `billing-chinese-top-up`（stash 对照确认与本次无关）。

**生效条件**：改的是引擎源码 → 必须重建 runtime（`openclaw:runtime:*`）并重启引擎。
**退役条件**：上游状态表自带 413 分类时删掉本 patch。

## nextppt 会话三 bug 之客户端两条：旧工具 id 别名归一 + exec 描述声明 PowerShell（1110）

`openclaw-tool-search-legacy-id-aliases.patch` +
`openclaw-exec-description-powershell-hint.patch`（诊断包
`…保护环境的ppt 大约30页-ppt内容部分字乱码-20261109-154205.zip`，会话
4c02ae02）。后端定性：PPT 乱码主缺陷归算法/prompt 团队改 nextppt 技能内容；
客户端只收这两条纯客户端 bug，skill 提示词不动。

**B — 旧 id 别名归一**：nextppt SKILL.md「前置条件」写的
`mcp__nextclaw-media-tools__generate_image` 是早期 MCP server 命名，现行注册名
是 `nextclaw_image_generate`。模型照抄技能文本调 `tool_call` 只拿到
"Unknown tool id"（现场 seq 23/24），白烧一轮 tool_search/tool_describe 纠错。
`tool-search-runtime.ts` 加 `LEGACY_TOOL_ID_ALIASES`（连字符/下划线两种拼写 ×
image/video 共 4 条），`findEntry` / `findEntryByExactId` 查名前先归一。坑：
openclaw 自带工具 catalog 的 `id` 带 `openclaw:core:` 前缀、`name` 才是裸名，
归一 key 必须 id/name 双路比对（`entryMatchesLookupKey`），单比 id 在
exact-id 路径永远 miss（单测实测过）。错误文本保留原始 needle，未登记 id 的
报错形态不变。

**C — exec 描述声明 shell**：win32 上 exec 实际跑在 PowerShell
（`shell-utils.ts` 固定），但 `bash-tools.descriptions.ts` 的 Windows 提示只说
「别用 cmd /c 包裹」，从没说 shell 是什么。模型按 cmd 语法写
`dir /b "E:\path\*.png"`，`/b` 被 `Get-ChildItem` 解析成路径参数报
「找不到路径"E:\b"」（现场 seq 60/61，退码 1）。描述改为首句声明
「Commands execute in PowerShell (not cmd.exe)」并列出 cmd-only 语法禁用示例
（dir /b / type / copy → Get-ChildItem / Get-Content / Copy-Item）。

**验证**：`tool-search-runtime.test.ts` 150/150（新增 6 条别名用例）、
`bash-tools.descriptions.test.ts` 5/5（新增 PowerShell 声明用例）；patch 双向
往返闭环（reverse/forward 无损）；应用器 121 patch 全 skip、sentinel 全过；
`v20260801UpgradeDecisions` 25/25。`check.mts` 的 assertion-ratchet
（tool-search-runtime.ts 5>4）与 env-var-count（503>500）两项为 HEAD 预存红，
与本次无关（stash 后复跑同红实证）。

**退役条件**：算法/prompt 团队把技能文本里的旧 id 与 SKILL.md 的风格选项数
改对后，B 的别名词表可缩（技能不再产旧 id 时）；上游描述自带 shell 声明时删 C。

## legacy home 绝对路径统一重定向：死树不再被 write 复活（1110）

`zz-openclaw-legacy-home-path-redirect.patch`（Intel 测试机 wutata，1130 周报
报障定案）。双运行时树分裂：桌面端给每代 runtime 独立 home
（`OPENCLAW_HOME=<userData>/openclaw-8.1`），启动时 legacy home adoption 把
6.1 时代的共享目录（`<userData>/openclaw`）收编一次。但长寿命 IM 会话的
工具调用历史跨过这次切换——模型照抄旧绝对路径
`/…/NextWorkTest/openclaw/state/workspace-main/memory/2026-11-09.md` 写日记，
write 的 recursive mkdir 把死树原地复活、写「成功」，而一切读方（cron
workspace-memory 注入等）只看活树 `openclaw-8.1/`。现场后果：11-09 当天日记
落死树，18:52 周报 cron 轮注入的 memory 最新只到 11-06，模型在「本周无数据 +
上周有完整数据」下发了上周（11/2-11/6）周报。

**修法**：`sessions/tools/path-utils.ts` 新增 `redirectLegacyHomePath`（绝对
路径落在 legacy home 前缀内 → 重写到活 home；`OPENCLAW_HOME` 未设置时上游
CLI 用法纯透传），并从 `resolveToCwd` 调用——它是 read/write/edit/find/
grep/ls 全部 session 文件工具的公共解析口，读写从此始终同一棵树。前缀比较是
`legacy + 分隔符` 的整串相等，活树 `openclaw-8.1` 天然不中（下一个分隔位
不同）；win32/darwin 大小写不敏感。配套导出 `resolveToCwdLiteral`（不重定向
的解析），write 工具仅在实际发生重定向时用活树路径回显结果消息
（`reportedPath`），让模型下一轮自愈到正确路径；其余调用保持原样回显旧行为。

**排序**：必须 `zz-` 前缀——它改写 `openclaw-write-noop-no-terminate.patch`
动过的同一片 write.ts 区域（no-op 分支与 `resolveWriteDetails` 的报路径），
得叠加在其后。

**验证**：`path-utils.test.ts` 新增 5 条重定向用例（死树→活树、活树/无关树
不动、无 env 透传、resolveToCwd 串联）、`write.test.ts` 新增 1 条端到端
（落盘活树 + 回显活树路径 + 死树 ENOENT），两文件 76 过 2 skip；应用器
patch 全 skip、sentinel 全过；`v20260801UpgradeDecisions` 集合相等测试同步
登记。App 侧配套（同一定案、非本 patch）：`RunSessionModal` 的切片锚优先从
sessionKey 提取 run UUID——手动轮台账 `detail.runId` 是
`manual:<jobId>:<ts>:<seq>` 形态，与切片一级锚的 UUID 后缀永不匹配。

**生效条件**：改的是引擎源码 → 必须重建 runtime（`openclaw:runtime:*`）并
重启引擎。
**退役条件**：上游自带 legacy home 重定向（或桌面端不再存在双树并存格局）
时删掉本 patch。

## 热重载不再杀在跑轮：model-runtime 作用域剔除无关路径 + 悬空重建并入最新作用域（1110）

`openclaw-model-runtime-reload-scope.patch` 修掉「写配置 → 引擎热重载 → 在跑轮被杀」
这条根因链（0926 `mcp-hot-reload-disposes-live-runs` 簇的再现）。

**现场**（1110 测试机 TWT 取证，11-02 三次实证 11:00 / 11:29 / 20:49）：用户同时在跑
3 个任务，每次提问「思考几分钟→卡住→报错」。日志链：app `syncOpenClawConfig` 写
`agents.entries.twin-*` / `agents.defaults.sessionStore`（twin 发布、HEARTBEAT 修复）→
网关 `config hot reload applied`（config.set 热投递失败时文件监听 fallback 延迟可达
40s，turn 起跑闸管不住）→ 在跑轮死于 `prepared model runtime plugin generation was
superseded` → UI「刚更新了配置或插件，AI 引擎重启了一下，这一轮被中断」。「思考几分钟」
= 被杀轮重驱 + `late_completion_after_downstream_close`（三天 841 次，被杀 run 中断
模型请求、上游继续生成所致）。

**两处治本**：

1. `src/gateway/server-reload-model-runtime-scope.ts` —— `resolveReloadAgentIds` 新增
   `MODEL_RUNTIME_IRRELEVANT_PATH_PREFIXES`（`meta` / `skills` / `session` /
   `agents.defaults.sessionStore` / `agents.defaults.heartbeat`）。这些路径要么映射
   `config-reload-plan` 的 `kind: "none"`、要么只是 hooks/heartbeat 热动作，都不参与
   prepared runtime 的 ownerKey 或 catalog 戳，却原来会把作用域打成 undefined（全量）。
   全无关写入现在解析成**空集**：`refreshPreparedModelRuntimeSnapshots` 只推 config 戳、
   不换代、不动任何在跑租约。`agents.entries.*` 本地变更仍按 agent 作用域；
   `agents.defaults.model` / `sandbox` / `models.providers.*` 等真影响 runtime 的仍全量。
2. `src/agents/prepared-model-runtime.refresh-scope.ts` —— `resolveSafeRefreshAgentIds`
   原来见 out-of-scope owner 处于 `needsRefresh` 就降级全量。但每次 refresh 都 bump
   `refreshRequestEpoch`，早先那次 scoped 刷新的队列重建**已被作废悬空**，降级全量
   = 杀所有在跑轮去重建本该那次重建的 owner。现在把悬空 owner **并入本次作用域**
   （`resolved.add`），由最新 publication 接管重建。

**测试**：`server-reload-model-runtime-scope.test.ts` 直接拿三次事故的原始 changedPaths
钉回归（空集返回、无关路径不触发全量、真 defaults 仍全量）；
`prepared-model-runtime.scoped-refresh.test.ts` 新增「第一次 scoped 刷新在途 + 空集刷新
同步闯入」用例（buildCounts `[2,1]`，降级形态 `[2,2]` 即失败）。18/18 过。大范围 A/B
对照：`prepared-model-runtime` / `lifecycle` 两份带不带本 patch 失败数完全一致（34，全是
`D:\tmp` vs `/tmp` 的 Windows 路径既有红基线，与本 patch 无关）。

**生效条件**：改的是引擎源码 → **必须重建 runtime**（`openclaw:runtime:*`，验证=
patchHash 变，重建前关 dev 应用）。已发布包不受影响，测试机要装新包才修好。

**退役条件**：上游 `resolveReloadAgentIds` 自带 model-runtime 作用域判定时删掉本 patch。

## 子 agent 完成结果回传按 token 预算：512 截断砍掉结论，主 agent 编造答案（1111）

`openclaw-subagent-completion-findings-budget-20261111.patch` 修「子 agent 查出 12 天
>20 点下班、主 agent 答 0 天」的回传截断。**现场**（1111 会话 7139d8d1，NextWorkTest）：
主 agent spawn+yield 等结果，子 agent 31 天查完出 1857 字符报告（结论在第 ~1300 字符），
引擎 requester-settle-wake 把 child result 用 `wrapPromptDataBlock(maxEscapedChars=512)`
截到表格第 9 行 `| **10/9** | **20:` 就断，附 `[child result truncated]`；唤醒前导只有
"send your consolidated final answer now" 无截断处置指引，spawn 注记又明令不许轮询 →
主模型明知截断仍编出「0 天」。**这是上游 v2026.8.1 原生 bug**（vendored 文件与上游 tag
逐字节一致、本地补丁从未触碰），上游 #172068（10-14）起已重构修复（160k 字符 + 水位
分配 + 标记内嵌 sessionKey），我们冻结在 8.1 → 本补丁按 8.1 管线回植其思路。

**三处治本**：

1. `agents/subagents/announce/subagent-announce-output.ts` —— findings 预算从字符制改
   **CJK 感知估算 token 制**（`@openclaw/normalization-core/cjk-chars`，与 precheck 同
   口径）：聚合 `48_000`、单子 `clamp(48000/n, 1_000, 24_000)` 估算 token。选 48k 的
   依据：舰队窗口下限 glm-5.1 202,752（运行时核实自后端平台表下发），48k + 系统提示
   最坏 ~51k + 历史 60k = 159k < 182k 预算线，压缩救不回当前轮注入消息所以必须预算侧
   兜死。超预算子结果**头 70% + 尾 25% 保留**（结论在尾部），按实测 token 溢出比例
   迭代缩放（≤3 次，`<`→`&lt;` 转义膨胀 3.8× 也收敛）；截断标记内嵌恢复指引与钥匙：
   `[child result truncated; full reply: sessions_history sessionKey=… (text fields
   truncated to 4,000 characters)]`；聚合溢出丢弃行改为给出被省略子的 session keys。
   交付链路已核验无二次截断（settle-wake 直投 gateway `agent`，schema 无 maxLength；
   steering 24k/6k 是另一条队列不经此消息；cron 被 settle-wake 代码级排除）。
2. `agents/agent-run-terminal-reply.ts` —— 捕获 `4_096` → `32_768`（否则 >4k 报告在
   源头就被砍，①预算放大无效；选 32 768 不选 65 536：CJK 32k ≈ 98KB 不触发
   chat.history 128KB 单条字节闸，面板不降级）。agents_wait 展示仍受 16k/32k/64k
   工具结果守卫压制，registry 三份序列化增长可忽略。
3. `cron/isolated-agent/subagent-followup.ts` —— 兜底拼接加 8 000 字符帽（保最新
   丢最旧）：捕获上限放大后 4 个孙代回复最坏 128k 会撞外发渠道限制。

**刻意不动**（记入 Stage 2，随引擎升级对齐上游）：internal-events 6000 与 steering
6000/24000（未 yield 的普通 announce 路径，已是 512 的 12 倍）、sessions_history 4000
（上游同样保留并在标记里如实声明）、verbatim 编码、上游水位分配全套与 transcript
直读。app 侧配套（`openclawConfigSync.ts` 822 行）：工具名 `sessions_resume/sessions_read`
（引擎不存在）修正为 `sessions_history` + 截断纪律一句，AGENTS.md 预算余量 7,900 字符。

**测试**：`subagent-announce-output.test.ts` 重写 5 个旧预算断言并新增 2 个回归（1857
字符 CJK 报告全量送达无标记、大报告头尾保留且含 sessionKey）；
`subagent-announce.requester-settle-wake.test.ts` 新增唤醒消息级回归（yield 批量单子
报告结论完整进 triggerMessage，76/76）；`subagent-announce-delivery.test.ts` 直投截断
断言 4 096→32 768；announce 目录 815/817（2 红为 `storePath` Windows 路径分隔符存量
环境问题，stash 原树复验同样红，与本 patch 无关）；`tsgo:prod` 类型检查 0 新错（原树
基线 7 错完全一致）；app 侧 `openclawConfigSync.runtime.test.ts` 全文件 108/109（1 红为
新配置键 vs 待重建旧 runtime 的存量问题，stash 复验同样红）。补丁正反向 apply 双验证
通过、白名单 25/25、apply 脚本整体 exit 0。

**生效条件**：改的是引擎源码 → **必须重建 runtime 并重启应用**（不能只热更新
renderer）。方案、溯源与影响评估全文见
`docs/1111-子agent完成结果回传截断-根因溯源与修复方案.md`。

**退役条件**：引擎升级到 ≥2026.11.x（上游 #172068 系已含彻底版）时整体删掉本 patch；
仅 `subagent-followup` 拼接帽若上游加了同等兜底也一并退役。

## zai thinkingFormat 分支补发 reasoning_effort（1118 现场案）

**patch 名**：`openclaw-zai-glm-reasoning-effort.patch`（11 行 / 1 文件，
`packages/ai/src/providers/openai-completions.ts`）。

**现象**：glm-5.3 经本地 token proxy 的请求思考时长失控——「每日发送 3 个成语」
（job d0eb3a45 / run 12646d87）单轮 160 秒，其中 130 秒是思考链。根因有两层：
（1）引擎 openai-completions-compat 的 `supportsReasoningEffort` 因
`usesExplicitProxyLikeEndpoint`（endpointClass=local）默认 false，thinking 档位意图
被静默丢弃，请求体不带任何 thinking 参数；（2）客户端 glm 系无兜底（deepseek
0918 / kimi 1106 都有，glm 被漏掉）。

**修法**：zai thinkingFormat 分支在发 `thinking:{type,clear_thinking}` 的同时，
按与其他 format 分支相同的 `compat.supportsReasoningEffort` 闸补发
`reasoning_effort`。effort 值在到达该分支前已完成模型感知换算
（thinkingLevelMap / reasoningEffortMap / resolveOpenAIReasoningEffortForModel），
所以这里只是补发送，不做换算。GLM 思考强度只受 effort 控制——本地 proxy 真机
实测同一 prompt：只发 thinking 思考 1759 字符，thinking+effort=low 思考 100 字符
（17 倍差）。值域实测 low/high/max（minimal/medium 400，
错误体明示 `'reasoning_effort' must be one of: 'low','high','max'`）。

**客户端配套**（不在本 patch 内，`openclawConfigSync.ts`）：`isLobsteraiGlmReasoningModel`
兜底下发 `thinkingFormat:'zai'` + `supportedReasoningEfforts:['low','high','max']` +
`thinkingLevelMap`（语义档显式映射 minimal→low / medium→high / xhigh→max，
不经引擎降级链保意图）；服务端 thinkingConfig / runtime profile 在场时不覆盖。

**测试**：`openclaw-completions.compat.test.ts` 83 passed（含
openai-completions.test / openai-completions-params / openai-reasoning-effort）；
客户端 `openclawConfigSync.test.ts` 35 passed（含新增 GLM 兜底 3 用例）。

**生效条件**：需重建 runtime（OPENCLAW_FORCE_BUILD=1 或 patchHash 变化触发）并
重启应用。算法归因文档《2026-11-18-glm53问题归因与修复方向.md》中的 P1 项即此。

## 技能自进化 S4 收口：apply 接回退链 + skills.proposals.rollback 网关方法（1118）

**patch 名**：`openclaw-skill-evolution-s4-rollback-gateway.patch`（213 行 / 6 文件）。

**背景**：S4 引擎侧（rollback-chain.ts 多级链式回退）1117 已落地但有硬缺口——
`appendRollbackChainEntry` 零生产调用方，apply 仍只写老表单条快照，回退链永远
不会产生数据，多级回退实际不可用；且无网关方法，客户端无法触达。

**修法**（引擎侧 6 文件）：
- `apply-transition.ts`：apply 成功提交后追加链记录（previousContent =
  mutation 快照，同提案幂等；失败只 warn 不回滚成功的 apply——链是恢复设施，
  `rollbackSkillVersion` 会按「无链/无快照」安全跳过）；
- `gateway-protocol`（schema ×2 + validator）：`SkillsProposalRollbackParams/Result`
  （params = proposalId + expectedRevisionHash 乐观锁，与 decision 同款）；
- `server-methods/skills.ts`：`skills.proposals.rollback` handler（proposal 定位
  目标技能，链表决定退到哪版，skipped+reason 原样透出）；
- `core-descriptors.ts`：方法注册（operator.admin）。

**客户端配套**（不在本 patch，仓库 src/）：shared 契约 Rollback 通道 + 类型；
IPC handler 转发；preload/electron.d.ts 暴露；WorkshopView「回退上一版」按钮
（仅 applied 态，skipped reason 映射用户话）。

**测试**：`rollback-chain.apply-hook.test.ts`（新增，apply→链集成 2 用例）；
`service.test.ts`（清库顺序补链表 DELETE，40 过 / 2 既存红基线）；引擎 tsc、
网关相关测试、客户端 tsc + 工坊测试全绿。

**生效条件**：需重建 runtime 并重启应用。C2（市场安装时写 seq=1 首快照）仍
待算法给口径，见《2026-11-18-技能自进化-各模块问题与待确认清单-给算法》§四。

## 技能自进化 S5 收口：市场更新融合网关方法（1118）

**patch 名**：`openclaw-skill-evolution-s5-market-merge-gateway.patch`（171 行 / 5 文件）。

**背景**：S5 引擎侧（market-merge.ts：三方 prompt / 剥围栏 / detached 融合 run /
融合后 revise pending 提案）1118 上午已落地，但**零生产调用方**——市场更新仍是
整目录覆盖，本地自进化改进会被市场包冲掉（正是 S5 要消灭的行为）。

**修法**（引擎侧 5 文件）：
- `gateway-protocol`（schema ×2 + validator）：`SkillsProposalMergeMarketParams/Result`
  （params = skillKey + 市场 SKILL.md 全文；result = ok+mergedContent 或 error）；
- `server-methods/skills.ts`：`skills.proposals.mergeMarket` handler —— 本地版本
  由网关**自己从 workspace 磁盘读**（权威源；客户端传的话可能是 skills 根目录
  那份而非生效那份），模型融合后返回全文，并顺手把该技能的 pending 提案 revise
  到融合后基线（失败不影响主结果）；
- `core-descriptors.ts`：方法注册（operator.admin）。

**客户端配套**（不在本 patch，仓库 src/）：
- `SkillManager` 构造注入 `mergeMarketSkillContent` 回调（保持零引擎依赖可单测）；
  `mergeMarketWithMarketPackage` 在**安全扫描与原子交换之前**把融合结果写回暂存包
  的 SKILL.md —— 下游全部走原升级路径，无需特判；
- 融合失败：**不兜底覆盖**、升级中止、错误原文透传给用户（用户拍板「提示融合
  失败，让用户再次操作」）；
- `main.ts` 接线：经网关 `skills.proposals.mergeMarket` 调引擎，超时 6 分钟；
- `SkillsManager.tsx`：点「更新」先弹确认弹窗（说明「更新的内容会和现有磁盘的
  进行融合」），确认后才执行；`i18n` 新增 4 条中英文文案。

**测试**：`skillManager.marketplaceOrigin.test.ts` 新增 S5 三用例（融合成功写回
暂存包 / 融合失败不覆盖磁盘 / 未注入回调保持原行为），13 passed；引擎
`market-merge.test.ts` + `rollback-chain.apply-hook.test.ts` 10 passed；客户端
相关测试面 234 passed；客户端与引擎 tsc 均 0 错误。

**生效条件**：需重建 runtime 并重启应用。算法 §4.7b 全链路（弹窗→融合→写回→
revise 提案）至此闭环。

## 自进化算法口径落地：回退置 stale + reject 推进计数窗口（1118）

**patch 名**：`openclaw-skill-evolution-rollback-stale-and-reject-window.patch`（168 行 / 2 文件）。

**算法口径来源**（2026-11-18 答复）：
1. 「如果用户进行了回退，那么提案里面如果有该 skill，这个归为已过时，之后再进化，
   就按照用户回退的那个版本来」；
2. 「reject 后从该时刻重新计数」（连续 reject 是否暂停自进化，后续再议）。

**修法**：
- `rollback-chain.ts`：`rollbackSkillVersion` 成功后把该技能**全部 pending 提案**置
  stale（复用 `transitionPendingSkillProposalToStale`，与 revise 撞 target 变更同套
  转移）。为什么是全部：pending 的基线都是回退前版本，apply 任何一条都会撤销用户
  的回退；新链从回退后基线重新积累（S1 判定在清零后的新 confirmed 会话上重判）。
  stale 是保护性动作，单条失败降级 warn 不阻塞磁盘恢复。
- `curator.ts`：`readLastAppliedAtMs` 窗口从「只认 applied」扩为「applied 与
  rejected 两类终态的最近时刻」——reject 也右移计数窗口，防「rejected 不动窗口
  ⇒ 计数仍 ≥3 ⇒ 每 tick 重触发 ⇒ 再出提案 ⇒ 再 reject」的无限循环（每 tick
  烧一次完整模型 run）。

**测试**：curator.test 新增 3 用例（reject 后旧会话不计入 / reject 后新会话照常
计数 / 无终态保持全量）16 passed；rollback-chain / apply-hook / market-merge 回归
19 passed；引擎 tsc（core）我的文件 0 错误。

**待算法后续**：连续 reject N 次是否暂停自进化（冷却期）——已登记待确认清单，
本轮不实现。

**生效条件**：需重建 runtime 并重启应用。

## 自进化算法口径第 2 轮：族去重 + 融合基线（1118）

**patch 名**：`openclaw-skill-evolution-family-dedupe-and-merge-baseline.patch`（97 行 / 2 文件）。

**算法口径来源**（2026-11-18 第 2 轮答复）：
1. 「按照族去重，同一个对话不管是主 agent 还是子 agent 调用，都记作一次」；
2. 「第一个快照按照和市场的融合时写入，把这个作为基线」。

**修法**：
- `curator.ts`：计数去重键从 `COUNT(DISTINCT session_id)` 改为
  `COUNT(DISTINCT COALESCE(root_session_id, session_id))` ——主会话 + 其 spawn 的
  子 agent（root 指向同一根）折叠为 1 次；root 缺失的行（主会话自己 / 老数据 /
  cron 孤儿 run）COALESCE 回退自身 id 各自成族，与「每轮对话」语义一致。
  样本列表（`listSkillConfirmedSessions`）**不折叠**——S3 定向回溯按算法口径
  放行全部层级，族内重叠去重发生在 prompt 层（算法 §4.4 原文）。
- `server-methods/skills.ts`（mergeMarket handler）：融合结果不再由客户端直接
  写盘，改为网关侧走标准提案链路 `proposeUpdateSkill(融合后内容) →
  applySkillProposal`——apply 内部自动追加回退链 seq 记录（previousContent =
  融合前磁盘内容 = 最底线可回退快照）、右移计数窗口（后续进化从融合基线起
  重新积累）、复用状态机/事件/安全扫描全套。`expectedCurrentContentHash` 绑定
  propose 时磁盘现状防融合 run 期间的竞态。

**测试**：curator.test 新增族去重 3 用例（主+子折叠为 1 / 三族计 3 / 无 lineage
各成族）19 passed；rollback-chain.apply-hook 新增融合基线 1 用例（propose+apply
→ seq=1 快照 = 融合前内容）3 passed；S4/S5 回归 19 passed；引擎 tsc（core）我的
文件 0 错误。

**生效条件**：需重建 runtime 并重启应用。追问清单第 2 轮的 §一（族去重）与
Q1（首快照时机）就此闭环；prompt 判词审定与连续 reject 冷却期仍待算法。
## 技能静态加密 + 引擎运行时内存解密——decrypt 补丁（1112）

`zz-openclaw-encrypted-skill-decrypt.patch`：方案见
`docs/1111-技能静态加密与运行时内存解密-设计方案.md`（四轮验证定稿）。本补丁承载读路径：
`local-loader.ts` readSkillFileSync 改 Buffer 读入（唯一物理读入点），OCENC1 魔数命中即用
`skill-crypto.ts`（新增模块：OCENC1 v1 解析 + AES-256-GCM，AAD=头16B+目录 basename；
一次性 keyfile 读+删，`Symbol.for("openclaw.skillDecryptKeys")` 进程级注册表）解密，明文挂
`Skill.readContent` + 新增 `Skill.encrypted` 字段；解密失败 fail-loud 丢弃 + 无内容诊断。
`agent-tools.read.ts` wrapper：凡带 readContent 即虚拟整篇供给（原 node:// 守卫放宽），
realpath/大小写别名归一到 canonical 键（防 junction↔canonical 路径 miss 与重复投递），
read 工具对 `skill-decrypt.keyfile`/`skill-decrypt-key.enc` 文件名结构性硬拒。
`skills/types.ts` WORKSPACE_SKILLS_PROMPT_FORMAT_VERSION 4→5（触发存量快照一次性重建）。

**注意**：keyfile 再探测钩子只允许落在 skill-crypto 模块内部（解密路径天然触发）——
勿改 workspace-skill-loader/session-snapshot/refresh-state/loading-config/config-eval
五文件（zzz-openclaw-skill-source-record-cache-20261110 有叠层）。session.ts 独立 runner
不覆盖（应用只以 gateway 拉起引擎）；引擎侧另有 4 处 SKILL.md 直读面未补丁（source-install/
skill-change-hook/collection-reconcile[已由工坊闸闭合]/clawhub-uninstall），升级时留意。

**生效条件**：改的是引擎源码 → **必须重建 runtime**（`openclaw:runtime:win-x64`，
patchHash 变更自动触发，构建前关闭运行中的 Electron 应用）。

**退役条件**：上游原生支持加密技能分发时整体删除；升级 openclaw 版本时 loader/wrapper
两处 hunk 需按新源重导出（`node scripts/export-skill-encryption-patches.mjs`）。

## 技能静态加密——guard 补丁（1112）

`zz-openclaw-encrypted-skill-guard.patch`：写守卫 + 目录保密条款。`host-file-write.ts`
writeHostFile 本体写前读首 6 字节，OCENC1 魔数命中即抛"encrypted skill files are
read-only"——一处覆盖 write/edit/apply_patch 全部模式与全部权限档（评审实证：apply_patch
在 workspaceOnly:false/full 权限会话有绕过两工厂的旁路，故必须下沉本体；删除后新建归
应用侧 tamper 检测兜底）。`skill-contract.ts` 两 formatter：任一技能 encrypted 时目录头
追加正文+密钥双保密条款（条件输出，明文-only 主机目录逐字节不变），加密技能条目加
`<encrypted>true</encrypted>` 行（code-mode 解析器只抽 name/location，新行无破坏，parity
测试已跑齐）。导出用 `node scripts/export-skill-encryption-patches.mjs`。

**生效条件**：改的是引擎源码 → **必须重建 runtime**。

**退役条件**：同 decrypt 补丁，整体随技能加密特性退役。

## 技能静态加密——workshop-exclusion 补丁（1112）

`zz-openclaw-encrypted-skill-workshop-exclusion.patch`：工坊排除三道闸 + 存量过滤 +
沙箱 S1。G1 `listWritableWorkspaceSkillSummaries` 剔除加密技能（历史扫描"COMPLETE list"
不再瞄准加密技能）；G2 `assertWritableSkillTarget` 本体魔数嗅探（硬性条款：collection
工具的可写清单经 collection-reconcile 的 try/catch 依赖此断言闭合，嗅探必须在此函数
本体内）；G3 `readWorkspaceSkillFile` 加密即抛（单点覆盖全部 8 调用方，含 apply 必经的
prepareWorkspaceSkillMutation）；"不存在→null"语义保持。`service-query.ts`
listSkillProposals 对 pending create+update 提案按目标魔数前置过滤 + reconcile 就地
捕获 G3 错误转 stale（防整列表接口失败与"永远点不动"的 pending）。
`workspace-skill-sync.runtime.ts` S1：加密技能整目录不进沙箱同步（filter 落 plans 构建
处——manifest/usage/preserved/清理环四者口径一致，历史已同步目录顺带清除；当前未启用
沙箱模式，本 filter 为保底空转）。**勿动** service-propose/service/skill-workshop-tool*/
store/types/history-scan 家族（均有叠层）。

**生效条件**：改的是引擎源码 → **必须重建 runtime**。

**退役条件**：同 decrypt 补丁，整体随技能加密特性退役。

## 自进化 × 加密技能合并对齐：四处显式排除闸（1119）

**patch 名**：`openclaw-skill-evolution-encrypted-exclusion.patch`（153 行 / 5 文件）。

**背景**：加密分支（feat/11-12-skill-encryption，合并 commit 416b76040）的工坊
三道闸（G1/G2/G3）在分叉点 fddbc9223 之前，不知道 1118 的自进化新链路。合并后
S1-S5 对加密技能的行为靠 G3（readWorkspaceSkillFile 的 ENCRYPTED_SKILL_NOT_EDITABLE
throw）天然兜底，但错误形态差（warn 噪音 / 500 / 库存异常）。本 patch 显式化。

**四处排除**（全部与三道闸同判据 `isEncryptedSkillFileSync`，6 字节 magic 嗅探）：
- S1 `applied-judge-runner`：判定候选循环跳过加密技能（不参与 applied 计数）；
- S3 `curator.listTrackedSkillFiles`：进化候选枚举剔除（usage 落库照常，只是
  不进定向回溯）；
- S4 `rollback-chain.rollbackSkillVersion`：入口返回 skipped（"encrypted skill
  is not rollbackable"）；
- S5 网关 mergeMarket handler：返回 error（加密技能不参与市场融合；不拦的话
  密文喂融合模型 + 写盘撞加密写守卫）。

**测试**：encrypted-gates.test 新增 1 用例（S3 枚举剔除加密技能）7 passed；
自进化回归面（applied-model-judge/curator/rollback-chain×2/market-merge）
71 passed；tsc 我的 4 文件 0 新错误。

**生效条件**：需重建 runtime 并重启应用。


## 自进化评测闭环：8 维静态评分 + 软提示 + 后置门控（1119）

**patch 名**：`openclaw-skill-evolution-rubric-eval-loop.patch`（7 文件，
新增 4 + 修改 3）。

**算法文档**：《skill评测闭环方案.md》v2.0（附录 A 扣分细则 / 附录 B 正则——
原型代码未随文档交接，按附录规格从零移植）。

**三步闭环**：
- **前置评分 + 软注入**（§3/§4）：`rubric-static-scorer.ts` 纯代码 8 维评分
  （正则/计数/文件存在性，零 LLM、幂等）；`history-scan-review` 构建审阅
  prompt 前对可写技能跑分，`extractShortboards` 取加权缺口 ≥3.0 且分 ≤6 的
  top-2 维度，`renderShortboardsSection` 渲染软提示段（措辞三铁律 + 算法口径
  「增益不收窄」：短板只是附加关注点，无证据则忽略，其他进化证据照常受理）。
  无短板 → 整段省略，行为与改动前一致。
- **后置门控**（§5）：`rubric-compare-evaluator.ts` 对 candidate/baseline 各跑
  一次评分，Δ < -8 → `decision:"block"`（apply 侧 apply-transition 既有 block
  消费直接拒绝 apply，decisionReason 含维度明细）。作为内置 evaluator 在
  `service-evaluation` 内联追加（不走插件 registry），与插件 outcome 同构。
- **算法口径落地**：candidate 的 dim6 直接复用 baseline 值（共享资源目录，
  避免虚假提升）；门控降级（无 baseline/内容缺失/评分异常）一律不 block。

**测试**：rubric-static-scorer.test 11 passed（幂等/满分 77/短板提取/措辞三
铁律/24 条截断）；rubric-compare-evaluator.test 7 passed（Δ<−8 block / 边界
通过 / dim6 复用 / 降级）；history-scan 回归 9 passed；service-evaluation
20 passed + 1 既存红基线（overlays update candidates，1118 在案）；
tsc 我的 7 文件 0 错误。

**生效条件**：需重建 runtime 并重启应用。


## 自进化边界：未安装的技能不属于自进化（1119 product-research 现场）

**patch 名**：`openclaw-skill-evolution-uninstalled-target-gate.patch`（165 行 / 5 文件）。

**现场**（诊断包 05798dca / DESKTOP-DT6DSQE）：用户让 AI 创建了 product-research
技能（提案 pending、从未 apply 安装），历史扫描把**创建会话的转录**当成了使用
证据（转录里 `skill_workshop create` 的 toolCall 参数含完整 SKILL.md 草稿，
[tool call] JSON 原样摊开），叠加「有 pending 提案就优先 revise」，从未用过的
技能收到两轮进化反馈（24 次 mutation 调用）。

**根因**：usage 门槛（S1-S3 链）只对已装技能发射 `skill.used`，未安装技能
零 usage——但**历史扫描审阅不看 usage 门槛**（审的是窗口内会话内容），而
revise 优先级不校验目标是否安装。用户拍板边界：**未安装的技能不属于自进化**。

**修法**（四处）：
- 工具层硬闸（主闸）：review run（proposalOnly，历史扫描/定向回溯形态）里
  revise 的提案若为 create 型（目标从未落盘）→ ToolInputError 拒绝，提案保持
  pending 等用户工坊处理；**手动 revise 不受影响**（非 review run）；
- prompt 边界（历史扫描优先级第 1 条）：revise 仅限「目标在 writable 清单」的
  提案；创作会话是 authoring 证据不是 usage 证据；
- S3 定向回溯 findPendingProposalName：候选过滤 kind==="update"；
- S5 market-merge revise 定位：同款过滤。

**测试**：skill-workshop-tool.review.test 新增 2 用例（review run 拒 create 型
revise 且提案保持 pending / 手动 revise 不受影响）28 passed；S3/S5/历史扫描
回归 15 passed；service.test 2 失败 = 1118 既存红基线；tsc 我的 5 文件 0 错误。

**生效条件**：需重建 runtime 并重启应用。

## 自进化单一链路：A 框架全保留 + confirmed 门槛换暴力计数（1120 算法拍板）

**patch 名**：`openclaw-skill-evolution-single-pipeline-gate.patch`（244 行 / 4 文件）。

**算法口径**（1120）：「上个月的那些时间窗口机制都得保留，批次处理之类也是；
本月的更新只是把上月的暴力计数 5 次改为新的判定条件，定时和时间窗口没变」+
此前拍板「不要管线 A 和 B，只要一个链路」。

**链路定稿**：
```
cron tick 到点 → 候选收集（A 原有：时间窗口/批次/翻页/游标全保留）
  → 技能门槛：confirmed 会话数（族去重）≥3（新判定，替换 10-31 撤掉的 read 暴力计数）
  → LLM 审阅官出提案（A 原有）→ 8 维评分门控 Δ<-8（评测闭环，已有）
```

**修法**：
- `history-scan-candidates.listHistoryScanCandidates`：候选收集后按
  `listConfirmedSessionIdsForScope` 过滤——只有过杆技能的 confirmed 会话
  （sessionId ∪ session_key 双键形态）进审阅池。上月的时间窗口（sinceMs）、
  older/newer 翻页、游标、批次机制全部原样不动。
- `curator.listConfirmedSessionIdsForScope`（新）：先找过杆技能
  （isSkillEvolutionTriggered confirmed 口径），再反查其 confirmed 会话集。
  明细表缺失返回 null（按无候选处理，不炸扫描）。
- `history-scan-cron`：撤掉管线 B 的独立触发（`runDirectedReviewsAfterScan`
  整函数删除）——达标技能的深挖由 A 的审阅官在同一个 run 里看样本完成。

**测试**：curator.test 新增 3 用例（过杆收录双键 / 未达标不收 / 缺表 null）
22 passed；history-scan-cron/prompt、directed-review-prompt 回归 14 passed；
tsc 我的 4 文件 0 错误。

**生效条件**：需重建 runtime 并重启。

### 追加（1120 冷启动删除）

单一链路 patch 追加一段：删除冷启动兜底（isSkillEvolutionTriggered 收成纯
confirmed ≥3 判定，SKILL_COLD_START_USE_COUNT_THRESHOLD 常量与 use_count
回退分支一并删除）。依据：1120 算法拍板单一链路时未确认保留该兜底，且 read
口径与「真正应用」判定冲突。测试 directed-review-cron 用例同步适配
（use_count 高但零 confirmed 不再触发）30 passed。
