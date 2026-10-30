import {
  classifyErrorKey,
  CoworkErrorI18nKey,
  isCoworkErrorI18nKey,
  looksLikeLocalizedErrorCopy,
} from '../../common/coworkErrorClassify';
import { parseCoworkErrorDetail, sanitizeCoworkErrorBrandText } from '../../shared/cowork/errorDetail';
import { i18nService } from './i18n';
import { isManagedProviderKey } from './loginRequiredModel';

type FriendlyCoworkErrorInput = {
  content?: string;
  error?: string;
  errorDetail?: unknown;
  isPostpaid?: boolean;
  /**
   * Set by callers that *know* they are rendering an error (the error banner, an
   * error-bearing system message, an error toast). Only then is unclassified
   * English text replaced by localized copy. Plain system messages leave it off
   * so ordinary English content is never rewritten.
   */
  localizeUnclassified?: boolean;
};

const hasBalanceEvidence = (errorDetail: unknown): boolean => {
  const detail = parseCoworkErrorDetail(errorDetail);
  if (!detail) return false;
  const hasBillingMessage = [
    detail.providerErrorType,
    detail.providerErrorMessagePreview,
    detail.rawErrorPreview,
    detail.rawErrorMessage,
  ].some(candidate => candidate && classifyErrorKey(candidate) === CoworkErrorI18nKey.InsufficientBalance);
  return hasBillingMessage
    && (detail.httpCode?.trim() === '402' || detail.httpCode?.trim() === '403' || !detail.httpCode?.trim());
};

/**
 * errorDetail 里的**限流**证据（429 / provider 自报 rate limit）。
 *
 * 2026-10-13 由内部判据改为导出：余额横幅与「算不算任务失败」两处都要在
 * 「key 说是余额不足」之后再拿它复核一遍 —— 余额文案与 429 硬证据同时出现时，
 * 硬证据说了算（同一个失败，横幅与错误条不能说两句话）。
 */
export const classifyRateLimitDetail = (errorDetail: unknown): string | null => {
  const detail = parseCoworkErrorDetail(errorDetail);
  if (!detail) return null;

  if (detail.rawErrorPreview && classifyErrorKey(detail.rawErrorPreview) === CoworkErrorI18nKey.ModelOverloaded) {
    return null;
  }

  // A provider wrapper may say "rate limit" even when the preserved upstream
  // response is actually a billing/quota rejection. Never let the wrapper
  // override explicit 402/403 balance evidence.
  if (hasBalanceEvidence(errorDetail)) {
    return null;
  }

  if (detail.httpCode?.trim() === '429') {
    return CoworkErrorI18nKey.RateLimit;
  }

  for (const candidate of [
    detail.providerErrorType,
    detail.providerErrorMessagePreview,
    detail.rawErrorPreview,
    detail.rawErrorMessage,
  ]) {
    if (candidate && classifyErrorKey(candidate) === CoworkErrorI18nKey.RateLimit) {
      return CoworkErrorI18nKey.RateLimit;
    }
  }

  return null;
};

/**
 * 鉴权类失败里「用哪个账号/什么凭证」说了算的那几个 key。
 *
 * 它们目前的默认文案是「API 密钥无效或已过期，请在设置中检查并更新您的 API 密钥。」
 * —— 这句话只对**用户自己配的** provider 成立。平台套餐与企业配置下发的 provider，
 * 凭证是登录 session / 企业部署给的，用户在设置里既看不到也改不了这把 key
 * （2026-10-13 现场：企业版用户登出后发消息撞 401，被指向「请检查并更新您的 API 密钥」，
 * 那把 key 根本不是他配的）。所以按 provider 归属分叉，与主进程
 * `isLobsterAILoginExpiredMetadata`、渲染侧 RELOGIN 动作归类
 * （coworkActiveError 的 RELOGIN_ERROR_KEYS）说的是同一件事。
 */
const LOGIN_SCOPED_AUTH_ERROR_KEYS: ReadonlySet<string> = new Set([
  CoworkErrorI18nKey.AuthInvalid,
  CoworkErrorI18nKey.AuthMissing,
  CoworkErrorI18nKey.OAuthInvalid,
]);

