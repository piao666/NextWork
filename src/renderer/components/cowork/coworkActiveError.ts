import {
  classifyErrorKey,
  CoworkErrorI18nKey,
  looksLikeLocalizedErrorCopy,
} from '../../../common/coworkErrorClassify';
import type { CoworkBrowserAnnotationMessageBatch } from '../../../shared/cowork/browserAnnotations';
import {
  formatCoworkErrorDetailText,
  formatCoworkRawErrorDetailText,
  localizeCoworkErrorDetailValue,
  parseCoworkErrorDetail,
  sanitizeCoworkErrorBrandText,
} from '../../../shared/cowork/errorDetail';
import type { CoworkSelectedTextSnippet } from '../../../shared/cowork/selectedText';
import { resolveFriendlyCoworkErrorText } from '../../services/coworkErrorDisplay';
import { i18nService } from '../../services/i18n';
import {
  type CoworkImageAttachment,
  type CoworkMessage,
  type CoworkSessionStatus,
  CoworkSessionStatusValue,
} from '../../types/cowork';
import { hasText } from './messageDisplayUtils';

/**
 * 「当前这一轮挂了」的错误条状态推导。
 *
 * cowork 的错误不是独立状态，而是转录里的一条消息（`metadata.error` /
 * `metadata.errorDetail` / `metadata.isError`）。输入框上方的错误条只在
 * **会话尾部最新一条有内容的对话消息就是错误**时显示：用户一发新消息或点重试，
 * 尾部就换成了正常消息，错误条自动消失，不残留历史错误。
 *
 * 一次失败往往连落好几条错误（「模型不允许」后面又跟一条「模型请求失败」）。
 * 从尾部那条往上连着挂的都算这一组：文案取尾部那条，技术详情把整组汇总起来，
 * 组内消息 id 一并交给对话流去重（`suppressedMessageIds`）—— 错误只在一处讲。
 */
export interface ActiveCoworkError {
  messageId: string;
  /** 面向用户的友好主文案（复用 cowork 的错误分类 + i18n）。 */
  title: string;
  /** 一行技术摘要，形如 `glm-5 | model not allowed: ...`；没有 errorDetail 时为 null。 */
  detailLine: string | null;
  /** 技术详情全文（多行 `key: value`），展开后展示；没有 errorDetail 时为 null。 */
  detailText: string | null;
  /**
   * 已被这条错误条接管的转录消息 id —— 尾部连着挂的那一组错误（可能不止一条，
   * 比如「模型不允许」后面又跟一条「模型请求失败」），对话流里不再重复渲染。
   */
  suppressedMessageIds: readonly string[];
  /** 错误之前最近一条 user 消息的原文，重试就是把它原样再发一次。 */
  retryPrompt: string | null;
  /** 重发要一并带回的能力选择与附件。 */
  retryPayload: {
    skillIds?: string[];
    kitIds?: string[];
    imageAttachments?: CoworkImageAttachment[];
    selectedTextSnippets?: CoworkSelectedTextSnippet[];
    browserAnnotations?: CoworkBrowserAnnotationMessageBatch[];
  };
}

const DETAIL_LINE_MAX_CHARS = 240;

/**
 * 只有 system / assistant 才可能是模型级或任务级错误。工具结果同样带
 * `metadata.isError`（工具执行失败），不能让它点亮模型错误条。
 */
const ERROR_BEARING_TYPES: ReadonlySet<CoworkMessage['type']> = new Set(['system', 'assistant']);

export const isCoworkErrorBearingMessage = (message: CoworkMessage): boolean => (
  ERROR_BEARING_TYPES.has(message.type)
  && (message.metadata?.isError === true || hasText(message.metadata?.error))
);

/** 与用户可见对话流无关、需要跳过倒扫的消息：工具调用/结果，以及既无错误又无文本的系统消息（上下文压缩分隔、媒体完成提示等）。 */
const isStreamNoise = (message: CoworkMessage): boolean => {
  if (message.type === 'tool_use' || message.type === 'tool_result') return true;
  if (isCoworkErrorBearingMessage(message)) return false;
  return !hasText(message.content);
};

/**
 * 出错之前最近一条有内容的用户消息下标（重试就是把它原样再发一次）；没有则 -1。
 * 它同时是「这一轮」的起点：这之后落的错误都属于当前这轮没跑成的那次。
 */
const findRetrySourceIndex = (messages: CoworkMessage[], beforeIndex: number): number => {
  for (let index = beforeIndex - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.type === 'user' && hasText(message.content)) return index;
  }
  return -1;
};

/** 一条消息留给用户的错误文本：优先 `metadata.error`，回落正文。 */
const messageErrorText = (message: CoworkMessage): string => {
  const errorText = typeof message.metadata?.error === 'string' ? message.metadata.error : '';
  return errorText || message.content;
};

