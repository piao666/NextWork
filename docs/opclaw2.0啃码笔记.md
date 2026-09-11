# openclaw 2.0 啃码笔记（过夜任务，2026-09-06 晚 → 09-07 8:30）

> **任务**：整夜分轮啃 `try/upstream-openclaw-v2026.8.1`（网易并入的 openclaw 2.0 = v2026.8.1）全项目，目标是**救活屎山**：链路全理解 + 可借鉴点收集。只读分析，不改任何代码。
>
> **坐标系（先读，否则全错）**：
> - 分支：`try/upstream-openclaw-v2026.8.1`（HEAD a8b8e17；f3f14cdf 全面接入 v2026.8.1；ec0ab244 网易冲突合并）
> - 引擎代码**不进 git 树**：`openclaw/` 被 gitignore，构建时 `scripts/build-openclaw-runtime.sh` 从 `../openclaw` 拷进 `vendor/openclaw-runtime/`。磁盘部署态 `openclaw/package.json` version=**2026.8.1** ✅
> - 主仓侧用 `git show try/upstream-openclaw-v2026.8.1:<path>`；引擎侧读磁盘 `openclaw/`（=部署态 v2026.8.1）
> - **已有成果（别重复）**：①《落地方案问题总表.xlsx》（60 行问题索引，按链路节点分段）②《try分支走查证实报告.md》（21 锚点已核实+5 新发现+行号修正表）③《引擎改造落地方案.md》（§1.2 九步链路 = 阅读顺序坐标系）
>
> **每轮纪律**：只读只记；不做已经在走查报告里做的事（锚点核实）；新增产出必须带 `文件:行号`；发现的"屎山病点"和"可借鉴点"分开记；不重复别人轮次已覆盖的块。

## 阅读计划（按链路顺序，每轮 1-2 块）

| 序 | 块 | 范围 | 要回答的问题 | 完成 |
|---|---|---|---|---|
| 1 | 适配器 chat 链路 | `openclawRuntimeAdapter.ts`（495KB）分段①：chat.send 提交（:5714 continue、:4704 BTW、:4911 steer）+ 事件接收（handleChatEvent :8848 / handleAgentEvent :7668）+ seq 去重 | 消息从 App 到引擎的完整趟数、去重边界、有无可砍环节 | ✅ |
| 2 | 适配器系统提示/会话 | 分段②：lastSystemPromptBySession :2464、注入条件 :5757-5765、fetchSessionByKey :3934 + channel 回退 | 系统提示首轮注入如何组装、会话恢复怎么走 | ✅ |
| 3 | 快路三件 | `coworkOpenAICompatProxy.ts`（:2946 定义/:2504 端点）+ `coworkModelApi.ts` + `coworkEngineRouter.ts`（294 行） | 快路怎么接到模型、路由层透传细节、从哪接入 isSimpleQuery 最顺 | ✅ |
| 4 | 引擎网关 | `openclaw/src/gateway/`：server-methods/chat.ts、server-broadcast.ts（:99/:340-370）、ws-connection.ts（challenge :385）、server-startup-*（prewarm :16/post-attach :1555/finish :183） | 网关做过什么再放行、广播 per-client seq 机制、启动骨架 | ✅ |
| 5 | auto-reply 管线 | `get-reply.ts`（trace 段 :630/:648 起全链）+ `reply/session.ts`（initSessionState :446 起、conflicts）+ 相关 runner | 一条消息进引擎后 16 层实际顺序，哪些可后台化 | ✅ |
| 6 | attempt 库 | `openclaw/src/agents/embedded-agent-runner/run/attempt.ts` + 114 个 attempt-*.ts（重点：prep/装配/状态流） | 每回合装配到底装了什么、跨回合缓存能切哪里 | ✅ |
| 7 | agent-loop + 系统提示 | `packages/agent-core/src/agent-loop.ts`（全量注入 :566、AssistantMessageUpdateEvent、toolLoopRecoveryState）+ `system-prompt.ts`（:145/:1467） | 2.0 loop 的流式事件结构、注入点、恢复机制 | ✅ |
| 8 | 工具装配链 | `agent-tools.ts`（policy :979）+ tool-policy-pipeline + `agent-bundle-mcp-tools.ts` + plugins/tools | 工具从哪来、过哪些闸、stty 提升点（T2 落点） | ✅ |
| 9 | 技能/配置同步 | `skillManager.ts` + `openclawConfigSync.ts`（extraDirs :3691-3695/:3765）+ selectedSkillRoutingPrompt.ts:17 | 技能目录协议现状、技能词典注入点、L2-6 深化位置 | ✅ |
| 10 | MCP/插件 | `plugins/`（browser、openclaw-weixin）、`extensions/active-memory/`、钉钉 MCP mcp-gw 桥 | 插件怎么挂、副作用在哪里、有无屎点 | ✅ |
| 11 | 构建/部署 | `scripts/build-openclaw-runtime.sh`、`apply-openclaw-patches.cjs`、win-resources.tar 同步、`vendor/` | 引擎从源码到产物的完整路径、补丁碰哪些文件 | ✅ |
| 12 | 网易 9 commit 解剖 | `git show f3f14cdf / ec0ab244 / 后续 diff --stat` + 逐 commit 看 | 网易升级踩了哪些坑=我们验收单；哪些改动我们还能吸收 | ✅ |
| 13 | 汇总 | 全笔记 + 走查报告 + Excel 三方对照 | 「救活屎山借鉴点总表」：每条=出处+问题+借鉴+落到 Excel 哪行 | ✅ |

