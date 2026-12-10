/**
 * Shared error classification rules for cowork API errors.
 * Used by both renderer (UI) and main process (IM replies).
 */

import { OpenClawGatewayFailureKind } from '../shared/openclawEngine/constants';
import { OpenClawTranscriptSafetyErrorCode } from '../shared/openclawTranscript/constants';

export const CoworkErrorI18nKey = {
  AuthInvalid: 'coworkErrorAuthInvalid',
  AuthMissing: 'coworkErrorAuthMissing',
  LobsterAILoginExpired: 'coworkErrorLobsterAILoginExpired',
  OAuthInvalid: 'coworkErrorOAuthInvalid',
  ModelAccessDenied: 'coworkErrorModelAccessDenied',
  /**
   * 账号拿不到所选模型（上游下架 / 未开通）。对用户来说行动建议与模型选择器
   * 下面那句红字完全相同 —— 「当前模型已不可用，请重新选择」，两者共用同一套
   * 文案，避免同一个模型问题在界面上出现两种说法（2026-09-22 用户要求统一）。
   */
  ModelUnavailable: 'coworkErrorModelUnavailable',
  QuotaExhausted: 'coworkErrorQuotaExhausted',
  FreeQuotaExhausted: 'coworkErrorFreeQuotaExhausted',
  InsufficientBalance: 'coworkErrorInsufficientBalance',
  /**
   * 余额**够别的、只是不够这一轮** —— 上游的 pre-deduction 拒绝：
   *
   *     HTTP 403: 预扣费额度失败, 用户剩余额度: ¥5.558049, 需要预扣费额度: ¥7.216267
   *
   * 和 InsufficientBalance 分开，是因为**该给用户的动作完全不同**：
   *  - InsufficientBalance（`用户额度不足, 剩余额度: ¥0.000000`）：账上真没钱，
   *    换哪个模型都跑不动，只能充值；
   *  - 本 key：账上还有 ¥5.56，只是这一轮按模型单价预算出的预扣要 ¥7.22。**换个
   *    消耗更低的模型立刻就能跑。**
   *
   * 2026-10-12 客户机实证（测试提的「关掉模型后报余额不足」）：同一个任务、同一段
   * 时间、一分钱没充，g-5.5（预扣 ¥7.216267）报这条 403，切到
   * deepseek-v4-pro-0813 当场跑通。测试的原话是「我当时这个模型是关闭的，你应该
   * 给我切换啊，你第一次咋没切换呢」—— 换成本 key 之前，它被下面 billing 规则里的
   * `预扣费` / `额度失败` 两个词抢答成 InsufficientBalance，于是
   * `isScheduledTaskModelUnavailableError` 判成「不是模型不可用」返回 false，
   * **自动换模型整条路失效**，用户被钉在「余额不足，请充值」上，而充值并不是唯一解。
   *
   * 判据是**两个金额的数值比较**：`剩余额度 < 需要预扣费额度` 才算本 key（见
   * isPreDeductionShortOfBalanceError）。余额为 0 时上游回的是同一句话，含义却完全
   * 不同 —— 那种仍归 InsufficientBalance；两个金额缺任何一个时也保守归它（信息不足
   * 就指去充值，比指去换一个同样跑不动的模型强）。**别把这条放宽成「认预扣费字样」**：
   * 余额 0.11 时，换成预扣 ¥3.9 的便宜档照样跑不动。
   *
   * ⚠️ 文案刻意不写「请充值」四个字就完事：本 key 的主线动作是**先换模型**，
   * 充值只是备选。见 renderer/main 两侧 i18n 的同名条目。
   */
  InsufficientBalanceForModelCost: 'coworkErrorInsufficientBalanceForModelCost',
  /**
   * 引擎把 NextWork 套餐 provider 的**接入凭证熔断**了（冷却窗口内请求在出门前被拒）。
   *
   * ⚠️ 名字**对齐上游**：有道 `ec08d9193`（2026-09-16，PR #2688）用的就是
   * `CoworkErrorI18nKey.ProviderCooldown`。保留同名是为了日后上游再动这个 key 时
   * 能直接对上号 —— 别改名（见 docs/定时任务-英文报错透出链路与上游对照-2026-09-24.md §1.2）。
   *
   * 现场（2026-10-10 客户诊断包 c4de398a，会话「…签字证明…有图片版」，账号余额
   * 54,435.71）：用户发「帮我制作一个关于具身智能机器人研学内容的ppt」，界面报
   * 「当前余额不足，请企业管理员充值后继续使用」。落库的 errorDetail 原文是
   *   `Inline API key for provider "lobsterai-server" is temporarily disabled after
   *    a provider auth/billing failure. Retry after about 297 minutes, or switch to
   *    a different auth profile/API key.`
   * —— 引擎说的是「这个 provider 的凭证被临时停用」，**整句话里没有一个字提到余
   * 额**，却被本文件 billing 规则里的裸词 `billing`（见 ERROR_RULES 的 billing 行）
   * 抢答成 InsufficientBalance，再被 resolveCoworkErrorCopy 换成企业版文案。用户
   * 照着「请管理员充值」去做永远修不好。上游对这条错误的定性就是本 key 的注释原话：
   * **「A persisted local cooldown is not a new provider billing/auth failure.」**
   *
   * 引擎侧机制（openclaw/src/agents/auth-profiles/usage.ts）：被判成 `billing` 的
   * 失败进入 disabled 车道，**首次即满额** `DEFAULT_BILLING_BACKOFF_HOURS = 5` 小时
   * （297 = 300 − 3，说明熔断记录在这轮请求前 3 分钟；errorCount 再涨会指数退避到
   * 上限 24 小时）；抛出点是 `assertInlineProviderApiKeyUsable`（fail closed）。
   * 我们的套餐 provider 用的是代理占位符 apiKey `'proxy-managed'`
   * （openclawConfigSync.ts:2943），必然命中引擎的 inline-key 判据。
   *
   * 为什么单独立一个 key、而不是并进 InsufficientBalance 或 ModelUnavailable：
   *  - 说「余额不足」是误报，会把人支去充值；
   *  - 说「模型不可用/请重新选择」也不对 —— 引擎已经给出了正确动作（等冷却、或
   *    换 auth profile/API key），并进那条会把「稍后会自动恢复」这层信息丢掉；
   *  - 错误条右侧那个「重试」按钮在这条错误上是**必然失败**的（冷却少则几分钟、
   *    多则 5~24 小时），文案必须让用户知道要去换模型而不是原地重试。
   *
   * ⚠️ 这条只治「文案说不清」。**治本在引擎侧**：把 `lobsterai-server` 加进
   * `isAuthCooldownBypassedForProvider`（openclaw/src/agents/auth-profiles/usage-state.ts）
   * —— 上游 `ec08d9193` 的补丁 `openclaw-lobsterai-provider-cooldown.patch` 就是干
   * 这个的，本仓目前**没抄**（2026-10-10 核对：patches 目录里没有该文件，引擎树里
   * 名单仍只有 openrouter / kilocode）。补上之后这条错误根本不会产生。
   *
   * 分钟数（297 这类）刻意不进文案：本表是「文本 → key」的纯映射，插值要改归类
   * 架构；原文仍在错误条的「技术详情」里可查。若日后要透出分钟数，落点是
   * openclawRuntimeAdapter 的 resolveOpenClawRuntimeError，不要在这里塞参数。
   */
  ProviderCooldown: 'coworkErrorProviderCooldown',
  RateLimit: 'coworkErrorRateLimit',
  ModelOverloaded: 'coworkErrorModelOverloaded',
  ModelResponseTimeout: 'coworkErrorModelResponseTimeout',
  NetworkError: 'coworkErrorNetworkError',
  ModelRequestFailed: 'coworkErrorModelRequestFailed',
  ServerError: 'coworkErrorServerError',
  TranscriptOversized: 'coworkErrorTranscriptOversized',
  /**
   * 引擎的 SQLite transcript 投影正在后台重建，这一轮读不到就绪的投影。
   *
   * 引擎原文（`SessionTranscriptProjectionUnavailableError`，
   * openclaw/src/config/sessions/session-transcript-projection-error.ts）：
   *   `Session transcript projection is rebuilding: <sessionId>`
   *
   * 它**不是**模型/额度/网络问题，也**不是**上下文溢出：引擎在
   * `withCurrentProjectionSnapshot()` 里 fail-fast，同时已经
   * `startSessionTranscriptIndexReconcile()` 排好了后台 reconcile，几秒内自愈。
   * 正确的用户动作只有「稍等重试」。
   *
   * 2026-10-29 线上现场（诊断包 c61c1563，13 页 PPT 逐页 2K 出图，会话 367 条）：
   * 两次完整触发链都是「mid-turn 预检判溢出 → 选 truncate_tool_results_only →
   * 持久化侧 truncatedCount=0（无事可做）→ early recovery 仍报 handled 并重试 →
   * 引擎没打 owned 标记 ⇒ dispatch 不等投影 ⇒ 抛这句」。原本这句在 ERROR_RULES
   * 里一条规则都认不出，落到兜底 ModelRequestFailed「模型请求失败…」，
   * 用户照着「检查模型配置 / 换模型」查完全是白费。
   *
   * ⚠️ 治本在引擎侧（那两处已同批修掉），这条只是**别再说错方向**。
   * 文案刻意不提「历史过大」：那句会把用户支去新建对话，而这里重试就能继续。
   */
  TranscriptProjectionRebuilding: 'coworkErrorTranscriptProjectionRebuilding',
  GatewayHeapOutOfMemory: 'coworkErrorGatewayHeapOutOfMemory',
  FileWriteFailed: 'coworkErrorFileWriteFailed',
  ContentFiltered: 'coworkErrorContentFiltered',
  MultimodalContentUnavailable: 'coworkErrorMultimodalContentUnavailable',
  ResourceUnavailable: 'coworkErrorResourceUnavailable',
  RequestParameterInvalid: 'coworkErrorRequestParameterInvalid',
  ModelParameterUnsupported: 'coworkErrorModelParameterUnsupported',
  ToolCallingUnsupported: 'coworkErrorToolCallingUnsupported',
  ApiModeUnsupported: 'coworkErrorApiModeUnsupported',
  ConversationContentInvalid: 'coworkErrorConversationContentInvalid',
  /**
   * 引擎「准备好的模型运行时」在这一轮中途被判为已被取代
   * （PreparedModelRuntimeOwnerNotPublishedError，见
   * openclaw/src/agents/prepared-model-runtime-lease.ts）：插件世代
   * （plugin generation）在准备模型期间被换掉 —— 配置同步、装/卸插件、引擎
   * 重载、以及**系统从睡眠唤醒后的 host-thaw 渠道重启**（1111 诊断包
   * 2e712cff 04:26 实锤：机器唤醒 27 秒内在跑轮被作废）都会触发，这一轮
   * 因此被拒绝。错误串本身不含成因证据，分类层无从分辨是哪种——文案只能
   * 把成因并列。属于可自愈的瞬时失败，**不是**用户的模型/额度/网络问题，
   * 所以不能落进 coworkErrorUnknown 那句「请检查模型配置」。
   */
  RuntimeReloaded: 'coworkErrorRuntimeReloaded',
  /**
   * 应用（gateway）重启打断了一个正在跑的定时任务（cron run）。引擎原文形如
   * `cron: job interrupted by gateway restart`。和 RuntimeReloaded 同类 ——
   * 可自愈的瞬时中断，**不是**用户的模型/额度/网络问题：重启后重跑即可。
   * 归到 coworkErrorModelRequestFailed 会把人支去查模型配置。
   */
  CronRunInterruptedByRestart: 'coworkErrorCronRunInterruptedByRestart',
  /**
   * 普通**对话**的一轮被应用退出 / 重启打断，没有跑完、也没有任何结果
   * （2026-12-01 测试现场，诊断包 4eab20b0「结合视频写朋友圈文案」，Win 测试机 1.2.1）。
   *
   * 与 CronRunInterruptedByRestart 是两回事：那条是**定时任务** run 的失败原文
   * （引擎 `cron: job interrupted by gateway restart`）的归类；这条不是任何引擎
   * 原文的归类 —— 它**只由主进程落库**（coworkStore.resetRunningSessions 的补标），
   * 不进 ERROR_RULES。引擎对这个形态什么都不会说：应用退出把网关进程一起带走，
   * 这一轮没有终态事件、没有 error、没有 final，对话里最后一条是 tool_use / thinking。
   *
   * 为什么必须补这条（现场链条）：模型 18:26:37 刚发出第一个工具调用，18:26:40 用户
   * 退出应用。退出流程 stopSession 把会话状态从 running 改成 idle；重开后
   * resetRunningSessions 只扫 `status='running'` 的会话 → 这一轮**永远扫不到**，
   * 一条中断标记都没有。渲染层 turn 头的判据是「不在流式 且 耗时 > 0 → 已完成」，
   * 于是界面写着「已完成 · 4m 27s」，而模型全程只被调了一次、一个字正文都没出。
   * 用户原话「任务没产出就完成了？」。
   *
   * ⚠️ 不要并进 CronRunInterruptedByRestart：那条文案说的是「本次定时任务运行
   * 失败」，普通对话轮顶着一顶定时任务的帽子是错话；两条 key 也分别喂给不同的
   * 集合（那条在 TERMINAL_RUN_ERROR_KEYS，见 coworkActiveError）。
   *
   * ⚠️ 不要放进渲染侧 SYSTEM_LEVEL_ERROR_KEYS / CONVERSATION_ONLY_ERROR_KEYS /
   * UNNAMED_CAUSE_ERROR_KEYS —— 进任何一个都会让错误条不弹、重试按钮没有
   *（判据见 hasNamedCause 首行与 resolveActiveCoworkError）。这一轮**没有任何东西
   * 会替用户补跑**（manuallyStoppedSessions 等全是进程内存，重启即空），重试是
   * 唯一出路，warning 必须弹。
   *
   * 不进 ERROR_RULES 的后果已评估：hasNamedCause 首行按落库的 errorKey 判定
   *（文案会漂移、key 不会），不需要原文规则。
   */
  TurnInterruptedByAppRestart: 'coworkErrorTurnInterruptedByAppRestart',
  /**
   * 普通对话轮跑满了客户端的硬上限（`agentTimeoutSeconds`，默认 3600s）被停掉
   * （2026-12-03 测试反馈，诊断包「docx 简述周五北京天气-超时无模型名」，Win 测试机
   * 1.2.1）。用户原话三连：「报错不是应该走 warning 组件么」「报错信息过长是啥玩野」
   * 「人家用户以为内容超长实际上一个也没输出」。
   *
   * 现场成因：模型一次请求发出后上游一直不回，而这条请求两段都没有超时保护
   * （引擎侧 timeoutMs 只在配置了代理策略时经 dispatcher 生效，现场 proxy=none；
   * 本机 token 代理转发上游的 fetch 没设超时），于是挂满 1 小时被硬上限掐掉。
   * **模型此前正常工作了 3 步（读 docx 技能、读教程、找天气技能），一步产出都没有。**
   *
   * 为什么必须新立一条、不能沿用旧做法：此前主进程把它落成一条
   * `type: 'assistant' + metadata.isTimeout` 的**普通助手消息**再广播 complete ——
   * 渲染侧没有任何地方认 isTimeout，于是它成了正文里一段文字，外面套着
   * 「已完成 · 1h 0m」：既没有红卡，warning 也不弹，读起来还像「输出太长被截断」。
   *
   * ⚠️ 不要并进 ModelResponseTimeout：那条是单次模型请求超时、语义是「点重试重新
   * 请求」；这条是整轮被硬上限停掉、可能已经跑了几分钟、应当「继续对话从中断处
   * 接着做」，两边的后续动作不同。
   *
   * ⚠️ 不要放进渲染侧 SYSTEM_LEVEL_ERROR_KEYS / CONVERSATION_ONLY_ERROR_KEYS /
   * UNNAMED_CAUSE_ERROR_KEYS —— 进任何一个 warning 都不弹（判据见 hasNamedCause
   * 首行与 resolveActiveCoworkError）。这一轮没有任何东西会替用户补跑，与
   * TurnInterruptedByAppRestart 同一口径：最新 → 上抬 warning，历史 → 消息流卡片。
   */
  TurnTimedOut: 'coworkErrorTurnTimedOut',
  /**
   * 定时任务这一轮**还没开始跑就被引擎的启动看门狗掐掉**（isolated agent 的准备
   * 阶段超时）。引擎原文是固定前缀，后面可带阶段名（与引擎
   * openclaw/src/cron/execution-error-constants.ts 的三个常量一字不差，改任何一侧
   * 都要同步另一侧）：
   *   - `cron: isolated agent setup timed out before runner start`
   *   - `cron: isolated agent run stalled before execution start`
   *   - `cron: isolated agent setup timed out before runner start (last phase: …)`
   *
   * 为什么必须单独立一条（2026-12-01 测试反馈，诊断包 钉钉私聊 e9832650，Win 测试机
   * 1.2.1）：这句话此前在 ERROR_RULES 里一条都不认 → `classifyErrorKey === null` →
   * surfaceCronRunFailureMessage 的兜底分叉把它改写成 Unknown「任务执行出错。可以点
   * 「重试」…」；渲染侧 hasNamedCause 首行读到 `errorKey=Unknown`（兜底档，不算
   * 「有原因」），消息里又没有 errorDetail（引擎原文只留在主进程日志）→ 整组判成
   * 「引擎说不出原因」→ **warning 不弹**；activeError 为空连带 suppressFailureActivity
   * 为假 → turn 底部那行「任务执行失败」照渲染。用户原话「为啥没有走 warning 报错，
   * 一下冒出来两个报错」——「不弹」与「两条」是同一个原因的两面。
   *
   * 成因与模型 / 额度 / 网络都无关：现场是应用冷启动（网关 160 秒才 ready，其中
   * legacy-state-migrations 单项 39.6 秒），ready 后 2 分钟用户手点「运行」，引擎正
   * 忙于启动尾段（`slow SQLite transaction hold` / `slow agent database open` /
   * `liveness heartbeat delayed overdue=23987ms`），isolated agent 60 秒没建起来。
   * **模型从未被调用**，稍后重跑即可。
   *
   * ⚠️ 不要图省事归到 EngineNotReady / ServiceRestart：那两个 key 在渲染侧的
   * SYSTEM_LEVEL_ERROR_KEYS 里 —— 归过去 warning 照样不弹，等于白修。这条是**已经把
   * 用户这一轮判死的终局**（run 结算为 error、CronJobService 无人接手自动重试），
   * 与 CronRunInterruptedByRestart / RuntimeReloaded 移出系统级集合同一口径：最新 →
   * 上抬 warning，历史 → 消息流卡片。
   *
   * 也不要并进 isSelfHealingCronRunError（挂起不落库）：引擎对这个形态的处理是
   * 「back off job without gateway restart」，没有任何东西会替用户立刻补跑这一轮。
   */
  CronSetupTimeout: 'coworkErrorCronSetupTimeout',
  /**
   * 定时任务**归属的数字员工已被删除**（2026-12-03 诊断包 e9832650，用户拍板）。
   *
   * 引擎原文固定形如 `cron job agent is unavailable: <agentId>`，三个出口：
   *   - `openclaw/src/cron/store/run-receipt-store.ts` 的 assertCronRunReceiptCurrent
   *     —— **运行前的准入检查**：任务归属的 agent 不在引擎配置里就拒绝，这一轮
   *     在调用模型之前就结束了（现场耗时 19ms）；
   *   - `openclaw/src/cron/service/ops-mutations.ts` 两处 —— 新建/修改任务时指定了
   *     不存在的执行员工。
   *
   * 现场：任务归属的数字员工前一天被删除，到点连败 4 次后触发了「自动更换模型
   * 重试」，第 5 次仍以同一句话失败 —— 换模型救不了，因为模型根本没被调用。
   *
   * 用户拍板的处置（数字员工有专门的人设、技能和操作指引，改派给普通对话会得到
   * 不同的结果）：**不换模型、不改派，报错说明原因，并把这个定时任务停掉**。
   * 停任务的动作在 CronJobService.maybeDisableJobForDeletedAgent，不在这里。
   *
   * 正则只认 `cron job agent is unavailable` 这个完整词组，与引擎三处出口逐字
   * 对齐；冒号后的 agentId 原样留给技术详情。
   */
  CronAgentDeleted: 'coworkErrorCronAgentDeleted',
  /**
   * 操作者在界面上把定时任务**停用**了，正在跑的那一轮因此在半途被引擎中止
   * （引擎原文 `Cron job disabled by operator.`）。
   *
   * 为什么必须单独立一条：引擎那句话里没有任何 ERROR_RULES 认得的词
   * （`disabled` / `operator` 全表都不存在），于是整条落到兜底 —— 用户看到的是
   * 「模型请求失败。可以点『重试』把这条消息再发一次」。可他刚刚**亲手**点了停用
   * 开关，模型和网络都没事，而「重试」这个动作更是没有对象（任务已经停了）。
   *
   * 现场（2026-10-10 客户诊断包 b5cf3031，会话「钉钉私聊」）：
   * 15:45:42.472 界面埋点 `lobsterai_scheduled_task_action` →
   * 15:45:42.531 `[ws] ⇄ res ✓ cron.update`(enabled:false) →
   * 15:45:42.513 正在跑的 run `fa5d5fe2` 的 compaction wait 被 abort →
   * 15:45:42.566 客户端把 `Cron job disabled by operator.` 归成「模型请求失败」
   * 落进会话（messages.jsonl seq=442）。
   *
   * ⚠️ 2026-10-12 起 cron 路径上**照常渲染**这条文案：markCronSessionFinished
   * 曾对这个 key 静默结算（不落错误消息、不置 error），当天被用户收回 —— 静默的
   * 后果是对话记录里一点痕迹都没有，而定时任务详情页 / 运行历史写着
   * 「任务已暂停，正在执行的本次运行已取消。」，同一个事件在界面上有了两种说法
   *（2026-10-12 用户对着暂停后的会话截图反馈）。现在它与其它 cron 失败走同一条
   * 路径，文案也与详情页同句（见三个 i18n 文件里这个 key 的兄弟条目
   * scheduledTasksRunCancelledJobPaused）。
   *
   * 别并进 CronRunInterruptedByRestart：那条是**必须立刻报出来**的终态（没有任何
   * 东西会替用户补跑，见该 key 与 isSelfHealingCronRunError 的注释），并进去会把
   * 「重启打断」和「用户亲手暂停」混成一件事 —— 两者的成因、用户该做什么都不同。
   */
  CronRunDisabledByOperator: 'coworkErrorCronRunDisabledByOperator',
  /**
   * 操作者把定时任务**删掉**（或直接取消某次运行），正在跑的那一轮被引擎中止。
   * 引擎有两条原文都落在这里（见 ERROR_RULES 里那条合并规则）：
   *   - `Cron job removed by operator.` —— 删除任务时取消在跑的 job
   *     （openclaw/src/cron/active-jobs.ts）；
   *   - `Cancelled by operator.` —— 取消运行的**默认兜底原因**，任何「中止在跑的
   *     run」动作没给出更具体的原因时都用它
   *     （openclaw/src/cron/service/active-run-cancellation.ts）。
   *
   * 与 CronRunDisabledByOperator 分开：那句说的是「任务被暂停，这一轮跟着没了」，
   * 这句说的是「这一轮被取消」—— 定时任务详情页 / 运行历史也是两句
   *（scheduledTasksRunCancelledJobPaused vs scheduledTasksRunCancelled），
   * 对话侧照抄，别合并成一句。
   *
   * 为什么必须有这条：这两句原文在 ERROR_RULES 里一个词都认不出来，整条落到
   * CoworkErrorI18nKey.Unknown 的「任务执行出错。可以点『重试』把这条消息再发一次」
   * —— 可这是用户自己删除/取消的动作，不是故障，而「重试」更是没有对象（那一轮
   * 已经不跑了）。2026-10-12 用户要求把定时任务详情页与对话记录两边的说法统一，
   * 连同上一支一起收（详情页那边由 scheduledTasks/utils.ts 的
   * CRON_JOB_REMOVED_BY_OPERATOR_RE 负责，两条链路认的是同一批原文）。
   *
   * 普通对话里也会出现 `Cancelled by operator.`（subagent 被 kill、exec 任务被取消
   * —— openclaw/src/agents/bash-tools.exec-task-tracking.ts）。那句话的语义在所有
   * 语境下都是「操作者主动中止了这一轮」，归到这里比落到「任务执行出错，请重试」
   * 准确：用户点的是停止，不是撞了故障。
   */
  CronRunCancelledByOperator: 'coworkErrorCronRunCancelledByOperator',
  /**
   * 定时任务**已经跑完并产出了正文**，只有最后一步「把结果投递到目标渠道」失败。
   * 引擎原文固定形如 `Unsupported channel: <channelId>`
   * （openclaw/src/infra/outbound/targets.ts 的 onMissingPlugin 与末尾兜底两个出口），
   * 2026-10-19 现场是 `Unsupported channel: dingtalk-connector`。
   *
   * 为什么必须单独立一条：这句话里没有任何 ERROR_RULES 认得的词（`unsupported` /
   * `channel` 全表都不存在），整条落到兜底 ModelRequestFailed → 用户读到「模型请求
   * 失败。可以点『重试』把这条消息再发一次」。可**模型和网络全部正常，正文也已经
   * 落进会话了** —— 用户看到的正是「任务明明跑完了，为什么还报错」。
   * 「重试」这个动作更没有对象：错误条那个重试走的是普通对话轮（continueSession），
   * 没有 job 上下文，引擎不会照 `delivery` 再投一次（同 CronRunDisabledByOperator
   * 附近对重试语义的说明）。
   *
   * 现场（2026-10-19 19:22 job 8ad028c5「每日发送英语口语对话」）：任务配着投递给
   * 钉钉（`delivery.mode=announce` + `channel=dingtalk-connector`），而该渠道插件当时
   * 没被启用（openclawConfigSync 按 im_config 里的实例开关写
   * `plugins.entries["dingtalk-connector"].enabled`）→ `resolveOutboundTarget` 拿不到
   * 已注册的 channel plugin → 抛这句。同一批还有 job 27822e75（科技早报）同因失败；
   * 三个 `delivery.mode=none` 的任务全部 `not-requested` 正常，判据是「有没有配投递」。
   *
   * ⚠️ 这条只治「文案说不清」。**治本在引擎侧**：投递失败不该把已经产出正文的 run
   * 标成 error —— run 与 delivery 是两件事（delivery-dispatch 的 failDeliveryTarget
   * 返回 `status:"error"`，才是错误条盖在一条完整成功回复下面的原因）。引擎代码本仓
   * 此轮不动。
   *
   * 2026-10-20 客户端再收一道：**光把文案说清还不够** —— 它照样被渲染成输入框上方
   * 那颗红条 + 「重试」，而用户读到的正文明明是完整的（现场原话：「这块是改坏了么？
   * 本地定时任务执行报错了？但是产出了一部分了」）。已把这个 key 加进
   * coworkActiveError 的 CONVERSATION_ONLY_ERROR_KEYS：不再上升为错误条，退回对话流
   * 的系统消息卡片（与 CronRateLimitExhausted 同构 —— 顶上那颗「重试」点下去重跑的是
   * 整个任务，渠道没启用就必然再撞一次）。会话 status 仍是 error，见那里的说明。
   */
  CronDeliveryTargetUnavailable: 'coworkErrorCronDeliveryTargetUnavailable',
  /**
   * 定时任务**这一轮压根没跑**：引擎在发起模型调用之前，先探活本地模型代理
   * （`http://127.0.0.1:47880/v1/models`，超时 2.5 秒），探不通就放弃这一轮。
   *
   * 引擎给的终态是 `status:"skipped"` **外加**一段完整原因（原文见 ERROR_RULES
   * 里这条规则），但 markCronSessionFinished 原先只认 `status === 'error'`，
   * 于是「跳过 + 带原因」掉进 completed 分支 —— 界面上「已完成」、会话里一个字
   * 都没有。2026-10-13 客户机实证：14:56:17 与 15:00:00 两批共 4 个任务全是这个
   * 形态（`CronHistorySync empty history`，界面 95ms「已完成」），用户原话
   * 「发送了好几个都没返回结果啊？这块啥情况」。
   *
   * ⚠️ 说「模型服务暂时无响应」而不是「模型服务不可用」：那次探活的失败原因写在
   * 引擎日志里 —— `timer delayed 12085ms, likely event-loop starvation`
   * （同一时刻 `lane=cron active=3`，三个定时任务并发），**代理本身是好的**，
   * 同一份日志里 47880 的 `POST /v1/chat/completions` 全程正常。照「不可用」去
   * 排查会指错方向；这条错误的成因是并发把事件循环堵住，探活的计时器跟着被推迟。
   */
  CronModelPreflightSkipped: 'coworkErrorCronModelPreflightSkipped',
  /**
   * 引擎「这一跑没有产出任何可见回复」的兜底模板（incomplete turn：
   * `Agent couldn't generate a response.` / `The agent run failed before
   * producing a reply.`）。刻意与 ModelRequestFailed 分开 —— 那条说的是
   * 「请求确实失败了，重试一次」，这条说的是「模型想完了但一个字没吐出来」，
   * 用户该做的是回复「继续」或把问题重发，**不是**去查模型配置。
   *
   * 2026-09-28 测试实证（会话 74922ea9）：assistant 只落了 2 个字符的思考流
   * （`isThinking:true, isStreaming:true`）就断了，15 秒后引擎判 incomplete turn，
   * 用户看到的却是「模型请求失败，请重试…」，照着「检查模型配置」查完全是白费。
   */
  ModelNoVisibleReply: 'coworkErrorModelNoVisibleReply',
  /**
   * 会话上下文溢出 —— 这一轮的 prompt 已经超出模型的上下文窗口，引擎的
   * **自动整理（auto-compaction）也没能救回来**。
   *
   * 为什么必须是独立 key，而不是并进 coworkErrorInputTooLong：两者的**动作相反**。
   * InputTooLong 那一族（HTTP 413 / payload too large / max_tokens）说的是「这次发
   * 出去的东西太大」，缩一缩再发就行；这条说的是「**这段对话本身**已经装不下」，
   * 用户手里没有任何可缩的东西 —— 正确出路只有新建对话（原样重发必然再撞同一堵墙，
   * 因为撑爆窗口的是历史，不是这一句）。
   *
   * 现场（2026-10-12 客户诊断包 698a3a45，会话「以我上传的素材为唯一数据来源…」，
   * 客户机 ZSKJ）：用户把 1MB 日志、5 万行 CSV/XLSX、5000 条 JSON 会话记录一股脑
   * 喂进同一个会话（445 条消息）。引擎 stderr 落的是
   *   `Auto-compaction failed (Context overflow: prompt too large for the model
   *    (precheck).)`，
   * chat.error 终态给出 `⚠️ Auto-compaction could not recover this turn. I kept this
   * conversation mapped to the current session. Please try again, use /compact, or
   * use /new to start a fresh session.`
   *
   * 这句话本表**一条规则都认不出**（`context.*length.*exceeded` / `payload.*too.*large`
   * 全不匹配），于是整条落到兜底 ModelRequestFailed —— 用户读到「模型请求失败。可以点
   * 「重试」…」，被支去重试/换模型，而这两个动作在这个场景下**必然失败**。
   * 更糟的是 hasNamedCause 判「引擎说不出原因」→ 输入框上方的错误条**根本不弹**
   * （日志三处留痕：`[Renderer][CoworkError] 错误条未弹（引擎未给出可识别原因）`），
   * 用户连一个提示都看不到。
   *
   * ⚠️ 与提问卡片的 `coworkContextOverflow*` 那族文案（outputLimitPrompt 里的
   * 「这次对话的内容已经很长了 / 压缩并继续 / 新建对话」）**不是一回事**：那族走的是
   * `stopReason=length` 的判据（isOutputLimitStopMessage），治的是「模型还有输出额度、
   * 只是写不完」；这条走 chat.error 终态，说的是「连整理都失败了」。名字相近，别合并。
   */
  ContextOverflow: 'coworkErrorContextOverflow',
  /*
   * ───────── 2026-10-12 补入：枚举此前漏收的 26 个**判词** key ─────────
   *
   * 起因（客户机会话 e3f78708，17:01 那轮定时任务）：引擎判明了原因、主进程也把
   * `请求的模型不存在或不可用。` 落进了库，界面上的错误条却整条不弹，日志只留一句
   *   `[Renderer][CoworkError] 错误条未弹（引擎未给出可识别原因）| filtered=1`
   *
   * 根因是**这个枚举自己就是不完整的**：它只有 34 个成员，而两份 i18n 表里各有
   * 56（渲染侧）/ 57（主进程）个 coworkError* 条目。coworkActiveError 的
   * isNamedCauseCopy 与 openclawRuntimeAdapter 的 resolveCoworkErrorKeyFromCopy
   * 都是**遍历本枚举**回答「这句话对应哪个 key」，于是落在枚举外的那些 key
   * 既不参与比对、也反查不到 —— 而 ModelNotFound / CouldNotProcessPdf /
   * GatewayDisconnected / InputTooLong **恰好全在漏掉的那一侧**。这也解释了为什么
   * 给 isNamedCauseCopy 加「前缀匹配」不解决问题：它们压根不在候选集合里。
   *
   * 下面这批**全是错误判词**（引擎或主进程会说给用户听的整句原因），补进来让上面
   * 两处遍历都覆盖到。⚠️ 唯独**不收** UI 标签与附带建议 —— 见紧随枚举之后的
   * COWORK_ERROR_UI_LABEL_KEYS，那里写了不收的原因（两字标签会前缀命中兜底文案）。
   * coworkErrorClassify.test.ts 会断言「两份表里每个 coworkError* key 要么在本
   * 枚举里、要么在白名单里」，防止日后再出现「表加了 key、枚举忘了加」。
   */
  CouldNotProcessPdf: 'coworkErrorCouldNotProcessPdf',
  EngineNotReady: 'coworkErrorEngineNotReady',
  EnterpriseInsufficientBalance: 'coworkErrorEnterpriseInsufficientBalance',
  EnterpriseInsufficientCredit: 'coworkErrorEnterpriseInsufficientCredit',
  GatewayDisconnected: 'coworkErrorGatewayDisconnected',
  /**
   * 网关 ws 客户端**连接超时**（2026-11-17 报障定案，诊断包 870cb238）：
   * 主进程 `OpenClaw gateway client connect timeout after 90000ms.` —— turn
   * 起跑段（pre-engine）网关慢启动窗口里 90s 握手失败，请求从未到达引擎。
   *
   * 与 GatewayDisconnected 的分工：那边认的是「已建立的连接断了」
   *（not connected / stopped / disconnected），这边是「从来就没连上」—— 网关
   * 正在冷启动（测试机上实测 5.5 分钟），稍后必然 ready。**形态瞬时、重试必解**
   * 的这一特性由主进程的起跑失败自动重试接管（main.ts 的
   * retryPreEngineFailureOnce），重试用尽才落这条错误 —— 落库时带本 key，
   * 渲染侧错误条（warning 组件）才弹得出来（2026-11-17 用户口径原话
   * 「要么成功，要么失败……失败显示warning组件」；此前这句原文谁都不认，
   * hasNamedCause 全假 → 错误条不弹，用户看到的就是「发了消息、没有任何
   * 返回」的空跑）。刻意**不进**渲染侧 SYSTEM_LEVEL_ERROR_KEYS —— 那个集合
   * 会把错误压回对话流不上抬 warning，与本次拍板相反。
   */
  GatewayConnectTimeout: 'coworkErrorGatewayConnectTimeout',
  GatewayDraining: 'coworkErrorGatewayDraining',
  ImageAttachmentTooLarge: 'coworkErrorImageAttachmentTooLarge',
  ImageInputNotSupported: 'coworkErrorImageInputNotSupported',
  InputTooLong: 'coworkErrorInputTooLong',
  MessageTooLarge: 'coworkErrorMessageTooLarge',
  ModelNotFound: 'coworkErrorModelNotFound',
  NextWorkLoginExpired: 'coworkErrorNextWorkLoginExpired',
  ServiceRestart: 'coworkErrorServiceRestart',
  SessionContinueFailed: 'coworkErrorSessionContinueFailed',
  SessionFileLocked: 'coworkErrorSessionFileLocked',
  SessionStartFailed: 'coworkErrorSessionStartFailed',
  ToolLoopBlocked: 'coworkErrorToolLoopBlocked',
  Unknown: 'coworkErrorUnknown',
  AgentMissing: 'coworkErrorAgentMissing',
  /**
   * 引擎拒收 chat.send：会话归属的 agent **不在引擎当前内存配置里**。引擎原文
   * 固定形如 `Agent "twin-…" no longer exists in configuration`（errorCode
   * INVALID_REQUEST，ws 日志 `⇄ res ✗ chat.send`）。
   *
   * 两种真实成因共用同一句原文，引擎侧无法区分：
   *   1. **配置未送达**（2026-11-09/11-10 两诊断包定案）：数字分身刚蒸馏完，
   *      app 侧 fallback 直写 openclaw.json 成功，但网关 watcher 没拾起、硬重启
   *      又被限速 —— 盘上有、内存无。这种**可自愈**：主进程 chat.send 恢复逻辑
   *      （openclawRuntimeAdapter 的 agent-missing 重投）会自动救回；救不回时
   *      重启应用即恢复。
   *   2. **真被删除**：agent 已删干净，app 库也没有了（那种走 AgentMissing 更准，
   *      但引擎原文相同，分类层分不出来 —— 由文案两可覆盖）。
   *
   * 为什么必须单独立一条：这句话里没有任何 ERROR_RULES 认得的词，此前整条落到
   * 兜底 ModelRequestFailed —— 界面说「模型请求失败。可以点『重试』…」，用户
   * 被支去查模型配置/网络（11-09 现场：用户重发三次全同错，日志留痕
   * `[CoworkError] 错误条未弹（引擎未给出可识别原因）`）。真实出路是「稍候重试
   * （等重投收敛）或重启应用」，与模型毫无关系。
   *
   * 判据取特征词组 `no longer exists in configuration`：这是引擎固定措辞，
   * 普通对话（用户输入、模型回复）不会出现，不存在抢答风险。刻意不带
   * `agent` 前缀约束：引擎若改主语（`Skill …` / cron 目标）语义同构。
   */
  AgentConfigMissing: 'coworkErrorAgentConfigMissing',
  EnterpriseCreditBatchesExpired: 'coworkErrorEnterpriseCreditBatchesExpired',
  EnterpriseMemberQuotaExhausted: 'coworkErrorEnterpriseMemberQuotaExhausted',
  EnterprisePoolExhausted: 'coworkErrorEnterprisePoolExhausted',
  ModelStreamEmptySseData: 'coworkErrorModelStreamEmptySseData',
  ModelStreamOnlyEmptySseData: 'coworkErrorModelStreamOnlyEmptySseData',
  OutputLimitNoSpace: 'coworkErrorOutputLimitNoSpace',
  OutputLimitReached: 'coworkErrorOutputLimitReached',
  OutputLimitReachedWithSettings: 'coworkErrorOutputLimitReachedWithSettings',
  /**
   * 一轮定时任务**从头到尾没回报过任何终态** —— 引擎既没给结果、也没给失败原文。
   *
   * 与 CronRunInterruptedByRestart 分开：那条是「引擎重启打断，稍后自动补跑」，有
   * 明确的失败原文可归类；这条是**连终态事件都没到**，客户端等满追踪窗口
   * （agentTimeoutSeconds 3600 + 宽限 60s）后只能判定这一轮丢了。
   *
   * 现场（2026-10-12 客户机，会话 da7f4b16「[定时] 查询北京天气」，21:35 那轮）：
   * 日志里有 `cron action=started`、任务提示词、`embedded run start`，之后再无任何
   * cron 终态。客户端 3660s 后把会话从「执行中」**静默**改回 completed —— 用户守了
   * 一个半小时，界面上既没有结果、也没有报错，连「执行中」都自己消失了。原话：
   * 「没有执行中也没有任何返回的正文结果，哪怕是报错也行阿？」
   * 落点在 openclawRuntimeAdapter 的 surfaceDroppedCronRunNotice。
   */
  CronRunNoResult: 'coworkErrorCronRunNoResult',
  /**
   * 定时任务这一轮**跑完了、引擎报 ok**，但同步回来的历史里一个字产出都没有。
   *
   * 与 CronRunNoResult 的分界是「跑没跑完」：那条连终态事件都没等到（客户端等满追踪
   * 窗口后补判）；这条**有**终态、引擎认为成功、客户端也已按成功结算成 completed ——
   * 只是产出是空的。所以两条不能合并：一条该说「没跑完」，这条该说「跑完了但没结果」。
   *
   * 现场（2026-10-15 用户报障，会话 d9d12f67，job 7a8de524「科技早报」）：
   *   11:08:27.582 [CronRunStatus] cron run finished … Status running -> completed.
   *   11:09:11.557 [CronHistorySync] empty history
   * 定时任务页写「已完成」，会话里没有正文。用户原话：「任务你说完成，应该有结果，
   * 但是现在没返回结果懂么？」（截图那行是「已完成 · 22s」，22 秒根本不够跑完这个任务）。
   *
   * 成因是**结算顺序**：finished 事件一到就立刻写 completed（markCronSessionFinished），
   * 而产出是延迟 CRON_DELIVERY_SYNC_DELAY_MS 之后从 gateway 拉历史才知道的 ——
   * 拉到空的时候状态已经落地，没人回头改。落点在 openclawRuntimeAdapter 的
   * settleCronRunWithoutOutput。
   */
  CronRunNoOutput: 'coworkErrorCronRunNoOutput',
  /**
   * 定时任务撞上**上游限流**，CronJobService 的自动重试额度已经用尽。
   *
   * 为什么必须单开一条而不是复用 coworkErrorRateLimit（2026-10-19 用户拍板）：
   * 限流那条文案（「访问流量太密集啦，短暂等待后重试，或者切换其他模型」）说的是
   * **单次失败**该怎么办；而额度用尽之后，客户端已经把能做的都做完了 —— 再让用户
   * 「短暂等待后重试」等于让他自己把那 3 次重试从头再撞一遍。所以这一条要说的是
   * 另一件事：**重试这条路到此为止，请换模型**。
   *
   * 用户口径原话：「先自动重试3次，失败再友好提示」，提示要「说清状况 + 建议换模型」。
   *
   * ⚠️ 为什么不换模型（与 coworkAutoFailover 那条 auto 链路的区别）：任务里钉的是
   * 用户**自己选的**模型，换掉它等于替用户改配置 —— 这条纪律在
   * cronJobService.maybeScheduleRateLimitRetry 的文件注释里有完整说明。所以出口只剩
   * 「把话说清楚，让用户自己决定换不换」。
   *
   * 落点在 openclawRuntimeAdapter 的 surfaceCronRateLimitRetriesExhausted，由
   * CronJobService 的重试额度用尽分支经 deps.onRateLimitRetriesExhausted 唤起。
   */
  CronRateLimitExhausted: 'coworkErrorCronRateLimitExhausted',
  /**
   * 定时任务一轮**超时**，CronJobService 的超时自动重试额度（3 次，同模型重跑）
   * 已经用尽（BUG-004，2026-11-03 用户拍板：「定时任务这块报错，自动重试3次，
   * 如果还是不行停止，并且记录报错内容」）。
   *
   * 与 CronRateLimitExhausted 同构（都是「客户端自己那条重试链路走完了 → 说清状况
   * + 给出路」）：超时那条的出路是「稍后手动重跑 / 更换模型」—— 不换模型是客户端
   * 的纪律（任务里钉的是用户自己选的模型），但**用户**可以自己换（超时也可能是
   * 模型当轮卡死，换个模型就是合理自救）。
   *
   * 「停止」只指本轮：任务不禁用、状态保持 error、报错原文在运行历史的技术详情
   * 里；下一个调度周期照常。落点 openclawRuntimeAdapter.surfaceCronTimeoutRetriesExhausted，
   * 由 CronJobService 的额度用尽分支经 deps.onTimeoutRetriesExhausted 唤起。
   */
  CronTimeoutRetriesExhausted: 'coworkErrorCronTimeoutRetriesExhausted',
  /**
   * [2026-11-16] 定时任务连续失败 3 次，App 侧切入 Auto 兜底（引擎侧
   * payload.model 清空、自动选模型；原模型记 kv 台账，成功即恢复）。
   *
   * 中性提示而非错误：各轮失败早由各自出口落过（状态/错误条/运行历史），
   * 这条只说「客户端接下来换自动选模型跑」——与 CronRateLimitExhausted 那
   * 条「说清状况」同构，但语义是「换了个办法在试」而不是「这条路走完了」。
   * 落点 openclawRuntimeAdapter.surfaceCronAutoFallbackEngaged，由
   * CronJobService 的介入分支经 deps.onAutoFallbackEngaged 唤起。
   *
   * [2026-11-24] 文案带 {count} 插值（实际介入次数，常为 4/5——轮询观察 +
   * 手动重试会把计数顶过 3；此前写死「3 次」与任务面板的 4/6 口径分裂）。
   */
  CronAutoFallbackEngaged: 'coworkErrorCronAutoFallbackEngaged',
  /**
   * [2026-11-24] Auto 兜底**恢复受阻**：任务在 Auto 阶段跑成了一轮，但原模型
   * 已确定不在引擎 allowlist（模型下架/渠道清退）——恢复只会复活「切 Auto →
   * 成功 → 恢复 → 秒拒」死循环，所以任务留在 Auto 继续跑，请用户重新选模型。
   * 告知而非错误：本轮是**成功**（Auto 轮扛着产出），用户该做的是改配置不是
   * 重试。台账标记保证只响一次。落点
   * openclawRuntimeAdapter.surfaceCronAutoFallbackModelUnavailable，由
   * CronJobService 的恢复受阻分支经 deps.onAutoFallbackRestoreBlocked 唤起。
   */
  CronAutoFallbackModelUnavailable: 'coworkErrorCronAutoFallbackModelUnavailable',
  /**
   * [2026-11-16] Auto 兜底也没救回来：连续失败 6 次（3 次原模型 + 3 次
   * Auto），任务开关已被拨到关闭（enabled=false，本体/配置/历史保留，可手动
   * 重开；重开 = 原模型从 1 重新数）。
   *
   * [2026-11-26 用户拍板] 这条**不再落进对话流**：它是状态转变的播报，不是报错；
   * 对话里只展示当轮真实失败（现场是余额不足）。原落点
   * openclawRuntimeAdapter.surfaceCronAutoFallbackExhausted 已删除；存量消息由
   * AssistantTurnBlock 按本 key 隐藏。key 与文案保留，用于识别历史消息。
   */
  CronAutoFallbackExhausted: 'coworkErrorCronAutoFallbackExhausted',
  /**
   * cron 无人值守 run **正常地什么都没说**（模型回了 NO_REPLY），会话里需要留一句说明。
   *
   * ⚠️ 这**不是错误**，是成功的一种形态 —— 与上面 CronRunNoOutput 那条的分界正在这里：
   * 那条是「跑完了但该有产出却没有」，让用户重跑；这条是「这一轮本来就没有要交付的
   * 东西」，重跑多少次都是同一个结果，所以文案**不能**出现「重新运行」。
   *
   * 为什么需要它（2026-10-16 客户机诊断包 `…-6bb38eed-20261016-181738.zip`，会话
   * 「[定时] 1」，job 11cdc30b，任务提示词是「你好」「hi」这类没有交付物的词）：
   *   1. 定时任务的无人值守前言明确允许「没有需要做的事，就只回复 NO_REPLY」；
   *   2. 模型照做（该包 6 条思考的尾巴全是 `So reply NO_REPLY.`）；
   *   3. 引擎的 silent-reply cleanup 把这一轮从 transcript 里抹掉 —— `chat.final` 不带
   *      正文，`chat.history` 也只剩 user 一条；
   *   4. 客户端按会话键认出这是无人值守 run，判成**静默完成**（openclawRuntimeAdapter
   *      `isUnattendedCronRunSessionKey` 那条出口，日志逐字
   *      `treated an empty unattended cron run as a silent completion`，那个包里 9 条，
   *      其中本会话独占 6 条 —— 同一出口在同一台机器上反复被走到，不是孤例）。
   *
   * 走完这条链，界面上剩下的只有绿勾「已完成 · 4s」和一个空的正文区 —— 与**真失败**
   * 在现场长得一模一样（结算状态与会话实际状态两条链各走各的，见
   * docs/2026-10-19-定时任务改动连锁问题汇总.md 第五节第 7 点）。2026-10-19 用户拍板
   * 「现在修，界面留痕」：静默仍然静默，但要把「为什么什么都没有」写出来。
   *
   * 落点在 openclawRuntimeAdapter 的 surfaceSilentCronCompletion。落的是 `type:'system'`
   * 且**只带 errorKey、不带 `metadata.error`** —— 这是刻意的：`isCoworkErrorBearingMessage`
   * 判据是 `type` +（`isError` 或 `metadata.error`），不看 errorKey，所以这条永远不会
   * 进错误组、错误条、失败计数，只会渲染成对话流里一条中性的提示条。
   */
  CronSilentCompletion: 'coworkErrorCronSilentCompletion',
  /**
   * 普通对话里那一轮「只承诺、不执行」，客户端的自动续写预算已经用尽 —— 补一条中性提示。
   *
   * 与 CronRateLimitExhausted **同构**（都是「客户端自己那条重试链路走完了 → 说清状况 +
   * 给出路」），但**这条压根不是错误**：现场（2026-10-22 会话 f64a3efe，50 页 PPT 长任务）
   * 引擎报的是 `isError=false` / `stopReason=stop`，会话里没有任何错误条 —— 模型把「规划」
   * 当成了交付，末跳零 tool call 就收了工（收尾原文「…由于时间关系，我先规划好，然后开始
   * 构建。…先解包蓝版。」），两次都靠用户自己发「继续」才推动。客户端已经自动续写了
   * 3 次（auto 态还会换模型再试），再让用户「稍后重试」等于让他把那 3 次从头再撞一遍 ——
   * 所以文案的落点是**换模型 / 稍后再发起**，与用户 2026-10-19 定下的口径一致
   *（原话「先自动重试3次，失败再友好提示」）。
   *
   * 落点在 openclawRuntimeAdapter 的 surfaceStalledTurnRetriesExhausted，由
   * maybeAutoRetryTurn 的 give-up 分支唤起 —— 只认 `stalledWithoutToolCall` 那条链路
   * **且真预算用尽**（total-budget / switch-not-allowed）；`retry-disabled` 那种被开关
   * 关掉的不发，COWORK_TURN_RECOVERY=0 必须能一键回退到「改了跟没改一样」。
   *
   * ⚠️ 只带 errorKey、**不带 `metadata.error`**（与 CronSilentCompletion 同构）：这样它
   * 永远不进错误组、错误条、失败计数，只渲染成对话流里一条中性的提示条。这一轮在引擎那边
   * 是**成功**的，把它渲染成红色待办会误导用户去点「重试」（那颗按钮重跑的是整个任务）。
   * 会话 status 同样**刻意不动**（理由同 CronRateLimitExhausted 那段）。
   */
  TurnRetriesExhausted: 'coworkErrorTurnRetriesExhausted',
  /**
   * 超时 / 突然断开这两类失败，**不落错误条，改落一条中性提示**（2026-10-22 用户拍板）。
   *
   * 用户原话：「这块友好提示不要出现点击重试，因为这个报错咱没展示 ask_user，是稍后再试，
   * 或更换其他模型」「应该是这种消息提示（＝ TurnRetriesExhausted 那条）懂么？但是里面
   * 文案不对」。
   *
   * 病灶：这两类失败原先落的是普通错误条 —— 右边挂着一颗「重试」按钮。可那颗按钮重发的是
   * **整轮**，而这两类的现场（诊断包 ac62432f：3,038,331 bytes 请求体，上游 nginx 120s
   * 网关超时）恰恰是「原样重发必然再撞」：引擎侧那三次 120.3s 的重试已经撞完了。用户看到
   * 「重试」二字会以为点一下就能好，实际只是把 3MB 再送一遍。
   *
   * 与 TurnRetriesExhausted **同构**：只带 errorKey、**不带 `metadata.error`** —— 于是不进
   * 错误组 / 错误条 / 失败计数，也不出现那颗按钮，只渲染成对话流里一条中性提示。
   *
   * ⚠️ 文案里**不许出现「重试」二字**（用户强调过两遍）：出路只写「稍后再试 / 更换其他模型」。
   * 判据与落点见 openclawRuntimeAdapter 的 FRIENDLY_NOTICE_KEY_BY_ERROR_KEY。
   */
  ModelResponseTimeoutNotice: 'coworkErrorModelResponseTimeoutNotice',
  /** 突然断开的中性提示，与 ModelResponseTimeoutNotice 成对（理由同那一条）。 */
  NetworkErrorNotice: 'coworkErrorNetworkErrorNotice',
  /**
   * 本轮的图带着几何问题交付（2026-11-26 会话 972c9313「退货流程泳道图」）：几何校验打回、
   * 同轮重画后仍有 severe 问题，重画预算用尽只能原样交付 —— 图上菱形压着节点、箭头停在
   * 空白处，原先界面上却是正常的「已完成」，用户看不出这张图需要重画。
   *
   * 中性告知（与 TurnRetriesExhausted 同构）：只带 errorKey、**不带 `metadata.error`**，
   * 不进错误组 / 错误条 / 失败计数，会话 status 也不动 —— 这一轮确实交付了图。
   * 落点在 openclawRuntimeAdapter 的 surfaceCanvasGeometryUnresolved。
   */
  CanvasGeometryUnresolvedNotice: 'coworkErrorCanvasGeometryUnresolvedNotice',
  /**
   * 引擎拒收了一条**没有 agent 归属**的会话 key。
   *
   * 引擎原文（客户机 2026-10-19 16:22:59 逐字）：
   *   `Multiple agents are configured, but session key "5e7e7ccc-…" has no explicit
   *    owner. Use an agent-prefixed session key or select an agent explicitly.`
   *
   * 为什么会发生：早期会话的 `cowork_sessions.claude_session_id` 里存的是**裸 uuid**
   * （不带 `agent:` 命名空间，该列是遗留列 —— 全库只有 2 条有值），发送时被当成引擎
   * sessionKey 原样透传。而客户端一律写 `agents.ownership = "explicit"`（见
   * openclawConfigSync），引擎对显式归属的配置**不给任何兜底**
   *（tryResolveRawLegacyDefaultAgentId 命中这个分支直接 return undefined），于是裸 key
   * 一律抛 AGENT_SELECTION_REQUIRED → 网关 INVALID_REQUEST。
   *
   * 后果是整轮在 1s 内失败、且**重试必然复现**（key 每轮都从同一列重建）。发送侧已由
   * resolveEngineSessionKey 归一（openclawChannelSessionSync），本条规则负责让界面把话
   * 说清楚、并露出重试入口 —— 在此之前这句话落进兜底档被判成「引擎说不出原因」，错误
   * 条整条不弹，用户只看到「模型请求失败。可以点「重试」…」却找不到那个按钮
   *（2026-10-19 用户报障原话：「这块报错提醒重试，结果没显示重试的组件」）。
   *
   * 与 ModelUnavailable 分开：那条要用户**换模型**，这条与模型无关，重发就行。
   */
  AgentSelectionRequired: 'coworkErrorAgentSelectionRequired',
  /**
   * 客户端主动中止了这一轮（「已自动停止：…」）—— 三种硬停共用这一个 key：
   *   - 本次对话的工具调用次数超过上限；
   *   - 连续工具调用失败（默认 12 条）；
   *   - 同一个工具调用被用完全相同的参数重复。
   *
   * 2026-12-09（Mac 测试机 1.2.4，会话 4cbe8ea8「调研一下今年春节旅游聚集地…」）：
   * 这三句原先以**普通 assistant 正文**落库，不带 `metadata.error` / `errorKey`，
   * 于是 `isCoworkErrorBearingMessage` 为假 —— 界面上只是一行文字，既不进输入框
   * 上方的 warning 组件，轮头也不按失败样式显示。用户口径（2026-12-07 起一贯）：
   * **只要是报错、是中断停止，都要走 warning 组件**。所以落库时带上 `error`（就是
   * 那句正文本身）与本 key，交给渲染层既有的「最新的报错上抬 warning」规则接管。
   *
   * ⚠️ 三句正文都带**运行时数字**（上限 / 失败条数 / 重复次数），没法用 i18n 整句
   * 替换，所以 `metadata.error` 存的是主进程拼好的原句；本 key 只用于结构化识别，
   * 两份 i18n 表里的同名条目是给「需要一句通用说法」的场合用的，不参与落库，
   * 也不参与 warning 标题的选取（2026-12-09 实测：三句硬停上 warning 的标题都是各自的
   * 原句）。条目文案刻意从「任务」写起、不与三句正文共用「已自动停止」这个开头，
   * 是为了不让它被卷进渲染层 `isNamedCauseCopy` 的前缀比对（那条比对认的是「这句话
   * 是不是我们自己给过的判词」）—— 这里是保守起见，不是实测到的故障。
   */
  TurnStoppedBySystem: 'coworkErrorTurnStoppedBySystem',
} as const;

