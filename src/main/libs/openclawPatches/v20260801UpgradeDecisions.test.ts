import fs from 'fs';
import path from 'path';
import { describe, expect, test } from 'vitest';

import {
  expectCurrentOpenClawPatchMissing,
  expectPatchContains,
  getCurrentOpenClawPatchDir,
} from './patchTestUtils';

// Every .patch shipped in scripts/patches/<version> must be listed here: the
// "ships exactly the reviewed patch set" test below asserts set equality with
// the on-disk directory, so adding a patch without registering it turns it red.
const RETAINED_PATCHES = [
  // 2026-11-10（会话 465cc808）：xjyh-ds-flash 返回无 body 的 "413 openai_error"，
  // 引擎状态表与溢出判词都不认裸 413 → unclassified → empty-error-retry 原样重发
  // 必然再败 + 客户端只能报泛文案。收编为 context_overflow：先压缩再重试、
  // 客户端翻案成「超出上下文，请新建对话」。Groq TPM 413 例外保持 rate_limit。
  'openclaw-413-context-overflow-classification.patch',
  'openclaw-aborted-tool-loop-breaker.patch',
  'openclaw-active-exec-sessions-runtime-context.patch',
  'openclaw-antml-tool-call-sanitizer.patch',
  'openclaw-apply-patch-noop-no-terminate.patch',
  'openclaw-ask-user-cancel-ends-turn.patch',
  'openclaw-ask-user-direct-only.patch',
  'openclaw-auth-migration-config-commit.patch',
  'openclaw-automations-compact-description.patch',
  'openclaw-browser-blocked-hostnames.patch',
  'openclaw-browser-cdp-dispatch-rejection.patch',
  'openclaw-browser-navigation-error-containment.patch',
  'openclaw-btw-published-runtime-parity.patch',
  'openclaw-build-nonascii-dist-artifact-args.patch',
  // 2026-11-10（客户现场 4c02ae02，nextppt）：Windows exec 描述告知 shell 是
  // PowerShell，杜绝 `dir /b` 这类 cmd 语法被解析成路径（「找不到路径"E:\b"」）。
  // 与 openclaw-windows-shell-redirect-utf8 不同文件，无叠加顺序要求。
  // 2026-11-13（上游 LobsterAI e782e174 配套）：exec 工具 schema 加可选
  // `description` 参数，模型才能传「这句命令在干什么」的白话说明。渲染侧
  // getShellCommandDescription 读它当步骤行文案（本仓 16b229dbf 已落）。
  // 少了这条引擎腿，模型只能把说明硬塞进命令串，渲染侧永远读不到。
  'openclaw-exec-command-description.patch',
  'openclaw-exec-description-powershell-hint.patch',
  'openclaw-chat-metadata-startup-sidecar-guard.patch',
  'openclaw-channel-pairing-list-details.patch',
  'openclaw-web-login-channel-routing.patch',
  'openclaw-chat-send-cwd-decoupling.patch',
  'openclaw-chat-send-skill-filter.patch',
  'openclaw-chat-send-tools-allow.patch',
  'openclaw-cli-startup-metadata-windows-timeout.patch',
  'openclaw-control-ui-asset-retention-skip-rehash.patch',
  'openclaw-cron-announce-delivery-notice.patch',
  // 2026-11-17（用户拍板）：停用开关只管「之后还跑不跑」，不再 abort 在飞 run——
  // 「执行中点关闭 → 当轮跑完正常结算 → 之后不再调度」。上游 disable 会取消
  // 在飞轮并落 "Cron job disabled by operator." 终态，用户读成暂停/报错。
  // 引擎侧回归用例（ops.regression.test.ts）随语义同步改。
  'openclaw-cron-disable-keeps-inflight-run.patch',
  'openclaw-cron-failure-copy-zh.patch',
  'openclaw-cron-none-no-outbound-messaging.patch',
  'openclaw-cron-notification-best-effort.patch',
  'openclaw-cron-on-demand-skill-filter.patch',
  'openclaw-cron-preflight-starved-deadline-retry.patch',
  'openclaw-cron-preparation-failure-state.patch',
  // 2026-11-09（cron shard 基线四红收口）：cost-only usage 两行参数化用例断言的是
  // 从未实现的 pass-through（NormalizedUsage/EmbeddedAgentUsage 不带 cost 字段），
  // T301 上游换入起就红；改为一条钉死现实行为的用例。
  'openclaw-cron-cost-only-usage-test-reality.patch',
  // 下面 4 条是本分支已提交的 cron 修复（1724a09c4 / b70b46879 / 24c645479）落下时
  // 漏登记的，「ships exactly the reviewed patch set」因此常年红着——这里补回；
  // 加 patch 必须同步登记的规矩不变。
  'openclaw-cron-recent-run-frequency-guard.patch',
  'openclaw-cron-recent-run-no-thinking-restate.patch',
  'openclaw-cron-recent-run-no-restate.patch',
  'openclaw-cron-recent-run-skip-silent-entries.patch',
  'openclaw-cron-skip-missed-jobs.patch',
  'openclaw-cron-unattended-no-aux-files.patch',
  'openclaw-cron-unattended-preamble-zh.patch',
  'openclaw-cron-workspace-memory-inject.patch',
  'openclaw-device-identity-preservation.patch',
  'openclaw-dingtalk-send-via-dws-hard-gate.patch',
  'openclaw-doctor-setup-native-sdk-resolver.patch',
  'openclaw-edit-noop-no-terminate.patch',
  'openclaw-gateway-config-read-trace.patch',
  'openclaw-gateway-fast-path-rejection-handler.patch',
  'openclaw-im-bound-agent-run-cwd.patch',
  'openclaw-image-optimize-failure-keeps-original.patch',
  'openclaw-inbound-meta-hide-native-ids.patch',
  'openclaw-inferred-plugin-install-allowlist.patch',
  // 2026-11-18（客户 PPT 被关事故）：exec 执行前拦「Office COM 创建 + Application.Quit()」。
  // Windows 上 PowerPoint/Word/Excel/Outlook 及 WPS（KWPS/KET/KWPP）是单实例 COM 服务器，
  // Quit() 关的是用户正在使用的应用窗口。拦「COM 获取（创建或 GetActiveObject 抓活实例）
  // + Quit」；只探测、只 Close 自己文档的命令照常放行。
  // 2026-12-03 扩展：补 WPS 三件套 + GetActiveObject 附着路径（海总现场：Agent 关掉
  // 用户正开着的文档——原闸只认微软四件套的「创建+Quit 同命令」，两个口子都漏）。
  'openclaw-office-com-quit-hard-gate.patch',
  // 2026-11-18（glm 思考过长案）：zai thinkingFormat 分支补发 reasoning_effort
  // ——GLM 思考强度只受 effort 控制（实测 1759 vs 100 字符），不发等于放任模型
  // 默认强度。客户端配套在 openclawConfigSync 下发 zai compat + 值域 + levelMap。
  'openclaw-zai-glm-reasoning-effort.patch',
  // 2026-11-18（自进化 S4 收口）：apply 追加回退链 + skills.proposals.rollback
  // 网关方法（协议 schema/handler/descriptor 三处同步）。客户端配套在 WorkshopView。
  'openclaw-skill-evolution-s4-rollback-gateway.patch',
  // 2026-11-18（自进化 S5 收口）：skills.proposals.mergeMarket 网关方法
  // （市场更新融合，协议 schema + handler + descriptor）。客户端配套在 SkillManager。
  'openclaw-skill-evolution-s5-market-merge-gateway.patch',
  // 2026-11-18（算法口径答复落地）：回退后 pending 提案置 stale（基线过期）+
  // reject 推进计数窗口（防 rejected 状态下每 tick 重触发烧模型 run）。
  'openclaw-skill-evolution-rollback-stale-and-reject-window.patch',
  // 2026-11-18（算法口径第 2 轮）：计数按族去重（COALESCE(root_session_id,
  // session_id)）+ 市场融合基线走 propose+apply（产生 seq=1 回退快照）。
  'openclaw-skill-evolution-family-dedupe-and-merge-baseline.patch',
  // 2026-11-19（加密分支合并对齐）：自进化 S1/S3/S4/S5 对加密技能的显式排除
  // （与工坊三道闸同判据 isEncryptedSkillFileSync）。
  'openclaw-skill-evolution-encrypted-exclusion.patch',
  // 2026-11-19（算法《自进化对接方案》（原《skill评测闭环方案》v2.0））：8 维静态评分 + 软提示注入 +
  // 后置门控（Δ<-8 block）。
  'openclaw-skill-evolution-rubric-eval-loop.patch',
  // 2026-11-19（用户拍板：未安装的技能不属于自进化）：进化链路对 create 型
  // 提案（目标从未落盘）不 revise——工具层硬闸 + prompt 边界 + S3/S5 候选过滤。
  'openclaw-skill-evolution-uninstalled-target-gate.patch',
  // 2026-11-20（算法拍板：单一链路）：上月 A 的窗口/批次/翻页/游标/审阅全保留，
  // 候选门槛从 read 暴力计数换成 confirmed ≥3；撤掉管线 B 的独立触发。
  'openclaw-skill-evolution-single-pipeline-gate.patch',
  'openclaw-lancedb-optional-transformers.patch',
  'openclaw-lobsterai-model-compat-api.patch',
  'openclaw-lobsterai-provider-cooldown.patch',
  'openclaw-lobsterai-startup-recovery.patch',
  'openclaw-macos-linked-libraries-no-otool.patch',
  'openclaw-malformed-tool-call-continuation.patch',
  'openclaw-managed-npm-junction-cleanup.patch',
  'openclaw-memory-sidecar-archive-generations.patch',
  'openclaw-message-dingtalk-connector-routing-gate.patch',
  'openclaw-midturn-precheck-no-terminal-error.patch',
  // 2026-11-10（测试机 twin 报障，11-02 三次实证 11:00/11:29/20:49）：app 写
  // agents 配置触发网关热重载，model-runtime 全量换代把在跑轮的插件代际作废
  // （「引擎重启中断」+ late_completion_after_downstream_close 三天 841 次）。
  // ① reload 作用域剔除 sessionStore/skills/meta/session/heartbeat 等 model-runtime
  //    无关路径，全无关=空集只推 config 戳不换代；② 被作废 publication 的悬空重建
  //    owner 并入最新作用域，不降级全量。scoped-refresh / reload-scope 两份测试
  //    直接拿事故原始 changedPaths 钉回归。
  'openclaw-model-runtime-reload-scope.patch',
  'openclaw-omit-default-model-from-system-prompt.patch',
  'openclaw-openai-compatible-cache-control.patch',
  'openclaw-openai-completions-tool-call-repair.patch',
  'openclaw-identical-args-tool-loop-breaker.patch',
  'openclaw-ping-pong-critical-threshold.patch',
  'openclaw-ping-pong-interleaved-alternation.patch',
  'openclaw-plugin-archive-windows-timeout.patch',
  'openclaw-project-memory-negative-probe.patch',
  'openclaw-prompt-image-note-not-in-history.patch',
  'openclaw-provider-auth-warm-cooperative-exit.patch',
  'openclaw-provider-fetch-transient-retry.patch',
  'openclaw-read-binary-guard.patch',
  'openclaw-reasoning-only-continuation-after-side-effects.patch',
  'openclaw-repetitive-output-recovery.patch',
  'openclaw-requester-settle-wake-timeout-ambiguous.patch',
  'openclaw-run-failure-detail.patch',
  'openclaw-safe-error-metadata.patch',
  'openclaw-session-goal-rpc.patch',
  'openclaw-session-migration-duplicate-headers.patch',
  'openclaw-shell-snapshot-electron-node-env.patch',
  'openclaw-skill-history-scan-cron.patch',
  'openclaw-skill-history-scan-prompt-encourage-proposals.patch',
  'openclaw-skill-history-scan-skill-usage-admission.patch',
  'openclaw-skill-history-scan-usage-gate.patch',
  'openclaw-skill-loader-log-dedupe.patch',
  'openclaw-skill-usage-path-canonicalization.patch',
  'openclaw-skill-workshop-create-name-alias.patch',
  // 2026-10-28 修订卡死那两个（必成对保留，见各自 patch 头注释）：
  // ① guidance —— 修订模式的 schema 去掉 `collection`、`proposal_content` 改描述、
  //    `buildRevisionAgentInstruction` 补字段名、五字段闸报错带指导；
  // ② context-render —— `goal`/`evidence` 渲染进 PROPOSAL.md（只改这两个字段的修订
  //    否则在 draft 上零差异，apply 到 SKILL.md 是空操作）。
  'openclaw-skill-workshop-revision-context-render.patch',
  'openclaw-skill-workshop-revision-field-guidance.patch',
  'openclaw-skip-derive-prompt-segments-deadloop.patch',
  'openclaw-skip-disabled-web-search-discovery.patch',
  'openclaw-skip-turn-replay-after-model-call.patch',
  'openclaw-sqlite-readonly-result-file.patch',
  // 2026-11-09（cron shard 基线四红收口）：Windows 句柄延迟释放的 EPERM/EBUSY
  // 降级为保留重试，不再让 23 条全绿的文件在 afterAll 挂红。
  'openclaw-test-tempdir-windows-handle-defer.patch',
  'openclaw-subagent-cleanup-finalize-best-effort.patch',
  // 2026-11-11（会话 7139d8d1）：子 agent 查出 12 天 >20 点下班，主 agent 答 0 天。
  // settle-wake 注入的 child result 被上游 512 转义字符截断、结论段永远到不了父
  // 会话（上游 #172068 已修，我们冻结在 8.1）。本补丁按 8.1 管线回植其预算思路：
  // findings 改 CJK 感知估算 token 制（聚合 48k/单子 24k/下限 1k，glm-5.1 的
  // 202,752 窗口数学上不被顶穿）、头 70%+尾 25% 保留、截断标记内嵌
  // sessions_history sessionKey 恢复指引、省略行给 keys；terminal reply 捕获
  // 4096→32768；cron 兜底拼接加 8000 帽。方案与影响评估见
  // docs/1111-子agent完成结果回传截断-根因溯源与修复方案.md。
  'openclaw-subagent-completion-findings-budget-20261111.patch',
  'openclaw-tool-argument-validation-allowed-properties.patch',
  'openclaw-tool-call-stringified-json-args.patch',
  'openclaw-tool-update-diagnostic-progress.patch',
  // 2026-11-10（客户现场 4c02ae02，nextppt）：旧 MCP 工具 id（mcp__nextclaw-media-tools__generate_image）
  // 直接归一到 nextclaw_image_generate，第一次 tool_call 就命中，省一轮纠错。
  'openclaw-tool-search-legacy-id-aliases.patch',
  'openclaw-transcript-replay-validation.patch',
  'openclaw-view-image-task-cwd.patch',
  'openclaw-windows-file-path-redaction.patch',
  'openclaw-windows-private-directory-native.patch',
  'openclaw-windows-process-start-identity-timeout.patch',
  // fc1435c64（本分支）落下时漏登记——「ships exactly the reviewed patch set」
  // 因此常年红着，这里补回；加 patch 必须同步登记的规矩不变。
  'openclaw-windows-self-process-start-cache.patch',
  'openclaw-windows-shell-redirect-utf8.patch',
  'openclaw-windows-spawn-denied-hint.patch',
  'openclaw-workspace-setup-recovery.patch',
  'openclaw-write-noop-no-terminate.patch',
  'zz-openclaw-channel-scheduling-authority.patch',
  // 2026-11-10（Intel 测试机 wutata，1130 周报报障）：双运行时树分裂——主会话沿
  // 用 legacy home 绝对路径写 memory，write 的 recursive mkdir 静默复活死树，cron
  // workspace-memory 只读活树。resolveToCwd 统一重定向全部 session 文件工具。
  // 必须 `zz-` 前缀：动的是 openclaw-write-noop-no-terminate.patch 改过的同一片
  // write.ts 区域（no-op 分支/resolveWriteDetails 的报路径），得叠加在它之后。
  'zz-openclaw-legacy-home-path-redirect.patch',
  // 2026-10-30：历史扫描改成「窗口内 ≥3 会话调用过的技能 → 反查那些会话」。
  // 必须是 `zz-` 前缀 —— 它改的正是 openclaw-skill-history-scan-usage-gate 与
  // openclaw-skill-workshop-create-name-alias 动过的同一批文件，得叠加在它们之后。
  'zz-openclaw-skill-history-scan-session-window.patch',
  'zz-openclaw-skill-sidecar-metadata.patch',
  'zz-openclaw-task-cwd-system-prompt.patch',
  'zzz-openclaw-chat-send-plugin-filter.patch',
  // 2026-11-07（诊断包 d55f55f6）：lifecycle 层补 unclassifiedRawError="missing"
  // 标记 + gateway 白名单放行——「失败没留下原始错误文本」这个形态此前零信号，
  // app 技术详情只剩 provider/model 两行。不含原文内容，canary 抑制语义不变。
  'zzz-openclaw-lifecycle-unclassified-error-marker.patch',
  'zzz-openclaw-nextwork-product-identity.patch',
  'zzz-openclaw-plugin-degraded-startup.patch',
  // 2026-11-01 起 zzz 叠加工坊多轮修复（summary/note 收尾、可写清单、11-02 门槛
  // 版本戳 admissionGate）。11-01 那次提交漏登记本条，「ships exactly the reviewed
  // patch set」当轮即红——这里补回，加 patch 必须同步登记的规矩不变。
  'zzz-openclaw-skill-workshop-20261031-bugfixes.patch',
  // 2026-11-07（测试反馈：进化工坊扫描后弹「扫描未完成：有提案没能保存，稍后重试即可」）：
  // 历史扫描只做 update 之后，只剩 update/revise 两条带硬门槛的路，模型试错全被记进
  // failedMutations，把上游几乎不会触发的兜底判死改成了高概率触发。本条把「模型改一改
  // 就能过」的校验拒绝单列 rejectedMutations，不参与判死。
  // 必须是 `zzzz-` 前缀 —— 它改的正是 zzz-openclaw-skill-workshop-20261031-bugfixes
  // 动过的同一批文件（tool / history-scan-review / store / types），得叠在它之后。
  'zzzz-openclaw-skill-workshop-review-rejection-20261107.patch',
  // 2026-11-09（算法综合方案 P1，需求方拍板「按人家提供的文档修改」）：attribution
  // 段进历史扫描提示词 + depth-1 子代理会话 fail-closed 放行 + 主会话优先排序 +
  // 即时审阅回执措辞修正。动的是 zzz-20261031 / zzzz-20261107 已动过的同一批文件
  // （history-scan-prompt / history-scan-candidates / experience-review-*），
  // 必须 `zzzzz-` 前缀叠在最上。
  'zzzzz-openclaw-skill-workshop-p1-subagent-attribution-20261109.patch',
  // 2026-11-10（手动触发=测试动作，用户拍板）：cron.run RPC 打 userInvoked 标记
  // 七层透传到 isolated run 的 prompt 拼装层，近史 FOOTER 换手动版（解除「今天
  // 已有产出→NO_REPLY」频率闸）、前言加「必须实际执行」。动的是 recent-run-* /
  // unattended-* / workspace-memory-inject / skill-history-scan-cron 已动过的同
  // 一批文件（run-recent-history / run-prepare* / ops-run* / timer-execution* /
  // server-cron / server-methods/cron / state / service-contract），必须排在
  // openclaw-skill-history-scan-cron 之后 —— `zz-` 前缀落位。
  'zz-openclaw-cron-manual-run-test-override-20261110.patch',
  // 2026-11-10（跨轮交付串号，会话 23f81336）：xjyh-ds-flash 把上一轮「文件：<旧
  // 产物>」交付行原样模仿进最新回复，旧产物卡片被客户端忠实渲染进新轮。引擎
  // Assistant Output Directives 段补一行「交付行只准写本轮产物」（MEDIA 指令与
  // markdown 文件链接两条路都钉住），system-prompt.test.ts 同批钉回归。动的是
  // zz-openclaw-task-cwd-system-prompt 未动过的同文件（src/agents/system-prompt*），
  // 无叠加冲突，`zzz-` 前缀落位。
  'zzz-openclaw-turn-scoped-file-delivery-20261110.patch',
  // 2026-11-10（cron 19:00→19:03 延迟定案，用户拍板「治本」）：skill filter 风暴
  // 把网关事件循环冻结 ~206s，cron tick 被饿死。三层根治：共享源记录缓存（按
  // skillsChangeGeneration 键控，fleet 各 workspace 复用一次磁盘扫描）+
  // entries 缓存 64→256 / 快照缓存 10→256（容纳 ~250 distilled twins）+
  // 逐记录 resolution memo、有界 filter 日志、调用上下文归因（workspace+agent）。
  // 动 refresh-state / workspace-skill-loader / session-snapshot 三文件，
  // workspace-skill-loader.ts 的 pre-image 已含 zz-openclaw-skill-sidecar-metadata
  // 的改动，须排其后 —— `zzz-` 前缀落位。
  'zzz-openclaw-skill-source-record-cache-20261110.patch',
  // 2026-11-12（技能静态加密+运行时内存解密，方案 docs/1111）：三个互无文件交集的
  // 补丁族——decrypt（loader 唯一读入点解密挂 readContent/encrypted + read wrapper
  // 虚拟供给与 realpath/大小写别名归一 + keyfile 路径硬拒 + 目录格式版本 5）、
  // guard（writeHostFile 写守卫防模型写坏密文 + 目录保密条款与 <encrypted> 行）、
  // workshop-exclusion（工坊三道闸 G1/G2/G3 + 存量提案过滤 + 沙箱 S1 剔除）。
  // 全部落零叠层文件（11 个目标文件 126 补丁 diff 头复核）。
  'zz-openclaw-encrypted-skill-decrypt.patch',
  'zz-openclaw-encrypted-skill-guard.patch',
  'zz-openclaw-encrypted-skill-workshop-exclusion.patch',
  // 2026-11-12（钉钉 cron 投递输出 127.0.0.1:8923，用户拍板「治本」）：补跑轮
  // 模型 exec 探测本地 web-search Bridge Server，把回环 URL 与 404 文案填进
  // 模板字段投给外部 IM 收件人——收件人永远打不开发送方本机。投递归一化层
  // （normalizeDirectCronDeliveryPayloads，TTS/custody/transport/mirror 之前
  // 的唯一入口）剥离回环 URL：裸 URL 删、markdown 链接保 label 删目标、角括号
  // autolink 整删；代码区（findCodeRegions 掩码）与面向操作者的转录不动。
  // 新文件无叠加冲突，`zzzzzz-` 前缀落位。
  'zzzzzz-openclaw-cron-delivery-loopback-url-strip-20261112.patch',
  // 2026-12-02（会话 33559194，qwen3.6-plus，「藏字诗」文件链接点开不存在）：模型
  // 一轮没调任何写工具，却在最终回复里手写了 `MEDIA:` 行和 file:// 链接。投递层
  // 发现文件不存在后只静默丢弃媒体（`dropping blocked reply media`），正文里的
  // 死链照常渲染，用户点了 9 次都报「文件不存在」。治本在终态解析：接受回复前
  // 核对回复引用的本地文件是否真实存在，不存在就注入内部指令让模型补写文件
  // 或撤掉链接再答一遍（不重放用户请求、不重跑工具，最多 1 次）。
  // 与 openclaw-malformed-tool-call-continuation / openclaw-repetitive-output-recovery
  // 同改 terminal-resolution.ts，必须排在这两条之后，`zzzzzzz-` 前缀落位。
  'zzzzzzz-openclaw-undeliverable-file-repair-20261202.patch',
] as const;