- **轮 1（2026-09-06 22:08）**：块 1 适配器 chat 链路啃完（chat.send 提交 → 事件接收 → seq 去重 → IPC 出口）。发现 8 条（病点 5 / 借鉴 3）。下一块：块 2（适配器系统提示/会话）。
- **轮 2（2026-09-06 22:42）**：块 2 系统提示/会话啃完（注入条件 :5633-5642、buildOutboundPrompt 桥段组装 :5650-5690、fetchSessionByKey 四层兜底 :3934-4040）。发现 6 条（病点 3 / 借鉴 3）。下一块：块 3（快路三件）。
- **轮 3（2026-09-06 23:08）**：块 3 快路三件啃完（proxy 无状态透传 :2549-2636、router 294 行纯透传、modelApi :44）。发现 7 条（病点 3 / 借鉴 4）。下一块：块 4（引擎网关）。
- **轮 4（2026-09-06 23:42）**：块 4 引擎网关啃完（chat.send 准入链 chat-send-*.ts、per-client seq 广播 :340-370、GATEWAY_EVENTS 事件面 :44-60）。发现 7 条（病点 3 / 借鉴 4）。下一块：块 5（auto-reply 管线）。
- **轮 5（2026-09-07 00:08）**：块 5 auto-reply 管线啃完（14 段串行 await 全链：media 理解→initSessionState→diff baseline→runPreparedReply→queue/steer；openclaw/src/auto-reply/）。发现 8 条（病点 4 / 借鉴 4）。下一块：块 6（attempt 库）。
- **轮 6（2026-09-07 00:42）**：块 6 attempt 库啃完（runEmbeddedAttempt 581 行状态机 + 6 大段装配 + 11 个计时段 + fallback 候选链；embedded-agent-runner/run/）。发现 8 条（病点 4 / 借鉴 4）。下一块：块 7（agent-loop + 系统提示引擎侧）。
- **轮 7（2026-09-07 01:08）**：块 7 agent-loop+系统提示啃完（五事件面 turn_start/message_start/turn_end/agent_end、toolLoopRecoveryState 跨轮、stablePromptPrefixCache 40 字段 SHA256 缓存键、prepareNextTurn 轮间钩子）。发现 8 条（病点 4 / 借鉴 4）。下一块：块 8（工具装配链）。
- **轮 8（2026-09-07 01:42）**：块 8 工具装配链啃完（2+8+1 闸：memory-flush 收窄→message/model-provider→8 层 policy 管线→delegation→prompt-build cap；tool-policy-pipeline 全阅）。发现 7 条（病点 3 / 借鉴 4）。下一块：块 9（技能/配置同步）。
- **轮 9（2026-09-07 02:08）**：块 9 技能/配置同步啃完（openclawConfigSync/skillManager 实为主仓文件；引擎侧 7 源加载 workspace-skill-loader + watch 热刷 refresh.ts；extraDirs 对接点 :2520-2523）。发现 7 条（病点 3 / 借鉴 4）。下一块：块 10（MCP/插件）。
- **轮 10（2026-09-07 02:42）**：块 10 MCP/插件啃完（extensions 130+ 插件结构、active-memory 会话前子代理召回链 recall-run.ts:142、registerCommand/api.on/mutateConfigFile 插件协议面、doctorContract 配置医生）。发现 7 条（病点 3 / 借鉴 4）。下一块：块 11（构建/部署脚本）。
- **轮 11（2026-09-07 03:08）**：块 11 构建/部署链啃完（7 步构建脚本、30 patch 补丁体系、strongPatchValidators 断言、版本 pin 三方不一致初判）。发现 7 条（病点 3 / 借鉴 4）。下一块：块 12（网易 9 commit 解剖）。
- **轮 12（2026-09-07 03:42）**：块 12 网易 9 commit 解剖啃完（ec0ab244 + f3f14cdf 双巨型 commit 全解剖、网易 124 commits 族谱、**升级三件套 try 自洽结论 + 轮 11 结论修正**、8.1 新增 23 patch 亮点 + v20260801StrongPatchValidators）。发现 7 条（病点 3 / 借鉴 4）。下一块：块 13（汇总）。
- **轮 13（2026-09-07 04:08）**：块 13 汇总完成 — **「救活屎山借鉴点总表」18 条精选**（12 块 81 条发现 → 18 条承接 Excel 任务），三杠杆：① 计时段先开 ② 升级先合 try 三件套 ③ XA-04/登录竞态引擎参考已达。全部 13 块 ✅。

## 发现清单（文件:行号 · 问题/借鉴）

### 块 1：适配器 chat 链路（早轮概要，行号经走查核实）

**链路事实**：openclawRuntimeAdapter.ts（12234 行）主链：ChatSend 提交（:220）→ payload 限额（:341/:360）→ runTurn（:5524-5600：activeTurns/watchdog/chatsendParams/idempotencyKey）→ buildOutboundPrompt（:5625-5690 9 桥段）→ 事件接收：handleAgentEvent :7561（sessionId-mismatch 丢帧 :7672-7727）/ handleChatEvent :8752（terminal-state 丢帧 :8782-8820）→ seq 去重（lastChatSeqByRunId :2443、lastAgentSeqByRunId :2444）→ IPC 出口。BTW/steer 走 :4704/:4911；failPendingBtwRun 'chat.send rejected' :4570；sessions.patch 重试 :5110-5172；fetchSessionByKey :3934-4040（四层兜底，见块 2 借鉴 3）。

**概要病点（5）**：① 9 桥段击穿前缀缓存（明细在块 2 病点 1）② 客户端 90s vs 服务端双计时（明细在块 4 病点 1）③ 进程内去重无 gap 检测（明细在块 4 病点 2）④ deliver:false 双通道（明细在块 4 正文）⑤ 首轮全量重注入（明细在块 2 病点 3）。

**概要借鉴（3）**：① 注入条件"变化才注入"（块 2 借鉴 1）② 会话恢复四层兜底链（块 2 借鉴 3）③ runId+seq 去重即 T5 深化对象（块 4 借鉴 2）。

### 块 12：网易 9 commit 解剖（升级三件套在 try 分支自洽 + dev 分支错配修正）

**链路事实**：「9 commit」实为 3 个实质 commit：**ec0ab244**（merge 网易上游 124 commit 全并入，266 files/43939+/14551-，冲突取网易版）+ **f3f14cdf**（347 files/21063+/18290-，全面接入 8.1 + 企业账号/白屏修复/皮肤/perf 工具链）+ fb594fe0/a8b8e17f（调试/文档小 commit）。**网易侧 124 commits**（自 3ab5afbc5 Initial open-source release 起 = 从开源 LobsterAI fork 的族谱）：模型供应商（xiaomimimo/custom provider/baseurl 超时 #23/#34）、云信 NIM IM、**~/.claude/skills 扫描（2a1936944）**、web-search 乱码修复、eslint v8、film/music 等技能。

**⚠️ 轮 11 结论修正——升级三件套在 try 分支是自洽的**：try/upstream-openclaw-v2026.8.1 含 package.json pin **v2026.8.1** + **scripts/patches/v2026.8.1/（23 个 patch）** + apply 脚本改版（legacyStrongPatchValidators 拆出 + **v20260801StrongPatchValidators 结构化断言** :412+）。**错配在 dev 分支（v0.3.1new-test）**：pin 仍是 v2026.6.1 + 无 8.1 patches 目录，而 vendor 已部署 v2026.8.1（轮 11 验证过 build-info）——**dev 上重跑构建 = 退回 6.1 或用 6.1 补丁打 8.1 源码 exit(1)**，现在能跑靠 vendor 已就位。

**8.1 新增 patch 亮点（相对 6.1，23 个里值得进验收单的）**：openclaw-openai-compatible-cache-control（189 行，缓存控制）、lancedb-optional-transformers（176，memory 库 transformers 可选项）、**provider-auth-warm-cooperative-exit（登录预热+合作退出——与 [[login-config-restart-race]] 登录-引擎重启竞态直接对应）**、project-memory-negative-probe、**windows-file-path-redaction（Windows 路径脱敏）**、view-image-task-cwd、cli-startup-metadata-windows-timeout、skip-disabled-web-search-discovery。