/**
 * coworkError* 里**不是判词**的那几条 —— UI 标签（模型、技术详情、模型来源…）
 * 与附带的重复失败建议。
 *
 * 它们**刻意不进** `CoworkErrorI18nKey`：渲染侧 isNamedCauseCopy 对枚举成员做的是
 * 「去标点后一方是另一方的前缀即算同一句」的宽松比对（治两份文案表的跨进程漂移），
 * 而「模型」这种两字标签一旦参与，`模型请求失败。可以点「重试」…` 会被它前缀命中
 * —— 一条**引擎说不出原因**的兜底文案反被判成「有原因」，错误条乱弹。
 *
 * 导出是为了让测试能断言「两份 i18n 表里每个 coworkError* key 要么在枚举里、
 * 要么在这张白名单里」：新增文案时忘了登记，测试就会红，而不是像 2026-10-12
 * 这次一样静默失效三个月。
 */
export const COWORK_ERROR_UI_LABEL_KEYS: readonly string[] = [
  'coworkErrorModelLabel',
  'coworkErrorModelSourceCustomModel',
  // 2026-10-13：内置服务商（deepseek/智谱…）从「自定义模型」里分出来的独立标签，
  // 产生点 AssistantTurnBlock.buildErrorModelSourceLabel。新增 coworkError* 文案
  // 必须登记，否则下面那条同步测试会红。
  'coworkErrorModelSourceBuiltinProvider',
  'coworkErrorModelSourceNextWorkPlan',
  'coworkErrorTechnicalDetails',
  'coworkErrorRepeatedFailureHint',
];

