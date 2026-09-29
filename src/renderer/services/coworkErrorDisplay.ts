import {
  classifyErrorKey,
  CoworkErrorI18nKey,
  isCoworkErrorI18nKey,
  looksLikeLocalizedErrorCopy,
} from '../../common/coworkErrorClassify';
import { parseCoworkErrorDetail, sanitizeCoworkErrorBrandText } from '../../shared/cowork/errorDetail';
import { i18nService } from './i18n';

type FriendlyCoworkErrorInput = {
  content?: string;
  error?: string;
  errorDetail?: unknown;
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

const classifyRateLimitDetail = (errorDetail: unknown): string | null => {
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

const translateCoworkErrorKey = (key: string): string => {
  if (key === CoworkErrorI18nKey.InsufficientBalance) {
    return i18nService.t('coworkErrorEnterpriseInsufficientBalance');
  }
  return i18nService.t(key);
};

const buildFriendlyCoworkErrorText = ({
  content,
  error,
  errorDetail,
  localizeUnclassified = false,
}: FriendlyCoworkErrorInput): string => {
  if (hasBalanceEvidence(errorDetail)) {
    return translateCoworkErrorKey(CoworkErrorI18nKey.InsufficientBalance);
  }
  const detailKey = classifyRateLimitDetail(errorDetail);
  if (detailKey) return translateCoworkErrorKey(detailKey);

  const normalizedContent = content?.trim() ?? '';
  const normalizedError = error?.trim() ?? '';
  const contentKey = normalizedContent && isCoworkErrorI18nKey(normalizedContent)
    ? normalizedContent
    : null;
  const key = contentKey
    ?? (normalizedError ? classifyErrorKey(normalizedError) : null)
    ?? (normalizedContent ? classifyErrorKey(normalizedContent) : null);

  if (key) return translateCoworkErrorKey(key);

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
  return translateCoworkErrorKey(CoworkErrorI18nKey.ModelRequestFailed);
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
    'coworkErrorInputTooLong',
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