**屎山病点：**
1. **dev 分支构建链与部署错配**（修正 c5）：try 自洽、dev 错位（pin 6.1 + 无 8.1 patches + vendor 8.1）——dev 重跑构建即坏；验收的第一步就是把 try 三件套合回 dev 或对齐 pin。
2. **升级清单隐形一锅烩**：ec0ab244（266 files）+ f3f14cdf（347 files）混合引擎升级面（scripts/patches/build）+ App 侧（企业账号/白屏/皮肤/perf 工具）6 大类，引擎面与 App 面无法分治回滚/验收。
3. **apply 脚本双轨并存**（legacy + v20260801 验证器按版本共存同文件）：第三版版本进来文件继续膨胀，验证器组织粒度是"版本"不是"语义"。

**可借鉴点：**
1. **provider-auth-warm-cooperative-exit = 登录-引擎互动现成 patch**：登录预热+合作退出语义——[[login-config-restart-race]]（登录下发模型撞引擎自重启 EPERM）的修法参考就在这个 8.1 patch 里，验收单重点试。
2. **验证器按版本整组管理**（v20260801StrongPatchValidators）：后续升级新增版本组而非改旧——我们的补丁演化纪律照此。
3. **windows-file-path-redaction / project-memory-negative-probe**：日志脱敏 + 记忆负探针两件小件可直接吸收（隐私 + 记忆质量）。
4. **网易 fork 族谱 = 我们仓库出处证明**（3ab5afbc5 为界）：找"我们独有改动"时以开源基线为锚，diff 对照网易 124 commits 即可快速分类哪些是网易贡献哪些是我们独有。

### 块 11：构建/部署链（7 步构建 + 30 patch 补丁体系 + 版本 pin 不一致）

**链路事实**：`build-openclaw-runtime.sh`（350 行，7 步）：① pnpm install+build（源码）② npm pack --ignore-scripts ③ tar 解包 ④ 输出目录 + runtime-build-info.json（version/patchHash/openclawCommit 三溯源字段 :227-235）⑤ npm install --omit=dev 跨平台依赖（npm_config_platform/arch 交叉安装 :246-249）⑥ **gateway.asar**（openclaw.mjs + dist 打包；control-ui/ 与 dist/extensions/ 保留 bare 供 fs 加载 :308-311）⑦ 5 项布局断言（:322-345，含 "dist/extensions/diffs 必须不存在"）。缓存：runtime-build-info 比对 version+patchHash + 布局完整性检查，OPENCLAW_FORCE_BUILD=1 强更（:112-142）。

**补丁体系（apply-openclaw-patches.cjs，632 行）**：补丁目录 `scripts/patches/<version>/`（历史：v2026.3.2/v2026.4.5/v2026.4.8/v2026.4.14/v2026.6.1，**每版本 9-30 个 patch**——v2026.6.1 = 30 个）。已应用判定：git apply --check --reverse 成功=已应用，双向都失败=已应用或真冲突（:544-580）；12 个 patch 带 **strongPatchValidators 源码片段断言**（:68，每条 2-5 snippets，防"看起来应用了实际没应用"）；CRLF 归一化处理 Windows checkout（:531-535）。**v2026.6.1 key patches**：kimi-k3 支持/长度续写、lobsterai-model-compat-api、dashscope-context-cache、user-turn-cache-stability、live-tool-result-cache-stability、repeated-tool-call-id、terminate-run-on-critical-tool-loop、tool-loop-soft-vetoes、task-cwd-system-prompt（zz- 前缀 = 依赖其他 patch 的后置补丁）。

**屎山病点：**
1. **版本 pin 三方不一致（本轮最大实锤）**：`package.json openclaw.version = v2026.6.1`（构建链 pin）vs 磁盘引擎 openclaw/package.json = **2026.8.1** vs vendor 实际部署 build-info = **v2026.8.1**（commit ea80657 + patchHash 0a5d15）——但 **scripts/patches/ 没有 v2026.8.1 目录**！升级到 2026.8.1 后 apply-openclaw-patches 将走到 "patch does not apply / Regenerate patches" 致命路径（:594-604 exit(1)）。升级验收单的头号硬缺口。
2. **补丁面远超走查报告口径**：报告说"只碰 agent-loop.ts 与 attempt.ts"，实际 30 patch 覆盖 packages/agent-core/agent.ts、agent-tools.before-tool-call.ts、sessions/sdk.ts、config/zod-schema.core.ts、embedded-agent-runner 10+ 文件——**升级到 8.1 不是 2 个文件搬移，是 30 个补丁逐个新生/迁移**。
3. **win-resources.tar/sync 没进 build 缓存键**（patchHash 只含 *.patch）：引擎同步 tar 变更是盲区，缓存可能命中而运行时资源陈旧。

**可借鉴点：**
1. **构建缓存三溯源元数据 = 可审计产物**（runtime-build-info.json：version+commit+patchHash）：自研快路/直连产物构建照此记录，排障第一手。
2. **double-check 已应用判定 + strongPatchValidators 断言**（:544-580/:68-495）："git apply reverse 判定 + 源码片段断言"双保险——我们后续引擎改动套用同一补丁审计模式（应用后验真，不靠日志）。
3. **gateway.asar 选择性保留**（control-ui/extensions 留 bare，diffs 移除 :342-345）：大依赖与静态面分层打包的实战例——产物瘦身/热更面分割的参照。
4. **zz- 后缀排序 = 补丁依赖显式化**（zz-openclaw-task-cwd-system-prompt 在最后）：补丁有依赖时靠命名排序表达，我们新补丁也照此惯例（依赖前补丁改的文件时给 zz- 前缀）。

### 块 10：MCP/插件（extensions/ 130+、active-memory 子代理召回）