export function isCoworkErrorI18nKey(value: string): value is string {
  return value.startsWith('coworkError')
    || Object.values(CoworkErrorI18nKey).includes(
      value as (typeof CoworkErrorI18nKey)[keyof typeof CoworkErrorI18nKey],
    );
}

const LOBSTERAI_QUOTA_EXHAUSTED_PATTERN =
  /\b4020[0-2]\b|(?:今日)?免费额度.*(用完|耗尽)|本月积分.*(用完|耗尽)|积分额度.*(用完|耗尽)|free.*quota.*(exhausted|used up|limit)|monthly.*credits?.*(exhausted|used up|limit)/i;

/**
 * 「余额/额度不足」这一族**持续性欠费**信号的宽判定 —— **只喂 token proxy 收集证据**
 * （经 `isLobsterAIQuotaExhaustedError`），刻意不并进上面那条
 * `LOBSTERAI_QUOTA_EXHAUSTED_PATTERN`：后者还挂在 ERROR_RULES 的 QuotaExhausted 规则上、
 * 且排在 billing 规则**之前**，并进去会把「用户额度不足」抢答成 QuotaExhausted，
 * 把这条 billing 规则里本来正确的 `/ (?:余额|额度)不足 /`（→ InsufficientBalance）
 * 永远压在下面。两条 pattern 分工：窄的是引擎/业务码口径，宽的是上游直回的欠费文案口径。
 *
 * 2026-09-26 客户机实证：NewAPI 对令牌额度用尽的返回是
 * `HTTP 403: 用户额度不足, 剩余额度: ¥0.000000` —— 窄 pattern 一个词都不认，代理层因此
 * 从不记证据，下游只能盲信引擎给的 `failoverReason: "auth"`，把欠费说成登录过期。
 *
 * ⚠️ 2026-10-19：`quota` 这一支**收窄到必须带 `user`**（`insufficient_user_quota` /
 * `insufficient user quota`），裸 `insufficient_quota` 不再算欠费。它是 **OpenAI 的
 * HTTP 429 错误类型**（`error.type = insufficient_quota`，正文就是那句 `You exceeded
 * your current quota, please check your plan and billing details`），说的是「上游渠道
 * 这一档的请求额度超了」，**不是「你的账户没钱」**。原先 `(?:user[_ ])?` 把 `user`
 * 写成可选，于是这条 429 被判成持续性欠费：对话侧说成「请企业管理员充值」（现场账号
 * 余额 34,166.53，后端也确认这条就该按 429 处理），定时任务侧还会被
 * isScheduledTaskModelUnavailableError 的「欠费优先」闸拦下，自动换模型整条路失效 ——
 * 用户实测手动指定模型就能跑通，正说明换模型这条路本来是通的。
 * `balance` / `credits` 两支保持原样，那才是真欠费口径（`insufficient_balance`、
 * `insufficient credits`）。
 */
