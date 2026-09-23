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