/**
 * 一组错误的友好主文案。
 *
 * 「模型不可用」压过组内其他任何一条：同一轮里引擎判定 `model not allowed` 之后，
 * 往往还跟着一条主进程前置校验落下的「套餐模型信息暂不可用」，只按尾部那条取文案的话
 * 用户看到的就是后者 —— 而真正该做的动作是换模型，跟「刷新后重试」毫无关系
 *（2026-09-24 用户实证截图）。这里统一到模型选择器下面那句
 * `agentModelInvalidHint`，同一个模型问题在界面上只有一种说法。
 */
const resolveErrorTitle = (group: CoworkMessage[]): string => {
  if (
    group.some(
      entry => classifyErrorKey(messageErrorText(entry)) === CoworkErrorI18nKey.ModelUnavailable,
    )
  ) {
    return sanitizeCoworkErrorBrandText(i18nService.t(CoworkErrorI18nKey.ModelUnavailable));
  }

  const message = group[group.length - 1];
  const friendly = resolveFriendlyCoworkErrorText({
    content: message.content,
    error: typeof message.metadata?.error === 'string' ? message.metadata.error : undefined,
    errorDetail: message.metadata?.errorDetail,
    localizeUnclassified: true,
  });
  if (friendly.trim()) return friendly.trim();
  const key = classifyErrorKey(messageErrorText(message));
  return sanitizeCoworkErrorBrandText(i18nService.t(key ?? 'coworkErrorUnknown'));
};

const buildErrorDetailLine = (message: CoworkMessage): string | null => {
  const detail = parseCoworkErrorDetail(message.metadata?.errorDetail);
  if (!detail) return null;
  const rawLine = detail.providerErrorMessagePreview
    ?? detail.rawErrorPreview
    ?? detail.rawErrorMessage
    ?? '';
  // 副标题与「技术详情」展开区是同一份内容，一样走中文化 + 品牌名清洗
  //（模型名、HTTP 码这类标识保留原样）。
  const parts = [sanitizeCoworkErrorBrandText(detail.model ?? ''), localizeCoworkErrorDetailValue(rawLine)]
    .filter((part): part is string => hasText(part));
  if (parts.length === 0) return null;
  const line = parts.join(' | ');
  return line.length > DETAIL_LINE_MAX_CHARS ? `${line.slice(0, DETAIL_LINE_MAX_CHARS)}…` : line;
};

/**
 * 一条错误消息的技术详情块。
 */
interface ErrorDetailBlock {
  text: string;
  /**
   * 该块只是把我们自己的中文文案当成「原始错误」又摊了一遍 —— 消息上没有结构化
   * detail，原文本身就是写给用户看的那句话（「套餐模型信息暂不可用，请刷新后重试。」）。
   * 它已经在错误条标题上出现过，对排查零增量，同一组里另有块可看时不该再复读。
   */
  plainCopy: boolean;
}

const buildErrorDetailText = (message: CoworkMessage): ErrorDetailBlock | null => {
  const detail = parseCoworkErrorDetail(message.metadata?.errorDetail);
  if (detail) {
    const text = formatCoworkErrorDetailText(detail);
    if (text.trim()) return { text, plainCopy: false };
  }
  // 没有结构化详情就回落到原始错误文本 —— 「模型不允许」这类本地落下的错误消息
  // 只有一句 error，不兜底的话错误条上的「技术详情」点开是空的。
  const rawError = typeof message.metadata?.error === 'string' && hasText(message.metadata.error)
    ? message.metadata.error
    : message.content;
  const fallback = formatCoworkRawErrorDetailText(rawError);
  if (!fallback.trim()) return null;
  return { text: fallback, plainCopy: looksLikeLocalizedErrorCopy(rawError ?? '') };
};

/**
 * 「这一轮挂了」留下的全部错误消息：从倒扫命中的那条起，往前一直收到这一轮的
 * 起点（最近一条用户消息）为止，中间夹着的工具调用/结果、正常提示都不影响。
 *
 * 不能只认「连着挂」的那几条：一次失败常落多条错误，带 errorDetail（模型、HTTP
 * 状态码、服务端原文）的往往不是最后那条 —— 只取尾部那条的话，错误条就成了
 * 光有标题、点开技术详情什么都没有的空壳。
 */
const collectTurnErrorGroup = (
  messages: CoworkMessage[],
  startIndex: number,
  turnStartIndex: number,
): CoworkMessage[] => {
  const group: CoworkMessage[] = [];
  for (let index = startIndex; index > turnStartIndex; index -= 1) {
    const message = messages[index];
    if (isCoworkErrorBearingMessage(message)) group.unshift(message);
  }
  return group;
};

