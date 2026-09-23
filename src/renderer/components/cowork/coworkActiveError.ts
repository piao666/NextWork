import { classifyErrorKey } from '../../../common/coworkErrorClassify';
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

const resolveErrorTitle = (message: CoworkMessage): string => {
  const errorText = typeof message.metadata?.error === 'string' ? message.metadata.error : '';
  const friendly = resolveFriendlyCoworkErrorText({
    content: message.content,
    error: errorText || undefined,
    errorDetail: message.metadata?.errorDetail,
    localizeUnclassified: true,
  });
  if (friendly.trim()) return friendly.trim();
  const key = classifyErrorKey(errorText || message.content);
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

const buildErrorDetailText = (message: CoworkMessage): string | null => {
  const detail = parseCoworkErrorDetail(message.metadata?.errorDetail);
  if (detail) {
    const text = formatCoworkErrorDetailText(detail);
    if (text.trim()) return text;
  }
  // 没有结构化详情就回落到原始错误文本 —— 「模型不允许」这类本地落下的错误消息
  // 只有一句 error，不兜底的话错误条上的「技术详情」点开是空的。
  const rawError = typeof message.metadata?.error === 'string' && hasText(message.metadata.error)
    ? message.metadata.error
    : message.content;
  const fallback = formatCoworkRawErrorDetailText(rawError);
  return fallback.trim() ? fallback : null;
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
 */
const mergeGroupErrorDetailText = (group: CoworkMessage[]): string | null => {
  const blocks: string[] = [];
  for (const message of group) {
    const text = buildErrorDetailText(message);
    if (text && !blocks.includes(text)) blocks.push(text);
  }
  return blocks.length > 0 ? blocks.join('\n\n') : null;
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
      title: resolveErrorTitle(message),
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