**链路事实**：插件 = extensions/\<id\>/ 目录 + openclaw.plugin.json 声明（id/name/activation.onStartup/configSchema enum 校验/**doctorContract（configRepair/stateMigrations 配置医生契约）**）；生命周期 = definePluginEntry(register(api)) → **registerCommand（按需 auth root）** + **api.on(event, handler)**（agent 生命周期任意事件挂脚本）+ runtime.config.mutateConfigFile（增量改配置官方通道）+ exposeSenderIsOwner。MCP：src/mcp/openclaw-tools-serve-config.ts（openclaw 工具 serve 配置）。

**active-memory（XA-04 记忆召回的参考实现）**：会话前钩子（index.ts:240 api.on 主检索）→ `runRecallSubagent`（recall-run.ts:142）：**每次拉起一个子代理会话**（subagentSessionKey = `parentKey:active-memory:{sha1(scope:query:sid)12位}` :174-184）→ buildRecallPrompt → 模型调用读父会话转录（readSessionTranscriptEvents）→ 结果文本回填 → agent_end 收尾（:552）。模式：fastMode / persistTranscripts（transcript 落盘 :192-201，cleanup 时 persist :228-242）/ timeoutMs+setupGraceTimeoutMs（:304）；modelFallback 语义已废弃且有 #74587 长度警告文案（:101-117）。

**屎山病点：**
1. **每次会话前召回 = 额外模型往返**（recall-run.ts:142 整条子代理链）：每条 eligible 消息前多一次子会话模型调用（非免费）；配置文件默认走 getModelRef 解析链，链长时召回前置延迟叠加。
2. **无记忆缓存：每次 recall 起新临时会话**（:174 uuid + tempWorkspace :185-190；persistTranscripts=false 时转录/状态全丢）——同一会话重复消息重复召回、重复跑模型。
3. **召回结果 = 文本 pipe（rawReply/transcript 合并）**，非结构化记忆库查询；跨会话记忆靠重读 transcript——记忆规模大时（v7 词典/多会话）召回内容质量与时长都受影响。

**可借鉴点：**
1. **api.on(agent 事件) = 插件挂脚本的正式协议面**（index.ts:240/:552）：XA-04 记忆召回/AI 观察点全部可挂在此，**无需 Fork 引擎**——引擎的扩展点就是为这个设计的。
2. **子代理预跑 = 后台预生成的现成结构**（recall-run.ts:174-184）：快路 warm-start（预装配/预生成）直接套"bounded 子代理预先产出"结构（命名空间 key 分隔父子会话，回收由 cleanup 标定）。
3. **mutateConfigFile({afterWrite:{mode:'auto'}, mutate(draft)})**（index.ts:170-173）：多插件改配置免互踩的增量通道——主仓 openclawConfigSync 全文件重写可对照此增量语义（改谁谁声明，避免整文件覆盖他人字段）。
4. **doctorContract（configRepair/stateMigrations）**（openclaw.plugin.json）：插件声明式"配置医生"——配置修复/迁移契约化，主仓配置同步层可仿照声明修复语义（脏配置自动 repair 而非法化）。

### 块 9：技能/配置同步（引擎 7 源加载 + 主仓 extraDirs 对接）

**链路事实**：openclawConfigSync/skillManager/selectedSkillRoutingPrompt **是主仓文件**（src/main/libs、src/main/skills、renderer/cowork），引擎侧消费点 = skills/loading/workspace-skill-loader.ts + runtime/refresh.ts。

**引擎侧 7 源技能加载**（workspace-skill-loader.ts:457-499）：bundled（openclaw-bundled）→ custodian → **extraDirs（openclaw-extra，主仓注入 point）** → managed（CONFIG_DIR/skills）→ personalAgents（~/.agents/skills）→ projectAgents（workspace/.agents/skills）→ workspaceSkills；mergeRecord 按名合并 + **warnSkillPrecedenceCollision 同名碰撞仅警告**（:504-507，最后 set 静默赢）。extraDirs → skills.runtime/refresh.ts:127-172 **watch 热刷新**（map 成 watchRoot）。

**主仓对接面**：openclawConfigSync.ts 每次写引擎配置 `skills.load.extraDirs = userData/SKILLs + watch:true`（:2520-2523）+ skills.entries 全量（buildSkillEntries + MANAGED_SKILL_ENTRY_OVERRIDES）+ **插件 id 别名清理**（knownStalePluginIds 清单 :2536-2548：dingtalk/openclaw-nim-channel/qwen-portal-auth/openclaw-qqbot/acpx 等 + transientPluginIds :2549-2553，防引擎对 alias 打 "plugin not found" 噪音）。SkillManager（src/main/skills/skillManager.ts:1521，3516 行）：watchers+notifyTimer+changeListeners、pendingInstalls/upgrading/deleting 三集合、**skillSecurityScanner 安全扫描**（mergeReports/scanMultipleSkillDirs）、bundled allowlist（skills.config.json :1613-1615 防 AppData 陈旧恢复被同步）、npx tgz 安装器、Windows git 探测 4 候选路径（:575-620）。

**屎山病点：**
1. **主仓全量技能走单一 extraDirs 通道**（:2520-2523）：SKILLs 目录里词典等大文件与技能混装，引擎按目录全量扫描 loadSkills + watch——技能/数据子目录越多，引擎每次启动扫描与热刷事件面线性放大（v7 词典 33.6 万条在此目录内是否被 parse 待验，但目录扫描成本免不了）。
2. **插件别名清理清单静态硬编码**（:2536-2548）：stale/transient 两清单手工维护，新 alias 变迁（钉钉 MCP、技能市场扩展）会重新产生 "plugin not found" 噪音。
3. **同名技能 collision 仅 warn、静默赢**（workspace-skill-loader.ts:504-507）：主仓装的技能与引擎 bundled/managed 同名时覆盖关系不可见，主仓侧无感知。

**可借鉴点：**
1. **引擎 watch 热刷新 = 技能安装免重启通道已通**（refresh.ts:127-172 + 主仓 watch:true）：L2-6 深化（技能词典注入）不用新建通道，直接复用 extraDirs+watch。
2. **7 源优先级链 = 技能覆盖语义坐标**（:457-499）：extraDirs 只排第 3，bundled/managed 更高——主仓技能想覆盖引擎内置技能要往更优源落（custodian/managed 语义）；对照 L2-6「词典进 SKILLs」要先想好覆盖关系。
3. **skillSecurityScanner = 装技能安全护栏现成**（SkillManager 引入 + mergeReports）：快路/联网自动装配新技能时照抄同一扫描，不重造。
4. **别名清理清单可动态化**：从 listAvailableOpenClawExtensionManifests()（:2563）反推有效 id 集合，stale 清单改为自动派生，消除手工维护病点（病点 2 的自解）。

### 块 8：工具装配链（2+8+1 闸 + prompt-build cap）

**链路事实**：agent-tools.ts 内工具过闸顺序：① toolsForMemoryFlush（memory-triggered compaction run 收窄为 read+append-only :937-948）→ ② filterToolsByMessageProvider（:951）→ ③ applyModelProviderToolPolicy（:955）→ ④ **applyToolPolicyPipeline（:979，核心闸）** → ⑤ applyDelegationCapability（swarm 委托：mergeAgentRingZeroTools + delegationCapability :1010-1013）→ ⑥ prompt-build 阶段 applyPromptBuildToolsAllow（attempt-prompt-support.ts:66：「already-built turn surface」再 ∩ 一次 hook caps，session.setActiveToolsByName 同步活性集 :121-123）。

**policy 管线 8 层**（tool-policy-pipeline.ts:58 buildDefaultToolPolicyPipelineSteps）：tools.profile → tools.byProvider.profile → tools.allow → tools.byProvider.allow → agents.\<id\>.tools.allow → byProvider → group → tools.toolsBySender；每层 stripPluginOnlyAllowlist + expandPolicyWithPluginGroups + filterToolsByPolicy + **auditToolPolicyFilter（before/after 审计事件 :223）**。对话场景另有 buildConversationToolPolicyPipelineSteps + ownerOnlyCoreToolPolicy（"gateway sender owner-only tools" :1001）+ includeRuntimeToolPolicy。MCP 侧：agent-bundle-mcp-tools.ts = 管理器门面（materializeBundleMcpToolsForRun 等 8 个导出，真实实现在 agent-bundle-mcp-materialize.ts）。

**屎山病点：**
1. **全工具集每轮过 2+8+1 层过滤全量重跑**：policy 管线的 pluginGroups 构建、工具分类（getPluginToolMeta）、allowlist 解析都在每 turn 重建（tool-policy-pipeline.ts:151-154）——工具越多每轮固定开销越大，且与工具 schema 字节一样随清单规模线性涨（配合块 7 缓存键）。
2. **toolsAllow cap 与 policy 是两段式**（:66 注释"Filtering ... while allowing a later prompt build to apply a different cap"）：T2 想注入/收窄工具需同时过 policy 层（config）与 prompt-hook 层（run 时），两个落点改一个不动另一个会让行为分裂。
3. **activeToolNames 每轮可能与 hook 不同步→ setActiveToolsByName 重设**（:121-123）：tool search 目录的活性集在 prompt 构建时跳变，弱网/重试轮可能反复切活性集合。

**可借鉴点：**
1. **auditToolPolicyFilter before/after 每层审计事件 = 工具链观测性现成**（tool-policy-pipeline.ts:223 + ToolPolicyFilterEvent 类型 :50）：哪层策略砍了哪个工具可查——T2 工具注入诊断（toolsAllow 生效没、被哪层挡住）第一手数据源，不用新造日志。
2. **memory-flush 按 run 类型收窄工具面 = 引擎已有先例**（:937-948）：isSimpleQuery 快路收窄到轻量工具集照此结构（run 类型 → 工具面），不是新概念。
3. **ownerOnlyCoreToolPolicy = 控制面工具按发送者隔离已是正式层**（:1001）：App 管理工具收敛可挂这层语义，已在 gateway 侧按 sender 判权。
4. **prompt-hook cap 每 turn 可变是设计内语义**（attempt-prompt-support.ts:61-65：allowed by later prompt build to apply a different cap）：同一会话不同 turn 给不同 toolsAllow 不需要结构改动——快路轮给窄 caps、复杂轮给全量，turn 级差异化直接可做。

### 块 7：agent-loop + 系统提示引擎侧（loop 事件面、前缀缓存 40 字段键）

**链路事实**：agent-core/packages/agent-core/src/agent-loop.ts 主循环（:291-548）：外层 while=true 收 follow-up、内层 while 处理工具调用与 steering 消息；事件面 **turn_start / message_start / message_end / turn_end / agent_end** 五事件 + AssistantMessageUpdateEvent（:57/:107 流式更新）。模型调用 streamAssistantResponse :543，**tools: context.tools 全量传 :566**。工具批执行后 executeToolCalls → preparedToolResults.prepareNextTurn（:480-504 每轮钩子可换模型/thinking level）→ steering 检查点（:311 开跑前 + :486 轮间）。

**前缀缓存（system-prompt.ts:145/:1192-1235）**：`stablePromptPrefixCache` = 进程内 LRU（cacheStablePromptPrefix :147-158，delete+set 触摸，pruneMapToMaxSize）；**key = hashStablePromptInput(SHA256 of 40+ 字段)**：workspaceDir/runtimeCwd/promptMode/**toolLines**/**toolSchemaDirectoryPrompt**/capabilityToolNames/…/**skillsPrompt**/**memorySection**/modelAliasLines/workspaceNotes/**contextFiles(稳定上下文文件)** 等——任一字段变 → 前缀全量重建。

**屎山病点：**
1. **缓存键含三大高变性输入**：memorySection（记忆追加即变）、skillsPrompt（技能块变化）、contextFiles（AGENTS.md 变化）——「稳定前缀」对这三样其实很脆：它们变了引擎重建是语义正确的，但同 Key 里还并着 tools/guidance 的稳定部分也一起重建；App 侧 9 桥段（块 2 病点 1）是纯无谓击穿，两者相加 = 多轮首 token 缓存收益两头失血。
2. **LRU 缓存进程内无持久**（:145-158）：引擎重启后首轮必 miss 重建整个前缀——配合块 2 病点 3（adapter lastSystemPromptBySession 内存态）双重建，首轮延迟双重放大。
3. **critical tool loop 第二次 = 终止整个 run 并注入失败消息**（:1710-1715 "This run is stopping now" + terminateRun → 注入 TOOL_LOOP_RECOVERY_TERMINATED_MESSAGE :462-478）：第一次恢复尝试（:1748）可能已烧多轮 token，恢复本身是工具死循环场景的 token 黑洞；且失败以普通消息形态呈现，UI 无特殊表情。
4. **user 消息重置 turnTainted、工具结果传播 taint**（:376/:437）：中断消息写回带 taint（:321-328）——绕圈状态机语义细，改事件流时易踩。

**可借鉴点：**
1. **锚点重申**：`tools: context.tools 全量传 :566`（与 t2-memory 一致）；前缀缓存机制存真（走查 #2 锚点）。
2. **prepareNextTurn 轮间钩子 = 引擎原生"轮间换模型/thinking"口子**（agent-loop.ts:480-504，nextTurnSnapshot.model/thinkingLevel/ reasoning 一并解析）——快路 isSimpleQuery 命中想在引擎侧切模型时，挂这个钩子即可，**不需要新结构**；App 侧换模型逻辑同理可对照此语义。
3. **steering 检查点 = 用户排队消息注入时序的引擎定义**（:311/:486 getSteeringAtCheckpoint + pendingMessages drain）：「用户打字时消息在 turn 边界注入而非打断」——App 端排队/打断 UX 应匹配此语义才能真正不冲突。
4. **五事件面 + update 流**（:331-341/:57/:107）：流式 UI 的更新粒度源头就在这层——adapter 消费的 handleAgentEvent 本质是这层事件的网关投影；做 thinking 流式展示（T6-1）时以 AssistantMessageUpdateEvent 为参照对齐更新节奏。

### 块 6：attempt 库（每回合装配 6 大段 + 11 个计时段）

**链路事实**：`runEmbeddedAgentEntry`（embedded-agent-runner/run-entry.ts:333）→ `runWithModelFallback`（候选链：每个 provider/model 候选先 `ensureSelectedAgentHarnessPlugin` 装 harness 插件 + contextEngineLogicalTurnLease.selectForHost 逐候选预检）→ `runEmbeddedAttempt`（run/attempt.ts:57，581 行状态机，**11 个 measureEmbeddedAgentPreparation 计时段包裹**）。一次 attempt 的装配顺序（全 awaited 串行）：
1. attempt.setup → 2. attempt.skills（prepareEmbeddedAttemptSkills：`restoreSkillEnv` 执行前设 env + skillsPrompt + skillsSnapshotForRun，:156-168）→ 3. attempt.tool-base（核心插件工具 + toolSearch 目录 + **sessions_yield 机制**：工具一调 onYield → `runAbortController.abort(SESSIONS_YIELD_ABORT_REASON)` 掀翻整条 run :201-208）→ 4. attempt.bootstrap → 5. attempt.bundle-tools（materializeBundleMcpToolsForRun / createBundleLspToolRuntime）→ 6. session-runtime → system-prompt-prepare → tool-catalog → transcript-lifecycle → prompt-build（attempt-prompt-build.ts:110/:478）→ execution-phase → finalize → session-settle → cleanups（Promise.allSettled 逐个跑 :564）。

**屎山病点：**
1. **每轮 attempt 全量重建装配，无短消息/连续消息豁免**：第 2 条与第 20 条消息付同样装配成本（skills env/工具基座/bundle MCP+LSP/系统提示全按 run 重建）；bootstrap+bundle-tools+system-prompt+prompt-build 是 async 串行。
2. **toolSearchCatalogRef 每轮 clear/re-apply**（attempt.ts:104-113 + toolSearchCatalogApplied 标志）：tool search 目录状态不跨轮存续——工具目录块被反复重建，deer-flow 想缓存「目录块」的直接障碍。
3. **sessions_yield 一击掀桌**（attempt.ts:201-208）：单个工具调用一次 abort 整条 run（runAbortController + abortSessionForYield 双杀），重语义在快速连续提问场景是误伤源。
4. **fallback 防重复可见答案的结构成本**（run-entry.ts:385-392：#113788 修复，committedSideEffect/readDeliveryEvidence 判断才允许 fallback）——语义正确但失败分类前 fallback 链已把候选 harness 全锁一遍（prepareCandidateChain 逐候选 selectForHost :399-444）。

**可借鉴点：**
1. **11 个 attempt.* 计时段 = 装配全流程逐段计时已内建**（attempt.setup/skills/tool-base/bootstrap/bundle-tools… 每段 measureEmbeddedAgentPreparation + prepStages.mark）——「每轮固定开销」无损归因的下一步就是开 diagnostics 读这 11 段各自 ms。
2. **skillsPrompt/skillsSnapshotForRun = run 前提一次、run 内共享**（attempt.ts:168 解构后传全 run）——L2-6 技能词典注入照此模型：开 run 前一次装配+run 内广播，不按消息重算。
3. **preparedHarnessRuntimes 三元组去重**（run-entry.ts:347-358：(provider, model, override) 只 prepare 一次）——「按键去重的装配缓存」模式可直接复制到技能/目录预载。
4. **settled-tool-finalization 特快通道 = 引擎内建"按 operation 跳装配"例证**（attempt-system-prompt-prepare.ts:64-74：收尾 resume 只带 host prompt，跳过 provider/plugin contributors + 环境上下文）——快路 isSimpleQuery 不是外挂旁路，引擎自身就有按 op 分流的原生结构可对照。

### 块 5：auto-reply 管线（一条消息的 14 段串行 await）

**链路事实**：入口 `getReplyFromConfig`（auto-reply/reply/get-reply.ts:307），消息进来后 **14 个 trace 段全部串行 await**（traceGetReplyPhase，:402）：resolve_acp_workspace_provisioning → ensure_workspace → stage_remote_media_pre_understanding（远端媒体网络预装 :557）→ resolve_session_preprocessing_state → apply_media_understanding（**utility 模型调用**，音频/图像理解 :585）→ apply_link_understanding → init_session_state（:630 → session.ts:446，SQLite 读写）→ capture_session_diff_baseline（**ensureSessionDiffBaseline 文件 diff 基线快照** :655）→ run_prepared_reply（:934 fast 尝试 / :1285 正式）→ runPreparedReply（get-reply-run.ts:23）→ prepareReplyRunContext → prepareReplyRunAdmission（admission.ts:60）→ executePreparedReplyRun（execute.ts:58）→ runReplyAgent（agent-runner-run.ts:65，queue/steer 判定）→ embedded runner。

**屎山病点：**
1. **14 段全 awaited = 2s 固定开销的直接解剖**：media/link understanding（utility 模型）、ensure_workspace、远端媒体预装、session diff baseline（文件扫描）全卡在首 token 前——「网关 2s 递归」不是单一成本而是这串 awaits 之壳。全部具备后台化/懒触发空间。
2. **run_prepared_reply 一条消息走两次判定**（:934 与 :1285 两个同名 phase）——fast-path 运行时在场时先试跑、失败/离场再走完整管线，成功路径也要付双判定。
3. **queue interrupt 模式杀旧 run + 兜底文案当回复**（get-reply-run-queue.ts:33-47）：interruptActiveRun() 打断后 refreshPreparedState 仍 active 时，直接回用户一句 "⚠️ Previous run is still shutting down" 文本当 reply——**用户会看到这句话作为正式回复**，这是 stop/首页打断后的一个隐藏体验坑。
4. **authority 指纹 mismatch → steer 静默变 queue**（agent-runner-run.ts:153-166）：会话改绑/换通道后新消息被静默排队不打断旧流，UI 无任何提示（对「敲新消息打断旧回复」的用户预期是暗雷）。

**可借鉴点：**
1. **引擎自带逐段计时段 = 2s 开销归因工具已存在**（14 个 reply.* span + traceGetReplyPhase 全 awaited 计时 + resolverTiming.logIfSlow/replyResolverTimingLog :387-401）——**打开 reply.profiler 即可拿到每段 ms，无需再猜 2s 从哪来**；这是块 5 最大价值，perf 基线的下一步就是开 profiler 抓真实分布。
2. **TypingSignaler**（agent-runner-run.ts:167 + typing-mode.js）——T1 引擎侧信号节奏控制器（按 typingMode/heartbeat 区分），App adapter 消费侧可抄同款节奏。
3. **turnAdoptionLifecycle + abort-signal 继承语义**（execute.ts:169-182）：room_event/网关生命周期继承父 abort、plain user_request **故意 detach**（避免父取消误杀合法的排队 turn）——后续快路/打断功能抄这套区分，别一刀切。
4. **session diff baseline 归属过滤**（ensureSessionDiffBaseline :655）——T3 会话写盘优化需知道这个后置 diff 环节存在（改了存储格式会连坐它）。

### 块 4：引擎网关（chat.send 准入链、per-client seq 广播、事件面）

**chat.send 真面目**：门面 = `handleDirectExternalChatSend`（chat-send-external-entry.ts:35，40 行薄壳）→ `handleChatSend`（chat-send-handler.ts），核心在 **`admitChatSend`（chat-send-admission.ts:55）**——这是一台"记账中枢"：一次 send 要过 sessions.patch 态 + 生命周期准入（beginSessionWorkAdmission）+ runId 幂等去重（PENDING_CHAT_SEND_DEDUPE_PREFIX）+ goal/replay 判定 + originatingRoute（**由 deliver 参数决定** :97-108）+ pending 过期 + trace 11 个属性。App 恒 deliver:false（块1 :5573）→ 路由走"external/无连接"路径，消息体靠订阅回流，不在 send 响应里——**双通道设计**。

**屎山病点：**
1. **双侧双计时**：客户端 chat.send timeoutMs 90s（adapter :5582）vs 服务端 resolveChatRunExpiresAtMs/chatSendTimeoutMs（admission :115-116）——两侧各有一个超时表，超时不收敛时是"客户端先杀还是服务端先结算"取决于实现，排障要同时看。
2. **慢客户端掉帧且消费 seq**（server-broadcast.ts:350-370）：`bufferedAmount > MAX_BUFFERED_BYTES` 时 dropIfSlow 直接丢帧并消耗 seq，注释明说"让 client 的 gap detector 看到丢失而非悄然变薄"——**但我们的 adapter 只有 runId+seq 去重（块1），没有 gap 检测** → 慢窗口下 UI 可能收到中间缺段的流而不自知。
3. **slow 处理双模式**：dropIfSlow ? 丢帧 : 关连接（:370 后 slow 分支）——哪个事件走哪种模式由广播调用方选择，错配会"关连接"大惩罚。

**可借鉴点：**
1. **runId 幂等 + replay receipt**（admission :106-117：`goalRetry.kind === 'replay' → respond(true, {..., replayed:true}, {cached:true})`）——重试不重算直接回 cached receipt；T3/T6 自研远程提交（§8.2 快路切引擎）照抄这语义：客户端幂等键 → 服务端 receipt 应答。
2. **gap detector 设计**（引擎为每个 client 分配独立 seq 且丢帧也消费）：给 adapter 补一个 seq 缺口检测（收到 seq 不连续 → 标记断流/补拉会话历史），成本低、防"中间缺段静默"——这是块 4 最值得落的一个小件。
3. **GATEWAY_EVENTS 事件面 15+ 种**（server-methods-list.ts:44-60：connect.challenge/agent/chat/chat.metadata.changed/ui.command/session.approval/session.message/session.observer/session.operation/session.sharing(.evidence)/session.suggestion/**session.typing**/session.tool/sessions.changed/controlUi.*/presence…）——**T1 打字指示器的 session.typing 通道再确认在事件面内**（sessions-suggestions.ts:518 上报 / server-broadcast.ts:99 广播），且 controlUi.sessionPullRequests 都上了事件面，说明引擎把「控制面事件」和「chat 事件」分开推——我们前端可抄这个分类消费。
4. **originatingRoute 由 deliver 决定**（:97-108）——快路/直连任务想跳过 admission 大管道时，deliver 语义就是现成的"旁路开关"切法参照（不是改协议，是按它的已在语义走）。