/** 一组错误合成一行技术摘要：取最早那条能给出摘要的（早→晚遍历）。 */
const mergeGroupErrorDetailLine = (group: CoworkMessage[]): string | null => {
  for (const message of group) {
    const line = buildErrorDetailLine(message);
    if (line) return line;
  }
  return null;
};

/**
 * 一组错误的技术详情全文：逐条格式化后去重拼接。只有尾部那条没有 errorDetail
 * 而更早那条有时（「模型不允许」+「模型请求失败」两连挂就是这个形状），
 * 展开技术详情才不会两手空空。
 *
 * 纯文案块（`plainCopy`）只在没有别的块可看时才留最后一条：否则技术详情就成了
 * 同一句话的复读 —— 2026-09-24 用户实证的「原始错误: 模型不可用: nextwork-server/
 * qwen3.6-flash」后面又跟一条「原始错误: 套餐模型信息暂不可用，请刷新后重试。」，
 * 后者是错误条标题，摊在这里没有任何技术信息。
 */
const mergeGroupErrorDetailText = (group: CoworkMessage[]): string | null => {
  // 「模型不可用」整组走一句话出口：这一块的原文（`model not allowed:
  // nextwork-server/qwen3.6-flash`）对用户没有任何用处，摊出来只会在「原始错误:
  // 模型不可用: xxx」和标题之间来回复读。详情就直接给动作建议，和标题、模型
  // 选择器下面那句红字三处同款（2026-09-24 用户反复要求）。
  if (
    group.some(
      entry => classifyErrorKey(messageErrorText(entry)) === CoworkErrorI18nKey.ModelUnavailable,
    )
  ) {
    return sanitizeCoworkErrorBrandText(i18nService.t(CoworkErrorI18nKey.ModelUnavailable));
  }

  const blocks: ErrorDetailBlock[] = [];
  for (const message of group) {
    const block = buildErrorDetailText(message);
    if (block && !blocks.some(existing => existing.text === block.text)) blocks.push(block);
  }
  const informative = blocks.filter(block => !block.plainCopy);
  const kept = informative.length > 0 ? informative : blocks.slice(-1);
  return kept.length > 0 ? kept.map(block => block.text).join('\n\n') : null;
};

/**
 * 返回当前应当展示的错误；没有未处理的错误时返回 null。
 *
 * 从尾部倒扫，跳过错过的噪声消息后：
 * - 第一条有内容的消息是错误 → 它就是当前错误；
 * - 是正常的 user/assistant 回复 → 错误已被后续对话覆盖，不再展示；
 * - 只有在「整场会话停在 error、尾部却挂着一条没人回的用户消息」时例外：这是任务
 *   中途断了但没留下可见错误消息的情形，用兜底文案照样给一次重试的机会。
 */
export const resolveActiveCoworkError = (
  messages?: CoworkMessage[] | null,
  sessionStatus?: CoworkSessionStatus | null,
): ActiveCoworkError | null => {
  if (!messages?.length) return null;

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (isStreamNoise(message)) continue;

    if (!isCoworkErrorBearingMessage(message)) {
      if (sessionStatus === CoworkSessionStatusValue.Error && message.type === 'user') {
        return {
          messageId: `session-interrupted-${message.id}`,
          title: sanitizeCoworkErrorBrandText(i18nService.t('coworkErrorUnknown')),
          detailLine: null,
          detailText: null,
          suppressedMessageIds: [],
          retryPrompt: hasText(message.content) ? message.content : null,
          retryPayload: {
            skillIds: message.metadata?.skillIds,
            kitIds: message.metadata?.kitIds,
            imageAttachments: message.metadata?.imageAttachments,
            selectedTextSnippets: message.metadata?.selectedTextSnippets,
            browserAnnotations: message.metadata?.browserAnnotations,
          },
        };
      }
      return null;
    }

    const retrySourceIndex = findRetrySourceIndex(messages, index);
    const retrySource = retrySourceIndex >= 0 ? messages[retrySourceIndex] : null;
    const errorGroup = collectTurnErrorGroup(messages, index, retrySourceIndex);
    return {
      messageId: message.id,
      title: resolveErrorTitle(errorGroup),
      detailLine: mergeGroupErrorDetailLine(errorGroup),
      detailText: mergeGroupErrorDetailText(errorGroup),
      suppressedMessageIds: errorGroup.map(grouped => grouped.id),
      retryPrompt: retrySource && hasText(retrySource.content) ? retrySource.content : null,
      retryPayload: {
        skillIds: retrySource?.metadata?.skillIds,
        kitIds: retrySource?.metadata?.kitIds,
        imageAttachments: retrySource?.metadata?.imageAttachments,
        selectedTextSnippets: retrySource?.metadata?.selectedTextSnippets,
        browserAnnotations: retrySource?.metadata?.browserAnnotations,
      },
    };
  }

  return null;
};
