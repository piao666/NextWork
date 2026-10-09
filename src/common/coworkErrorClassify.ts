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
  RateLimit: 'coworkErrorRateLimit',
  ModelOverloaded: 'coworkErrorModelOverloaded',
  ModelResponseTimeout: 'coworkErrorModelResponseTimeout',
  NetworkError: 'coworkErrorNetworkError',
  ModelRequestFailed: 'coworkErrorModelRequestFailed',
  ServerError: 'coworkErrorServerError',
  TranscriptOversized: 'coworkErrorTranscriptOversized',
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
   * 重载都会触发，这一轮因此被拒绝。属于可自愈的瞬时失败，**不是**用户的
   * 模型/额度/网络问题，所以不能落进 coworkErrorUnknown 那句「请检查模型配置」。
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
} as const;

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
 * 把这条 billing 规则里本来正确的 `/ (?:余额|额度)不足 /`（→「API 余额不足，请充值后重试。」）
 * 永远压在下面。两条 pattern 分工：窄的是引擎/业务码口径，宽的是上游直回的欠费文案口径。
 *
 * 2026-09-26 客户机实证：NewAPI 对令牌额度用尽的返回是
 * `HTTP 403: 用户额度不足, 剩余额度: ¥0.000000` —— 窄 pattern 一个词都不认，代理层因此
 * 从不记证据，下游只能盲信引擎给的 `failoverReason: "auth"`，把欠费说成登录过期。
 */
const QUOTA_INSUFFICIENT_EVIDENCE_PATTERN =
  /(?:用户|账户|账号|企业)?(?:余额|额度|积分|配额)\s*(?:不足|已用尽|已耗尽)|insufficient[_ ]?(?:user[_ ])?(?:quota|balance|credits?)|(?:令牌|密钥|token|key)[^\n]{0,12}(?:额度|quota)[^\n]{0,12}(?:用尽|耗尽|不足)/i;

const MODEL_CAPACITY_OVERLOAD_PATTERN =
  /overloaded_error|\boverloaded\b|(?:selected\s+)?model\s+(?:is\s+)?at capacity|system capacity(?: limits?)?|(?:service|model).*(?:high demand|high load)|服务过载|当前负载过高|系统容量(?:不足|限制)?/i;

const API_KEY_PATTERN = String.raw`(?:api\s*key|api[_-]?key|apikey)`;
const OAUTH_TOKEN_PATTERN = String.raw`(?:oauth|access|refresh|bearer|id)[_ -]?token`;
const UNAVAILABLE_NETWORK_CODE_PATTERN = String.raw`(?:ECONNREFUSED|ECONNRESET|ECONNABORTED|ENOTFOUND|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|EAI_AGAIN|UND_ERR_[A-Z_]+)`;

const ERROR_RULES: Array<[RegExp, string]> = [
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
  // 只搬引擎表里**与欠费无歧义**的三条。`exceeded your current quota` /
  // `quota exceeded` / `usage limit` 与中文「额度不足」那几条刻意不搬 ——
  // 它们必须先落上面的 billing 规则，搬过来会把欠费抢答成限流
  // （见 QUOTA_INSUFFICIENT_EVIDENCE_PATTERN 上方那段注释）。
  [/\b429\b|rate[_ ]limit|too many requests|RESOURCE_EXHAUSTED|\btpm\b|tokens per minute|tokens per day/i, CoworkErrorI18nKey.RateLimit],
  // Billing: DeepSeek 402, OpenAI, OpenRouter, Qwen, StepFun, 企业AI工作台 pre-deduction
  [/\b403\b.*(insufficient|balance|quota|credits|Arrearage|billing)|insufficient.*(balance|quota|credits)|billing|quota[_ ]exceeded|Arrearage|account.*not.*in.*good.*standing|(?:余额|额度)不足|用户额度不足|预扣费|额度失败|\b402\b/i, CoworkErrorI18nKey.InsufficientBalance],
  // Image input failures: provider-specific per-image limits and attachment rejections.
  [/attachment.*image.*exceeds size limit|image exceeds size limit|image attachment .* exceeds the .* limit|single image.*too large|图片.*超过.*限制/i, 'coworkErrorImageAttachmentTooLarge'],
  // Oversized Cowork/OpenClaw gateway message payloads.
  [/chat\.send payload too large|max payload size exceeded|gateway closed \(1009\)|message too big/i, 'coworkErrorMessageTooLarge'],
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
  // 套餐模型前置校验的判定文案（main 的 `evaluateServerModelRunGate` →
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
  [/套餐模型的任务兼容配置不受当前版本支持/, CoworkErrorI18nKey.ModelParameterUnsupported],
  [/套餐模型信息暂不可用/, CoworkErrorI18nKey.ResourceUnavailable],
  [/该模型尚未开放任务工具调用/, CoworkErrorI18nKey.ToolCallingUnsupported],
  [/该模型正在进行任务能力验证/, CoworkErrorI18nKey.ModelUnavailable],
  // Gateway / connection issues
  [new RegExp(OpenClawTranscriptSafetyErrorCode.ActiveTranscriptOversized, 'i'), CoworkErrorI18nKey.TranscriptOversized],
  [new RegExp(`gatewayFailureKind=${OpenClawGatewayFailureKind.HeapOutOfMemory}|JavaScript heap out of memory`, 'i'), CoworkErrorI18nKey.GatewayHeapOutOfMemory],
  [/gateway request timeout for sessions\.patch/i, 'coworkGatewaySessionSyncTimeout'],
  [/gateway.*disconnect|client disconnected/i, 'coworkErrorGatewayDisconnected'],
  [/service restart/i, 'coworkErrorServiceRestart'],
  [/gateway.*draining|draining.*restart/i, 'coworkErrorGatewayDraining'],
  // 模型运行时世代被取代（见 CoworkErrorI18nKey.RuntimeReloaded）。2026-09-27
  // 实机：定时任务「成语」21:04 中招（当时正好在同步配置/重载引擎），任务详情页
  // 只给出兜底的「任务执行出错，请重试。如果问题持续出现，请检查模型配置。」，
  // 真正的原因（插件世代被取代）被 formatScheduledTaskLastError 的兜底吃掉，
  // 用户连问三次「报错呢」「到底哪里干没了」。归到这一类后，用户看到的是
  // 「刚更新过配置/插件，重试即可」，而不是被支去查模型配置。
  [
    /prepared model runtime plugin generation was superseded|PreparedModelRuntimeOwnerNotPublished/i,
    CoworkErrorI18nKey.RuntimeReloaded,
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
  [/context overflow/i, 'coworkErrorInputTooLong'],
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