const translateCoworkErrorKey = (key: string, providerKey?: string, isPostpaid = false): string => {
  if (isPostpaid && (
    key === CoworkErrorI18nKey.InsufficientBalance
    || key === CoworkErrorI18nKey.EnterpriseInsufficientBalance
    || key === CoworkErrorI18nKey.EnterpriseInsufficientCredit
    || key === CoworkErrorI18nKey.QuotaExhausted
    || key === CoworkErrorI18nKey.FreeQuotaExhausted
  )) {
    return i18nService.t(CoworkErrorI18nKey.EnterpriseInsufficientCredit);
  }
  if (key === CoworkErrorI18nKey.InsufficientBalance
    || key === CoworkErrorI18nKey.EnterpriseInsufficientCredit) {
    return i18nService.t(CoworkErrorI18nKey.EnterpriseInsufficientBalance);
  }
  if (LOGIN_SCOPED_AUTH_ERROR_KEYS.has(key) && isManagedProviderKey(providerKey)) {
    return i18nService.t(CoworkErrorI18nKey.LobsterAILoginExpired);
  }
  return i18nService.t(key);
};

const buildFriendlyCoworkErrorText = ({
  content,
  error,
  errorDetail,
  isPostpaid = false,
  localizeUnclassified = false,
}: FriendlyCoworkErrorInput): string => {
  // 受管 provider 的判据只用得到 provider 归属，先取出来给 translateCoworkErrorKey。
  const detailProviderKey = parseCoworkErrorDetail(errorDetail)?.provider;
  if (hasBalanceEvidence(errorDetail)) {
    return translateCoworkErrorKey(CoworkErrorI18nKey.InsufficientBalance, detailProviderKey, isPostpaid);
  }
  const detailKey = classifyRateLimitDetail(errorDetail);
  if (detailKey) return translateCoworkErrorKey(detailKey, detailProviderKey, isPostpaid);

  const normalizedContent = content?.trim() ?? '';
  const normalizedError = error?.trim() ?? '';
  const contentKey = normalizedContent && isCoworkErrorI18nKey(normalizedContent)
    ? normalizedContent
    : null;
  const key = contentKey
    ?? (normalizedError ? classifyErrorKey(normalizedError) : null)
    ?? (normalizedContent ? classifyErrorKey(normalizedContent) : null);

  if (key) return translateCoworkErrorKey(key, detailProviderKey, isPostpaid);

  // Nothing classified the text. Engine copy that already reads as Chinese (its
  // own friendly messages) is shown as-is either way. Anything else is a raw
  // upstream template: only callers that know they render an error ask for the
  // localized fallback, so ordinary English message content passes through
  // untouched. The original stays available in the technical-details disclosure.
  const localizedCandidate = [normalizedError, normalizedContent]
    .find(candidate => candidate && looksLikeLocalizedErrorCopy(candidate));
  if (localizedCandidate) return localizedCandidate;
  if (!localizeUnclassified) return content ?? error ?? '';
  if (!normalizedError && !normalizedContent) return content ?? error ?? '';
  return translateCoworkErrorKey(CoworkErrorI18nKey.ModelRequestFailed, detailProviderKey, isPostpaid);
};

/**
 * 出口统一清洗内部品牌名：错误正文常常就是引擎原文（`OpenClaw run failed`、
 * `Model not allowed: lobsterai-server/deepseek-v4-pro`），报错文案里不允许出现
 * 这两个名字 —— 大小写都不行。
 */
export const resolveFriendlyCoworkErrorText = (input: FriendlyCoworkErrorInput): string =>
  sanitizeCoworkErrorBrandText(buildFriendlyCoworkErrorText(input));

/**
 * errorDetail 里有没有**结构化**的原因。
 *
 * 欠费与限流这两类压根不在 ERROR_RULES 表里，只能靠这一层认出来（看 httpCode 与
 * providerErrorType / 余额文案）。给错误条的「未归类就不弹」判据用 —— 见
 * coworkActiveError 的 hasNamedCause（2026-09-29 用户拍板）。
 */
export const hasStructuredCoworkErrorCause = (errorDetail: unknown): boolean =>
  hasBalanceEvidence(errorDetail) || classifyRateLimitDetail(errorDetail) !== null;

/**
 * errorDetail 里有没有**余额不足**的结构化证据（判据见上面 hasBalanceEvidence）。
 *
 * 单独开一个出口，是因为「欠费」在展示层除了「弹不弹错误条」，还要回答第二个问题：
 * **这一轮算不算「任务执行失败」**。余额用完不是任务失败 —— 用户什么都做对了，
 * 只是账号没钱，底部再挂一行「任务执行失败」只会让人以为活儿干砸了
 *（2026-10-12 用户反馈：余额用完的定时任务，会话里既有充值提示又有「任务执行失败」）。
 *
 * 刻意与 hasStructuredCoworkErrorCause 分开：那个把限流也算「有原因」，而限流轮
 * 显示「任务执行失败」是合适的 —— 那是这一次真的没跑成，等下个周期会重跑。
 */