const QUOTA_INSUFFICIENT_EVIDENCE_PATTERN =
  /(?:用户|账户|账号|企业)?(?:余额|额度|积分|配额)\s*(?:不足|已用尽|已耗尽)|insufficient[_ ]?(?:user[_ ])?(?:balance|credits?)|insufficient[_ ]?user[_ ]quota|(?:令牌|密钥|token|key)[^\n]{0,12}(?:额度|quota)[^\n]{0,12}(?:用尽|耗尽|不足)/i;

const MODEL_CAPACITY_OVERLOAD_PATTERN =
  /overloaded_error|\boverloaded\b|(?:selected\s+)?model\s+(?:is\s+)?at capacity|system capacity(?: limits?)?|(?:service|model).*(?:high demand|high load)|服务过载|当前负载过高|系统容量(?:不足|限制)?/i;

/**
 * 「预扣费额度失败，但账上还有钱」—— 上游 pre-deduction 拒绝里，余额不足以覆盖
 * **这一轮按模型单价预算出来的预扣额**那种：
 *
 *     HTTP 403: 预扣费额度失败, 用户剩余额度: ¥5.558049, 需要预扣费额度: ¥7.216267
 *
 * ⚠️ 判据是**两个金额的数值比较**（剩余 < 需要），不是「出现了预扣费字样」。上游对
 * **真的没钱**回的是同一段话术（既有用例 `预扣费额度失败，用户剩余额度：￥0.000000`
 * 即此形，另一条 `…￥0.117648，需要预扣费` 是余额非零但极小），认字样就会把「该充值」
 * 说成「该换模型」——而余额 0.11 时换成预扣 ¥3.9 的便宜档照样跑不动。
 *
 * 为什么单独写成函数、不进 ERROR_RULES：那张表是 `[RegExp, key]` 的纯正则映射，
 * 表达不了数值比较（`classifyErrorKey` 只做 `pattern.test()`）。所以这条判据由
 * classifyErrorKey 在遍历表之前前置调用，见那里的注释。
 *
 * 两个金额缺任何一个（上游只回余额、或文案被截断）→ 返回 false，落回 billing 规则的
 * InsufficientBalance，也就是「余额不足，请联系管理员充值」。**信息不足时保守指去充值**，
 * 比指去换一个同样跑不动的模型强。
 *
 * 金额与冒号半角（`¥` `:`）全角（`￥` `：`）都认，上游两种都发过。
 */
