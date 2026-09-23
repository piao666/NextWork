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