export const hasCoworkBalanceEvidence = (errorDetail: unknown): boolean =>
  hasBalanceEvidence(errorDetail);

/**
 * 引擎跑失败时会把兜底文案合成一条**普通 assistant 消息**写进转录（不是
 * `metadata.error`），所以上面那条错误文案链 —— 它只覆盖 system 消息与错误
 * 横幅 —— 碰不到它，英文原文会原样出现在会话正文里（2026-09-23 实证：
 * cowork_messages.type='assistant'，content 就是引擎的兜底模板；2026-09-24
 * 又补上 "Agent failed before reply:" 与 "Agent couldn't generate a response"
 * 两条），cron/IM 会话最容易撞上。
 *
 * ⚠️ 这张表**不是** openclawRuntimeAdapter 的 `isOpenClawFailureFinalText` 的
 * 镜像，别按那个来对齐：那个判定只认 AgentFailedBeforeReply / SessionFileLocked /
 * GenericRunFailure 三条，"Agent couldn't generate a response" **不在其中** ——
 * 它走引擎的 incomplete-turn 路径，经 chat.error 终态到 handleChatError 落成
 * system 错误（2026-09-28 会话 74922ea9 实证）。这张表是为了让**正文出口**也能
 * 翻，覆盖面刻意更宽。
 *
 * 匹配一律 `^` 锚定**开头**：这些模板要么是整条正文，要么后跟冒号+原因
 * （"Agent failed before reply: session file locked …"），要么后跟引擎那句副作用
 * 提示（"Agent couldn't generate a response. Note: some tool actions…"）。普通英文
 * 回复内容不动，不存在误翻风险。
 */
const ENGINE_ASSISTANT_FALLBACK_TEMPLATES: Array<[RegExp, string]> = [
  [
    /^The agent run failed before producing a reply\.$/i,
    CoworkErrorI18nKey.ModelNoVisibleReply,
  ],
  [
    /^Context overflow: this conversation is too large for the model\./i,
    // 2026-10-12 从 coworkErrorInputTooLong 挪过来：这条说的是「**这段对话本身**
    // 装不下」，用户手里没有可缩的东西，动作是新建对话，不是 InputTooLong 那句
    //「缩短对话内容后重试」。同一个病因在 ERROR_RULES 里也归到 ContextOverflow
    //（见 CoworkErrorI18nKey.ContextOverflow 的注释）。
    CoworkErrorI18nKey.ContextOverflow,
  ],
  [
    /^Agent failed before reply:/i,
    CoworkErrorI18nKey.ModelRequestFailed,
  ],
  // 末尾不锚定：引擎还有一条带副作用提示的变体（"…Note: some tool actions may
  // have already been executed — please verify before retrying."），说的是同一件事
  //（这一跑没有产出任何可见回复），归同一个 key；原文仍在技术详情里可查。
  [
    /^Agent couldn'?t generate a response\b/i,
    CoworkErrorI18nKey.ModelNoVisibleReply,
  ],
  [
    /^Something went wrong while processing your request/i,
    CoworkErrorI18nKey.ModelRequestFailed,
  ],
];

/**
 * 这段文本是不是引擎的失败兜底模板。判定与 {@link localizeEngineFallbackAssistantText}
 * 同源：英文原文命中模板，或者是这些模板已经本地化之后的样子（写入转录时就换了中文）。
 * 错误条要靠它认出「引擎把兜底文案当普通 assistant 消息写进转录」的那条消息
 *（见 coworkActiveError 的 isCoworkErrorBearingMessage）。
 */
export const isEngineFailureFallbackText = (text?: string | null): boolean => {
  const trimmed = (text ?? '').trim();
  if (!trimmed) return false;
  return ENGINE_ASSISTANT_FALLBACK_TEMPLATES.some(([pattern, key]) => (
    pattern.test(trimmed) || i18nService.t(key) === trimmed
  ));
};

export const localizeEngineFallbackAssistantText = (text?: string | null): string => {
  const input = text ?? '';
  const trimmed = input.trim();
  if (!trimmed) return input;

  for (const [pattern, key] of ENGINE_ASSISTANT_FALLBACK_TEMPLATES) {
    if (pattern.test(trimmed)) return translateCoworkErrorKey(key);
  }
  return input;
};