const RETIRED_PATCHES = [
  'openclaw-codex-missing-content-type-sse.patch',
  'openclaw-current-model-session-status-prompt.patch',
  'openclaw-empty-sse-data.patch',
  'openclaw-kimi-k3-support.patch',
  'openclaw-live-tool-result-cache-stability.patch',
  'openclaw-mcp-shared-runtime.patch',
  'openclaw-openai-compatible-replay-errors.patch',
  'openclaw-openai-completions-empty-tool-call-args.patch',
  'openclaw-repeated-tool-call-id.patch',
  'openclaw-sessions-queue-steer-rpc.patch',
  'openclaw-stop-loop-after-aborted-tool-run.patch',
  'openclaw-terminate-run-on-critical-tool-loop.patch',
  'openclaw-user-turn-cache-stability.patch',
  'zz-openclaw-tool-loop-soft-vetoes.patch',
] as const;

describe('OpenClaw v2026.8.1 upgrade decisions', () => {
test('ships exactly the reviewed patch set', () => {
    const patchFiles = fs.readdirSync(getCurrentOpenClawPatchDir())
      .filter((file) => file.endsWith('.patch'))
      .sort();
    expect(patchFiles).toEqual([...RETAINED_PATCHES].sort());
  });

  test.each(RETIRED_PATCHES)('retires %s', (patchFile) => {
    expectCurrentOpenClawPatchMissing(patchFile);
  });

  test('keeps our own empty-argument repair inside the upstream tool-call continuation patch', () => {
    expectPatchContains('openclaw-openai-completions-tool-call-repair.patch', [
      '+  // An absent argument body is a legal no-argument call, not a malformed one:',
      '+      call.partialArgs = "{}";',
      '+  const missingNameCall = toolCalls.find(',
      '+      repairStringLiterals: true,',
    ]);
  });

  test('keeps both skill-directory spellings matching when a skill file is read', () => {
    // 技能目录在用户数据区同时以 junction 形态（workspace-main/skills）和真实
    // 目录形态（SKILLs）存在，模型读哪条都有可能。少登记一条形态，技能真读了
    // 也发不出 skill.used，工坊按会话数筛选时永远看不见它。
    expectPatchContains('openclaw-skill-usage-path-canonicalization.patch', [
      '+function canonicalSkillReadPath(value: string): string {',
      '+  return canonicalizePath(path.resolve(value));',
      '+  const canonical = canonicalSkillReadPath(resolved);',
      '+    const canonical = canonicalSkillReadPath(candidate);',
    ]);
  });

  test('keeps cron notifications best-effort so an unresolvable agent cannot exit the gateway', () => {
    expectPatchContains('openclaw-cron-notification-best-effort.patch', [
      '+  try {',
      '+  } catch (err) {',
      '+      { jobId: job.id, kind, err: err instanceof Error ? err.message : String(err) },',
      '+      "cron: notification target unavailable, dropping the notification",',
    ]);
  });

  test('keeps the Windows spawn EPERM hint on the tool failure path', () => {
    expectPatchContains('openclaw-windows-spawn-denied-hint.patch', [
      '+function isWindowsSpawnDeniedError(err: unknown): boolean {',
      '+  return typeof record.message === "string" && record.message.includes("spawn EPERM");',
      '+  return `${message}; ${WINDOWS_SPAWN_DENIED_HINT}`;',
      '+  const spawnDenied = isWindowsSpawnDeniedError(err);',
    ]);
  });

  test('keeps the macOS audio probe off the Xcode command line tools', () => {
    expectPatchContains('openclaw-macos-linked-libraries-no-otool.patch', [
      '+import { readMachOLinkedLibraryPaths } from "./macho-linked-libraries.js";',
      '+          const linked = await readMachOLinkedLibraryPaths(filePath);',
      '+export async function readMachOLinkedLibraryPaths(filePath: string): Promise<string[]> {',
      '+const MACHO_LC_LOAD_DYLIB = 0x0c;',
    ]);
  });

  test('keeps background process snapshots below the system prompt cache boundary', () => {
    expectPatchContains('openclaw-active-exec-sessions-runtime-context.patch', [
      '+export function buildActiveProcessSessionRuntimeFacts',
      '-      ? buildActiveProcessSessionReferenceLines(runtimeInfo?.activeProcessSessions)',
      '+  const activeProcessRuntimeFacts =',
      '+        activeProcessRuntimeFacts,',
      '+        capabilityToolNames: toolSearchRunPlan.capabilityToolNames,',
      'carries background process snapshots as hidden runtime context, not system prompt',
    ]);
  });

  test('keeps LobsterAI-specific reliability and Goal compatibility surfaces', () => {
    expectPatchContains('openclaw-lancedb-optional-transformers.patch', [
      '"@lancedb/lancedb>@huggingface/transformers": "-"',
      '-  onnxruntime-node@1.19.2:',
    ]);
    expectPatchContains('openclaw-cli-startup-metadata-windows-timeout.patch', [
      'process.platform === "win32" ? 300_000 : 120_000',
    ]);
    expectPatchContains('openclaw-plugin-archive-windows-timeout.patch', [
      'DEFAULT_PLUGIN_ARCHIVE_TIMEOUT_MS',
      'process.platform === "win32" ? 900_000 : 120_000',
      'params.timeoutMs ?? DEFAULT_PLUGIN_ARCHIVE_TIMEOUT_MS',
    ]);
    expectPatchContains('openclaw-project-memory-negative-probe.patch', [
      'probeProjectMemoryPresence',
      'if (presence === "none")',
      'return "unknown"',
    ]);
    expectPatchContains('openclaw-prompt-image-note-not-in-history.patch', [
      'PROMPT_IMAGE_FAILURE_NOTE_SOURCE = "prompt-image-hydration"',
      'filterPromptImageFailureNotes',
    ]);
    expectPatchContains('openclaw-provider-auth-warm-cooperative-exit.patch', [
      'PROVIDER_AUTH_WARM_EXIT_GRACE_MS',
    ]);
    expectPatchContains('openclaw-run-failure-detail.patch', [
      'formatForwardedExternalRunFailureText(normalizedMessage)',
    ]);
    expectPatchContains('openclaw-safe-error-metadata.patch', [
      'SAFE_CHAT_ERROR_METADATA_KEYS',
      'providerRuntimeFailureKind',
      'rawErrorHash',
    ]);
    expectPatchContains('openclaw-session-goal-rpc.patch', [
      'SessionsGoalCompatParamsSchema',
      'keeps the LobsterAI compatibility RPC as a mutation-only Goal surface',
    ]);
    expectPatchContains('openclaw-shell-snapshot-electron-node-env.patch', [
      'ELECTRON_RUN_AS_NODE=1',
    ]);
    expectPatchContains('openclaw-skip-disabled-web-search-discovery.patch', [
      'const searchEnabled = search?.enabled !== false',
      'searchEnabled && (search || hasPluginWebSearchConfig)',
      'uses the fast path when web %s is explicitly disabled',
    ]);
    expectPatchContains('openclaw-tool-argument-validation-allowed-properties.patch', [
      'function formatAllowedPropertiesHint(',
      'Allowed properties for this tool:',
    ]);
  });

  test('uses native chat.send steering instead of the retired custom RPC', () => {
    const adapter = fs.readFileSync(
      path.resolve('src/main/libs/agentEngine/openclawRuntimeAdapter.ts'),
      'utf8',
    );
    expect(adapter).toContain('OpenClawGatewayMethod.ChatSend');
    expect(adapter).toContain('queueMode: OpenClawChatQueueMode.Steer');
    expect(adapter).not.toContain('sessions.queueSteer');
  });

  test('uses the v2026.8.1 package preparation flow for embedded runtime builds', () => {
    const buildScript = fs.readFileSync(
      path.resolve('scripts/build-openclaw-runtime.sh'),
      'utf8',
    );
    expect(buildScript).toContain(
      'node --import ./scripts/tsx.mjs scripts/write-package-dist-inventory.ts',
    );
    expect(buildScript).toContain(
      'node --import ./scripts/tsx.mjs scripts/test-built-bundled-channel-entry-smoke.mts',
    );
    expect(buildScript).toContain(
      'pnpm --config.ignore-scripts=true pack --pack-destination "$PACK_DIR"',
    );
    expect(buildScript).toContain('MISTRAL_OTEL_API_VERSION="1.9.1"');
    expect(buildScript).toContain(
      'PNPM_FETCH_TIMEOUT_MS="${OPENCLAW_PNPM_FETCH_TIMEOUT_MS:-600000}"',
    );
    expect(buildScript).toContain(
      'if ! pnpm install --frozen-lockfile --fetch-timeout "$PNPM_FETCH_TIMEOUT_MS"',
    );
    expect(buildScript).toContain(
      "grep -Fq 'Broken lockfile: missing snapshot' \"$PNPM_INSTALL_LOG\"",
    );
    expect(buildScript).toContain(
      'rm -f node_modules/.pnpm/lock.yaml node_modules/.modules.yaml',
    );
    expect(buildScript).toContain(
      '"@opentelemetry/api@$MISTRAL_OTEL_API_VERSION"',
    );
    expect(buildScript).not.toContain("import('./src/infra/package-dist-inventory.ts')");
    expect(buildScript).not.toContain('test-built-bundled-channel-entry-smoke.mjs');
    expect(buildScript).not.toContain('npm pack --ignore-scripts');
  });

  test('uses the v2026.8.1 capability-consent flag for pinned runtime plugins', () => {
    const pluginInstaller = fs.readFileSync(
      path.resolve('scripts/ensure-openclaw-plugins.cjs'),
      'utf8',
    );
    expect(pluginInstaller).toContain("'--accept-capabilities'");
    expect(pluginInstaller).toContain(
      'timeout: OPENCLAW_PLUGIN_INSTALL_TIMEOUT_MS',
    );
    expect(pluginInstaller).not.toContain("'--dangerously-force-unsafe-install'");
  });
});