### 块 2：适配器系统提示/会话（App 侧如何注入系统提示、会话如何恢复）

**注入机制（与直觉相反的关键事实）**：App 适配器**不**走引擎的系统提示通道——`buildOutboundPrompt`（:5625）把系统提示用 `[NextWork system instructions]` 前缀包装后（buildSystemPromptPrefix :5825-5832）**拼进每轮外发消息文本**。注入条件（:5633-5642）：非空且 ≠ 上次（lastSystemPromptBySession :2401 内存 Map），即"仅首轮/变化时注入"✅（与走查结论一致）。

**屎山病点：**
1. **每轮消息固定带 9 个桥段，其中含可变段**（:5650-5690）：本地时间上下文（buildOpenClawLocalTimeContextPrompt，时间戳每轮变）+ 会话模型名 + 媒体引用 + 文件创建工具提示 + 最近图片桥 + 选中文本段 + browserAnnotation + 当前请求 + plan 模式提醒——**引擎侧前缀缓存（system-prompt.ts:145 稳定前缀 + CYMBoundary）缓存的是引擎自己的系统提示；App 把这些可变段拼进消息文本，等于每轮自己击穿「字节稳定前缀」**（deer-flow 把日期下沉为常驻静态消息正是为解决这个）。证据点：多轮首 token 的 20-30% 缓存收益可能被这 9 段吃掉。
2. **fetchSessionByKey 四层兜底**（:3934-4040）：channelSessionSync.resolve → `chat.history`（**10s 超时**）→ readFromTranscript → readFromDeletedTranscript——层层 fallback 反映"官方 chat.history 完整性不可信"；快路切引擎接上下文（§8.2）时，最坏要等 10s 超时再走转录兜底（隐藏等待）。
3. **lastSystemPromptBySession 是内存态**（:2401，:11745 注释"NOT clear，must persist across cleanup"）：进程重启即丢 → 重启后首条消息必全量重注入系统提示（首轮字节浪费，配合病点 1 放大第一轮延迟）。

