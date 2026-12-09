/**
 * Lightweight i18n module for the Electron main process.
 *
 * Mirrors the renderer's i18nService pattern but runs in Node (no DOM/window).
 * Keeps only the small subset of keys needed by main-process code
 * (tray menu, session titles, etc.).
 *
 * Usage:
 *   import { t, setLanguage } from './i18n';
 *   setLanguage('en');
 *   const label = t('trayShowWindow'); // "Open NextWork"
 *   const msg = t('imMissingCredentials', { fields: 'appId, appSecret' });
 */

import { imageEditingTranslations } from '../shared/imageEditing/copy';
import { mediaTranslations } from '../shared/media/copy';

export type LanguageType = 'zh' | 'en';

const translations: Record<LanguageType, Record<string, string>> = {
  zh: {
    storageStartupFailedTitle:'KoniKoni 无法安全打开本地数据',
    storageStartupFailedBody: '无法安全打开当前版本对应的历史数据目录，可能存在数据库缺失、损坏或访问权限问题。本次启动没有搬迁或合并数据。请保留所有数据目录和备份，并联系支持人员处理，请勿删除任何数据目录。',
    brandMigrationTitle: '正在准备你的 KoniKoni',
    brandMigrationProgress: '正在迁移历史数据\n\n完成后将自动打开 KoniKoni，请稍候，不要关闭电脑。',
    brandMigrationFailedTitle: 'KoniKoni 数据迁移未完成',
    brandMigrationFailedBody: '原数据仍然保留。请关闭旧版应用，检查磁盘空间和目录权限后重试。如果新旧目录都已有数据，请保留两份并联系支持人员。请勿删除旧数据目录。',
    localKbDirectoryChanged: '整理期间目录有变动，请重新整理。',
    localKbUndoUnavailable: '目录在整理后又有改动，或者已经撤回过，不能再撤回。',
    // 知识审计：本地文档解析子进程（P0-4-1），并作为任务失败原因展示。
    knowledgeAuditParseTimeout: '解析超时',
    knowledgeAuditParserClosed: '本地文档解析子进程已关闭',
    knowledgeAuditUploadUnsupportedFormat: '不支持上传天问的文件格式 .{extension}（支持 {supported}）',
    knowledgeAuditFileTooLarge: '文件超过大小限制 {limit} 字节: {size}',
    knowledgeAuditLegacyOfficeFormat: '不支持旧版 Office 格式 .{extension}，请先转换为 .docx/.xlsx/.pptx 后再检测',
    knowledgeAuditUnsupportedFormat: '不支持的文件格式 .{extension}（支持 {supported}）',
    knowledgeAuditFileMissing: '文件不存在: {path}',
    knowledgeAuditPathNotFile: '路径不是文件: {path}',
    knowledgeAuditParserNotImplemented: '格式 .{extension} 的解析器尚未实现',
    knowledgeAuditParseFailed: '解析失败: {message}',
    knowledgeAuditParserWorkerError: '本地文档解析子进程异常: {message}',
    knowledgeAuditParserWorkerExited: '本地文档解析子进程已退出 (code={code}, signal={signal})',
    ...imageEditingTranslations.zh,
    ...mediaTranslations.zh,
    // Tray menu
    trayShowWindow: '打开 KoniKoni',
    trayNewTask: '新建任务',
    trayViewCompletedTask: '查看完成的任务',
    trayCompletedTaskTooltip: 'KoniKoni - {count} 个任务已完成',
    traySettings: '设置',
    trayQuit: '退出',

    // Quit confirmation (native dialog shown on user-initiated quit)
    appQuitConfirmTitle: '退出 KoniKoni？',
    appQuitConfirmDetail: 'KoniKoni 关闭期间，定时任务不会运行，也无法回复 IM 消息。',
    appQuitConfirmQuit: '退出',
    appQuitConfirmCancel: '取消',
    taskCompletionNotificationTitle: '任务已完成',
    taskCompletionNotificationBody: '有任务已完成，点击查看结果',
    taskCompletionOverlayDescription: '有任务已完成',
    permissionNotificationTitle: '等待你的确认',
    permissionNotificationBody: 'Agent 请求执行 {toolName}，等待你的确认',
    permissionNotificationBodyGeneric: 'Agent 请求执行操作，等待你的确认',
    questionNotificationTitle: '等待你的回答',
    questionNotificationBody: '需要你回答问题后才能继续',
    // 2026-09-28 起**零引用**：视频生成前那张"确认生成视频？"卡片已按产品要求
    // 去掉（见 main.ts 里 action==='generate' 分支的注释），视频与图片一致直接执行。
    // 词条留着是因为卡片可能再回来（正文原本那几段"耗时较长 / 提交后无法取消 /
    // 链接有时效"是最早被清空的），真删之前先看 main.ts 那段注释。
    mediaVideoConfirmTitle: '确认生成视频？',
    mediaVideoConfirmSubtitle: '当前模型：{model}',
    mediaVideoConfirmGenerate: '确认生成',
    mediaVideoConfirmGenerateDescription: '开始视频生成任务',
    mediaVideoConfirmCancel: '取消',
    mediaVideoConfirmCancelDescription: '暂不生成',
    computerUseAskUserTitle: 'Computer Use',
    computerUseAskUserSubtitle: 'Computer Use 想要操作 Windows 应用。',
    computerUseAskUserQuestion: '是否允许 Computer Use 使用“{app}”？',
    computerUseAskUserAllow: '允许',
    computerUseAskUserDeny: '拒绝',
    computerUseAskUserDenyDescription: '不允许此应用。',
browserCredentialApprovalHeader: '保存的登录信息',
    browserCredentialApprovalTitle: '允许 Agent 自动登录',
    browserCredentialApprovalSubtitle: 'KoniKoni 将在隔离页面中填写，密码不会提供给 Agent。',
    browserCredentialApprovalQuestion: '是否允许 Agent 使用账号 {username} 登录 {origin}？',
    browserCredentialApprovalReason: 'Agent 给出的原因：{reason}',
    browserCredentialApprovalAllow: '允许并继续',
    browserCredentialApprovalAllowDescription: '自动填写已保存的账号密码并继续当前任务',
    browserCredentialApprovalDeny: '拒绝',
    browserCredentialApprovalDenyDescription: '不使用保存的登录信息',
    browserCredentialSelectionQuestion: '选择允许 Agent 用于登录 {origin} 的账号',
    browserCredentialSelectionTitle: '选择登录账号',
    browserCredentialSelectionSubtitle: '选定后，KoniKoni 将自动完成账号密码填写。',
    browserCredentialSelectionDescription: '使用该账号继续登录',
    contextMenuCut: '剪切',
    contextMenuCopy: '复制',
    contextMenuPaste: '粘贴',
    contextMenuSelectAll: '全选',

    // macOS 应用菜单（菜单栏最左侧那一排）
    appMenuAbout: '关于 {appName}',
    appMenuServices: '服务',
    appMenuHide: '隐藏 {appName}',
    appMenuHideOthers: '隐藏其他',
    appMenuShowAll: '全部显示',
    appMenuQuit: '退出 {appName}',
    appMenuEdit: '编辑',
    appMenuUndo: '撤销',
    appMenuRedo: '重做',
    appMenuPasteAndMatchStyle: '粘贴并匹配样式',
    appMenuDelete: '删除',
    appMenuView: '视图',
    appMenuReload: '重新加载',
    appMenuForceReload: '强制重新加载',
    appMenuToggleDevTools: '开发者工具',
    appMenuActualSize: '实际大小',
    appMenuZoomIn: '放大',
    appMenuZoomOut: '缩小',
    appMenuToggleFullScreen: '切换全屏',
    appMenuWindow: '窗口',
    appMenuMinimize: '最小化',
    appMenuZoom: '缩放',
    appMenuFront: '前置全部窗口',
    appMenuClose: '关闭窗口',

    // Windows 窗口菜单（右键标题栏弹出的系统操作）
    windowMenuRestore: '还原',
    windowMenuMinimize: '最小化',
    windowMenuMaximize: '最大化',
    windowMenuClose: '关闭',

    agentBrowserMenuScreenshot: '截图',
    agentBrowserMenuNewBlankPage: '空白页',
    agentBrowserMenuZoom: '缩放',
    agentBrowserMenuZoomOut: '缩小',
    agentBrowserMenuResetZoom: '重置为 100%',
    agentBrowserMenuZoomIn: '放大',
    agentBrowserMenuClearCookies: '清除 Cookie',
    agentBrowserMenuClearCache: '清除缓存',
    agentBrowserMenuUnavailable: '浏览器窗口当前不可用。',
    agentBrowserRuntimeUnavailable: 'Agent 浏览器暂不可用，请稍后重试。',
    agentBrowserMenuOpenFailed: '无法打开浏览器菜单。',
    agentBrowserZoomFailed: '调整浏览器缩放失败。',

    // Session titles (created by ChannelSessionSync)
    coworkDefaultSessionTitle: '新对话',
    cronSessionPrefix: '定时',
    channelPrefixFeishu: '飞书',
    channelPrefixDingtalk: '钉钉',
    channelPrefixWecom: '企微',
    channelPrefixNim: '云信',
    channelPrefixWeixin: '微信',
    channelPrefixNeteaseBee: '小蜜蜂',
    channelPrefixEmail: '邮件',
    // NIM chat type labels
    nimQChat: '圈组',
    nimGroup: '群聊',

    imSessionStoppedReply: '任务已被手动停止。你可以继续发送消息开始新的对话。',

    // Thinking-only hint
    taskThinkingOnly:
      '[模型未输出内容] 模型已完成思考但未生成可见回复。你可以继续对话，让模型重新输出结果。',
    taskEmptyModelResponse:
      '[未收到有效回复] AI 服务未返回可展示内容，请稍后重试或切换模型。',
    // 输出长度上限的**兜底**文案。两个真实出口已换成 coworkErrorOutputLimitReached /
    // ...WithSettings（按 modelSource 分叉，会给出「继续 / 分段完成 / 调大 Token」的处置），
    // 这条只在 resolveOpenClawOutputLimitErrorMessage 返回 null 时兜底 ——
    // 见 openclawRuntimeAdapter.ts 的 handleChatFinal 与 handleChatError 两条出口。
    taskOutputTruncated:
      '[输出未完成] 模型已达到本次输出长度上限。部分结果已保留，但任务未确认完成；你可以继续对话以从中断处继续。',
    taskInterruptedByAppRestart:
      '[任务被中断] 上一轮任务执行到一半时应用退出了，这一轮没有跑完（工具结果没有返回）。可以回复「继续」让我接着做。',

    // Feishu bot install
    feishuVerifyCredentialsFailed: '凭证验证失败，请检查 App ID 和 App Secret 是否正确',
    feishuVerifyFailed: '验证失败',

    // Cowork error messages (shared with renderer via classifyErrorKey)
    coworkErrorAuthInvalid: 'API 密钥无效或已过期，请在设置中检查并更新您的 API 密钥。',
    // ⚠️ 这条与 renderer 侧必须**一字不差**，别当普通词条随手改。本进程的 t() 对
    // 缺失 key 会**原样返回 key 字面量**（见文件末尾的 t()），而错误归类链落库用的
    // 就是这个 t() —— 缺词条就会把 `coworkErrorAuthMissing` 这个名字写进会话内容。
    // 渲染侧判断「这条错误说没说出原因」用的是 isNamedCauseCopy：拿 renderer 的
    // i18nService.t(key)（中文句子）去比落库文本，字面量永远比不中 → hasNamedCause
    // 假 → 错误条一次都不弹，用户只看到「任务执行失败」+ 没有原因。
    // 本条更冤：它是 isSelfHealingCronRunError 收的「自愈型」失败，平时被挂起不落库，
    // 所以一直没暴露出缺词条 —— 可 5 分钟持有窗口走完仍无补跑时，flush 会走
    // surfaceCronRunFailureMessage 落库，那一刻就暴露了。
    // 2026-10-13 现场（钉钉 171434c3）用户看不懂旧文案：catchup 轮跑在凭证同步前，
    // 报「模型凭证未同步成功，请重启应用或重新登录」把纯时序问题说成凭证坏了，
    // 支去干没必要的事。改口说清因果：任务触发时应用没开，现在就绪了，点重试即可。
    // 2026-11-06 用户要求删掉「补跑时未就绪」—— 新用户根本不知道「补跑」是啥。
    coworkErrorAuthMissing: '定时任务触发时应用未启动。现在已就绪，点「重试」即可。',
    // 必须与 renderer 侧同 key 条目一字不差。⚠️ 品牌名这里是**故意**写 NextWork 的：
    // 本进程的 t() 不做品牌替换，而 renderer 的 t() 会把 `LobsterAI` 换掉
    // （shared/branding/openClawBrandText 的 replaceUserVisibleEngineBrandText）——
    // 一边写 LobsterAI、一边被换成 NextWork，isNamedCauseCopy 就永远比不中，错误条
    // 弹不出来。写 NextWork 两边都不再被替换，逐字相同。
    coworkErrorLobsterAILoginExpired: '登录状态已过期，请重新登录后继续使用 KoniKoni 平台模型。',
    coworkErrorOAuthInvalid: 'OAuth 授权已失效或权限不足，请重新授权后重试。',
    coworkErrorModelAccessDenied: '当前账号无权访问该模型，请切换模型或检查服务商账号权限。',
    coworkErrorModelUnavailable: '当前模型已不可用，请重新选择',
    // 「余额用完」只有一种说法（2026-10-12 用户拍板）。原先的
    // 「积分额度已用完，请升级套餐后继续使用。[立即升级/充值]…」有两个问题：
    // 产品里没有「积分」这个概念；带充值链接，而企业员工的余额由管理员充值。
    // 现在与下面的 coworkErrorEnterpriseInsufficientBalance 同句 —— 对话页、
    // IM 回执、定时任务运行历史三处说的是同一句话。
    coworkErrorQuotaExhausted: '当前余额不足，请企业管理员充值后继续使用',
    coworkErrorFreeQuotaExhausted: '当前余额不足，请企业管理员充值后继续使用',
    // 2026-10-13 统一到企业版口径：原先这条写「API 余额不足，请充值后重试。」——
    // 本产品是企业版，员工手上没有自助充值入口。文案与 renderer 侧同名条目一字不差
    //（渲染侧靠整句比对判定「这条错误说没说出原因」）。
    coworkErrorInsufficientBalance: '当前余额不足，请企业管理员充值后继续使用',
    // 「余额够别的、只是不够这一轮」。⚠️ 与上面那句是两个病：账上有钱，只是不足以
    // 覆盖本轮按模型单价预算的预扣额（上游原文 `HTTP 403: 预扣费额度失败, 用户剩余
    // 额度: ¥5.558049, 需要预扣费额度: ¥7.216267`）。主线动作是**换模型**，充值只是
    // 备选，别照抄上面那句的模板。判据与完整分歧见
    // common/coworkErrorClassify.ts 的 CoworkErrorI18nKey.InsufficientBalanceForModelCost。
    coworkErrorInsufficientBalanceForModelCost:
      '本轮预计消耗超出当前余额，可改用消耗更低的模型继续，或请企业管理员充值。',
    // 引擎把套餐 provider 的接入凭证熔断了（不是余额问题）。2026-10-10 诊断包
    // c4de398a：账上有 54,435.71 却被告知「当前余额不足」，真因是引擎那句
    // `…temporarily disabled after a provider auth/billing failure…` 被 billing
    // 规则里的裸词吞了。判据、现场与代价见 common/coworkErrorClassify.ts 的
    // CoworkErrorI18nKey.ProviderCooldown。⚠️ 这句刻意点名「与账号余额无关」，
    // 就是为了打断「去充值」这条错路，改文案时别把这层意思删掉。
    coworkErrorProviderCooldown:
      '该模型的接入凭证被上游临时停用（与账号余额无关），稍后会自动恢复。可先切换其他模型继续。',
    // 企业版余额不足：企业员工自己手上没有充值入口，「请充值后重试」对他不可执行。
    // 对话页（renderer 的 coworkErrorEnterpriseInsufficientBalance）从一开始就说
    // 「请企业管理员充值」，IM 回执与定时任务运行历史也要跟它说同一句 —— 2026-09-26
    // 用户反馈同一个余额不足，运行历史和任务对话页并排看是两句不同的话。
    coworkErrorEnterpriseInsufficientBalance: '当前余额不足，请企业管理员充值后继续使用',
    coworkErrorEnterpriseInsufficientCredit: '您的企业使用授信额度不足，请联系商务人员',
    // 企业套餐额度耗尽（41606~41608）。缺失这三条时 getEnterpriseQuotaErrorMessage
    // 会把 i18n key 原样透出到对话里，用户看到 coworkErrorEnterprise... 这种裸 key。
    coworkErrorEnterpriseMemberQuotaExhausted:
      '企业成员周期额度已用完，请联系企业管理员提升额度或等待下个周期重置。',
    coworkErrorEnterprisePoolExhausted:
      '企业共享额度已用完，请联系企业管理员充值后继续使用。',
    // 不再说「积分包」（2026-10-12 用户拍板：报错里一律不出现「积分」，产品里
    // 用户看得见的额度就叫额度）。语义照旧是过期而不是余额不足 —— 这条要靠管理员
    // **续期**，并进「请充值」那句反而把人领到错路上。
    coworkErrorEnterpriseCreditBatchesExpired:
      '企业额度已过期，请联系企业管理员续期后继续使用。',
    coworkErrorImageAttachmentTooLarge: '图片过大，超出当前模型可接收的范围。请压缩图片后再发送。',
    coworkErrorInputTooLong: '输入内容过长，超出模型上下文限制。',
    // 会话上下文溢出、自动整理（auto-compaction）也救不回来。判据与现场见
    // common/coworkErrorClassify.ts 的 CoworkErrorI18nKey.ContextOverflow
    //（2026-10-12 诊断包 698a3a45）。
    //
    // 与上面 InputTooLong 分开写，是因为**动作相反**：那条是「这次发出去的东西太大」，
    // 缩一缩再发；这条是「这段对话本身装不下」，用户手里没有可缩的东西 —— 出路是整理
    // 上下文或新建对话，两条都在提问卡片上（见 renderer 侧 outputLimitPrompt 的
    // resolveOutputLimitPromptMode，compactionFailed 形态）。
    //
    // ⚠️ 不提「重试」：原样重发必然再撞同一堵墙（撑爆窗口的是历史，不是这一句）。
    //
    // 2026-10-15 当天这句一度被改成与 coworkErrorModelRequestFailed 一字不差、并顺带
    // 把提问卡片摘掉（当时记的理由是用户那句「按照普通报错显示」）；**当天恢复** ——
    // 用户澄清那句话被读反了：「要弹，我之前描述的有问题，这块本身是跟 agent 进行的
    // 交互功能，进行拆分用的。我是说对话过程中的上下文压缩失败的报错**要处理**懂么」。
    //「要处理」= 别把引擎的技术判词原样摆给用户，用那张现成卡片接住它。
    //
    // ⚠️ 这一条**必须与 renderer 侧逐字相同**（同上 coworkErrorModelRequestFailed
    // 那段注释的理由）：它经由 resolveOpenClawRuntimeError 落库成会话里的 system
    // 消息，同时错误条又会用 renderer 的文案渲染一遍 —— 不一致时同一次失败会在
    // 两个位置说成两句话。上面 InputTooLong 那种纯提示型的短文案不适用这个约束。
    coworkErrorContextOverflow:
      '当前对话内容已超出模型可处理的上下文，自动整理也没能继续。请新建对话重新开始，或换用更大上下文的模型；原对话记录仍会保留。',
    coworkErrorMessageTooLarge:
      '本次消息过大，请减少附件、压缩图片或拆分提交。（单次整体需小于 30MB）',
    coworkErrorImageInputNotSupported: '当前模型不支持读图，请切换到支持图像输入的模型后再试。',
    coworkErrorCouldNotProcessPdf: '无法处理 PDF 文件。',
    coworkErrorModelNotFound: '请求的模型不存在或不可用。',
    coworkGatewaySessionSyncTimeout: 'KoniKoni 引擎响应缓慢，消息尚未发送。请等待 1~2 分钟后重新发送；若频繁出现，请检查系统内存与磁盘占用，并将 KoniKoni 加入杀毒软件白名单。',
    coworkErrorTranscriptOversized: '该任务的历史记录过大。为保护 AI 引擎，本次消息未发送；请新建任务继续，原任务记录仍会保留。',
    // 引擎的 transcript 投影正在后台重建（SessionTranscriptProjectionUnavailableError）。
    // 几秒内自愈，用户唯一该做的是「稍等重试」——别写成「新建对话」，那不是必需的。
    // ⚠️ 必须与 renderer/services/i18n.ts 逐字相同。
    coworkErrorTranscriptProjectionRebuilding: 'AI 引擎正在整理这段对话的记录，稍等几秒后重新发送即可，本轮内容不会丢失。',
    coworkErrorGatewayHeapOutOfMemory: '本地 AI 引擎内存不足并已自动重启。当前任务可能过大，请等待恢复后在新任务中继续。',
    coworkErrorSessionFileLocked: '检测到该对话仍有任务在执行，暂时无法发送新消息。任务完成后将自动恢复。',
    coworkErrorGatewayDisconnected: 'AI 引擎连接中断，请重试。',
    // 2026-11-17（诊断包 870cb238）：turn 起跑段网关 ws 客户端连接超时（网关慢启动
    // 窗口）。主进程落库时带 errorKey=GatewayConnectTimeout，渲染侧错误条据此弹出
    // warning。文案刻意说明「已自动重试仍未成功」—— 主进程 retryPreEngineFailureOnce
    // 先就地重试过一轮，落到这条时重试已用尽（用户口径「要么成功，要么失败；失败
    // 显示 warning 组件」）。⚠️ 必须与 renderer/services/i18n.ts 逐字相同。
    coworkErrorGatewayConnectTimeout: 'AI 引擎正在启动，自动重试后仍未连接成功。请再次点击重试，或稍等片刻后重新发送。',
    coworkErrorServiceRestart: 'AI 引擎正在重启，请稍后重试。',
    coworkErrorGatewayDraining: 'AI 引擎正在重启中，请稍等片刻后重试。',
    // 2026-10-22 补「或更换模型」。改因：上游 504 现场（诊断包 ac62432f）里引擎把
    // nginx 120s 网关超时回成 HTML 页，客户端原有判据认不出超时，用户只看到
    // 「模型请求失败…展开技术详情看看具体原因」——把判断推回给了用户。补上超时归类后
    // （见 classifyOpenClawSafeRuntimeErrorMetadata 的 isTimeoutFailure），这句就是用户
    // 唯一的行动指引，得说清两条路：等一下，或者换个模型。与 coworkErrorRateLimit 的
    // 「或者切换其他模型」同一口径。⚠️ 必须与 renderer/services/i18n.ts 逐字相同。
    coworkErrorModelResponseTimeout: '模型响应超时，请稍后重试，或更换模型。',
    coworkErrorNetworkError: '网络连接失败，请检查网络设置后重试。',
    coworkErrorRateLimit: '访问流量太密集啦，短暂等待后重试，或者切换其他模型',
    coworkErrorModelOverloaded: '模型服务当前繁忙或容量不足，请稍后重试。',
    coworkErrorFileWriteFailed: '文件写入失败，请检查保存路径是否存在，或换一个文件名后重试。',
    // 2026-09-28 改文案，与 renderer/services/i18n.ts 的同名 key 保持一致。
    // 原「当前话题可能包含敏感内容，请换个话题后重试。」对定时任务不可执行
    // （那边要改的是任务提示词/素材）。⚠️ 不要再改回「换个话题」，
    // 详见 common/coworkErrorClassify.ts 里 isUpstreamContentInspectionError 的注释。
    //
    // 2026-10-21 再改：把「重试」两个字去掉了，并写明**本轮已停止**。起因是冯岩的现场
    // （Mac 会话 918493c7）：错误条上那颗「重试」的动作是**把上一条用户消息原样再发
    // 一次**，而拦下它的正是那条消息本身 —— 她连着点了六次，六次原样被拦，输入 token
    // 从 207k 涨到 270k。后端同日的结论也是「这种情况按之前的友好提示」。
    // 按钮那半边原本由 coworkActiveError 的 contentFiltered 摘掉（消费方在
    // CoworkSessionDetail 的通用错误条分支）；**2026-10-27 用户推翻**，按钮照常
    // 渲染、正常重试 —— 处置建议由这句文案自己说，界面不替用户拿掉出口。
    // ⚠️ 改这条时同步 src/renderer/services/i18n.ts 里的同名 key（两张表无同步机制）。
    coworkErrorContentFiltered: '当前内容未通过模型服务的安全审核，本轮已停止。请调整相关内容后重新发送。',
    coworkErrorMultimodalContentUnavailable: '附件内容读取失败，请确认文件可访问后重新发送。',
    coworkErrorResourceUnavailable: '请求的服务或资源不可用，请切换模型后重试。',
    coworkErrorRequestParameterInvalid: '请求内容异常，请重新发送或新建对话后重试。',
    coworkErrorModelParameterUnsupported: '当前模型配置暂不兼容，请切换模型后重试。',
    coworkErrorToolCallingUnsupported: '当前模型暂不兼容所需工具，请切换模型后重试。',
    coworkErrorApiModeUnsupported: '当前模型接口暂不兼容此功能，请切换模型后重试。',
    coworkErrorConversationContentInvalid: '对话内容校验失败，请新建对话后重试。',
    coworkErrorServerError: '服务端出现错误，请稍后重试。',
    coworkErrorEngineNotReady: 'AI 引擎正在启动中，请稍等几秒后重试。',
    coworkErrorAgentMissing: '这个数字员工已被删除，对话无法继续。请在左侧新建对话再试。',
    // 2026-11-10 加（11-09/11-10 诊断包定案）。⚠️ 必须与 src/renderer/services/i18n.ts
    // 同名条目一字不差（isNamedCauseCopy 按整句比对）。成因与判据见
    // common/coworkErrorClassify.ts 枚举里 AgentConfigMissing 的注释。
    coworkErrorAgentConfigMissing: '这个数字分身当前不可用：可能刚创建还未同步到本地引擎，或已被删除。刚创建的请稍候重试或重启应用；已删除的请新建分身后重试。',
    serverModelMetadataUnavailable: '平台模型信息暂不可用，请刷新后重试。',
    serverModelRuntimeProfileUnsupported: '该平台模型的任务兼容配置不受当前版本支持。',
    serverModelToolCallingUnavailable: '该模型尚未开放任务工具调用。',
    serverModelAgenticNotReady: '该模型正在进行任务能力验证，请稍后再试。',
    coworkErrorModelStreamEmptySseData:
      '模型流式响应格式异常：模型服务返回了空的 SSE data 帧。请稍后重试，或检查当前模型代理配置。',
    coworkErrorModelStreamOnlyEmptySseData:
      '模型流式响应一直为空：模型服务连续返回空的 SSE data 帧。请稍后重试，或检查当前模型代理配置。',
    // 2026-09-29 与 renderer 对齐（那边 0928 已改）。原先尾句是「请检查模型配置」，
    // 而这两条都是**未归类**的兜底：原因可能是网络、引擎、超时，跟模型配置未必有关，
    // 用户照着查完全是白费功夫。改成引导他做当下能做的两件事：再试一次 / 展开技术详情。
    // 归到这两条的错误一定可重试（动作判定见 coworkActiveError），所以「重试」是准的。
    //
    // 两边必须同文案：这条 system 消息是**主进程**写的（buildTurnErrorDetail → t()，
    // 见 openclawRuntimeAdapter），而错误条是渲染进程渲染的 —— 不一致时同一次失败
    // 会在两个位置说成两句话。2026-09-29 用户反馈的「模型请求失败」包即为实证：
    // 落库的 system 消息是这里的旧文案，界面上已经是 renderer 的新文案。
    coworkErrorUnknown: '任务执行出错。可以点「重试」把这条消息再发一次；如果反复失败，展开「技术详情」看看具体原因。',
    coworkErrorModelRequestFailed: '模型请求失败。可以点「重试」把这条消息再发一次；如果反复失败，展开「技术详情」看看具体原因。',
    // 引擎判「这一跑没有产出可见回复」（incomplete turn）。刻意不说「检查模型配置」：
    // 这不是模型配置问题，用户该做的只是回复「继续」或把问题重发。
    coworkErrorModelNoVisibleReply: '模型这一轮没有生成回复（思考已完成，但没有输出内容）。可以直接回复「继续」，或把问题重新发一次。',
    // 配置/插件热重载打断了正在跑的那一轮。文案与 renderer 一字不差（同
    // coworkErrorAuthMissing 的 ⚠️：本进程 t() 缺词条会落 key 字面量 → 错误条不弹）。
    // 2026-10-12 前缺这一条时，「娱乐新闻」那条 10 分钟任务被 mcp 热重载的
    // `bundle-mcp runtime disposed` 掐死，flush 落库的就是
    // `coworkErrorRuntimeReloaded` 这串名字，对话页因此什么都不显示。
    // [2026-11-11 W1-4] 1111 诊断包 2e712cff（04:26）实锤第三种触发：机器从睡眠
    // 唤醒 → 引擎 host-thaw 重启渠道 → 插件世代翻转 → 在跑轮被作废。原文案
    // 断言「更新了配置或插件」在睡眠场景是谎话——错误串本身（PreparedModelRuntime
    // OwnerNotPublishedError）不含成因证据，分类层无从分辨，所以把成因并列写进
    // 文案。语义红线不动：仍是「可自愈 + 用户不必操作」。
    // [2026-12-02 用户拍板] 「稍后会自动重试，无需操作」是空头支票，删掉：诊断包
    // 71b61898（学习总结，09:40:28 那轮）日志原话「NO auto-retry hook claims this
    // failure (errorKey=coworkErrorRuntimeReloaded)」—— 没有任何自动重试认领这类
    // 失败，该机近 8 天引擎自己补跑 0 次，用户看到的是一直停着的红字。用户原话
    // 「因为我们有重试按钮，报错了用户自己重试就行了」：warning 上恒带「重试」，
    // 文案改指这个出路。同批取消 cron 出口的 5 分钟挂起（isSelfHealingCronRunError）。
    coworkErrorRuntimeReloaded: '刚更新了配置或插件，或系统刚从睡眠唤醒，AI 引擎重启了一下，这一轮被中断。请点击重试。',
    // 2026-11-11 用户拍板：文案与定时任务详情页（coworkErrorCronRunNoResult）统一 ——
    // 同一个引擎原文 `cron: job interrupted by gateway restart` 被两个页面按两个 key
    // 渲染，旧文案「应用重启导致这次任务被中断…重新运行一次即可」与详情页
    // 「常见原因是运行过程中应用退出或被重启」并排读起来是两种说法。
    coworkErrorCronRunInterruptedByRestart: '本次定时任务运行失败：这一轮没有跑完，也没有任何结果。常见原因是运行过程中应用退出或被重启。',
    // 普通对话轮被应用退出 / 重启打断（不是定时任务）。只由主进程 resetRunningSessions
    // 补标时落库，没有引擎原文可归类。文案先说事实（没跑完、没结果）、再说原因、
    // 最后给出路 —— 回答现场用户的「任务没产出就完成了？」。刻意不说模型故障：模型没问题。
    // 与 renderer 侧同句，改一处必须改另一处。
    coworkErrorTurnInterruptedByAppRestart: '这一轮没有跑完，也没有返回结果：运行过程中应用退出或被重启，任务被中断。可以点「重试」重新执行。',
    // 普通对话轮跑满客户端硬上限（默认 1 小时）被停掉（2026-12-03 诊断包「docx 简述周五
    // 北京天气-超时无模型名」）。与 renderer 侧同句，改一处必须改另一处。
    // 文案三点口径（用户原话「人家用户以为内容超长实际上一个也没输出」）：
    //  ① 先说事实 —— 没跑完、**没有产出任何结果**。旧文案「任务因超过最大允许时长而
    //     被自动停止」读起来像「输出内容太长被截断」，其实一个字都没输出；
    //  ② 再说原因 —— 多半是某一步卡住一直没返回。时长用参数（{minutes}，取自
    //     agentTimeoutSeconds），别写死：配置变了文案就成了错话。也不加「[任务超时]」
    //     前缀（报错卡自带标题，前缀只会让它更长更怪）；
    //  ③ 最后给出路 —— 这轮可能已经做了一部分（读文件、查资料），所以是「继续对话
    //     从中断处接着做」，而不是「点重试从头再来」。报错条上的「重试」按钮会重发
    //     上一条消息（见 ModelResponseTimeoutNotice 的说明），两条出路都成立。
    coworkErrorTurnTimedOut: '这一轮没有跑完，也没有产出任何结果：任务运行超过 {minutes} 分钟仍未结束，已自动停止，通常是其中某一步卡住一直没返回。可以继续对话，让它从中断处接着做；或点「重试」重新执行。',
    // 定时任务这一轮在 isolated agent 准备阶段被引擎启动看门狗掐掉（引擎原文
    // `cron: isolated agent setup timed out before runner start`，2026-12-01 诊断包
    // e9832650）。**模型从未被调用**，文案必须先说清这点 —— 旧兜底「任务执行出错」
    // 会把人支去怀疑模型。与 renderer 侧同句，改一处必须改另一处。
    coworkErrorCronSetupTimeout: '本次定时任务未能开始执行：AI 引擎还在准备中，等待超时，模型尚未被调用。常见原因是应用刚启动或引擎正忙，请稍后重试。',
    // 定时任务归属的数字员工已被删除（引擎原文 `cron job agent is unavailable:
    // <agentId>`，2026-12-03 诊断包 e9832650，用户拍板）。**模型从未被调用**，
    // 文案要说清：是执行员工没了、不是模型的问题，以及系统做了什么（任务已停）、
    // 用户该做什么（换一个执行员工再开启）。与 renderer 侧同句，改一处必须改另一处。
    coworkErrorCronAgentDeleted: '本次定时任务未能执行：它原本由一个已被删除的数字员工执行，模型尚未被调用。更换模型也无法解决，任务已自动停止。请编辑任务，改选其他数字员工后再重新开启。',
    // 投递阶段的目标渠道没启用：任务**已经跑完、正文也落进会话了**，只有「发到渠道」
    // 这一步失败（引擎原文 `Unsupported channel: dingtalk-connector`，2026-10-19 现场）。
    // 所以文案必须先说清「已经执行完成」，再指出渠道问题，并明说不是模型的问题 ——
    // 兜底那句「模型请求失败」正是用户被支错方向的原因。
    coworkErrorCronDeliveryTargetUnavailable: '本次任务已执行完成，结果未能发送到目标渠道（该渠道未启用或未配置）。模型和网络均正常，请在渠道设置中启用该渠道。',
    // 操作者把任务停用/暂停，正在跑的那一轮被引擎中止（引擎原文
    // `Cron job disabled by operator.`）。这条的形态翻过多轮（详见
    // openclawRuntimeAdapter 的 settleCronRunDisabledByOperator 注释）：静默 →
    // 错误条（2026-10-12 拍板）→ 第三态中性通知（2026-11-07）→ 走 warning
    // 组件（2026-11-12）→ **2026-11-17 起按报错处理**：会话状态直接置 error，
    // 左侧任务列表那一行亮红色告警。文案本身不变，仍与定时任务详情页 / 运行
    // 历史一字不差 —— 同一个事件在界面上只有一种说法（renderer 侧同 key 的
    // 兄弟条目 scheduledTasksRunCancelledJobPaused 与它同句）。
    coworkErrorCronRunDisabledByOperator: '任务已暂停，正在执行的本次运行已取消。',
    // 操作者把任务删了 / 直接取消了某次运行，正在跑的那一轮被引擎中止（引擎原文
    // `Cron job removed by operator.` 或 `Cancelled by operator.`，见
    // CoworkErrorI18nKey.CronRunCancelledByOperator）。与上一条分开是**刻意的**：
    // 暂停说的是「任务没了这一轮」，这条说的是「这一轮被取消」，定时任务运行历史
    // 也是两句（scheduledTasksRunCancelled）。这里与那句一字不差。
    coworkErrorCronRunCancelledByOperator: '本次运行已取消。',
    // 定时任务**这一轮压根没跑**：引擎在发起模型调用之前探活本地模型代理
    // （47880，2.5 秒超时），探不通就放弃这一轮。2026-10-13 客户机实证 —— 引擎给
    // 的是 `status:"skipped"` **外加**一段完整原因，而会话侧原先只认
    // `status === 'error'`，于是「跳过 + 带原因」被静默结算成「已完成」：界面上
    // 95ms 就显示完成、会话里一个字都没有（CronHistorySync empty history），
    // 用户连问三次「为啥没返回结果，也没报错」。现在它和其它 cron 失败走同一条
    // 路径落进会话并点亮错误条（见 openclawRuntimeAdapter 的 markCronSessionFinished）。
    //
    // 说「暂时无响应」而不是「不可用」：那次探活的失败原因是引擎进程事件循环被
    // 饿死（日志 `timer delayed 12085ms, likely event-loop starvation`，同时
    // `lane=cron active=3`），代理本身是好的。成因是并发，不是模型或账号。
    coworkErrorCronModelPreflightSkipped: '本轮定时任务未执行：模型服务暂时无响应，将在下一次调度时自动重试。',
    // 引擎连终态事件都没给，客户端补报。两种来路：① 等满追踪窗口（2026-10-12 客户机会话
    // da7f4b16 的 21:35 那轮，应用在跑的中途就停了）；② 进程重启后发现上一个进程遗留的
    // 「执行中」。两种用户看到的都只有一条空白，所以文案直说失败 + 点出常见原因，不能只说
    //「没有结果」——用户原话：「失败就是失败？提示啊？」。⚠️ 与 renderer 侧一字不差。
    coworkErrorCronRunNoResult: '本次定时任务运行失败：这一轮没有跑完，也没有任何结果。常见原因是运行过程中应用退出或被重启。',
    // 定时任务**这一轮跑完了、引擎报 ok，却一个字产出都没有**。与上一条的分界是
    // 「跑没跑完」：上一条连终态事件都没等到（客户端等满追踪窗口后补判），这条**有**
    // 终态、引擎认为成功、状态也按成功结算成了 completed —— 只是产出是空的。
    // 现场（2026-10-15 用户报障，会话 d9d12f67 / job 7a8de524「科技早报」）：
    //   11:08:27 [CronRunStatus] … Status running -> completed.
    //   11:09:11 [CronHistorySync] empty history
    // 定时任务页写「已完成」、会话里没有正文。用户原话：「任务你说完成，应该有结果，
    // 但是现在没返回结果懂么？」。成因是**结算顺序**：finished 一到就写 completed，
    // 产出要等延迟同步拉历史才知道，拉到空时没人回头改状态。落点在
    // openclawRuntimeAdapter 的 settleCronRunWithoutOutput。
    coworkErrorCronRunNoOutput: '本次定时任务跑完了，但没有产生任何结果。请重新运行一次。',
    // 定时任务撞上游限流、自动重试额度用尽。与上面那条的分界是「失败之后还能不能
    // 自己做点什么」：上面几条都在说「这次没成，再跑一次」；这一条要说的恰恰相反 ——
    // 客户端已经自动重跑了 3 次（cronJobService 的 RATE_LIMIT_RETRY_MAX_ATTEMPTS），
    // 再让用户「稍后重试」等于让他把那 3 次从头再撞一遍。所以文案的落点是**换模型**。
    // 2026-10-19 用户拍板：「先自动重试3次，失败再友好提示」，提示要「说清状况 +
    // 建议换模型」。为什么不换模型见 CoworkErrorI18nKey.CronRateLimitExhausted。
    // 2026-10-19 二次返工：原句「被限流 / 自动重试 3 次仍未成功 / 稍后手动运行」是公文腔，
    // 用户原话「你提示信息这块人家看的懂么？…大白话你改好几遍？」。改后与既有的
    // coworkErrorRateLimit（普通对话里撞限流那条）共用同一句开头「访问流量太密集啦」——
    // 用户在别处见过这词，认出是同一件事，不至于以为是新毛病。
    // ⚠️ 与 renderer 侧一字不差：渲染侧判「这条错误说没说清原因」是整句比对，分叉就
    // 永远比不中（2026-10-12 踩过）。也**刻意不带任何插值** —— 主进程的 t() 支持
    // 参数、渲染侧的 t(key) 不支持，带参数会在渲染侧露出占位符。
    // ── 定时任务专属报错表（scheduledTasks*）2026-11-04 新增进 main 表 ──
    // 背景与判据见 src/scheduledTask/scheduledTaskOnlyErrorKeys.ts：同一句引擎
    // 原文此前在对话流错误卡（main 落库走通用表）与错误条/详情页/运行历史
    // （渲染侧走任务专属表）落成两句话（2026-10-15 现场实证：限流原文一处说
    // 「访问流量太密集啦」、另一处说「当前任务模型暂不可用」）。统一方向沿用
    // 2026-10-10 用户拍板的「以详情页为准」：main 落库链
    // （openclawRuntimeAdapter.surfaceCronRunFailureMessage）先过任务表。
    // ⚠️ 中文文案与 renderer/i18n 一字不差：渲染侧判「这条错误说没说清原因」
    // （isNamedCauseCopy）是整句前缀比对，两侧漂移错误条会静默失弹。
    // ⚠️ 刻意不带插值 —— 渲染侧 t(key) 不支持参数。
    scheduledTasksLocalProviderRetrying: '本地服务暂未就绪，本次任务已跳过，将在下次计划时间自动重试。',
    // 2026-11-06：退出登录后定时任务照常触发，引擎拿不到本机登录凭证
    //（503 "No auth tokens available"，判据见 scheduledTaskOnlyErrorKeys.ts）。
    // 此前被通用 503 规则说成「服务端出现错误」——用户要求别叫「服务报错」：
    // 事实是账号未登录，主行动=重新登录。
    // ⚠️ 与 renderer/i18n 一字不差（isNamedCauseCopy 整句比对），不带插值。
    scheduledTasksAuthTokensUnavailable: '定时任务触发时账号未登录，本轮未能执行。重新登录后点「重试」即可；若已登录，下个计划时间会自动再跑。',
    scheduledTasksDeliveryChannelRequired: '任务结果无法投递：未检测到可用的消息渠道，任务的投递平台（如钉钉、企业微信）可能已断开连接，请重新连接后再试。',
    scheduledTasksDeliveryChannelUnavailable: '任务结果无法投递：任务指定的投递平台当前不可用，请到 IM 设置里确认该平台已打开并完成连接，或修改任务的投递设置后重试。',
    scheduledTasksLegacyWorkspaceData: '任务未执行：检测到旧版本遗留的工作区数据，请重启应用完成更新后重试。',
    // 2026-11-05：Cron 时区名非法（现场填了 `bejing`）。引擎原文是 croner 层层
    // 包装的英文（`invalid cron.add params: CronDate: Failed to convert date to
    // timezone ...`），一句可行动的中文收口。表单侧已先拦（isValidCronTimeZone），
    // 这条兜住改前存下的任务与历史记录。
    // ⚠️ 与 renderer/i18n 一字不差（isNamedCauseCopy 整句比对），不带插值。
    scheduledTasksInvalidCronTimezone: 'Cron 时区名无效。请填写标准 IANA 时区名；中国时区请填 Asia/Shanghai（beijing、shanghai 这类城市名引擎不认）。',
    scheduledTasksRunCancelledJobPaused: '任务已暂停，正在执行的本次运行已取消。',
    scheduledTasksRunCancelled: '本次运行已取消。',
    // 2026-11-19 产品第 2 条：与 renderer/i18n 一字不差（isNamedCauseCopy 整句
    // 比对），不带插值。判词来源见 scheduledTaskOnlyErrorKeys.ts。
    scheduledTasksRunSlotOverlappedByManualRun: '这次计划执行与手动执行时间相近，已暂停本次执行，任务将在下个计划时间正常运行。',
    // 2026-11-19 产品第 4 条（main 侧落库对话流提示条用）。与 renderer 一字不差。
    scheduledTasksRunQueuedBehindActiveRun: '任务正在执行中，本次执行将在当前运行结束后自动开始。',
    scheduledTasksModelTemporarilyUnavailable: '当前任务模型暂不可用，请稍后重试或更换模型。',
    scheduledTasksFormValidationModelUnavailable: '当前任务模型已不可用，请重新选择',
    coworkErrorCronRateLimitExhausted: '访问流量太密集啦，这个任务自动重试 3 次也没成功。可以给这个任务换个模型，或者晚点再跑一次。',
    // BUG-004（2026-11-03）：超时重试用尽。与上面限流那条同构（说清状况 + 给出路），
    // ⚠️ 与 renderer 侧一字不差，也刻意不带插值（同上）。开头先说「这次运行超时」：
    // 超时被引擎洗成「没有生成回复」的误导（见 timeoutFailure.ts）正靠这条纠正。
    coworkErrorCronTimeoutRetriesExhausted: '这次运行超时了，自动重试 3 次也没成功，本轮已停止。可以稍后手动重跑，或给这个任务换个模型。',
    // [2026-11-16] Auto 兜底介入：连续失败 3 次，从下一轮起自动换模型跑。
    // 中性提示（不是错误条——各轮失败已有各自出口），刻意不带插值（同上纪律）。
    // 不说「重试」：这是切换运行方式，不是把同一轮再跑一遍。落点见
    // CoworkErrorI18nKey.CronAutoFallbackEngaged。
    coworkErrorCronAutoFallbackEngaged: '这个任务已连续失败 {count} 次，接下来会自动换其他模型运行。运行成功后会自动换回原来的模型。',
    coworkErrorCronAutoFallbackModelUnavailable: '这个任务原本指定的模型 {model} 已不在可用模型列表中，目前由自动选择的模型继续执行。请在任务设置里重新选择模型，保存后即恢复为你指定的模型。',
    // [2026-11-16] Auto 兜底用尽：连 6 次失败（3 次原模型 + 3 次自动换模型），
    // 任务开关已自动关闭（配置与历史保留，可手动重新开启）。
    // [2026-11-26 用户拍板] 这条不再进对话流（状态播报不是报错）；文案保留用于
    // 识别存量消息。见 CoworkErrorI18nKey.CronAutoFallbackExhausted。
    coworkErrorCronAutoFallbackExhausted: '这个任务自动换模型后仍连续失败，已达 6 次，任务已自动关闭。可以重新开启任务，或检查任务配置和模型。',
    // cron 无人值守 run 正常静默（模型回 NO_REPLY），会话里补一句说明。**不是错误**：
    // 这一轮本来就没有要交付的东西，所以文案**刻意不提「重新运行」**（那是 CronRunNoOutput
    // 那条的落点 —— 那条是「该有产出却没有」，重跑有意义；这条重跑还是同一个结果）。
    // 要说清的是「为什么界面上什么都没有」：模型判断无需回复，所以这轮正常结束了。
    // 落点与判据见 CoworkErrorI18nKey.CronSilentCompletion。
    coworkErrorCronSilentCompletion: '这个任务这一轮没有需要发送的内容，模型判断无需回复，已正常完成。',
    // 普通对话里那一轮「只承诺、不执行」（模型把规划当成交付，末跳零 tool call），
    // 客户端的自动续写预算已经烧完 —— 补一条**中性提示**（不是错误条）。文案沿用
    // CronRateLimitExhausted 那套口径：说清状况 + 给出路（换模型 / 稍后再发起），
    // **刻意不提「重试」** —— 客户端已经把 3 次重试撞完了，再让用户自己点一次等于
    // 把那 3 次从头再撞一遍。落点与判据见 CoworkErrorI18nKey.TurnRetriesExhausted。
    //
    // ⚠️ 「没真正往下做」这句已于 2026-10-28 删掉（客户机 TWT，会话 2b336b16）：
    // 那条链路**不保证**这一轮真没做事 —— 判据 `looksLikeDeferredExecutionPromise`
    // 本身会误伤（那次模型 43 秒就给出了完整正确的回答，只因末句「建议今天先把…」
    // 命中引导词就被判成承诺句）。对着一个已经答完的现场说「没真正往下做」，用户
    // 会以为自己什么都没拿到，反而重启一次把好结果盖掉。改成「可能还不完整」——
    // 两种现场都成立，把「这个结果够不够用」的判断权交回给看得见内容的人。
    // ⚠️ 与 renderer 侧一字不差（渲染侧判「这条说没说清原因」是整句比对，分叉就永远
    // 比不中）；也**刻意不带插值**（渲染侧 t(key) 不支持参数，会露出占位符）。
    coworkErrorTurnRetriesExhausted: '这一轮自动续写几次仍未推进，回答可能还不完整。可以给这次任务换个模型，或者稍后再发起一次。',
    // 超时 / 突然断开：不落错误条，落一条中性提示（2026-10-22 用户拍板，理由与判据见
    // CoworkErrorI18nKey.ModelResponseTimeoutNotice）。
    // ⚠️ 文案里**不许出现「重试」二字**（用户强调过两遍）：这两类失败原先那条错误条右边挂着
    // 一颗「重试」按钮，可它重发的是整轮，而原样重发必然再撞（上游 120s 网关超时那次，
    // 引擎自己已经撞完三次了）。出路只写「稍后再试 / 更换其他模型」。
    // ⚠️ 与 renderer 侧一字不差（渲染侧判「这条说没说清原因」是整句比对）。
    coworkErrorModelResponseTimeoutNotice: '模型响应超时，稍后再试，或更换其他模型。',
    coworkErrorNetworkErrorNotice: '连接中断，稍后再试，或更换其他模型。',
    coworkErrorCanvasGeometryUnresolvedNotice: '这张图的排版可能还有问题（如节点重叠、连线未接上），可以让我重新画一版。',
    // 客户端主动中止了这一轮（三种「已自动停止」硬停共用，见 CoworkErrorI18nKey.TurnStoppedBySystem）。
    // 落库的那句带运行时数字，由 openclawRuntimeAdapter 拼好写进 metadata.error，不走这里；
    // 本条只给需要一句通用说法的场合，不参与 warning 标题的选取（标题是落库的那句原文）。
    // 文案从「任务」写起、不与三句正文共用「已自动停止」这个开头（见枚举里的说明）。
    // ⚠️ 与 renderer 侧一字不差。
    coworkErrorTurnStoppedBySystem: '任务没能继续推进，已被系统中止。可以重试，或者换一种说法再试。',
    // 引擎拒收了一条没有 agent 归属的会话 key（多 agent 机器上的老会话，claude_session_id
    // 里还是裸 uuid）。文案只讲用户能验证的三件事：谁的问题（这个对话）、能做什么（重试）、
    // 重试也不行时的退路（新建对话）。**刻意不写「模型」「网络」**——它俩都不是原因，
    // 写了就是把用户支去查无关的东西（2026-09-29「模型请求失败」那条兜底文案的教训）。
    // ⚠️ 与 renderer 侧一字不差：渲染侧判「这条错误说没说清原因」是整句比对，分叉就永远
    // 比不中。详见 CoworkErrorI18nKey.AgentSelectionRequired。
    coworkErrorAgentSelectionRequired: '这个对话与引擎的会话绑定已失效，消息没能发出去。点「重试」重新发送；如果反复失败，请新建对话。',
    coworkErrorToolLoopBlocked: '模型重复调用了同一工具，任务已停止以避免无效循环。请重试或换一种说法。',
    // 输出长度上限（stopReason=length）从「未完成」兜底里拆出来单独成条：兜底文案只说
    // 「没有产出」，用户不知道该做什么。两条按**能否调到设置**分叉，判定见
    // resolveOpenClawOutputLimitErrorMessage —— 只有用户自配的 provider 才有
    // 「最大输出 Token」这一项，平台模型（LobsterAIPlan）没有，所以那条不能提设置。
    //
    // 2026-10-10 措辞定稿（当天来回改过三轮，别再往口语化上改）：
    //   ① **书面、精简**。用户原话「不要口语化」「不要说一些奇怪的话」——
    //      「一气写下不完」「老是这样」这种像同事聊天的写法已被否掉。首句沿用
    //      原本那句判词，后面只留动作，不再解释、不再举例。
    //   ② 这两条别说成「对话长度过大」—— 它们说的是**模型还有输出额度、只是一次
    //      写不完**，指去开新对话会把已经做好的部分全丢掉。上下文窗口被写满那种
    //      是**第三种形态**，文案另立（见下面 coworkErrorOutputLimitNoSpace）。
    //   ③ 处置指向错误条上的按钮（「继续 / 新建对话」，见 renderer 的
    //      coworkActiveError.outputLimitStopped），不让用户自己去输入框打「继续」。
    //   ④ 不再提「分几次做」「分批写入文件、用脚本生成大段数据」—— 反复撞上限时
    //      它们才是真解法，但对普通用户等于没说，位置也放不下（用户已否掉）。
    coworkErrorOutputLimitReached:
      '模型单次回复达到了输出长度上限，任务没有完成。点「继续」让它接着写。',
    coworkErrorOutputLimitReachedWithSettings:
      '模型单次回复达到了输出长度上限，任务没有完成。点「继续」让它接着写，或在模型设置里调大「最大输出 Token」。',
    // 输出长度上限的**第三种形态**（2026-10-10，诊断包 b8c1ad37 实证）：引擎给
    // stopReason=length，但这一轮**一个字都没吐出来** —— 它的原文是
    // "Agent couldn't generate a response."，正是引擎 reasoning-only retries
    // exhausted 那条出口（见 openclaw 的 terminal-resolution.ts）。
    //
    // 它的真实成因不是「模型话太多、一次写不完」，而是**上下文窗口已经写满**：
    // 同一时刻的引擎日志是
    //   `[completions] clamp_max_tokens … requested=32768 output=1
    //    effectiveContext=200000 estimatedInput=200670`
    // —— 输入顶穿了窗口，输出额度被夹到 **1 个 token**，模型吐一个 reasoning
    // token 就撞 length；引擎重试两次仍没有可见输出，才判 incomplete turn。
    //
    // 所以这条**绝不能复用上面两条**（它们都指向「继续」）：点「继续」发出去的
    // 还是那 200k 上下文，还是被夹到 1，用户会原地撞墙撞到放弃。正解是新建对话。
    //
    // 判据只看引擎证据：stopReason=length **且**这一轮几乎没有可见输出。两条来路
    //（见 resolveOpenClawOutputLimitErrorMessage 的第三参数）：① 一个字都没吐，
    // 引擎原文归类为 ModelNoVisibleReply；② 吐了 1 个 token 就撞 length
    //（isOutputLimitNoSpaceVisibleText，2026-10-14 诊断包 7edb406b 补）——
    // 后者原先从 chat.final 那条出口漏过去，被当成「模型话太多写不完」，卡片只给
    // 「继续」，点一次撞一次。
    coworkErrorOutputLimitNoSpace:
      '这次对话的内容已经超出模型能处理的长度，模型没有空间生成回复。请新建对话继续。',
    coworkBtwDisconnected: 'AI 引擎连接中断，顺便问问未能完成。',
    coworkBtwTimeout: '顺便问问等待回答超时，请重试。',
    coworkBtwInvalidResult: 'AI 引擎返回了无效的顺便问问结果。',
    coworkBtwFailed: '顺便问问回答失败，请重试。',
    coworkBtwRequestRequired: '会话、运行标识和问题不能为空。',
    coworkBtwInvalidIdentifier: '顺便问问的会话或运行标识无效。',
    coworkBtwQuestionRequired: '请输入顺便问问的问题。',
    coworkBtwSingleLine: '顺便问问暂时只支持单行问题。',
    coworkBtwResultTruncated: '（回答过长，已截断）',
    coworkBtwAlreadyPending: '当前对话已有一个正在回答的顺便问问。',
    coworkBtwRunConflict: '顺便问问的运行标识与现有任务冲突。',
    coworkBtwSessionNotFound: '找不到会话 {sessionId}。',
    coworkBtwUnavailable: '当前运行时暂不支持顺便问问。',
    coworkBtwSubmitFailed: '提交顺便问问失败。',
    coworkBtwNoPending: '找不到正在回答的顺便问问。',
    coworkBtwStopFailed: '停止顺便问问失败，请重试。',
    imErrorPrefix: '处理消息时出错',

    // Exec approval continuation
    execApprovalApproved: '用户已确认执行该命令，请检查执行结果并继续。',
    execApprovalDenied: '用户已拒绝执行该命令。',

    // Skill manager errors
    skillErrNoSkillMd: '来源中未找到 SKILL.md',
    skillErrInvalidSource:
      '无效的技能来源。支持 owner/repo、仓库链接、npm 包名、ClawHub 链接或 GitHub tree/blob 链接。',
    skillErrClawhubNotFound: '在 ClawHub 上未找到该技能，请检查链接是否正确。',
    skillErrClawhubDownloadFailed: '从 ClawHub 下载技能失败，请稍后重试。',

    // Auth quota
    authPlanFree: '免费',
    authPlanStandard: '标准',

    // Data migration dialogs
    dataMigrationBackupDialogTitle: '备份 KoniKoni 数据',
    dataMigrationRestoreDialogTitle: '导入 KoniKoni 数据备份',
    dataMigrationBackupArchiveFilter: 'KoniKoni 备份包',
    dataMigrationAllFilesFilter: '所有文件',
    dataMigrationBackupBlockedByActiveWorkloads:
      '当前有正在运行的 Agent 或定时任务，请停止或等待任务完成后再备份。',
    dataMigrationRestoreProgressTitle: '正在导入 KoniKoni 数据',
    dataMigrationRestoreProgressDesc: '正在恢复备份并校验数据，完成后应用会自动重启。',
    dataMigrationRestoreProgressWarning: '请不要关闭应用或重启电脑，否则可能中断本次数据迁移。',

    // ── IM pairing (state lives in the OpenClaw gateway, not client JSON) ──
    imPairingGatewayUnavailable: 'AI 引擎尚未连接，请待网关启动后重试。',
    imPairingInvalidTarget: '配对平台或机器人账号无效。',
    imPairingRequestNotFound: '配对码不存在、已过期或已处理，请核对机器人账号和配对码。',
    imPairingCodeAmbiguous: '该配对码对应多个请求，请在具体机器人账号下操作。',
    imPairingInvalidResponse: 'AI 引擎配对接口返回异常，请确认已更新内置引擎。',
    imPairingOperationFailed: '无法确认配对操作是否完成，请稍后重试：{error}',

    // ── IM connectivity test messages ───────────────────────────────────
    // Common
    imMissingCredentials: '缺少必要配置项: {fields}',
    imFillCredentials: '请补全配置后重新测试连通性。',
    imAuthProbeTimeout: '鉴权探测超时',
    imAuthFailed: '鉴权失败: {error}',
    imAuthFailedSuggestion: '请检查 ID/Secret/Token 是否正确，且机器人权限已开通。',
    imChannelEnabledNotConnected: 'IM 渠道已启用但当前未连接。',
    imChannelEnabledNotConnectedSuggestion: '请检查网络、机器人配置和平台侧事件开关。',
    imChannelRunning: 'IM 渠道已启用且运行正常。',
    imChannelNotEnabled: 'IM 渠道当前未启用。',
    imChannelNotEnabledSuggestion: '请点击对应 IM 渠道胶囊按钮启用该渠道。',
    imNoInboundAfter2Min: '已连接超过 2 分钟，但尚未收到任何入站消息。',
    imNoInboundSuggestion: '请确认机器人已在目标会话中，或按平台规则 @机器人 触发消息。',
    imInboundDetected: '已检测到入站消息。',
    imGatewayJustStarted: '网关刚启动，入站活动检查将在 2 分钟后更准确。',
    imNoOutbound: '已收到消息，但尚未观察到成功回发。',
    imNoOutboundSuggestion: '请检查消息发送权限、机器人可见范围和会话回包权限。',
    imOutboundDetected: '已检测到成功回发消息。',
    imNoInboundForOutboundCheck: '尚未收到可用于评估回发能力的入站消息。',
    imRecentError: '最近错误: {error}',
    imRecentErrorConnectedSuggestion: '当前已连接，但建议修复该错误避免后续中断。',
    imRecentErrorDisconnectedSuggestion: '该错误可能阻断对话，请优先修复后重试。',
    imConfigIncomplete: '配置不完整',
    imUnknownPlatform: '未知平台。',

    // QQ
    imQqOpenClawHint: 'QQ 通过 KoniKoni 运行时运行，Bot 将在 KoniKoni Gateway 启动后自动连接。',
    imQqMentionHint: '频道中需 @机器人 触发对话，也支持私信和群聊。',
    imQqAuthPassed: 'QQ 鉴权通过（AccessToken 已获取）。',
    imEmailImapAuthPassed: 'IMAP 邮箱登录验证通过。',
    imEmailImapAuthFailed: 'IMAP 邮箱登录验证失败',
    imEmailWsAuthPassed: 'API Key 已配置。',
    imQqAccessTokenFailed: '获取 AccessToken 失败',
    imQqFillAppIdSecret: '请补全 AppID 和 AppSecret 后重新测试连通性。',
    imQqAuthFailed: 'QQ 鉴权失败: {error}',
    imQqCheckAppIdSecret: '请检查 AppID 和 AppSecret 是否正确，且机器人权限已开通。',

    // Telegram
    imTelegramMissingBotToken: '缺少必要配置项: botToken',
    imTelegramFillBotToken: '请补全 Bot Token 后重新测试连通性。',
    imTelegramAuthPassed: 'Telegram Bot 鉴权通过: @{username}',
    imTelegramAuthFailed: 'Telegram Bot 鉴权失败: {error}',
    imTelegramAuthFailedUnknown: '未知错误',
    imTelegramCheckToken: '请检查 Bot Token 是否正确。',
    imTelegramCheckTokenNetwork: '请检查 Bot Token 是否正确，且网络通畅。',
    imTelegramOpenClawHint:
      'Telegram 通过 KoniKoni 运行时运行，Bot 将在 KoniKoni Gateway 启动后自动连接。',

    // Discord
    imDiscordMissingBotToken: '缺少必要配置项: botToken',
    imDiscordFillBotToken: '请补全 Bot Token 后重新测试连通性。',
    imDiscordAuthPassed: 'Discord Bot 鉴权通过（Bot: {username}）。',
    imDiscordAuthFailed: 'Discord Bot 鉴权失败: {error}',
    imDiscordCheckTokenNetwork: '请检查 Bot Token 是否正确，且网络通畅。',
    imDiscordOpenClawHint:
      'Discord 通过 KoniKoni 运行时运行，Bot 将在 KoniKoni Gateway 启动后自动连接。',
    imDiscordGroupMention: 'Discord 群聊中仅响应 @机器人的消息。',

    // Feishu
    imFeishuFillAppIdSecret: '请补全 App ID 和 App Secret 后重新测试连通性。',
    imFeishuAuthPassed: '飞书鉴权通过（Bot: {botName}）',
    imFeishuAuthFailed: '飞书鉴权失败: {error}',
    imFeishuCheckAppIdSecret: '请检查 App ID 和 App Secret 是否正确。',
    imFeishuOpenClawHint:
      '飞书通过 KoniKoni 运行时运行，Bot 将在 KoniKoni Gateway 启动后自动连接。',
    imFeishuGroupMention: '飞书群聊中仅响应 @机器人的消息。',
    imFeishuGroupMentionSuggestion: '请在群聊中使用 @机器人 + 内容触发对话。',
    imFeishuEventSubscription: '飞书需要开启消息事件订阅（im.message.receive_v1）才能收消息。',
    imFeishuEventSubscriptionSuggestion: '请在飞书开发者后台确认事件订阅、权限和发布状态。',
    imFeishuAuthPassedWithBot: '飞书鉴权通过（Bot: {botName}）。',

    // DingTalk
    imDingtalkFillClientIdSecret: '请补全 Client ID 和 Client Secret 后重新测试连通性。',
    imDingtalkAuthPassed: '钉钉鉴权通过。',
    imDingtalkAuthFailed: '钉钉鉴权失败: {error}',
    imDingtalkCheckClientIdSecret:
      '请检查 Client ID 和 Client Secret 是否正确，且机器人权限已开通。',
    imDingtalkOpenClawHint:
      '钉钉通过 KoniKoni 运行时运行，Bot 将在 KoniKoni Gateway 启动后自动连接。',
    imDingtalkBotMembership: '钉钉机器人需被加入目标会话并具备发言权限。',
    imDingtalkBotMembershipSuggestion: '请确认机器人在目标会话中，且企业权限配置允许收发消息。',

    // WeCom
    imWecomFillBotIdSecret: '请补全 Bot ID 和 Secret 后重新测试连通性。',
    imWecomConfigReady: '企业微信配置已就绪（Bot ID: {botId}）。',
    imWecomOpenClawHint:
      '企业微信通过 KoniKoni 运行时运行，Bot 将在 KoniKoni Gateway 启动后自动连接。',
    imWecomConfigReadyOpenClaw: '企业微信配置已就绪（Bot ID: {botId}），通过 KoniKoni 运行。',

    // Weixin
    imWeixinNotEnabled: '微信渠道当前未启用。',
    imWeixinEnableSuggestion: '请启用微信渠道后重新测试连通性。',
    imWeixinConfigReady: '微信配置已就绪。',
    imWeixinOpenClawHint:
      '微信通过 KoniKoni 运行时运行，Bot 将在 KoniKoni Gateway 启动后自动连接。',
    imWeixinConfigReadyOpenClaw: '微信配置已就绪，通过 KoniKoni 运行。',
    // 与 renderer/services/i18n.ts 的同名 key 一致：主进程没有办法复用渲染层
    // 的字典，而 `weixinQrLoginWait` 客户端超时的结果要直接显示给用户看。
    imWeixinQrExpired: '二维码已过期，请重新获取',
    imWeixinQrInvalidResponse: '未能获取有效的微信二维码，请重试；若持续失败，请更新应用。',

    // NIM
    imNimFillCredentials: '请补全 AppKey、Account 和 Token 后重新测试连通性。',
    imNimConfigReady: '云信配置已就绪（Account: {account}）。',
    imNimOpenClawHint: '云信通过 KoniKoni 运行时运行，Bot 将在 KoniKoni Gateway 启动后自动连接。',
    imNimP2pOnly: '云信 IM 当前仅支持 P2P（私聊）消息。',
    imNimP2pOnlySuggestion: '请通过私聊方式向机器人账号发送消息触发对话。',

    // Xiaomifeng
    imNeteaseBeeConfigReady: '小蜜蜂配置已就绪（Client ID: {clientId}）。',

    // POPO
    imPopoFillWebhookCredentials: '请补全 appKey、appSecret、token 和 aesKey 后重新测试连通性。',
    imPopoFillWsCredentials: '请补全 appKey、appSecret 和 aesKey 后重新测试连通性。',
    imPopoConfigReady: 'POPO 配置已就绪。',
    imPopoOpenClawHint: 'POPO 通过 KoniKoni 运行时运行，Bot 将在 KoniKoni Gateway 启动后自动连接。',
    imPopoConfigReadyOpenClaw: 'POPO 配置已就绪，通过 KoniKoni 运行。',

    // Email Channel
    emailSettings: '邮件设置',
    emailInstance: '邮箱账号',
    addEmailInstance: '添加邮箱账号',
    emailInstanceName: '账号名称',
    emailInstanceNamePlaceholder: '例如：工作邮箱',
    emailAddress: '邮箱地址',
    emailAddressPlaceholder: 'user@example.com',
    emailPassword: '密码',
    emailPasswordPlaceholder: '邮箱密码或应用专用密码',
    emailApiKey: 'API Key',
    emailApiKeyPlaceholder: 'ck_live_xxxxxxxx',
    getApiKey: '获取 API Key',
    apiKeyHint: '点击「获取 API Key」按钮在浏览器中完成邮箱验证',
    emailTransportMode: '传输模式',
    emailTransportImap: 'IMAP/SMTP（传统模式）',
    emailTransportWs: 'WebSocket（安全模式，无需密码）',
    emailAgentBinding: '绑定 Agent',
    emailAgentBindingHint: '该邮箱的所有邮件对话将路由到选定的 Agent',
    emailAllowFrom: '允许的发件人（白名单）',
    emailAllowFromPlaceholder: 'user@example.com\n*.trusted-domain.com\n*@company.com',
    emailAllowFromHint: '支持通配符，每行一个。留空表示接受所有发件人。',
    emailAdvancedOptions: '高级选项',
    emailImapSmtpConfig: 'IMAP/SMTP 服务器配置',
    emailImapHost: 'IMAP Host',
    emailImapPort: 'IMAP Port',
    emailSmtpHost: 'SMTP Host',
    emailSmtpPort: 'SMTP Port',
    emailServerConfigHint: '留空则自动根据邮箱域名推断',
    emailReplyStrategy: '回复策略',
    emailReplyMode: '回复模式',
    emailReplyModeImmediate: '立即发送（流式，每个块一封邮件）',
    emailReplyModeAccumulated: '累积发送（流式，缓冲后一封邮件）',
    emailReplyModeComplete: '完成后发送（等待完整回复）',
    emailReplyTo: '回复范围',
    emailReplyToSender: '仅回复发件人',
    emailReplyToAll: '回复发件人 + 所有收件人',
    emailA2aConfig: 'Agent-to-Agent 配置',
    emailA2aEnabled: '启用 A2A',
    emailA2aAgentDomains: 'Agent 域名',
    emailA2aAgentDomainsPlaceholder: 'agents.example.com',
    emailA2aAgentDomainsHint: '允许进行 Agent 协作的域名，每行一个',
    emailA2aMaxTurns: 'A2A最大往返次数',
    emailConnectivityFailAlert: '连通性测试失败，请检查配置',
    emailConnected: '已连接',
    emailDisconnected: '未连接',
    emailSaveSuccess: '配置已保存',
    emailSaveError: '保存失败',
    emailValidationError: '配置验证失败',
    emailMaxInstancesExceeded: '最多支持 {count} 个邮箱账号',
    emailDuplicateEmail: '邮箱地址「{email}」重复',
    emailDuplicateInstanceId: '实例 ID「{id}」重复',
    emailInvalidEmail: '邮箱地址格式不正确',
    emailMissingPassword: '实例「{name}」使用 IMAP 模式但未填写密码',
    emailMissingApiKey: '实例「{name}」使用 WebSocket 模式但未填写 API Key',
    emailInvalidApiKey: '实例「{name}」的 API Key 格式不正确（应以 ck_ 开头）',
    emailGatewayRestarting: '正在重启 KoniKoni Gateway...',
    emailDeleteConfirm: '确定要删除邮箱账号「{name}」吗？',
    emailEnterValidEmailFirst: '请先填写有效的邮箱地址',
    emailVerifyInBrowserAndPaste: '请在浏览器中完成验证，然后将 API Key 粘贴回来',
    testConnection: '测试连接',
    emailTestSuccess: '连接测试成功！',
    emailTestFailed: '连接测试失败：{error}',

    htmlShareAccessModeUpdateFailed: '访问方式更新失败。',
    htmlShareStatusUpdateFailed: '分享开关更新失败。',
    nodeDeploymentAccessStatusApplyFailed: '服务已部署，但访问状态更新失败：{message}',

    'enterprise.updateBlocked': '版本更新由企业统一管理',

    dshWorkbenchTitle: 'DeepSeek Harness 工作台（实验）',
    dshPlanProviderName: '套餐',
  },
  en: {
    storageStartupFailedTitle: 'KoniKoni cannot safely open local data',
    storageStartupFailedBody: 'The historical data directory for this release could not be opened safely. The database may be missing, damaged, or inaccessible. No data was moved or merged on this startup. Keep all data directories and backups, and contact support. Do not delete any data directories.',
    brandMigrationTitle: 'Preparing your KoniKoni',
    brandMigrationProgress: 'Migrating your data\n\nKoniKoni will open automatically when finished. Please keep your computer on.',
    brandMigrationFailedTitle: 'KoniKoni data migration did not finish',
    brandMigrationFailedBody: 'Your original data is preserved. Close the previous app, check free disk space and folder permissions, then retry. If both folders contain data, keep both and contact support. Do not delete the original data folder.',
    localKbDirectoryChanged: 'The library changed during organizing. Please try again.',
    localKbUndoUnavailable: 'The folders changed after organizing or were already restored, so this can no longer be undone.',
    // Knowledge audit: local document parser child process (P0-4-1), also surfaced as a job failure reason.
    knowledgeAuditParseTimeout: 'Parsing timed out',
    knowledgeAuditParserClosed: 'The local document parser was shut down',
    knowledgeAuditUploadUnsupportedFormat: 'File format .{extension} cannot be uploaded to Tianwen (supported: {supported})',
    knowledgeAuditFileTooLarge: 'File exceeds the size limit of {limit} bytes: {size}',
    knowledgeAuditLegacyOfficeFormat: 'Legacy Office format .{extension} is not supported. Convert it to .docx/.xlsx/.pptx before auditing.',
    knowledgeAuditUnsupportedFormat: 'Unsupported file format .{extension} (supported: {supported})',
    knowledgeAuditFileMissing: 'File does not exist: {path}',
    knowledgeAuditPathNotFile: 'Path is not a file: {path}',
    knowledgeAuditParserNotImplemented: 'No parser has been implemented for format .{extension} yet',
    knowledgeAuditParseFailed: 'Parsing failed: {message}',
    knowledgeAuditParserWorkerError: 'Local document parser child process error: {message}',
    knowledgeAuditParserWorkerExited: 'Local document parser child process exited (code={code}, signal={signal})',
    ...imageEditingTranslations.en,
    ...mediaTranslations.en,
    // Tray menu
    trayShowWindow: 'Open KoniKoni',
    trayNewTask: 'New Task',
    trayViewCompletedTask: 'View Completed Task',
    trayCompletedTaskTooltip: 'KoniKoni - {count} completed task(s)',
    traySettings: 'Settings',
    trayQuit: 'Quit',

    // Quit confirmation (native dialog shown on user-initiated quit)
    appQuitConfirmTitle: 'Quit KoniKoni?',
    appQuitConfirmDetail: 'While KoniKoni is closed, scheduled tasks will not run and IM messages will not be answered.',
    appQuitConfirmQuit: 'Quit',
    appQuitConfirmCancel: 'Cancel',
    taskCompletionNotificationTitle: 'Task Complete',
    taskCompletionNotificationBody: 'A task has finished. Click to view the result.',
    taskCompletionOverlayDescription: 'Task complete',
    permissionNotificationTitle: 'Waiting for Your Confirmation',
    permissionNotificationBody: 'The agent requests to run {toolName} and is waiting for your confirmation.',
    permissionNotificationBodyGeneric: 'The agent requests to run an action and is waiting for your confirmation.',
    questionNotificationTitle: 'Waiting for Your Answer',
    questionNotificationBody: 'Waiting for your answer to continue.',
    // Unreferenced since 2026-09-28: the "Confirm video generation?" card was
    // removed at the product owner's request (see the action==='generate' branch
    // in main.ts) - video now runs straight through like image. Kept in case the
    // card comes back; check that comment in main.ts before deleting.
    mediaVideoConfirmTitle: 'Confirm video generation?',
    mediaVideoConfirmSubtitle: 'Current model: {model}',
    mediaVideoConfirmGenerate: 'Generate',
    mediaVideoConfirmGenerateDescription: 'Start the video generation task',
    mediaVideoConfirmCancel: 'Cancel',
    mediaVideoConfirmCancelDescription: 'Do not generate',
    computerUseAskUserTitle: 'Computer Use',
    computerUseAskUserSubtitle: 'Computer Use wants to control a Windows application.',
    computerUseAskUserQuestion: 'Allow Computer Use to use "{app}"?',
    computerUseAskUserAllow: 'Allow',
    computerUseAskUserDeny: 'Deny',
    computerUseAskUserDenyDescription: 'Do not allow this app.',
browserCredentialApprovalHeader: 'Saved login',
    browserCredentialApprovalTitle: 'Allow Agent sign-in',
    browserCredentialApprovalSubtitle: 'KoniKoni fills the isolated page without revealing the password to the Agent.',
    browserCredentialApprovalQuestion: 'Allow the Agent to sign in to {origin} as {username}?',
    browserCredentialApprovalReason: 'Reason from the Agent: {reason}',
    browserCredentialApprovalAllow: 'Allow and continue',
    browserCredentialApprovalAllowDescription: 'Fill the saved username and password and continue the current task',
    browserCredentialApprovalDeny: 'Deny',
    browserCredentialApprovalDenyDescription: 'Do not use the saved login',
    browserCredentialSelectionQuestion: 'Choose an account the Agent may use to sign in to {origin}',
    browserCredentialSelectionTitle: 'Choose a sign-in account',
    browserCredentialSelectionSubtitle: 'KoniKoni will fill the selected account automatically.',
    browserCredentialSelectionDescription: 'Continue with this account',
    contextMenuCut: 'Cut',
    contextMenuCopy: 'Copy',
    contextMenuPaste: 'Paste',
    contextMenuSelectAll: 'Select All',

    // macOS application menu (the leftmost menus in the system menu bar)
    appMenuAbout: 'About {appName}',
    appMenuServices: 'Services',
    appMenuHide: 'Hide {appName}',
    appMenuHideOthers: 'Hide Others',
    appMenuShowAll: 'Show All',
    appMenuQuit: 'Quit {appName}',
    appMenuEdit: 'Edit',
    appMenuUndo: 'Undo',
    appMenuRedo: 'Redo',
    appMenuPasteAndMatchStyle: 'Paste and Match Style',
    appMenuDelete: 'Delete',
    appMenuView: 'View',
    appMenuReload: 'Reload',
    appMenuForceReload: 'Force Reload',
    appMenuToggleDevTools: 'Toggle Developer Tools',
    appMenuActualSize: 'Actual Size',
    appMenuZoomIn: 'Zoom In',
    appMenuZoomOut: 'Zoom Out',
    appMenuToggleFullScreen: 'Toggle Full Screen',
    appMenuWindow: 'Window',
    appMenuMinimize: 'Minimize',
    appMenuZoom: 'Zoom',
    appMenuFront: 'Bring All to Front',
    appMenuClose: 'Close Window',

    // Windows window menu (system actions on right-clicking the title bar)
    windowMenuRestore: 'Restore',
    windowMenuMinimize: 'Minimize',
    windowMenuMaximize: 'Maximize',
    windowMenuClose: 'Close',

    agentBrowserMenuScreenshot: 'Screenshot',
    agentBrowserMenuNewBlankPage: 'Blank page',
    agentBrowserMenuZoom: 'Zoom',
    agentBrowserMenuZoomOut: 'Zoom out',
    agentBrowserMenuResetZoom: 'Reset to 100%',
    agentBrowserMenuZoomIn: 'Zoom in',
    agentBrowserMenuClearCookies: 'Clear Cookie',
    agentBrowserMenuClearCache: 'Clear cache',
    agentBrowserMenuUnavailable: 'The browser window is unavailable.',
    agentBrowserRuntimeUnavailable: 'The Agent browser is temporarily unavailable. Try again later.',
    agentBrowserMenuOpenFailed: 'Failed to open the browser menu.',
    agentBrowserZoomFailed: 'Failed to adjust browser zoom.',

    // Session titles
    coworkDefaultSessionTitle: 'New Chat',
    cronSessionPrefix: 'Cron',
    channelPrefixFeishu: 'Feishu',
    channelPrefixDingtalk: 'DingTalk',
    channelPrefixWecom: 'WeCom',
    channelPrefixNim: 'NIM',
    channelPrefixWeixin: 'WeChat',
    channelPrefixNeteaseBee: 'Xiaomifeng',
    channelPrefixEmail: 'Email',
    // NIM chat type labels
    nimQChat: 'QChat',
    nimGroup: 'Group',

    imSessionStoppedReply:
      'The task was manually stopped. You can send a new message to start a fresh conversation.',

    // OAuth flow messages
    qwenOAuthRequestingDeviceCode: 'Requesting device authorization code...',
    qwenOAuthOpeningBrowser: 'Opening browser for authorization...',
    qwenOAuthWaitingForUser: 'Waiting for user authorization...',
    qwenOAuthSuccess: 'OAuth authorization successful',
    qwenOAuthFailed: 'OAuth authorization failed',
    qwenOAuthTimeout: 'OAuth authorization timeout',
    // Thinking-only hint
    taskThinkingOnly:
      '[No output] The model finished thinking but did not generate a visible reply. You can continue the conversation to ask it to output the result.',
    taskEmptyModelResponse:
      '[No usable reply] The AI service did not return displayable content. Please try again later or switch models.',
    // Fallback only — both real exits use coworkErrorOutputLimitReached /
    // ...WithSettings (see handleChatFinal / handleChatError in openclawRuntimeAdapter.ts).
    taskOutputTruncated:
      '[Output incomplete] The model reached the output limit for this response. The partial result was preserved, but the task is not confirmed complete. Continue the conversation to resume.',
    taskInterruptedByAppRestart:
      '[Task interrupted] The app exited while the previous task was still running, so that turn never finished (its tool result never came back). Reply "continue" to resume.',

    // Feishu bot install
    feishuVerifyCredentialsFailed:
      'Credential validation failed. Please check your App ID and App Secret.',
    feishuVerifyFailed: 'Verification failed',

    // Cowork error messages
    coworkErrorAuthInvalid: 'Invalid or expired API key. Please check and update your API key in settings.',
    // Must match the renderer copy word for word — see the ⚠️ note on the Chinese
    // coworkErrorAuthMissing entry above (a missing key here lands in the session as
    // the literal key name, and the renderer's isNamedCauseCopy can't match it, so
    // the error banner never appears).
    coworkErrorAuthMissing:
      'The app was not running when this scheduled task fired. It is ready now — just hit "Retry".',
    // Keep the brand as NextWork — see the note on the Chinese entry above.
    coworkErrorLobsterAILoginExpired:
      'Your login session has expired. Sign in again to continue using KoniKoni platform models.',
    coworkErrorOAuthInvalid: 'OAuth authorization is invalid or missing required access. Re-authenticate and try again.',
    coworkErrorModelAccessDenied: 'This account is not allowed to access the selected model. Switch models or check provider account permissions.',
    coworkErrorModelUnavailable: 'Model unavailable. Please select another',
    coworkErrorQuotaExhausted: 'Insufficient balance. Ask your enterprise administrator to recharge and try again.',
    coworkErrorFreeQuotaExhausted: 'Insufficient balance. Ask your enterprise administrator to recharge and try again.',
    coworkErrorInsufficientBalance: 'Insufficient balance. Ask your enterprise administrator to recharge and continue.',
    // Not the same fault as the line above: the account does have funds, just not
    // enough to cover this run's pre-deduction estimate at the model's unit price
    // (upstream: `HTTP 403: 预扣费额度失败, 用户剩余额度: ¥5.55, 需要预扣费额度: ¥7.21`).
    // Switching to a cheaper model is the primary fix, so don't echo "top up".
    // See CoworkErrorI18nKey.InsufficientBalanceForModelCost in common/coworkErrorClassify.ts.
    coworkErrorInsufficientBalanceForModelCost:
      "This run's estimated cost exceeds the current balance. Switch to a lower-cost model, or ask your enterprise admin to top up.",
    // Upstream cooled down this model's access credential — NOT a balance problem.
    // See CoworkErrorI18nKey.ProviderCooldown in common/coworkErrorClassify.ts
    // (2026-10-10 diagnostics bundle c4de398a). Keep the "not a balance issue"
    // clause: it is what stops users from going off to top up.
    coworkErrorProviderCooldown:
      'This model\'s access credential has been temporarily disabled upstream (not a balance issue). It will recover automatically — switch to another model in the meantime.',
    // Enterprise-flavoured counterpart, matching the renderer's copy so the chat
    // page and the IM / scheduled-task surfaces say the same thing.
    coworkErrorEnterpriseInsufficientBalance:
      'Insufficient balance. Ask your enterprise administrator to recharge and try again.',
    coworkErrorEnterpriseInsufficientCredit:
      'Your enterprise has insufficient available credits. Please contact your sales representative.',
    // Enterprise plan quota exhaustion (41606~41608). Without these entries
    // getEnterpriseQuotaErrorMessage leaks the raw i18n key into the chat.
    coworkErrorEnterpriseMemberQuotaExhausted:
      'Your member quota for this cycle has been used up. Ask your enterprise admin to raise the quota, or wait for the next cycle.',
    coworkErrorEnterprisePoolExhausted:
      'The enterprise shared quota has been used up. Ask your enterprise admin to top up to continue.',
    // Not "credit batches": the product never shows users a credit concept.
    coworkErrorEnterpriseCreditBatchesExpired:
      'The enterprise quota has expired. Ask your enterprise admin to renew it.',
    coworkErrorImageAttachmentTooLarge:
      'The image is too large for the current model. Compress it and try again.',
    coworkErrorInputTooLong: 'Input too long, exceeding model context limit.',
    // Must match the renderer verbatim — see the zh entry above and
    // CoworkErrorI18nKey.ContextOverflow. Back to the context verdict 2026-10-15: the
    // copy had briefly become identical to coworkErrorModelRequestFailed, with the
    // question card pulled at the same time; both were reverted the same day once
    // the user clarified that "show it as an ordinary error" was not "drop the card".
    coworkErrorContextOverflow:
      'This conversation has outgrown the model\'s context window, and automatic tidy-up could not recover it. Start a new chat to continue — this conversation will be preserved.',
    coworkErrorMessageTooLarge:
      'This message is too large. Reduce attachments, compress images, or split it up. (Keep each message under about 30 MB.)',
    coworkErrorImageInputNotSupported:
      'The current model does not support image input. Switch to a vision-capable model and try again.',
    coworkErrorCouldNotProcessPdf: 'Unable to process the PDF file.',
    coworkErrorModelNotFound: 'The requested model does not exist or is unavailable.',
    coworkGatewaySessionSyncTimeout: 'The KoniKoni engine is responding slowly and your message has not been sent. Please wait a minute or two and resend. If this happens frequently, check system memory and disk usage, and add KoniKoni to your antivirus allowlist.',
    coworkErrorTranscriptOversized: 'This task history is too large. The message was not sent to protect the AI engine. Continue in a new task; the original task will be preserved.',
    coworkErrorTranscriptProjectionRebuilding: 'The AI engine is reorganizing this conversation\'s records. Please resend in a few seconds; nothing from this turn is lost.',
    coworkErrorGatewayHeapOutOfMemory: 'The local AI engine ran out of memory and is restarting automatically. This task may be too large; wait for recovery and continue in a new task.',
    coworkErrorSessionFileLocked: 'A task is still running in this conversation. New messages are temporarily unavailable and will be restored automatically when the task finishes.',
    coworkErrorGatewayDisconnected: 'AI engine connection lost. Please retry.',
    // 2026-11-17 (bundle 870cb238): pre-engine gateway client connect timeout during
    // slow gateway startup. Must stay identical to renderer/services/i18n.ts.
    coworkErrorGatewayConnectTimeout: 'The AI engine was starting up and could not be reached even after an automatic retry. Please retry, or resend in a moment.',
    coworkErrorServiceRestart: 'AI engine is restarting. Please try again later.',
    coworkErrorGatewayDraining: 'AI engine is restarting. Please wait a moment and try again.',
    // 2026-10-22: added "or switch to a different model" alongside the Chinese copy
    // (upstream 504 diagnosis bundle ac62432f). Keep identical to renderer/services/i18n.ts.
    coworkErrorModelResponseTimeout: 'The model response timed out. Please try again, or switch to a different model.',
    coworkErrorNetworkError: 'Network connection failed. Please check your network settings and try again.',
    coworkErrorFileWriteFailed: 'File write failed. Check that the save path exists, or try another file name.',
    coworkErrorRateLimit: 'Too many requests. Please try again later.',
    coworkErrorModelOverloaded:
      'The model service is temporarily busy or at capacity. Please try again later.',
    // Changed 2026-09-28; keep in sync with the Chinese entry above and with
    // renderer/services/i18n.ts. Do not revert to "try a different topic".
    // Changed again 2026-10-21: the retry button is gone for this failure (the user would
    // just re-send the very content that got blocked), so the copy no longer points at it.
    coworkErrorContentFiltered:
      'The content did not pass the model service\'s safety review, so this turn was stopped. Please adjust it and send again.',
    coworkErrorMultimodalContentUnavailable: 'Unable to read the attachment. Make sure the file is accessible and send it again.',
    coworkErrorResourceUnavailable: 'The requested service or resource is unavailable. Switch models and try again.',
    coworkErrorRequestParameterInvalid: 'The request content is invalid. Send it again or start a new conversation.',
    coworkErrorModelParameterUnsupported: 'The current model configuration is incompatible. Switch models and try again.',
    coworkErrorToolCallingUnsupported: 'The current model does not support the required tools. Switch models and try again.',
    coworkErrorApiModeUnsupported: 'The current model API does not support this feature. Switch models and try again.',
    coworkErrorConversationContentInvalid: 'Conversation content validation failed. Start a new conversation and try again.',
    coworkErrorServerError: 'Server error occurred. Please try again later.',
    coworkErrorEngineNotReady: 'AI engine is starting up. Please wait a few seconds and try again.',
    coworkErrorAgentMissing:
      'This digital employee has been deleted, so this conversation cannot continue. Start a new conversation from the sidebar.',
    // 2026-11-10: mirrors the Chinese entry; see CoworkErrorI18nKey.AgentConfigMissing.
    coworkErrorAgentConfigMissing:
      'This digital twin is currently unavailable: it may have just been created and not yet synced to the local engine, or it has been deleted. If it was just created, wait and retry or restart the app; if deleted, recreate the twin and try again.',
    serverModelMetadataUnavailable:
      'Platform model information is temporarily unavailable. Refresh and try again.',
    serverModelRuntimeProfileUnsupported:
      'This platform model task profile is not supported by the current version.',
    serverModelToolCallingUnavailable:
      'Agent tool calling is not enabled for this model yet.',
    serverModelAgenticNotReady:
      'This model is still undergoing agent capability validation. Please try again later.',
    coworkErrorModelStreamEmptySseData:
      'Model stream format error: the model service returned an empty SSE data frame. Please retry later or check the current model proxy configuration.',
    coworkErrorModelStreamOnlyEmptySseData:
      'Model stream stayed empty: the model service kept returning empty SSE data frames. Please retry later or check the current model proxy configuration.',
    // Mirrors the Chinese entries above and the renderer copy (changed there on
    // 2026-09-28). The old "check your model configuration" tail sent users down a
    // path unrelated to most failures landing here, and the main process (which
    // writes the system message) must read the same as the renderer banner.
    coworkErrorUnknown:
      'The task failed. Tap "Retry" to send that message again; if it keeps failing, expand "Technical details" to see the cause.',
    coworkErrorModelRequestFailed:
      'The model request failed. Tap "Retry" to send that message again; if it keeps failing, expand "Technical details" to see the cause.',
    coworkErrorModelNoVisibleReply:
      'The model finished thinking but produced no reply. Reply "continue" or resend your question to try again.',
    // All four must match the renderer copy word for word — a key missing here lands
    // in the session as the literal key name and the renderer's isNamedCauseCopy
    // can't match it, so the error banner never shows (see the ⚠️ on the Chinese
    // coworkErrorAuthMissing entry).
    // [2026-12-02] 与中文同步：不再承诺自动重试，改指错误条上的「重试」。
    coworkErrorRuntimeReloaded:
      'The AI engine restarted after a configuration or plugin update, or after the system woke from sleep, so this run was interrupted. Click Retry to run it again.',
    // 2026-11-11: unified with coworkErrorCronRunNoResult (same engine source text).
    coworkErrorCronRunInterruptedByRestart: 'This scheduled run failed: it did not finish and produced no result. The usual cause is the app being closed or restarted while it was running.',
    // A regular chat turn (not a scheduled task) cut off by the app quitting or
    // restarting. Written only by resetRunningSessions; no engine text to classify.
    // Same wording as the renderer table.
    coworkErrorTurnInterruptedByAppRestart: 'This turn did not finish and returned no result: the app was closed or restarted while it was running, so the task was interrupted. Click "Retry" to run it again.',
    // A regular chat turn stopped by the client hard time limit (default 1 hour).
    // Say first that nothing was produced: the old wording ("exceeded the maximum
    // allowed duration") read like output being truncated for length. Same wording
    // as the renderer table.
    coworkErrorTurnTimedOut: 'This turn did not finish and produced no result: it was still running after {minutes} minutes and was stopped, usually because one step stalled with no response. Continue the conversation to resume from where it stopped, or click "Retry" to run it again.',
    // Engine startup watchdog killed the isolated agent before the model was ever
    // called (engine text `cron: isolated agent setup timed out before runner
    // start`). Same wording as the renderer table.
    coworkErrorCronSetupTimeout: 'This scheduled run could not start: the AI engine was still preparing and timed out before the model was called. This usually happens right after the app starts or while the engine is busy — please try again later.',
    // The digital employee that owns this scheduled task has been deleted (engine text
    // `cron job agent is unavailable: <agentId>`). The model was never called; switching
    // models cannot help. Same sentence as the renderer table — keep both in sync.
    coworkErrorCronAgentDeleted: 'This scheduled task could not run: the digital employee it was assigned to has been deleted, so the model was never called. Switching models will not fix this, and the task has been stopped automatically. Edit the task, choose another digital employee, then turn it back on.',
    // Delivery-stage channel unavailable: the task DID run to completion and its reply
    // is already in the conversation — only "send it to the channel" failed.
    coworkErrorCronDeliveryTargetUnavailable: 'This task ran to completion, but its result could not be delivered to the target channel (it is disabled or not configured). The model and network are fine — enable the channel in channel settings.',
    // Settled as a normal failure since 2026-10-12 (it used to be settled
    // silently, which left the conversation with no trace at all). Same wording
    // as the scheduled-task detail page / run history
    // (scheduledTasksRunCancelledJobPaused).
    coworkErrorCronRunDisabledByOperator: 'The task was paused, so this run was cancelled.',
    coworkErrorCronRunCancelledByOperator: 'This run was cancelled.',
    // The run never started: the engine probes the local model proxy (47880) before
    // every scheduled run and drops the run when that probe fails. It reports
    // `status:"skipped"` **plus** a full reason, but this side used to settle only on
    // `status === 'error'`, so a skipped run with a reason was reported as completed
    // with no trace (2026-10-13, customer machine). "Temporarily unresponsive", not
    // "unavailable": the probe failed because the engine's event loop was starved
    // (`timer delayed 12085ms`), the proxy itself was fine.
    coworkErrorCronModelPreflightSkipped: 'This scheduled run did not start: the model service was temporarily unresponsive. It will retry on the next schedule.',
    // The engine never sent a terminal event; the client reports it either once the
    // run tracking window expires or after a restart finds a stale 执行中 left by the
    // previous process. See CoworkErrorI18nKey.CronRunNoResult.
    coworkErrorCronRunNoResult: 'This scheduled run failed: it did not finish and produced no result. The usual cause is the app being closed or restarted while it was running.',
    coworkErrorCronRunNoOutput: 'This scheduled run finished but produced no result. Please run it again.',
    // Cron run hit an upstream rate limit and burned through the automatic retry budget.
    // Unlike the copy above ("it did not finish, run it again"), this one must NOT tell
    // the user to retry: the client already re-ran it three times on its own, so retrying
    // is the one thing that is known not to work. The action is switching models.
    // 2026-10-19 rework: the first draft read like a memo ("was rate-limited", "consider
    // switching", "run it manually"). Plain-language pass: opens with the same phrase as the
    // existing coworkErrorRateLimit (the ordinary in-conversation rate-limit notice) so the
    // user recognises it as the same problem, not a new one.
    scheduledTasksLocalProviderRetrying:
      'Local service is not ready. This task was skipped and will retry automatically at the next scheduled time.',
    scheduledTasksAuthTokensUnavailable:
      'The account was signed out when this scheduled task fired, so this run could not execute. Sign in and click "Retry"; if you are already signed in, the task will run again at the next scheduled time.',
    scheduledTasksDeliveryChannelRequired:
      'The task result could not be delivered: no message channels are configured. The delivery platform (e.g. DingTalk, WeCom) may be disconnected. Reconnect it and retry.',
    scheduledTasksDeliveryChannelUnavailable:
      'The task result could not be delivered: the delivery platform this task targets is not available right now. Make sure it is turned on and connected in IM settings, or change the task delivery setting and retry.',
    scheduledTasksLegacyWorkspaceData:
      'The task did not run: workspace data left over from an older version was detected. Restart the app to finish updating, then try again.',
    scheduledTasksInvalidCronTimezone:
      'That cron timezone name is not valid. Use a standard IANA timezone name; for China use Asia/Shanghai (the engine does not accept bare city names like beijing or shanghai).',
    scheduledTasksRunCancelledJobPaused:
      'The task was paused, so this run was cancelled.',
    scheduledTasksRunCancelled: 'This run was cancelled.',
    scheduledTasksRunSlotOverlappedByManualRun:
      'This scheduled run was too close to a manual run, so it was skipped; the task resumes at its next scheduled time.',
    scheduledTasksRunQueuedBehindActiveRun:
      'The task is currently running; this execution will start automatically once the active run finishes.',
    scheduledTasksModelTemporarilyUnavailable:
      'The task model is temporarily unavailable. Please try again later or select another model.',
    scheduledTasksFormValidationModelUnavailable:
      'The task model is unavailable. Please select another',
    coworkErrorCronRateLimitExhausted: 'Too many requests — this task retried 3 times on its own and still did not get through. Try giving this task a different model, or run it again later.',
    coworkErrorCronTimeoutRetriesExhausted: 'This run timed out, and 3 automatic retries did not get through either, so this run was stopped. Run the task again later, or give it a different model.',
    // Auto fallback engaged after 3 consecutive failures: from the next cycle the engine picks
    // a model on its own. Neutral notice (each failure already has its own exit), no placeholder
    // interpolation (same discipline). See CoworkErrorI18nKey.CronAutoFallbackEngaged.
    coworkErrorCronAutoFallbackEngaged: 'This task failed {count} times in a row, so from the next run it will automatically use other models. Once a run succeeds, it switches back to the original model.',
    coworkErrorCronAutoFallbackModelUnavailable: 'The model {model} pinned on this task is no longer in the available model list, so the task keeps running with automatically selected models. Re-pick a model in the task settings; once saved, the task uses your choice again.',
    // Auto fallback exhausted: 6 consecutive failures (3 on the pinned model + 3 on auto), and
    // the task switch has been turned off (config and history kept; it can be re-enabled).
    // See CoworkErrorI18nKey.CronAutoFallbackExhausted.
    coworkErrorCronAutoFallbackExhausted: 'This task kept failing even after switching models automatically — 6 failures in total — so it has been turned off automatically. You can re-enable it, or check the task setup and its model.',
    // An unattended cron run ended silently on purpose (the model replied NO_REPLY), so the
    // conversation gets one line explaining the blank. Deliberately does NOT suggest running
    // the task again — there was nothing to deliver, so a rerun lands in the same place. See
    // CoworkErrorI18nKey.CronSilentCompletion.
    coworkErrorCronSilentCompletion: 'This run had nothing to send. The model judged no reply was needed, so it finished normally.',
    // A turn ended on a "here is what I am about to do" promise with no tool call at all, and
    // the client's automatic continuation budget is now spent. Following the
    // CronRateLimitExhausted pattern: state the situation, then point at the way out
    // (different model / start it again later). Deliberately does NOT say "retry" — the
    // client already burned three automatic attempts, so a manual retry is the one thing
    // known not to help. See CoworkErrorI18nKey.TurnRetriesExhausted.
    // "without actually doing the work" was dropped on 2026-10-28: the detector behind this
    // notice can misfire (customer machine TWT, session 2b336b16 — the model had answered
    // correctly in 43s and only tripped on a trailing "you should first…" sentence). Telling
    // someone their finished answer did nothing invites them to re-run and overwrite it.
    // "may be incomplete" holds in both cases and leaves the judgement to whoever can see
    // the content. Keep identical to renderer/services/i18n.ts.
    coworkErrorTurnRetriesExhausted: 'Several automatic continuations did not move this turn forward, so the answer may be incomplete. Try giving this task a different model, or start it again later.',
    // Timeout / disconnect: a neutral notice, not an error bar (2026-10-22). The copy must not
    // contain the word "retry" — the error bar's retry button re-sends the whole turn, and a
    // verbatim resend is bound to hit the same wall. Keep identical to renderer/services/i18n.ts.
    coworkErrorModelResponseTimeoutNotice: 'The model response timed out. Try again later, or switch to a different model.',
    coworkErrorNetworkErrorNotice: 'The connection was interrupted. Try again later, or switch to a different model.',
    coworkErrorCanvasGeometryUnresolvedNotice: 'The layout of this diagram may still have problems (such as overlapping nodes or unconnected lines). You can ask me to draw it again.',
    // The client stopped this turn (shared by the three "stopped automatically" hard stops; see
    // CoworkErrorI18nKey.TurnStoppedBySystem). The stored sentence carries runtime numbers and is
    // written to metadata.error by the main process; this entry is the generic wording only.
    // Keep identical to renderer/services/i18n.ts.
    coworkErrorTurnStoppedBySystem: 'The task could not make progress and was stopped by the system. You can retry, or try rephrasing the request.',
    // whose claude_session_id is still a bare uuid on a multi-agent machine). Says only what
    // the user can act on: which conversation, retry, and the fallback if retrying fails.
    // Deliberately says nothing about models or the network — neither is the cause.
    // Keep identical to the renderer copy; see CoworkErrorI18nKey.AgentSelectionRequired.
    coworkErrorAgentSelectionRequired: 'This conversation\'s engine session binding is no longer valid, so the message could not be sent. Select "Retry" to send it again; if it keeps failing, start a new conversation.',
    coworkErrorToolLoopBlocked: 'The model repeatedly called the same tool, so the task was stopped to prevent a loop. Retry or rephrase the request.',
    // Plain and clipped, mirroring the zh note above (2026-10-10): keep the
    //   original verdict, then just the action. No chit-chat phrasing, no
    //   "work in smaller steps / writing files in batches" examples.
    coworkErrorOutputLimitReached:
      'The model hit its output length limit before finishing this task. Click Continue to let it resume.',
    coworkErrorOutputLimitReachedWithSettings:
      'The model hit its output length limit before finishing this task. Click Continue to let it resume, or raise Max Output Tokens in the model settings.',
    // Third shape of the same stop reason — the context window is what ran out, so
    // there is no room to generate anything at all (full reasoning on the zh entry
    // above). These two must not point at Continue: resending just re-sends the
    // same oversized context and hits the same wall.
    coworkErrorOutputLimitNoSpace:
      'This conversation has grown beyond the length the model can handle, leaving no room for a reply. Start a new chat to continue.',
    coworkBtwDisconnected: 'The AI engine disconnected before the BTW side question completed.',
    coworkBtwTimeout: 'The BTW side question timed out. Please try again.',
    coworkBtwInvalidResult: 'The AI engine returned an invalid BTW side-question result.',
    coworkBtwFailed: 'The BTW side question failed. Please try again.',
    coworkBtwRequestRequired: 'Session, run id, and BTW side question are required.',
    coworkBtwInvalidIdentifier: 'The BTW session or run identifier is invalid.',
    coworkBtwQuestionRequired: 'Enter a BTW side question.',
    coworkBtwSingleLine: 'BTW side questions currently support one line only.',
    coworkBtwResultTruncated: '(Answer truncated because it was too long.)',
    coworkBtwAlreadyPending: 'This conversation already has a pending BTW side question.',
    coworkBtwRunConflict: 'The BTW side-question run id conflicts with an existing run.',
    coworkBtwSessionNotFound: 'Session {sessionId} was not found.',
    coworkBtwUnavailable: 'BTW side questions are unavailable in the current runtime.',
    coworkBtwSubmitFailed: 'Failed to submit the BTW side question.',
    coworkBtwNoPending: 'No pending BTW side question was found.',
    coworkBtwStopFailed: 'Failed to stop the BTW side question. Please try again.',
    imErrorPrefix: 'Error processing message',

    // Exec approval continuation
    execApprovalApproved:
      'The user approved the command execution. Please check the result and continue.',
    execApprovalDenied: 'The user denied the command execution.',

    // Skill manager errors
    skillErrNoSkillMd: 'No SKILL.md found in source',
    skillErrInvalidSource:
      'Invalid skill source. Use owner/repo, repo URL, npm package spec, ClawHub URL, or a GitHub tree/blob URL.',
    skillErrClawhubNotFound: 'Skill not found on ClawHub. Please check the URL.',
    skillErrClawhubDownloadFailed: 'Failed to download skill from ClawHub. Please try again later.',

    // Auth quota
    authPlanFree: 'Free',
    authPlanStandard: 'Standard',

    // Data migration dialogs
    dataMigrationBackupDialogTitle: 'Back Up KoniKoni Data',
    dataMigrationRestoreDialogTitle: 'Import KoniKoni Data Backup',
    dataMigrationBackupArchiveFilter: 'KoniKoni Backup',
    dataMigrationAllFilesFilter: 'All Files',
    dataMigrationBackupBlockedByActiveWorkloads:
      'An agent or scheduled task is still running. Stop it or wait for it to finish before backing up.',
    dataMigrationRestoreProgressTitle: 'Importing KoniKoni data',
    dataMigrationRestoreProgressDesc:
      'Restoring the backup and validating data. KoniKoni will restart automatically when finished.',
    dataMigrationRestoreProgressWarning:
      'Do not close the app or restart the computer, or the migration may be interrupted.',

    // ── IM pairing (state lives in the OpenClaw gateway, not client JSON) ──
    imPairingGatewayUnavailable: 'The AI engine is not connected. Retry after the gateway starts.',
    imPairingInvalidTarget: 'Invalid pairing platform or bot account.',
    imPairingRequestNotFound: 'The pairing code is missing, expired, or already handled. Check the bot account and code.',
    imPairingCodeAmbiguous: 'Multiple requests match this code. Select the specific bot account.',
    imPairingInvalidResponse: 'Unexpected pairing response. Check that the bundled AI engine is up to date.',
    imPairingOperationFailed: 'Could not confirm whether the pairing operation completed. Try again later: {error}',

    // ── IM connectivity test messages ───────────────────────────────────
    // Common
    imMissingCredentials: 'Missing required configuration: {fields}',
    imFillCredentials: 'Please complete the configuration and test connectivity again.',
    imAuthProbeTimeout: 'Authentication probe timed out',
    imAuthFailed: 'Authentication failed: {error}',
    imAuthFailedSuggestion:
      'Please check that your ID/Secret/Token are correct and that bot permissions are enabled.',
    imChannelEnabledNotConnected: 'IM channel is enabled but not currently connected.',
    imChannelEnabledNotConnectedSuggestion:
      'Please check the network, bot configuration, and platform-side event settings.',
    imChannelRunning: 'IM channel is enabled and running normally.',
    imChannelNotEnabled: 'IM channel is not currently enabled.',
    imChannelNotEnabledSuggestion: 'Please click the IM channel toggle button to enable it.',
    imNoInboundAfter2Min: 'Connected for over 2 minutes but no inbound messages received.',
    imNoInboundSuggestion:
      'Please verify the bot is in the target conversation, or @mention the bot per platform rules.',
    imInboundDetected: 'Inbound messages detected.',
    imGatewayJustStarted:
      'Gateway just started; inbound activity check will be more accurate after 2 minutes.',
    imNoOutbound: 'Messages received but no successful outbound reply observed.',
    imNoOutboundSuggestion:
      'Please check message send permissions, bot visibility scope, and reply permissions.',
    imOutboundDetected: 'Successful outbound reply detected.',
    imNoInboundForOutboundCheck:
      'No inbound messages received yet to evaluate outbound capability.',
    imRecentError: 'Recent error: {error}',
    imRecentErrorConnectedSuggestion:
      'Currently connected, but fixing this error is recommended to prevent future interruptions.',
    imRecentErrorDisconnectedSuggestion:
      'This error may block conversations. Please fix it and retry.',
    imConfigIncomplete: 'Configuration incomplete',
    imUnknownPlatform: 'Unknown platform.',

    // QQ
    imQqOpenClawHint:
      'QQ runs via KoniKoni runtime. The bot will connect automatically when KoniKoni Gateway starts.',
    imQqMentionHint:
      '@mention the bot in channels to start a conversation. Direct messages and group chats are also supported.',
    imQqAuthPassed: 'QQ authentication passed (AccessToken obtained).',
    imEmailImapAuthPassed: 'IMAP email login verification passed.',
    imEmailImapAuthFailed: 'IMAP email login verification failed',
    imEmailWsAuthPassed: 'API Key configured.',
    imQqAccessTokenFailed: 'Failed to obtain AccessToken',
    imQqFillAppIdSecret: 'Please provide the AppID and AppSecret and test connectivity again.',
    imQqAuthFailed: 'QQ authentication failed: {error}',
    imQqCheckAppIdSecret:
      'Please check that the AppID and AppSecret are correct and that bot permissions are enabled.',

    // Telegram
    imTelegramMissingBotToken: 'Missing required configuration: botToken',
    imTelegramFillBotToken: 'Please provide the Bot Token and test connectivity again.',
    imTelegramAuthPassed: 'Telegram Bot authentication passed: @{username}',
    imTelegramAuthFailed: 'Telegram Bot authentication failed: {error}',
    imTelegramAuthFailedUnknown: 'Unknown error',
    imTelegramCheckToken: 'Please check that the Bot Token is correct.',
    imTelegramCheckTokenNetwork:
      'Please check that the Bot Token is correct and the network is reachable.',
    imTelegramOpenClawHint:
      'Telegram runs via KoniKoni runtime. The bot will connect automatically when KoniKoni Gateway starts.',

    // Discord
    imDiscordMissingBotToken: 'Missing required configuration: botToken',
    imDiscordFillBotToken: 'Please provide the Bot Token and test connectivity again.',
    imDiscordAuthPassed: 'Discord Bot authentication passed (Bot: {username}).',
    imDiscordAuthFailed: 'Discord Bot authentication failed: {error}',
    imDiscordCheckTokenNetwork:
      'Please check that the Bot Token is correct and the network is reachable.',
    imDiscordOpenClawHint:
      'Discord runs via KoniKoni runtime. The bot will connect automatically when KoniKoni Gateway starts.',
    imDiscordGroupMention: 'Discord only responds to @mentioned messages in group chats.',

    // Feishu
    imFeishuFillAppIdSecret:
      'Please provide the App ID and App Secret and test connectivity again.',
    imFeishuAuthPassed: 'Feishu authentication passed (Bot: {botName})',
    imFeishuAuthFailed: 'Feishu authentication failed: {error}',
    imFeishuCheckAppIdSecret: 'Please check that the App ID and App Secret are correct.',
    imFeishuOpenClawHint:
      'Feishu runs via KoniKoni runtime. The bot will connect automatically when KoniKoni Gateway starts.',
    imFeishuGroupMention: 'Feishu only responds to @mentioned messages in group chats.',
    imFeishuGroupMentionSuggestion:
      'Please @mention the bot in group chats to start a conversation.',
    imFeishuEventSubscription:
      'Feishu requires the message event subscription (im.message.receive_v1) to receive messages.',
    imFeishuEventSubscriptionSuggestion:
      'Please verify event subscriptions, permissions, and publish status in the Feishu Developer Console.',
    imFeishuAuthPassedWithBot: 'Feishu authentication passed (Bot: {botName}).',

    // DingTalk
    imDingtalkFillClientIdSecret:
      'Please provide the Client ID and Client Secret and test connectivity again.',
    imDingtalkAuthPassed: 'DingTalk authentication passed.',
    imDingtalkAuthFailed: 'DingTalk authentication failed: {error}',
    imDingtalkCheckClientIdSecret:
      'Please check that the Client ID and Client Secret are correct and that bot permissions are enabled.',
    imDingtalkOpenClawHint:
      'DingTalk runs via KoniKoni runtime. The bot will connect automatically when KoniKoni Gateway starts.',
    imDingtalkBotMembership:
      'The DingTalk bot must be added to the target conversation with messaging permissions.',
    imDingtalkBotMembershipSuggestion:
      'Please verify the bot is in the target conversation and enterprise permissions allow sending and receiving messages.',

    // WeCom
    imWecomFillBotIdSecret: 'Please provide the Bot ID and Secret and test connectivity again.',
    imWecomConfigReady: 'WeCom configuration is ready (Bot ID: {botId}).',
    imWecomOpenClawHint:
      'WeCom runs via KoniKoni runtime. The bot will connect automatically when KoniKoni Gateway starts.',
    imWecomConfigReadyOpenClaw:
      'WeCom configuration is ready (Bot ID: {botId}), running via KoniKoni.',

    // Weixin
    imWeixinNotEnabled: 'WeChat channel is not currently enabled.',
    imWeixinEnableSuggestion: 'Please enable the WeChat channel and test connectivity again.',
    imWeixinConfigReady: 'WeChat configuration is ready.',
    imWeixinOpenClawHint:
      'WeChat runs via KoniKoni runtime. The bot will connect automatically when KoniKoni Gateway starts.',
    imWeixinConfigReadyOpenClaw: 'WeChat configuration is ready, running via KoniKoni.',
    imWeixinQrExpired: 'QR code expired, please try again',
    imWeixinQrInvalidResponse:
      'Could not get a valid WeChat QR code. Try again; if this continues, update the app.',

    // NIM
    imNimFillCredentials:
      'Please provide the AppKey, Account, and Token and test connectivity again.',
    imNimConfigReady: 'NIM configuration is ready (Account: {account}).',
    imNimOpenClawHint:
      'NIM runs via KoniKoni runtime. The bot will connect automatically when KoniKoni Gateway starts.',
    imNimP2pOnly: 'NIM currently only supports P2P (direct) messages.',
    imNimP2pOnlySuggestion:
      'Please send a direct message to the bot account to start a conversation.',

    // Netease Bee
    imNeteaseBeeConfigReady: 'Netease Bee configuration is ready (Client ID: {clientId}).',

    // POPO
    imPopoFillWebhookCredentials:
      'Please provide the appKey, appSecret, token, and aesKey and test connectivity again.',
    imPopoFillWsCredentials:
      'Please provide the appKey, appSecret, and aesKey and test connectivity again.',
    imPopoConfigReady: 'POPO configuration is ready.',
    imPopoOpenClawHint:
      'POPO runs via KoniKoni runtime. The bot will connect automatically when KoniKoni Gateway starts.',
    imPopoConfigReadyOpenClaw: 'POPO configuration is ready, running via KoniKoni.',

    // Email Channel
    emailSettings: 'Email Settings',
    emailInstance: 'Email Account',
    addEmailInstance: 'Add Email Account',
    emailInstanceName: 'Account Name',
    emailInstanceNamePlaceholder: 'e.g., Work Email',
    emailAddress: 'Email Address',
    emailAddressPlaceholder: 'user@example.com',
    emailPassword: 'Password',
    emailPasswordPlaceholder: 'Email password or app-specific password',
    emailApiKey: 'API Key',
    emailApiKeyPlaceholder: 'ck_live_xxxxxxxx',
    getApiKey: 'Get API Key',
    apiKeyHint: 'Click "Get API Key" to verify your email in browser',
    emailTransportMode: 'Transport Mode',
    emailTransportImap: 'IMAP/SMTP (Traditional)',
    emailTransportWs: 'WebSocket (Secure, no password required)',
    emailAgentBinding: 'Agent Binding',
    emailAgentBindingHint: 'All email conversations will be routed to the selected Agent',
    emailAllowFrom: 'Allowed Senders (Whitelist)',
    emailAllowFromPlaceholder: 'user@example.com\n*.trusted-domain.com\n*@company.com',
    emailAllowFromHint: 'Supports wildcards, one per line. Empty = accept all senders.',
    emailAdvancedOptions: 'Advanced Options',
    emailImapSmtpConfig: 'IMAP/SMTP Server Configuration',
    emailImapHost: 'IMAP Host',
    emailImapPort: 'IMAP Port',
    emailSmtpHost: 'SMTP Host',
    emailSmtpPort: 'SMTP Port',
    emailServerConfigHint: 'Leave empty to auto-detect from email domain',
    emailReplyStrategy: 'Reply Strategy',
    emailReplyMode: 'Reply Mode',
    emailReplyModeImmediate: 'Immediate (streaming, one email per block)',
    emailReplyModeAccumulated: 'Accumulated (streaming, buffered)',
    emailReplyModeComplete: 'Complete (wait for full response)',
    emailReplyTo: 'Reply Recipients',
    emailReplyToSender: 'Sender only',
    emailReplyToAll: 'Sender + all recipients',
    emailA2aConfig: 'Agent-to-Agent Configuration',
    emailA2aEnabled: 'Enable A2A',
    emailA2aAgentDomains: 'Agent Domains',
    emailA2aAgentDomainsPlaceholder: 'agents.example.com',
    emailA2aAgentDomainsHint: 'Domains allowed for agent collaboration, one per line',
    emailA2aMaxTurns: 'A2A Max Ping-Pong Turns',
    emailConnectivityFailAlert: 'Connectivity test failed, please check your configuration',
    emailConnected: 'Connected',
    emailDisconnected: 'Disconnected',
    emailSaveSuccess: 'Configuration saved',
    emailSaveError: 'Save failed',
    emailValidationError: 'Configuration validation failed',
    emailMaxInstancesExceeded: 'Maximum {count} email accounts supported',
    emailDuplicateEmail: 'Email address "{email}" is duplicated',
    emailDuplicateInstanceId: 'Instance ID "{id}" is duplicated',
    emailInvalidEmail: 'Invalid email address format',
    emailMissingPassword: 'Instance "{name}" uses IMAP mode but password is missing',
    emailMissingApiKey: 'Instance "{name}" uses WebSocket mode but API Key is missing',
    emailInvalidApiKey: 'Instance "{name}" has invalid API Key format (should start with ck_)',
    emailGatewayRestarting: 'Restarting KoniKoni engine gateway...',
    emailDeleteConfirm: 'Delete email account "{name}"?',
    emailEnterValidEmailFirst: 'Please enter a valid email address first',
    emailVerifyInBrowserAndPaste:
      'Please complete verification in browser, then paste API Key here',
    testConnection: 'Test Connection',
    emailTestSuccess: 'Connection test successful!',
    emailTestFailed: 'Connection test failed: {error}',

    htmlShareAccessModeUpdateFailed: 'Failed to update access mode.',
    htmlShareStatusUpdateFailed: 'Failed to update share access.',
    nodeDeploymentAccessStatusApplyFailed:
      'The service was deployed, but its access settings could not be updated: {message}',

    'enterprise.updateBlocked': 'Updates are managed by enterprise',

    dshWorkbenchTitle: 'DeepSeek Harness Workbench (Experimental)',
    dshPlanProviderName: 'Plan',
  },
};

let currentLanguage: LanguageType = 'zh';

/** Set the active language. Call this when app_config.language changes. */
export function setLanguage(language: LanguageType): void {
  currentLanguage = language;
}

export function getLanguage(): LanguageType {
  return currentLanguage;
}

/**
 * Look up a translation key and optionally interpolate `{param}` placeholders.
 * Returns the key itself if no translation exists.
 *
 *   t('imMissingCredentials', { fields: 'appId, appSecret' })
 *   // => "缺少必要配置项: appId, appSecret"
 */
export function t(key: string, params?: Record<string, string | number>): string {
  let text =
    translations[currentLanguage][key] ??
    translations[currentLanguage === 'zh' ? 'en' : 'zh'][key] ??
    key;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replace(`{${k}}`, String(v));
    }
  }
  return text;
}