const PREDUCTION_AMOUNTS_RE =
  /预扣费额度失败[\s\S]{0,200}?剩余额度[:：]?\s*[¥￥]?\s*([\d.]+)[\s\S]{0,200}?需要预扣费额度[:：]?\s*[¥￥]?\s*([\d.]+)/;

/** 见上面 PREDUCTION_AMOUNTS_RE 的注释：上游预扣费拒绝，且余额够别的、只是不够这一轮。 */
export function isPreDeductionShortOfBalanceError(error: string): boolean {
  const match = PREDUCTION_AMOUNTS_RE.exec(error);
  if (!match) return false;
  const remaining = Number.parseFloat(match[1]);
  const required = Number.parseFloat(match[2]);
  if (!Number.isFinite(remaining) || !Number.isFinite(required)) return false;
  // 余额本身为 0：真的是没钱，换哪个模型都救不了。
  return remaining > 0 && remaining < required;
}

const API_KEY_PATTERN = String.raw`(?:api\s*key|api[_-]?key|apikey)`;
const OAUTH_TOKEN_PATTERN = String.raw`(?:oauth|access|refresh|bearer|id)[_ -]?token`;

/**
 * 「上游把这个模型的 endpoint 关了 / 模型已下线」的窄判据 —— 三种上游文案，
 * 一字不差地收。取证侧的完整背景见下方 isUpstreamEndpointClosedError 的注释。
 *   1. `InvalidEndpoint.ClosedEndpoint`（NewAPI 的 endpoint 关闭专用码）；
 *   2. `targeted an endpoint that is currently closed`（同族英文文案）；
 *   3. `The model <id> has been offline`（模型整体下线，2026-11-11 现场：
 *      诊断包 8d471d3d，定时任务「今日娱乐热搜」19:00 轮，上游
 *      model-api-test.maas.com.cn 对 glm-5.1 直回 400 + 这句判词；16:23 前同任务
 *      同模型还跑得通，19:00 起被下线。上一版 pattern 只认前两种，于是这条
 *      整链哑火：归类成 RequestParameterInvalid（界面说「请求内容异常」）、
 *      proxy 证据漏采（endpointClosed 恒 false）、定时任务换模型闸不认领、
 *      cronModelFallback 判 retry-current 拿死模型空转。）
 *
 * 除取证外，这个 pattern 也直接进 ERROR_RULES（→ ModelUnavailable，必须排在
 * RequestParameterInvalid 那条 schema 模板之前）：引擎直抛的文本里这条正则**永假**
 * （上游原文已被引擎 failover 层洗掉，只剩 `LLM request failed: provider rejected
 * the request schema or tool payload.`），所以挂进规则表不影响任何引擎来路；
 * 会命中的只有**追加了 proxy 判词**的文本 —— main 侧
 * annotateRunsWithEndpointClosed 在证据 TTL 内把判词补进 run.error，渲染层
 * classifyErrorKey 据此把「请求内容异常」翻成「当前模型已不可用」。
 *
 * 不进规则表的后果（2026-11-09 用户现场，诊断包 058d3126 第二版）：同一轮失败
 * 两句话打架 —— 任务详情弹窗读翻案后的会话消息（main 侧落库链过
 * resolveOpenClawRuntimeError），说「当前模型已不可用，请重新选择」；运行历史
 * 列表读 run.error（annotate 判词已追加上去，但 classify 认不出），说
 * 「请求内容异常，请重新发送或新建对话后重试」—— 与事实相反，重发必然再撞
 * 同一个 400。同族的 content inspection 判词有 `DataInspectionFailed` 宽规则
 * 可认，endpoint closed 这条当时漏了。
 */
const ENDPOINT_CLOSED_PATTERN =
  /InvalidEndpoint\.ClosedEndpoint|targeted an endpoint that is currently closed|The model \S+ has been offline/i;
/**
 * 「本机侧」网络失败的码，命中处见下面 ERROR_RULES 的 NetworkError 行。
 *
 * `ERR_INTERNET_DISCONNECTED` / `ERR_NETWORK_CHANGED` 是 2026-10-19 补的，来路是
 * proxy 出口 —— openclawTokenProxy 现在会把 Chromium 的原始码抄进 message 尾巴
 * （原先只放进结构化的 `code` 字段，而引擎不透传它，见那里的注释）。这两个码是
 * 「机器刚从睡眠醒来、网卡还没回来」的典型表现，而本仓最容易撞上的场景正是
 * **唤醒窗口撞上定时任务**。
 *
 * 补之前，同一次失败在客户端只剩一个裸 `502` 可判 → 落进下面的 `\b50[023]\b`
 * → 说成「服务端出现错误，请稍后重试。」，把用户和对接方一起送去查后端；后端
 * 翻完消费记录才发现那个时段一笔请求都没有（2026-10-19 客户诊断包 992153c9，
 * 为此来回查了两轮）。
 *
 * `ERR_NAME_NOT_RESOLVED` 是 2026-10-28 补的（诊断包 b2b0956d，断网测试现场）。
 * 它是**整机断网 / DNS 不可用**时 Chromium 最先吐的那个码，比
 * `ERR_INTERNET_DISCONNECTED` 更常出现 —— 网卡还在、只是解析不出去，就是它。
 * 10-19 那次补了 INTERNET_DISCONNECTED / NETWORK_CHANGED 却漏了这一个，于是同一类
 * 失败换了个码就重新掉进下面那条 `\b50[023]\b`：
 *
 *   proxy 原文 `HTTP 503: Token proxy upstream error: ERR_NAME_NOT_RESOLVED`
 *   → 补之前 classifyErrorKey = coworkErrorServerError（「服务端出现错误」）
 *   → 补之后 classifyErrorKey = coworkErrorNetworkError（「连接中断」）
 *
 * 两句话差的不是措辞，是**排查方向**：断网现场被说成服务端错误，用户和对接方会一起
 * 去查后端，而那个时段后端一笔请求都没收到（10-19 已经为同一形态踩过一轮，见上）。
 * ⚠️ 加码之前先看这里有没有对应的单测：这条码在 proxy 的
 * `TRANSIENT_UPSTREAM_CONNECT_ERROR_CODES` 里也有，两处口径必须一致。
 */
const UNAVAILABLE_NETWORK_CODE_PATTERN = String.raw`(?:ECONNREFUSED|ECONNRESET|ECONNABORTED|ENOTFOUND|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|EAI_AGAIN|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_NETWORK_CHANGED|UND_ERR_[A-Z_]+)`;

/**
 * 上面那张码表里**能自证「这条路本身不通」**的一小撮（2026-10-28 加）。
 *
 * 用途只有一个：断网闸门（`coworkTurnRecovery.isOfflineNetworkFailure`）与错误文案
 * 优先级（`openclawRuntimeAdapter.classifyOpenClawSafeRuntimeErrorMetadata`）要挑出
 * 「重试必同败」的失败。**它不参与 `classifyErrorKey` 的归类** —— 归类仍用上面那张
 * 宽表（`ECONNREFUSED` 之类也该说「连接中断」，只是不该据此判死重试）。
 *
 * 为什么这七个能自证、而 `ECONNREFUSED / ECONNRESET / ETIMEDOUT / UND_ERR_*` 不能：
 *
 *   本组全是**解析 / 链路可达性**层面的失败 —— 名字都解析不出来（
 *   `ERR_NAME_NOT_RESOLVED` / `ENOTFOUND` / `EAI_AGAIN`）、网卡级就没有链路
 *   （`ERR_INTERNET_DISCONNECTED` / `ERR_NETWORK_CHANGED`）、或者路由到不了对端
 *   （`ENETUNREACH` / `EHOSTUNREACH` / `ERR_ADDRESS_UNREACHABLE`）。这三类要么由
 *   **本机**决定（DNS 配置 / 网卡状态），要么由**整条路由**决定，跟「选哪个模型」
 *   「重发第几次」无关：proxy 的 upstreamUrl 全来自同一个 `apiUrl` 域名
 *   （见 openclawTokenProxy 的 isNewAPI 分支），换模型解析的仍是同一个域名。
 *
 *   而 `ECONNREFUSED` / `ECONNRESET` / `ETIMEDOUT` / `UND_ERR_*` 说的是「连上了、
 *   然后出问题」—— 对端进程没起来、连接被重置、握手超时，这三种既可能是本机网络，
 *   也可能是**上游那台机器自己挂了 / 正在重启**。后者重试是有效的（本仓 1009 那次
 *   `503 无可用渠道` 就是这么自愈的），所以它们只归类文案、不当判死依据。
 *
 * ⚠️ 与 proxy 的 `TRANSIENT_UPSTREAM_CONNECT_ERROR_CODES` **不是同一个集合、也不该
 * 合并**：那张表回答「这个连接错误值不值得在 proxy 层立刻重发一次」（宽，含
 * ECONNREFUSED），本表回答「这条路是不是确定不通」（窄）。改任一张前先看这里的理由。
 */
const DETERMINISTIC_LINK_FAILURE_CODE_PATTERN = String.raw`(?:ERR_NAME_NOT_RESOLVED|ENOTFOUND|EAI_AGAIN|ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ENETUNREACH|EHOSTUNREACH|ERR_ADDRESS_UNREACHABLE)`;

const DETERMINISTIC_LINK_FAILURE_CODE_RE = new RegExp(DETERMINISTIC_LINK_FAILURE_CODE_PATTERN, 'i');

/**
 * 这段文本里有没有「确定不通」的链路码（见上面那张表的注释）。
 *
 * 调用方用它做**判死依据**（不再重试 / 不再换模型），所以它只认本机或整条路由
 * 决定的那几个码，任何「可能是上游自己挂了」的码都不在此列。
 */
export function isDeterministicLinkFailureCode(text: string | null | undefined): boolean {
  if (!text) return false;
  return DETERMINISTIC_LINK_FAILURE_CODE_RE.test(text);
}