**可借鉴点：**
1. **"内容 hash 没变就不重发"的 diff 语义**（:5636 `!== previousSystemPrompt`）——T2 目录先见方案直接套用：目录块哈希不变→不重发（App 侧已这么想，引擎侧一致）。
2. **桥段分区组装 + 排序策略**（sections 每段独立生成/独立开关）：把可变段（时间/选中文本）**移到最后**、稳定段（系统提示）固定在最头，App 侧自己就能最大化稳定前缀命中——**不动引擎即可兑现 deer-flow 冻结前缀思想的 App 版**。
3. **会话恢复四层兜底链 = 上下文迁移的现成实现**（fetchSessionByKey）——「快路聊一半切引擎接上」（§7.7 C-3 / §8.2）直接复用此链，不重造。

### 块 3：快路三件（proxy 无状态透传、router 纯路由、modelApi URL 工具）

**核心事实（快路可行性第一步证据）**：`coworkOpenAICompatProxy` 是**纯无状态透传电表箱**——上游模型由 `configureCoworkOpenAICompatProxy`（:3092）一次性配置，/v1/chat/completions 路由（:2549-2636）只做：注入 Bearer + copilot 伪装头（Copilot-Integration-Id/Editor-Version/Editor-Plugin-Version/Openai-Intent 4 个头 :2569-2573）→ fetch upstream → 401/403 时 provider 专属 refresher 自动换 token 重试一次（:2588-2620）→ SSE 流式 pipe 原样回。**没有任何 prompt/工具逻辑**——「换 upstreamConfig 就换了一个上游」，快路=改上游地址，不是改 proxy 内核。双协议已齐：/v1/chat/completions（:2549）+ /v1/messages（:2655）+ /v1/messages/count_tokens（:2431）+ copilot 双端点（:2460）。

