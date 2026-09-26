# OpenClaw v2026.8.1 patch notes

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

**刻意保留的同类出口**：`src/agents/sessions/tools/write.ts:556` 也有一处
`terminate: true`（`precheck.state === "same"`，文案
`No changes made to ${path}. The file already has identical content.`），**本补丁不动它**。
理由是判定方式不同类：`readOriginalWriteState` 做的是**精确逐字节比较**，工具确定无疑
"文件已经是你要的样子"，此时模型继续对同一文件写同样内容通常意味着它在原地打转，
终止反而是保护；而 edit 的两处（fuzzy 归一比较、`getNoChangeError`）都是**工具自己
看不清**改动是否落地，模型有正当的下一步（换改法），终止才是误伤。

### 运行时产物热修（dev 立即生效）

dev 跑的引擎在 `vendor/openclaw-runtime/win-x64/`（`openclaw/dist/` 是同一份 build 的
复制），四处产物都需要手动热修才能让**当前**会话生效，重启引擎后生效：

| 产物 | 形态 |
| --- | --- |
| `openclaw/dist/sessions-CIG6ieyG.js` | 未 minify，`{ changed: false }),\n…terminate: true` |
| `vendor/openclaw-runtime/win-x64/dist/sessions-CIG6ieyG.js` | 同上 |
| `vendor/openclaw-runtime/win-x64/dist/worker/worker.mjs` | minified，`{changed:!1}),terminate:!0};` |
| `vendor/openclaw-runtime/win-x64/gateway-bundle.mjs` | minified，同上 |

两个 minified 产物里 `{changed:!1}),terminate:!0};` 共出现 **3 次**（edit 两处 + write
一处），热修必须按 edit 独有的文案（`identical to the original.` /
`produced identical content.`）锚定，否则会误删 write 那处。`gateway.asar` 属发版布局，
不在此列。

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