const ERROR_RULES: Array<[RegExp, string]> = [
  // 定时任务「这一轮压根没跑」（引擎的本地模型代理 preflight 失败）。
  //
  // 引擎原文（客户机 2026-10-13 15:00:00.732 逐字）：
  //   `This automation uses lobsterai-server/kimi-k2.5 but the local provider
  //    preflight failed at http://127.0.0.1:47880/v1. The candidate is unavailable
  //    for this run; OpenClaw will retry its provider preflight on a later
  //    scheduled run. Last error: Local provider preflight exceeded its configured
  //    2500ms deadline | request timed out`
  //
  // **必须排在本表最前**：这段文本里有 `unavailable`、`timed out`、`Retry` 三族词，
  // 越靠后的宽规则（限流 / 模型不可用 / 网关无响应）越可能抢答，而它们给的动作全
  // 不对 —— 这是「本轮跳过、下次调度自动重试」，用户不需要换模型也不需要重发。
  //
  // 判据取特征词组而非整句：引擎会改措辞（`Agent cron job uses ...` 是它的旧形），
  // 两个分支各认一头。`local provider preflight` 是这条错误的固定主语，普通对话里
  // 不会出现（用户输入、模型回复都不带这种词），不存在抢答真失败的风险。
  [
    /local\s+provider\s+preflight|provider\s+preflight\s+failed/i,
    CoworkErrorI18nKey.CronModelPreflightSkipped,
  ],
  // 引擎 tool-loop recovery 终止判词（agent-loop.ts 的
  // TOOL_LOOP_RECOVERY_TERMINATED_MESSAGE 逐字）：
  //   `The engine stopped this run because tool-loop recovery encountered
  //    another critical loop. No blocked tool action was executed.`
  //
  // **必须排在宽规则之前**：这句话里没有任何失败语义词（timeout / rate limit /
  // unavailable 全没有），整条落到兜底 ModelRequestFailed —— 界面于是说「模型请求
  // 失败。可以点「重试」…」，与事实完全相反：模型没失败，是它**把同一个工具连调
  // 20+ 次同结果**、被引擎的 critical loop 刹车终止（2026-11-04 客户机，学习总结
  // 71b61898，job 2306c101：kimi-k2.6 连续 exec 218 次，`identical outcomes 20
  // times` 拦截后 tool-loop recovery 再撞一次终止 run）。
  //
  // 判据取特征词组 `tool-loop recovery encountered another critical loop`
  // 而非整句：这是引擎的固定措辞（与客户端 OPENCLAW_TOOL_LOOP_RECOVERY_TERMINATED
  // 提示同源），普通对话文本不会出现。注意 cron 落库链拿到的 error 字段已被引擎
  // 洗成 GENERIC `LLM request failed.`（判词只在转录 assistant 消息里）——那条路
  // 的归类兜底在 openclawRuntimeAdapter 的 surfaceCronRunFailureMessage（读转录
  // 尾部判词 assistant），本条规则负责**任何手里拿到判词原文的链路**（chat 流、
  // 历史回放、未来的引擎版本若不再洗 error）。
  [
    /tool-loop\s+recovery\s+encountered\s+another\s+critical\s+loop/i,
    CoworkErrorI18nKey.ToolLoopBlocked,
  ],
  // 引擎的「凭证被熔断」提示。**必须排在 billing 宽规则之前**（2026-10-10 加；
  // 2026-10-13 在表首插入了上面那条 preflight 规则，它不再是第一位，但本条要避开
  // 的对手没变 —— 下面 billing 规则里的裸词 `billing`）。
  //
  // 现场（诊断包 c4de398a）：`Inline API key for provider "lobsterai-server" is
  // temporarily disabled after a provider auth/billing failure. Retry after about
  // 297 minutes, or switch to a different auth profile/API key.`
  //
  // 为什么必须最前：这句话里的 `auth/billing failure` 会被下面 billing 规则里那个
  // **裸词 `billing`** 命中（见 ERROR_RULES 的 billing 行），于是「凭证被临时停用」
  // 被说成「余额不足，请企业管理员充值后继续使用」——用户账号里明明有钱。排在第一位
  // 就不给那条宽规则抢答的机会。
  //
  // 为什么不并进上面的 OAuth 规则：`auth profile/API key` 这些词不会命中 OAuth 的
  // 正则（它认的是 oauth/refresh/token expired 那一族），而且这两件事该给用户的
  // 动作完全不同 —— OAuth 失效要重新授权，凭证熔断只能等冷却或换模型。
  //
  // 判据取的是**特征词组**而非整句：上游改措辞（`billing/auth`、句首大小写）也认
  // 得出来；`switch to a different auth profile` 是这条错误的固定尾句，作为第二条
  // 分支兜底。两条都不含任何余额/额度字样，不存在把真欠费抢过来的风险。
  [
    /temporarily\s+disabled\s+after\s+a\s+provider\s+(?:auth\/billing|billing\/auth)\s+failure|switch\s+to\s+a\s+different\s+auth\s+profile/i,
    CoworkErrorI18nKey.ProviderCooldown,
  ],
  // 引擎拒收「没有 agent 归属的会话 key」—— 多 agent 机器上那些还是裸 uuid 的老会话。
  //
  // 现场（客户机 2026-10-19 16:22:59 网关逐字）：
  //   `Multiple agents are configured, but session key "5e7e7ccc-…" has no explicit
  //    owner. Use an agent-prefixed session key or select an agent explicitly.`
  //
  // 这是一类**容易不显眼**的错误：客户端一律把 agents.ownership 写成 "explicit"，
  // 而引擎对显式归属的配置不给 sessionKey 任何兜底，于是任何不带 agent 命名空间的
  // key 都会撞上它。发送侧已在 resolveEngineSessionKey 归一形态（见
  // openclawChannelSessionSync），这里只负责让界面认得出这句话 —— 认不出它就落进
  // 兜底档被判成「引擎说不出原因」，错误条整条不弹，用户看到「可以点「重试」」却
  // 找不到按钮（2026-10-19 用户报障原话：「这块报错提醒重试，结果没显示重试的组件」）。
  //
  // 判据取特征词组而非整句：`no explicit owner` 与 `agent-prefixed session key` 是这条
  // 错误的固定措辞，普通对话（用户输入、模型回复）不会出现，不存在抢答风险。句中的
  // `session key` 也不会命中上面那条 API_KEY_PATTERN（它只认 api key）。
  [
    /no\s+explicit\s+owner|agent-prefixed\s+session\s+key|select\s+an\s+agent\s+explicitly/i,
    CoworkErrorI18nKey.AgentSelectionRequired,
  ],
  // 引擎拒收「会话归属的 agent 不在当前配置里」（chat.send INVALID_REQUEST）：
  //   `Agent "twin-70f40262-…" no longer exists in configuration`
  //
  // **必须排在宽规则之前**（2026-11-10 加）：这句里没有失败语义词，落到兜底
  // ModelRequestFailed 后界面说「模型请求失败」，而真实成因是「分身配置没送达
  // 引擎内存」（11-09/11-10 两诊断包：fallback 写盘成功但 watcher 没拾起，重投
  // 或重启即恢复）或「分身已删」。判据 `no longer exists in configuration` 是
  // 引擎固定措辞，普通对话不会出现，无抢答风险。详见枚举里 AgentConfigMissing
  // 的注释（两种成因两可的口径写在那里）。
  [
    /no\s+longer\s+exists\s+in\s+configuration/i,
    CoworkErrorI18nKey.AgentConfigMissing,
  ],
  // OAuth / token refresh failures. Must precede generic auth handling.
  [new RegExp(`oauth.*(invalid|expired|failed|error|scope|token|callback|authorization|not completed)|auth[_ ]refresh|refresh[_ ]timeout|callback[_ ](timeout|validation)|${OAUTH_TOKEN_PATTERN}.*(expired|invalid)|invalid.*${OAUTH_TOKEN_PATTERN}|\\btoken\\b(?:\\s+has)?\\s+expired|\\binvalid\\s+token\\b|authorization method`, 'i'), CoworkErrorI18nKey.OAuthInvalid],
  // 欠费优先于「权限」与「限流」（2026-09-27）。`forbidden` / `access denied` 这类
  // 泛词规则排在下面，会把「403 Forbidden: 余额不足」这种夹带权限字样的欠费文本抢答成
  // ModelAccessDenied —— 用户被告知"没权限"，实际该充值；定时任务侧还会据此触发
  // 「自动换个模型重跑」，而换哪个都没钱。这里前置的是**欠费证据的窄判定**
  // （QUOTA_INSUFFICIENT_EVIDENCE_PATTERN，与 token proxy 收集证据用的是同一条）。
  //
  // 刻意不整条前移下面的 billing 规则：那条含 `billing`、`\b402\b`、`quota[_ ]exceeded`
  // 等宽词，前移会把 `RESOURCE_EXHAUSTED: quota exceeded` 从「限流」抢成「欠费」
  // （见 rate-limit 规则上方的注释，那是刻意的既有语义）。
  [QUOTA_INSUFFICIENT_EVIDENCE_PATTERN, CoworkErrorI18nKey.InsufficientBalance],
  // Provider/model permission errors. Must precede generic auth handling.
  [/无权访问|没有权限|access denied|access.*forbidden|forbidden|permission denied|auth[_ ]scope/i, CoworkErrorI18nKey.ModelAccessDenied],
  // `model not allowed: <provider>/<model>` 是引擎对「这个账号拿不到这个模型」的
  // 判定（上游把模型下架就会这样，2026-09-21 qwen3.6-flash）。文案必须和模型选择
  // 器下面的 agentModelInvalidHint 一致，所以单独用一个 key，而不是并入权限类。
  // 注意这一行必须排在权限规则后面：文本里带中文服务商名（企业AI工作台/...），
  // 少了这条规则时 looksLikeLocalizedErrorCopy 会把整行当成本地化文案原样透出。
  [/model not allowed/i, CoworkErrorI18nKey.ModelUnavailable],
  // Missing engine-side provider credentials ("No API key found for provider
  // <id>. Auth store: ... Configure auth for this agent (openclaw agents add
  // ...)"): the key was never configured/synced, not invalidated. Distinct
  // actionable advice (restart/re-sign-in) from AuthInvalid's update-key copy.
  // Must precede generic auth handling.
  [/no api key found for provider|missing api key/i, CoworkErrorI18nKey.AuthMissing],
  // Auth: Anthropic, DeepSeek, OpenAI, Gemini, HTTP 401
  [new RegExp(`authentication[_ ](error|fails?)|${API_KEY_PATTERN}.*(invalid|expired|deleted|inactive|not[_ ]valid|not\\s+valid)|invalid.*${API_KEY_PATTERN}|incorrect.*${API_KEY_PATTERN}|unauthorized|PERMISSION_DENIED|\\b401\\b`, 'i'), CoworkErrorI18nKey.AuthInvalid],
  // LobsterAI plan/free quota. Must precede generic 402/billing handling.
  [LOBSTERAI_QUOTA_EXHAUSTED_PATTERN, CoworkErrorI18nKey.QuotaExhausted],
  // Provider/model capacity failures. Must precede rate-limit matching because
  // capacity errors may also contain phrases such as "too many requests".
  [MODEL_CAPACITY_OVERLOAD_PATTERN, CoworkErrorI18nKey.ModelOverloaded],
  // Rate limit: HTTP 429 and Gemini RESOURCE_EXHAUSTED
  // (must precede billing so "RESOURCE_EXHAUSTED: quota exceeded" maps to rate-limit)
  //
  // TPM 三条是 2026-10-09 补的，为的是跟引擎那张表对齐 —— 引擎侧
  // openclaw/src/agents/failover/message-patterns.ts 的 rateLimit 表里 `\btpm\b` /
  // "tokens per minute" / "tokens per day" 三条早就在，命中后走 user-copy 的
  // extractProviderRateLimitMessage：它把**上游原文**再拼一个 `⚠️ ` 透出来，
  // 而上游 NewAPI 自带的告警前缀本来就有两个，于是客户端收到的是三连叹号 ——
  // 2026-10-09 用户反馈包「更新下数据看板sheet数据」会话 0c866609（模型
  // lobsterai-server/deepseek-v4-pro-0813）两次撞的都是同一句
  // `⚠️ ⚠️ ⚠️ TPM (Tokens Per Minute) limit is exceeded for model: …`。
  //
  // 本表原先只认 429 / rate limit / too many requests / RESOURCE_EXHAUSTED 四种措辞，
  // 于是**引擎已经判成限流**的错误在这里被降级成「模型请求失败。可以点「重试」…」：
  // 用户被支去重试，而 TPM 超限时立刻重试必然撞回同一堵墙（正确动作是等一会儿或换模型）。
  //
  // 只搬引擎表里**与欠费无歧义**的三条。`quota exceeded` / `usage limit` 与中文
  // 「额度不足」那几条刻意不搬 —— 它们必须先落下面的 billing 规则，搬过来会把欠费
  // 抢答成限流（见 QUOTA_INSUFFICIENT_EVIDENCE_PATTERN 上方那段注释）。
  //（`exceeded your current quota` 原先也在这条不搬的名单里，2026-10-19 已按下面
  //  那条更窄的规则单独认领 —— 它**不是**欠费口径，是 OpenAI 的 429，理由见那里。）
  [/\b429\b|rate[_ ]limit|too many requests|RESOURCE_EXHAUSTED|\btpm\b|tokens per minute|tokens per day/i, CoworkErrorI18nKey.RateLimit],
  // OpenAI 系「请求额度超限」（HTTP 429）的两句固定文案 + 它的错误类型名：
  //   `You exceeded your current quota, please check your plan and billing details.`
  //   `error.type = "insufficient_quota"`
  //
  // **必须排在下面 billing 规则之前。** 这句里没有 `429`、没有 `rate limit`、也没有
  // `insufficient balance` 那种欠费措辞，本表上面所有规则一个都认不出它；而它带着
  // `check your plan and billing details`，那个**裸词 `billing`** 会让下面那条宽规则
  // 抢答成 InsufficientBalance。这是裸词 `billing` 咬的**第二个人** —— 第一个人是引擎
  // 的 `auth/billing failure`（见 ProviderCooldown 的注释，2026-10-10 诊断包 c4de398a）；
  // 那颗地雷的注释当时就预警过「别指望靠收窄 `billing` 解决」，这次栽的是另一个方向上
  // 没人接住的措辞。
  //
  // 2026-10-19 用户现场（auto 模式跑 kimi-k2.5）：界面报「当前余额不足，请企业管理员
  // 充值后继续使用」，而同屏的调试面板里 `status_code=429`、企业算力余额 34,166.53。
  // 两句话只能有一句是真的，余额那句是假的 —— 后端也确认这条就该按 429 处理
  // （用户原话：「429 兜错了，后端说这块就是 429 报错」）。
  //
  // 归限流而不是余额，三条理由：
  //  - 平台链路上这是**上游渠道**的额度拒绝（NewAPI 把渠道侧的 429 透传下来），用户
  //    自己的余额充足，「请管理员充值」是事实性错误，而且充值也解决不了；
  //  - 引擎**其实已经判成限流**：它给这句拼的 `⚠ ` 前缀就是 rate-limit user-copy 的
  //    标记（extractProviderRateLimitMessage），本表再把它翻回欠费，等于推翻引擎的判断
  //    —— 与上面 TPM 那条是同一个坑（2026-10-09 反馈包 0c866609）；
  //  - 归进限流，`isProviderRateLimitText` 才认得出它，auto 模式的自动换模型
  //    （coworkAutoFailover）才会生效 —— 用户「手动指定模型后正常运行」正说明换模型这条
  //    路是通的，只是被「余额不足」这个错判堵死了。这与 2026-10-12
  //    InsufficientBalanceForModelCost 那次「自动换模型整条路失效」是同一个病灶
  //    （测试原话：「你第一次咋没切换呢」）。定时任务侧同样受益：这条现在归
  //    isScheduledTaskRateLimitError，从「整轮躺平等下个调度周期」变成 5 分钟后重跑。
  //
  // 刻意**不认** `quota exceeded` 与中文「额度不足」：那两条是 NewAPI / 上游自回真欠费
  // 的口径（`403 用户额度不足, 剩余额度: ¥0.000000`），仍要落下面的 billing 规则。也别把
  // 这条放宽成认 `quota` 这个词 —— 一放宽就会把真欠费抢成限流，正是
  // insufficient-balance-vs-model-unavailable-0927 踩过的坑。
  [/exceeded your current quota|check your plan and billing details|insufficient[_ ]quota/i, CoworkErrorI18nKey.RateLimit],
  // Billing: DeepSeek 402, OpenAI, OpenRouter, Qwen, StepFun, 企业AI工作台 pre-deduction
  //
  // ⚠️ 这条里的**裸词 `billing`** 咬过一次人（2026-10-10 诊断包 c4de398a）：引擎的
  // 「凭证被熔断」提示（`…temporarily disabled after a provider auth/billing
  // failure…`）带着 `auth/billing failure` 字样，被这里判成 InsufficientBalance，
  // 用户账上有 54,435.71 却被告知「当前余额不足，请企业管理员充值」。已由本表
  // **第一条** ProviderCooldown 规则拦截；改这条时别把那条规则挪下去，也别
  // 指望在这里靠收窄 `billing` 解决 —— 真欠费的文案形态太多，收窄会漏判欠费。
  // 预扣费「余额够别的、只是不够这一轮」**不在这张表里** —— 它的判据是两个金额的
  // 数值比较，纯正则表达不了，改由 classifyErrorKey 在遍历本表之前前置调用
  // isPreDeductionShortOfBalanceError。位置仍然关键：必须抢在下面那条 billing 规则
  // （含裸词 `预扣费` / `额度失败`）之前判，否则这类错误会被它抢答成
  // InsufficientBalance —— 余额为 0 / 极小、金额缺失的那几种本来就该归 billing，所以
  // 那条规则原样留着，两道判据并存。
  // 2026-10-19：`insufficient.*(balance|quota|credits)` 收窄成 `.*(balance|credits)`
  // 加显式的 `insufficient[_ ]?user[_ ]quota` —— 裸 `insufficient_quota` 是 OpenAI 的
  // 429 错误类型，已由上面那条限流规则认领，别在这里把它抢回来（理由见那条）。
  [/\b403\b.*(insufficient|balance|quota|credits|Arrearage|billing)|insufficient.*(balance|credits)|insufficient[_ ]?user[_ ]quota|billing|quota[_ ]exceeded|Arrearage|account.*not.*in.*good.*standing|(?:余额|额度)不足|用户额度不足|预扣费|额度失败|\b402\b/i, CoworkErrorI18nKey.InsufficientBalance],
  // Image input failures: provider-specific per-image limits and attachment rejections.
  [/attachment.*image.*exceeds size limit|image exceeds size limit|image attachment .* exceeds the .* limit|single image.*too large|图片.*超过.*限制/i, 'coworkErrorImageAttachmentTooLarge'],
  // Oversized Cowork/OpenClaw gateway message payloads.
  [/chat\.send payload too large|max payload size exceeded|gateway closed \(1009\)|message too big/i, 'coworkErrorMessageTooLarge'],
  // 会话上下文溢出、自动整理（auto-compaction）也没救回来 —— 见
  // CoworkErrorI18nKey.ContextOverflow 的注释（2026-10-12 诊断包 698a3a45）。
  //
  // 必须排在下面 Input too long 那条**之前**：`Context overflow: prompt too large
  // for the model` 里的 `prompt too large` 会命中下面 `/payload.*too.*large/` 之外的
  // 词吗？不会 —— 但引擎另一条措辞 `Context overflow: this conversation is too large
  // for the model.` 里的 `too large` 同样逃得过。两条正则本不重叠，前置是因为这条
  // **更具体**：它点名了 auto-compaction / context overflow 这两个引擎侧专有词，
  // 而 InputTooLong 那条认的是泛化的「输入太长」。
  //
  // 三条分支各对应一种已实证的措辞：
  //   ① `Auto-compaction could not recover this turn.`（chat.error 终态原文）；
  //   ② `Auto-compaction failed (Context overflow: …)`（引擎 stderr）；
  //   ③ `Context overflow: this conversation is too large for the model.`
  //      （引擎的 refusal 模板，同样在 coworkErrorDisplay 的
  //       ENGINE_ASSISTANT_FALLBACK_TEMPLATES 里出现过）。
  [
    /auto-?compaction\s+(?:could\s+not\s+recover|failed)|context\s+overflow|prompt\s+too\s+large\s+for\s+the\s+model/i,
    CoworkErrorI18nKey.ContextOverflow,
  ],
  // Input too long: context length, HTTP 413, Qwen, payload too large
  [/input.*too.*long|context.*length.*exceeded|range of input length|\b413\b|payload.*too.*large|request.*entity.*too.*large|max[_ ]tokens/i, 'coworkErrorInputTooLong'],
  // Selected model does not actually accept images even though the client attempted image input.
  [/does not support image input|does not support images|model.*does not support.*image|当前模型不支持图像输入|当前模型不支持图片输入/i, 'coworkErrorImageInputNotSupported'],
  // PDF processing failure
  [/could not process pdf/i, 'coworkErrorCouldNotProcessPdf'],
  // Provider could not retrieve an attachment from the multimodal request.
  [/Failed to download multimodal content/i, CoworkErrorI18nKey.MultimodalContentUnavailable],
  // A missing provider resource is distinct from an unavailable model name.
  [/the requested resource could not be found/i, CoworkErrorI18nKey.ResourceUnavailable],
  // Model not found: standard, Qwen, Ollama, engine-side "Unknown model:"
  [/unknown model|model.*not.*(found|exist)/i, 'coworkErrorModelNotFound'],
  // Provider request compatibility errors with a concrete field signal.
  [/Invalid value for ['"]content['"]:\s*expected a string, got null/i, CoworkErrorI18nKey.RequestParameterInvalid],
  [/Unknown parameter:\s*['"]image['"]/i, 'coworkErrorImageInputNotSupported'],
  [/Unsupported value:\s*['"]temperature['"]|[`'\"](?:top_p|temperature)[`'\"] is deprecated/i, CoworkErrorI18nKey.ModelParameterUnsupported],
  [/Function tools with reasoning_effort are not supported.*use \/v1\/responses/i, CoworkErrorI18nKey.ApiModeUnsupported],
  [/['"]name['"] is a required property\s*-\s*['"]tools\.|invalid value:\s*web_search,?\s*value must be [`'\"]?function[`'\"]?/i, CoworkErrorI18nKey.ToolCallingUnsupported],
  [/encrypted content.*could not be (?:verified|decrypted|parsed)/i, CoworkErrorI18nKey.ConversationContentInvalid],
  // 平台模型前置校验的判定文案（main 的 `evaluateServerModelRunGate` →
  // `getServerModelRunGateError`，文案是 main/i18n.ts 的 `serverModel*` 一族）。
  //
  // 这几句的特殊之处：**引擎压根没被调用**，判定是主进程自己下的。而
  // coworkActiveError 的 hasNamedCause 只认「引擎给的证据」（结构化 errorDetail /
  // 引擎原文），这几句中文它一条都认不出来 → 错误条整个不弹，界面上只剩对话流里
  // 一条消息（甚至什么都不剩，gate 原先还挡在 createSession 之前）。
  // 2026-10-09 用户实测「选 kimi k3 报错，没返回报错 warning 的组件」，随后拍板
  // 「跑不起来就直接展示报错信息」——所以给它们一人一个 key：既点亮错误条，
  // 又让界面上说的是可行动的那句话；原生文案仍在「技术详情」里可查。
  //
  // 映射口径：都归到「这个模型这一轮用不了」那一族。用户能做的动作完全一样
  //（换模型 / 等一会儿），而原生文案里「请刷新后重试」这类说法反而把人支错方向。
  // ⚠️ 这两条同时保留**新旧两种措辞**：2026-10-12 用户拍板产品里不出现「套餐」
  //（那是上游的订阅概念，我们没有），文案统一改成「平台模型」。但历史会话里
  // 已经落库的旧文案还要能被认出来 —— 只认新词的话，用户翻旧对话时那几条本地
  // 判词会掉出这张表，错误条又不弹了。
  [/套餐模型的任务兼容配置不受当前版本支持|平台模型的任务兼容配置不受当前版本支持/, CoworkErrorI18nKey.ModelParameterUnsupported],
  [/套餐模型信息暂不可用|平台模型信息暂不可用/, CoworkErrorI18nKey.ResourceUnavailable],
  [/该模型尚未开放任务工具调用/, CoworkErrorI18nKey.ToolCallingUnsupported],
  [/该模型正在进行任务能力验证/, CoworkErrorI18nKey.ModelUnavailable],
  // Gateway / connection issues
  [new RegExp(OpenClawTranscriptSafetyErrorCode.ActiveTranscriptOversized, 'i'), CoworkErrorI18nKey.TranscriptOversized],
  // transcript 投影正在重建（见 CoworkErrorI18nKey.TranscriptProjectionRebuilding）。
  // 引擎原文 `Session transcript projection is rebuilding: <sessionId>`，是可重试的
  // 瞬时态：reconcile 已经在后台跑，等几秒再来就好。落点必须在下面那几条
  // `gateway.*` / 兜底规则之前 —— 它既不含 gateway 也不含 unknown，但把它放表尾会让
  // 将来任何含 `session` 的宽规则抢答。也不与 TranscriptOversized 那条重叠：
  // 那边认的是 `OPENCLAW_ACTIVE_TRANSCRIPT_OVERSIZED` 这个错误码。
  [/session transcript projection is rebuilding|transcript projection (?:is )?(?:being )?rebuil|projection.*needs? reconcile/i, CoworkErrorI18nKey.TranscriptProjectionRebuilding],
  [new RegExp(`gatewayFailureKind=${OpenClawGatewayFailureKind.HeapOutOfMemory}|JavaScript heap out of memory`, 'i'), CoworkErrorI18nKey.GatewayHeapOutOfMemory],
  [/gateway request timeout for sessions\.patch/i, 'coworkGatewaySessionSyncTimeout'],
  // 2026-11-17 报障定案（诊断包 870cb238，会话 870cb238-c30f-4ed4-b810）：
  // turn 起跑段网关 ws 客户端 90s 握手超时 —— `OpenClaw gateway client connect
  // timeout after 90000ms.`。网关当时在慢启动（该机实测 5.5 分钟才 ready），
  // 请求从未到达引擎。这句原文此前**谁都不认**（上一族认 not connected /
  // stopped / disconnected，各差一两个词），漏到兜底 ModelRequestFailed →
  // UNNAMED_CAUSE → 错误条不弹，用户看到「发了消息没有任何返回」。
  // 必须排在 `gateway.*disconnect` 宽规则之前不必须（timeout 不含 disconnect，
  // 互不抢答），但与那一族放在一起维护 —— 同属网关链路健康族。
  [/gateway client connect timeout/i, CoworkErrorI18nKey.GatewayConnectTimeout],
  // 引擎客户端在 socket 未 open 时对任何 request **同步**回的那一句
  //（`openclaw/dist/client-*.js`: `if (!socket?.isOpen()) return Promise.reject(
  // new Error("gateway not connected"))`）。下面那条 `gateway.*disconnect` 认的是
  // "disconnected"，与 "not connected" 差一个词，匹配不上。
  // 2026-10-31 现场（诊断包 bcbe9a26）：容忍式断连窗口内 sessions.patch 撞上它，
  // 文案一路漏到兜底，被译成「模型请求失败。可以点「重试」…」—— 而
  // ModelRequestFailed 属于 UNNAMED_CAUSE_ERROR_KEYS，错误条压根不弹，屏幕上
  // 既没有按钮也没有「技术详情」，那句话是在指挥用户点不存在的东西。
  // 归到「引擎连接中断」这一类：同一个失败、同一句可行动的话。
  [/gateway not connected|gateway client is not connected/i, 'coworkErrorGatewayDisconnected'],
  // 2026-10-30 现场（诊断包 66cc660f，NextWorkTest 3.0.0）：数字分身蒸馏把 CPU 打满、
  // 网关事件循环饿 25s，config.set 超时走 fallback 硬重启，SIGTERM 落地时用户那轮的
  // sessions.patch 撞上客户端拆除，WS 客户端对在飞 request 回的就是裸的
  // "gateway client stopped"（openclaw client request 拒绝出口；带前后缀的变体如
  // "OpenClaw gateway client stopped before handshake completed." 同源）。上一行
  // `gateway.*disconnect` 认 "disconnected"，与 "stopped" 差一个词，匹配不上——
  // 于是文案漏到兜底 ModelRequestFailed，错误条不弹（renderer 日志
  // `错误条未弹（引擎未给出可识别原因） filtered=1`），用户只看到「任务执行失败」
  // 加一句指挥他去点不存在按钮的兜底话。归进同一类。
  [/gateway client stopped/i, 'coworkErrorGatewayDisconnected'],
  [/gateway.*disconnect|client disconnected/i, 'coworkErrorGatewayDisconnected'],
  [/service restart/i, 'coworkErrorServiceRestart'],
  [/gateway.*draining|draining.*restart/i, 'coworkErrorGatewayDraining'],
  // 模型运行时世代被取代（见 CoworkErrorI18nKey.RuntimeReloaded）。2026-09-27
  // 实机：定时任务「成语」21:04 中招（当时正好在同步配置/重载引擎），任务详情页
  // 只给出兜底的「任务执行出错，请重试。如果问题持续出现，请检查模型配置。」，
  // 真正的原因（插件世代被取代）被 formatScheduledTaskLastError 的兜底吃掉，
  // 用户连问三次「报错呢」「到底哪里干没了」。归到这一类后，用户看到的是
  // 「刚更新过配置/插件，重试即可」，而不是被支去查模型配置。
  //
  // 「bundle-mcp runtime disposed」是同一个动作的另一种说法（2026-10-12 客户机
  // 实证）。网关配置热重载时，只要变动里含 `mcp.*` 或 `plugins.*`，引擎就调
  // `disposeAllSessionMcpRuntimes()` 清掉**全场** MCP runtime（不看谁在用，见
  // gateway/config-reload-plan.ts 的前缀规则表），正在跑的轮次当场被
  // lifecycleAbortController 打断成这句。与插件世代被取代同源 —— 都是「配置/世代
  // 切换打断正在跑的轮次」，也同样会自愈（下一轮重建 runtime），所以并进同一类。
  //
  // 不并的后果正是那次现场：归类落 GENERIC → 落库 metadata 里 `errorDetail:null`
  // → 渲染侧 hasNamedCause 六道闸全假 → 对话页 `return null` 一声不吭，用户在任务
  // 详情页只看到兜底的「任务执行出错」。并进来之后，落库文案变成本类的译文，
  // 渲染侧 isNamedCauseCopy 能按译文反查出这一类，错误条才弹得出来。
  //
  // 单 session 的同类出口（agent-bundle-mcp-manager-install 的 installRequesterRuntime
  // 复用条件不满足时 dispose 旧的）报的也是这一句，一并覆盖。
  [
    /prepared model runtime plugin generation was superseded|PreparedModelRuntimeOwnerNotPublished|bundle-mcp runtime disposed/i,
    CoworkErrorI18nKey.RuntimeReloaded,
  ],
  // 上一条的近亲，同一场「配置/世代切换」的另一个出口：配置热重载换代之后，长驻读方
  // （渠道回复解析、cron 轮次、子智能体派发）手里还是 run 启动时捕获的 config，跟已发布
  // owner 的 config 对不上，exact 读就抛这句（`openclaw/src/agents/prepared-model-catalog.errors.ts`）。
  // 2026-10-21 钉钉机器人确诊：整条渠道哑掉且**不会自愈**，重启引擎才恢复。
  // 引擎侧已在 `prepared-model-catalog.ts` 加 published 兜底；这条规则留给旧引擎与漏网出口，
  // 让桌面端至少落成「运行时已重载」的译文而不是兜底瞎话。
  [
    /PreparedModelCatalogConfigReplaced|prepared model catalog owner config was replaced/i,
    CoworkErrorI18nKey.RuntimeReloaded,
  ],
  // 操作者把定时任务停用了，正在跑的那一轮被引擎中止（见
  // CoworkErrorI18nKey.CronRunDisabledByOperator）。2026-10-10 客户诊断包
  // b5cf3031 实机：界面点停用 → `cron.update`(enabled:false) → 引擎立刻中止在跑的
  // run 并把 `Cron job disabled by operator.` 写进 cron 终态。这句话里没有任何
  // 本表认得的词（`disabled` / `operator` 全表都不存在），整条落到兜底，用户读到
  // 「模型请求失败，可以点重试」—— 而他刚亲手停的任务，重试根本没有对象。
  // 排在下面那条 restart 规则之前：两条正则不重叠，但这条更具体，先判更清楚。
  [
    /cron\s+job\s+disabled\s+by\s+operator|disabled\s+by\s+operator/i,
    CoworkErrorI18nKey.CronRunDisabledByOperator,
  ],
  // 操作者把定时任务删了（或直接取消某次运行），正在跑的那一轮被引擎中止
  // （见 CoworkErrorI18nKey.CronRunCancelledByOperator）。这里合并两条原文：
  //   - `Cron job removed by operator.`（删除任务时取消在跑的 job）；
  //   - `Cancelled by operator.`（取消运行的默认兜底原因）。
  // 排在上面 disabled 那条之后：正则互不重叠（`disabled` 与 `removed`/`cancelled`
  // 是不同的词），顺序只为读起来清楚。
  // 也排在下面 restart 那条之前 —— `job interrupted by gateway restart` 里没有
  // `operator`，两条同样不重叠。
  [
    /cron\s+job\s+removed\s+by\s+operator|removed\s+by\s+operator|cancelled\s+by\s+operator/i,
    CoworkErrorI18nKey.CronRunCancelledByOperator,
  ],
  // 应用（gateway）重启打断了正在跑的 cron run（见
  // CoworkErrorI18nKey.CronRunInterruptedByRestart）。2026-09-27 23:25 实机：
  // 用户重启 app 装新包，正好打断一次手动触发的「科技早报」，会话里落了一条
  // 「任务执行失败」，文案却是兜底的「模型请求失败，请重试…」—— 用户被支去
  // 查模型配置，而真实原因（重启）和模型毫无关系。引擎原文是英文模板，
  // 不命中上面任何 restart 规则（`service restart` / `draining restart` 都不匹配
  // `job interrupted by gateway restart`），故必须显式列一条。
  [
    /job interrupted by gateway restart|interrupted by (?:a )?gateway restart/i,
    CoworkErrorI18nKey.CronRunInterruptedByRestart,
  ],
  // 定时任务这一轮在 isolated agent 的**准备阶段**被引擎启动看门狗掐掉（见
  // CoworkErrorI18nKey.CronSetupTimeout）。两条前缀都收，与引擎常量
  // （openclaw/src/cron/execution-error-constants.ts）逐字对齐；带不带
  // `(last phase: …)` 后缀都命中 —— 前缀匹配不锚定结尾。
  // 2026-12-01 测试现场（诊断包 e9832650）：这句话一条规则都不认，落进兜底被改写成
  // Unknown，warning 不弹 + turn 底部「任务执行失败」行照渲染，用户原话「一下冒出来
  // 两个报错」。只认这两个完整词组：`timed out` / `stalled` 单独出现时属于别的
  // 判据（下面各条超时 / 运行时规则），不能被这里抢走。
  [
    /cron:\s*isolated agent (?:setup timed out before runner start|run stalled before execution start)/i,
    CoworkErrorI18nKey.CronSetupTimeout,
  ],
  // 定时任务归属的数字员工已被删除（见 CoworkErrorI18nKey.CronAgentDeleted）。
  // 引擎原文 `cron job agent is unavailable: <agentId>`，与 run-receipt-store 的
  // assertCronRunReceiptCurrent / ops-mutations 的两处出口逐字对齐。2026-12-03
  // 现场：这句话一条规则都不认，技术详情直透一串 agentId，连败 4 次后还触发了
  // 「自动更换模型重试」。只认完整词组：单独的 `unavailable` 属于别的判据
  //（模型/渠道不可用那几条），不能被这里抢走。
  [
    /cron\s+job\s+agent\s+is\s+unavailable/i,
    CoworkErrorI18nKey.CronAgentDeleted,
  ],
  // 定时任务在**投递阶段**解析目标渠道失败（见
  // CoworkErrorI18nKey.CronDeliveryTargetUnavailable）。引擎原文固定形如
  // `Unsupported channel: <channelId>` —— 两个出口都在
  // openclaw/src/infra/outbound/targets.ts（onMissingPlugin 与末尾兜底），
  // 2026-10-19 现场是 `Unsupported channel: dingtalk-connector`。
  // 必须排在兜底 ModelRequestFailed 之前：跑到兜底用户就被支去查一个完全没出问题
  // 的模型（这正是 2026-10-19 现场「任务明明跑完了却报模型请求失败」的成因）。
  // 正则要求冒号后带渠道名，避免把 `Unsupported channel` 这种不完整串也吃进来。
  [
    /unsupported channel:\s*\S+/i,
    CoworkErrorI18nKey.CronDeliveryTargetUnavailable,
  ],
  // Local file write/tool validation failures. Must precede generic network handling.
  [/Validation failed for tool ["']write["'][\s\S]*(path|must have required properties path)|write failed|failed to write/i, CoworkErrorI18nKey.FileWriteFailed],
  // Engine-side session transcript lock: another task still owns the session
  // ("session file locked (timeout after 10000ms)").
  [/session file locked|session[_ ]file[_ ]lock/i, 'coworkErrorSessionFileLocked'],
  // Known provider safety-refusal template returned as an HTTP error.
  [/很抱歉，关于这个问题我无法提供相应的信息/i, CoworkErrorI18nKey.ContentFiltered],
  // Content moderation: Qwen, StepFun 451, generic
  [
    /DataInspectionFailed|content.*(review|filter)|content.*(blocked|rejected)|prompt.*(blocked|rejected)|output.*(blocked|rejected)|input.*(blocked|rejected)|safety.*(violation|filter|blocked|rejected)|policy.*violation|sensitive\s+(content|word|term)|敏感词|内容安全|安全审核|审核未通过|未通过.*审核|内容.*(违规|拦截)|inappropriate.*content|flagged.*input|\b451\b/i,
    CoworkErrorI18nKey.ContentFiltered,
  ],
  // 上游把这个模型的 endpoint 关了（InvalidEndpoint.ClosedEndpoint）—— 上面的取证
  // 判据也挂进规则表，归 ModelUnavailable（「当前模型已不可用，请重新选择」）。
  // 引擎直抛的文本里这条正则永假（上游原文已被洗掉，见 ENDPOINT_CLOSED_PATTERN
  // 注释），会命中的只有 annotateRunsWithEndpointClosed 追加了 proxy 判词的
  // run.error —— 而判词文本的主体正是那句 schema 模板，所以必须排在 1118 那条
  // RequestParameterInvalid 之前，排在后面就永远轮不到它（2026-11-09 058d3126
  // 现场：运行历史列表说「请求内容异常」、详情弹窗说「当前模型已不可用」，
  // 用户要求两面统一）。
  [ENDPOINT_CLOSED_PATTERN, CoworkErrorI18nKey.ModelUnavailable],
  // OpenClaw's failover user-copy templates wrap provider transport failures as
  // "LLM request failed: <cause>". The cause clause carries the real signal, so
  // read it before the generic LLM-request family at the bottom of this table.
  [
    /LLM request failed:\s*(?:connection refused|network connection was interrupted|network connection error|provider reported a network error|DNS lookup for the provider endpoint failed|the provider endpoint is unreachable|proxy or tunnel configuration blocked|TLS certificate)/i,
    CoworkErrorI18nKey.NetworkError,
  ],
  [
    /LLM request failed:\s*provider returned an (?:internal error|invalid streaming response)/i,
    CoworkErrorI18nKey.ServerError,
  ],
  [
    /LLM request failed:\s*provider rejected the request schema or tool payload/i,
    CoworkErrorI18nKey.RequestParameterInvalid,
  ],
  // Model/provider response timeouts. Must precede generic request/network timeouts.
  [/LLM (?:idle timeout|request timed out)|no response from model|model response (?:timeout|timed out)/i, CoworkErrorI18nKey.ModelResponseTimeout],
  // Network errors
  [new RegExp(`${UNAVAILABLE_NETWORK_CODE_PATTERN}|fetch failed|ConnectTimeoutError|network request failed|socket (?:hang up|closed|reset)|connection.*(?:refused|reset|aborted|closed|timeout|timed out)|could not connect|network.*error|request.*timed out`, 'i'), CoworkErrorI18nKey.NetworkError],
  // Server errors: HTTP 500/502/503
  [/internal.server.error|bad.gateway|service.unavailable|\b50[023]\b/i, CoworkErrorI18nKey.ServerError],
  // OpenClaw's generic LLM failure family ("LLM request failed.",
  // "LLM request failed with an unknown error."). No named cause survives in the
  // text, so map it to localized copy instead of leaking the raw English
  // template. Deliberately last: every specific rule above wins over it.
  [/LLM request failed/i, CoworkErrorI18nKey.ModelRequestFailed],
  // 引擎「这一跑没产出回复」的兜底模板：引擎在没有具体原因可报时自己合成的
  // 最终文案。源头是 openclawRuntimeAdapter 的 OpenClawFailureFinalText
  // （AgentFailedBeforeReply / GenericRunFailure）与 failover 的 incomplete-turn
  // （Agent couldn't generate a response）。
  // **必须留在表尾**：`Agent failed before reply:` 后面会跟真实原因
  // （"…: session file locked (timeout 60000ms)…" 必须命中上面的具体规则），
  // 只有【单独出现】的模板才该落到这里。它们原先返回 null，于是对话正文、
  // IM 回执、定时任务详情页各自把英文原样透出（2026-09-24 测试反馈的
  // "新的英文报错"）。对话侧 localizeEngineFallbackAssistantText 已单独覆盖
  // assistant 正文出口，这里补上是为了让另外两个出口也翻得到。
  //
  // 2026-09-28 拆分：这族模板原先**一律**归 ModelRequestFailed，等于把「模型
  // 想完了但一个字没吐出来」也讲成「模型请求失败，请重试…」，用户被支去查
  // 模型配置。现在按**用户该做什么**分两组 —— incomplete turn 那组见
  // CoworkErrorI18nKey.ModelNoVisibleReply 的注释，剩下的通用失败仍在
  // ModelRequestFailed。两组都保持在表尾不动。
  //
  // 原先这里还有一条 `/context overflow/i → 'coworkErrorInputTooLong'`（2026-10-12
  // 删）：它认的是同一个病因，却指向「缩短对话内容后重试」那个**动作相反**的 key。
  // 现在由上面那条 ContextOverflow 规则统一接管（`context\s+overflow` 是它的分支
  // 之一，位置更靠前，必然先命中）—— 留着只会让同一句话在表里有两处出处。
  // 引擎「这一跑没有产出任何可见回复」（incomplete turn）—— 见
  // CoworkErrorI18nKey.ModelNoVisibleReply 的注释。必须与下面那条通用失败分开：
  // 归到 ModelRequestFailed 会把用户支去查模型配置，而实际只需要回复「继续」
  // 或重发。带副作用的那条变体（"…Note: some tool actions may have already
  // been executed…"）也落这里，引擎原文仍在技术详情里可查。
  [
    /agent couldn'?t generate a response|the agent run failed before producing a reply/i,
    CoworkErrorI18nKey.ModelNoVisibleReply,
  ],
  [
    /agent failed before reply|something went wrong while processing your request/i,
    CoworkErrorI18nKey.ModelRequestFailed,
  ],
  // Unknown / unclassified errors from upstream (OpenClaw wraps unrecognized errors)
  [/unknown error|an unknown error occurred/i, 'coworkErrorUnknown'],
];

/**
 * Classify an error string and return the matching i18n key.
 * Returns null if no rule matches (caller should fall back to the original error).
 */
export function classifyErrorKey(error: string): string | null {
  // `web_fetch failed:` 是工具级前缀，它后面才是真原因。整串直接匹配会被
  // "fetch failed" 子串抢先吃进网络规则 —— 引擎那段防注入安全告示
  // （"web_fetch failed: SECURITY NOTICE: …EXTERNAL, UNTRUSTED source…"）里
  // 没有任何网络信息，却会被判成"网络异常"。剥掉前缀让真原因（403 / 超时 /
  // …）决定结论；剥完仍无规则命中的，交给调用方按「未分类」处理。
  const candidate = error.replace(/web_fetch failed[:：]\s*/i, '');
  // 「预扣费失败、但账上还有钱」要**先于整张表**判：它的判据是两个金额的数值比较
  // （剩余额度 < 需要预扣费额度），正则表表达不了，所以不进 ERROR_RULES。抢在表前
  // 判是因为下面 billing 规则里有裸词 `预扣费` / `额度失败`，会把它抢答成
  // InsufficientBalance。判别不出金额（余额为 0、或文案缺字段）时返回 false，
  // 让表去判 —— 那种该说「请充值」。判据全在 isPreDeductionShortOfBalanceError。
  if (isPreDeductionShortOfBalanceError(candidate)) {
    return CoworkErrorI18nKey.InsufficientBalanceForModelCost;
  }
  for (const [pattern, key] of ERROR_RULES) {
    if (pattern.test(candidate)) return key;
  }
  return null;
}

/**
 * 文本是不是「上游限流」这一族 —— 给**判定层**用，顶替缺失的结构化 failoverReason。
 *
 * 为什么需要它（2026-10-09 反馈包 01a9b4bb）：引擎把限流以 user-copy 文本透传
 * （`⚠️ ⚠️ ⚠️ TPM (Tokens Per Minute) limit is exceeded for model: …`），而
 * `coworkAutoFailover.ts` 的 `isAutoFailoverEligibleError` 只读
 * `failoverReason` / `providerRuntimeFailureKind` / `httpCode` 三个结构化字段 ——
 * 那条 metadata 里一个都没有，于是换模型这条路整条失效，落回「同模型立刻重驱」，
 * 而 TPM 是分钟窗口，瞬时重驱必然撞回同一堵墙。详见该文件里
 * `resolveTurnRecoveryDelayMs` 上方那段。
 *
 * **刻意复用 `classifyErrorKey` 而不是另写一条正则**：规则表的顺序就是判据的一部分 ——
 * 欠费证据的窄判定（第 115 行 `QUOTA_INSUFFICIENT_EVIDENCE_PATTERN` → InsufficientBalance）
 * 排在 rate-limit 规则（第 157 行）**之前**，直接自己写一条 rate 正则会把
 * 「余额不足 / insufficient balance」抢答成限流，正是
 * `insufficient-balance-vs-model-unavailable-0927` 踩过的坑。
 *
 * 判定层用文本兜底在本仓是既有范式（同一个 `coworkAutoFailover.ts` 里
 * `isModelNotAllowedError`、`NON_RETRYABLE_MARKERS`、`isUpstreamContentInspectionError`
 * 都是文本判据）—— 它不碰展示文案，不与「引擎返回什么就展示什么」冲突。
 */
export function isProviderRateLimitText(text: string | null | undefined): boolean {
  const value = text?.trim();
  return !!value && classifyErrorKey(value) === CoworkErrorI18nKey.RateLimit;
}

export function isLobsterAIQuotaExhaustedError(error: string): boolean {
  // 宽窄两条都要过：窄的是引擎/业务码口径（40200-40202、免费额度、本月积分），
  // 宽的是上游直回的欠费文案口径（「用户额度不足, 剩余额度: ¥0.000000」）。
  return LOBSTERAI_QUOTA_EXHAUSTED_PATTERN.test(error)
    || QUOTA_INSUFFICIENT_EVIDENCE_PATTERN.test(error);
}

/**
 * 「上游内容安全审核拒了这次请求」的**窄判定** —— 和上面那条欠费证据同一个套路：
 * **只喂 token proxy 收集证据**（经 proxy 的 recentContentInspectionError），
 * 归类时由 openclawRuntimeAdapter 的 resolveOpenClawRuntimeError 读它翻案。
 *
 * 为什么必须由 proxy 单独取证（2026-09-28 定时任务「科技早报」同一天 5 次复现，
 * 用户原话「我已经说了 5 次了」）：上游（NewAPI，阿里云百炼系）对流式请求回的是
 *   `400 {"error":{"code":"data_inspection_failed","message":
 *          "<400> ***.***.DataInspectionFailed: Input text data may contain inappropriate content."}}`
 * 而引擎（OpenClaw）的 failover 层把 HTTP 400 一律判成 `failoverReason:"format"`
 * + `providerRuntimeFailureKind:"schema"`，发给 app 的 errorDetail 里**只剩**它自己
 * 合成的 `rawErrorMessage:"LLM request failed: provider rejected the request schema
 * or tool payload."` —— 上游原文一个字都没带过来。于是本仓的归类器拿到的是那句
 * schema 模板，命中 ERROR_RULES 的 RequestParameterInvalid → 用户看到
 * 「请求内容异常，请重新发送或新建对话后重试。」—— **重发必然再被拦**，
 * 这行字对用户完全无用，照着做永远修不好。
 * （修复前的现场：13:31:28 proxy 侧能看到 <400> DataInspectionFailed，
 *  13:31:43 落库的 errorDetail 里却只有那句 schema 模板。）
 *
 * ⚠️ 窄是刻意的，别扩成「含审核字样就认」：ERROR_RULES 里那条 ContentFiltered
 * 宽规则（含 `content.*(review|filter)`、`敏感词`、`内容安全` 等）是给**已经拿到
 * 上游原文**的场合用的；拿它当证据判据，用户自己写的「帮我审核一下这份内容」
 * 这类正文会被误判成上游拒绝。
 */
const CONTENT_INSPECTION_REJECTED_PATTERN =
  /data[_ ]inspection[_ ]failed|input text data may contain inappropriate content/i;

export function isUpstreamContentInspectionError(error: string): boolean {
  return CONTENT_INSPECTION_REJECTED_PATTERN.test(error);
}

/**
 * 「上游把这个模型的 endpoint 关了」的**窄判定** —— 和内容审核那条同一个套路：
 * 只喂 token proxy 收集到的证据，归类时由 openclawRuntimeAdapter 的
 * resolveOpenClawRuntimeError 读它翻案。**不要**直接拿它匹配引擎抛来的文本：
 * 引擎那侧上游原文已经被吞掉（见下），这个正则在那里永假。
 * （pattern 常量 ENDPOINT_CLOSED_PATTERN 已上移到 ERROR_RULES 前的常量区 ——
 *  2026-11-09 起它也直接进规则表，理由与现场见常量区的注释。）
 *
 * 2026-11-05 现场（定时任务「菜品学习」，诊断包 058d3126）：上游直回
 *   `400 {"error":{"code":"InvalidEndpoint.ClosedEndpoint","message":
 *          "The request targeted an endpoint that is currently closed or temporarily unavailable."}}`
 * 引擎的 failover 层照例把 HTTP 400 判成 `failoverReason:"format"` +
 * `providerRuntimeFailureKind:"schema"`、`next=none`（不换模型），发给 app 的只有
 * 它合成的 `LLM request failed: provider rejected the request schema or tool payload.`
 * —— 于是一路被归类成 RequestParameterInvalid，界面说「请求内容异常，请重新发送或
 * 新建对话后重试。」，用户重发三轮（15:00/15:15/15:30）全是同一个 400。
 * 而真正的事实是**那个模型这条路已经不通**（同账号其它模型正常），该做的是换模型。
 *
 * 2026-11-11 现场（定时任务「今日娱乐热搜」，诊断包 8d471d3d）：同一形态的第三种
 * 判词 —— 上游 model-api-test.maas.com.cn 对 glm-5.1 直回
 *   `400 The model glm-5.1 has been offline`
 * （16:23 前同任务同模型还正常，19:00 起被下线）。旧 pattern 认不出这句，于是
 * 归类、proxy 取证、定时任务换模型闸整条链同时哑火 —— 详见 ENDPOINT_CLOSED_PATTERN
 * 常量区注释第 3 条。
 *
 * ⚠️ 窄是刻意的，别扩成「含 unavailable / closed / offline 就认」：上游各种临时限流、
 * 容量提示里都有这类词，宽判据会把「等一会儿就好」误报成「模型不可用」并把用户支去
 * 换模型。这三种判词是 NewAPI 的 endpoint 关闭/模型下线专用码/文案，一字不差地收。
 */
export function isUpstreamEndpointClosedError(error: string): boolean {
  return ENDPOINT_CLOSED_PATTERN.test(error);
}

/**
 * CJK text (Han characters plus CJK/full-width punctuation). Used to tell
 * "copy written for the user" apart from "raw English template from upstream".
 */
const LOCALIZED_TEXT_PATTERN = /[\u3000-\u303F\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/;

/**
 * OpenClaw's catch-all LLM failure templates: what the engine says when it has
 * no cause to report. They match a classify rule (so users never see the English
 * text) but they are not a *cause*, so callers that scan several error fields for
 * the real signal must skip them \u2014 otherwise the template masks the signal.
 */
const GENERIC_LLM_REQUEST_FAILED_PATTERN = /^LLM request failed(?: with an unknown error)?\.?$/i;

export function isGenericLlmRequestFailedText(text: string): boolean {
  return GENERIC_LLM_REQUEST_FAILED_PATTERN.test(text.trim());
}

/**
 * True when the text already reads as localized (Chinese) copy: our own
 * translated strings, or an engine-authored Chinese message. Such text is safe
 * to show as-is. Everything else is treated as a raw upstream template and must
 * be replaced by localized copy — the original stays available in the
 * technical-details disclosure.
 */
export function looksLikeLocalizedErrorCopy(text: string): boolean {
  return LOCALIZED_TEXT_PATTERN.test(text);
}