**屎山病点：**
1. **proxy 透传口无时序/计时**（唯一日志 :2581 log 一行 upstream URL）——「快路 /v1/chat/completions 已可用、首 token 毫秒~秒级」（§8.1）**无从量化验证**：阶段 0 三场景测不到快路，做快路前要先给它加计时段。
2. **upstreamConfig 模块级单例 + 手动 configure + tokenRefreshers 注册表**（:139/:3092/:3096）——多上游（copilot/lobster/自家网关）切换无隔离，快路接自家网关时与现有链共用一个 config 全局。
3. **copilot 端点独立 token 生命周期**（:2456-2530 注释 "Copilot token lifecycle independent of upstreamConfig"）——两条 token 路径并存，快路实现时容易踩错路径。

**可借鉴点：**
1. **无状态透传 = 快路零改造内核**——isSimpleQuery 命中后"换一个 upstreamConfig + 一次 fetch"就行（§7.7 病根⑥ 复用 proxy 的结论在此有代码级确认），与 T2/引擎侧完全解耦。
2. **401/403 自动刷新重试一次 + 临时失败 503 语义化**（:2588-2620，含 "Login verification is temporarily unavailable"）——自研快路直连自家网关照抄这套错误语义（登录态过期/网关临时不可用分开表达）。
3. **getCoworkOpenAICompatProxyStatus/running/hasUpstream**（:3106-3112）——L2-1「输入框绑直连代理就绪」的**现成状态源**（配合 getCoworkOpenAICompatProxyBaseURL/token），不必新造轮子。
4. **router 只有 294 行且纯透传**（startSession :59/continueSession :71 / getCurrentEngine :24 / bindRuntimeEvents :42）——**isSimpleQuery 的唯一插入点就是 router 层**（start/continue 前判），结构上缝已留好。

## 救活屎山借鉴点总表（全部轮次完成后整理）

> 整夜 12 块 81 条发现 → 精选 18 条承接《落地方案问题总表.xlsx》（14 section：A 支撑 + ①-⑨ 九步链路 + XA/XB 横切 + Y 远期 + Z 备选）。每条 = 出处 + 问题/价值 + 落到任务。

| # | 发现 | 出处（引擎磁盘态，主仓标 [主]） | 问题/价值 | 落到任务 |
|---|---|---|---|---|
| 1 | **reply.* 14 段 + attempt.* 11 段计时段 = 2s 固定开销归因工具已内建**（开 reply.profiler 即得每段 ms，无需猜） | auto-reply/reply/get-reply.ts:402 / embedded-agent-runner/run/attempt.ts（11 个 measure） | 性能基线的下步诊断动作就是开 profiler 抓真实分布 | A-支撑 性能基线 / perf 问题清单 |
| 2 | **gap detector 小件**：引擎广播每 client 独立 seq、慢客户端丢帧也消费 seq「让 gap detector 可见」——App adapter 只有去重无缺口检测 | gateway/server-broadcast.ts:350-370 | 慢窗口下 UI 可能收到中间缺段而不自知 | ⑤ T5 回流去重补充 / ① 流完整性 |
| 3 | **runId 幂等 + replay receipt**（重试不重算直接回 cached receipt） | gateway/chat-send-admission.ts:106-117 | 自研远程提交/快路切引擎的幂等语义照抄 | ③⑥ T3/T6 / §8.2 快路切引擎 |
| 4 | **prepareNextTurn 轮间钩子 = 引擎原生换模型/thinking 口子**，不用新结构 | packages/agent-core/src/agent-loop.ts:480-504 | 快路 isSimpleQuery 命中切模型挂此钩子即达 | ⑥ 快路 / B-5 按需注入决策侧 |
| 5 | **按 operation 分流 = settled-tool-finalization 特快通道例证**（窄任务跳过装配段） | embedded-agent-runner/run/attempt-system-prompt-prepare.ts:64-74 | isSimpleQuery 快路不是外挂旁路，引擎原生有 op 分流结构可对照 | ⑥ 快路 / §7.7 病根⑥ |
| 6 | **prompt-hook toolsAllow 每 turn 可变 + auditToolPolicyFilter before/after 审计事件** = T2 工具注入诊断数据源 | agents/tool-policy-pipeline.ts:223 / attempt-prompt-support.ts:61-65 | 快路轮窄 caps、复杂轮全量，turn 级差异化直接可做 | ② T2 工具注入 / B-5 |
| 7 | **api.on(agent 事件) = 插件挂脚本正式协议面**：XA-04 记忆召回/AI 观察点全可挂，**无需 Fork 引擎** | extensions/active-memory/index.ts:240/:552 | 记忆召回参考实现 = active-memory 全链（recall-run.ts:142） | XA-04 记忆链 |
| 8 | **子代理预跑模式** = bounded 后台预生成的现成结构（临时会话+命名空间 key+cleanup） | extensions/active-memory/recall-run.ts:174-190 | warm-start 预装配/预生成直接套用 | Y 远期 / ⑨ 温启动 |
| 9 | **mutateConfigFile 增量 mutate 改配置**（多插件免互踩官方通道） | extensions/active-memory/index.ts:170-173 | 对照主仓 openclawConfigSync 全文件重写（字段覆盖风险） | A-支撑 配置同步 |
| 10 | **provider-auth-warm-cooperative-exit.patch（登录预热+合作退出）**——登录-引擎互动现成修法 | try 分支 scripts/patches/v2026.8.1/（23 patch 之一） | 即 [[login-config-restart-race]]（登录撞引擎重启 EPERM）参考 | ① 登录链路 / 验收单重点 |
| 11 | **升级三件套 try 分支自洽、dev 错配**：pin v2026.8.1 + 23 patches + v20260801StrongPatchValidators 在 try；dev pin 6.1 + vendor 8.1 重跑构建即坏 | try 分支 package.json / patches/ / apply-openclaw-patches.cjs:412 | 验收第一步：把 try 三件套合回 dev 或对齐 pin | Z 备选 / A 升级验收 |
| 12 | **extraDirs + watch 热刷新 = L2-6 免新建通道**；7 源加载优先级链 = 覆盖语义坐标 | skills/loading/workspace-skill-loader.ts:457-499 / [主] openclawConfigSync.ts:2520-2523 | 技能词典注入复用现有通道，先定覆盖关系 | XA-03 技能注入 L2-6 |
| 13 | **session.typing 事件面 + TypingSignaler**（引擎原生打字指示器，adapter 0 消费） | gateway/server-methods-list.ts:44-60 / reply/agent-runner-run.ts:167 | T1 少写一个 transformer，白捡原生通道 | ① T1 打字指示器 |
| 14 | **thinking 子系统已存在 + AssistantMessageUpdateEvent 更新流** = T6-1 从新建降级为接入 | [主] adapter:7745 / packages/agent-core/src/agent-loop.ts:57 | reasoning_content 接进现有 thinking 管线 | ⑥ T6-1 |
| 15 | **构建缓存三溯源（version+commit+patchHash）+ 补丁 reverse-check 双保险断言** = 可审计构建链 | [主] scripts/build-openclaw-runtime.sh:227-235 / apply-openclaw-patches.cjs:544-580 | 自研快路/直连产物照此记录；后续引擎改动套同审计 | A-支撑 构建链 / ⑧ |
| 16 | **8 层 policy 管线按层审计 + ownerOnly 发送者隔离层**（控制面工具按 sender 判权） | agents/tool-policy-pipeline.ts:58 / agent-tools.ts:1001 | 工具被哪层砍掉可查；管理工具收敛挂正式层 | ② T2 / A 工具治理 |
| 17 | **doctorContract（configRepair/stateMigrations）声明式"配置医生"** | extensions/active-memory/openclaw.plugin.json | 脏配置自动 repair，主仓配置同步仿照声明修复 | A-支撑 配置同步 |
| 18 | **fetchSessionByKey 四层兜底链 = 上下文迁移现成实现**（快路切引擎接上下文直接复用） | [主] openclawRuntimeAdapter.ts:3934-4040 | §7.7 C-3「聊一半切引擎接上」不重造 | ⑥ §7.7 C-3 / §8.2 |

**给落地方案的三个最高杠杆**：① #1 计时段先开（把 2s 从玄学变数据）② #11 升级验收先合 try 三件套（dev 重跑构建就坏）③ #7+#10 XA-04 记忆与登录竞态都有引擎现成参考（不改引擎、挂点已达）。