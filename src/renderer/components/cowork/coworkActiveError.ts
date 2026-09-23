import { classifyErrorKey } from '../../../common/coworkErrorClassify';
import type { CoworkBrowserAnnotationMessageBatch } from '../../../shared/cowork/browserAnnotations';
import { formatCoworkErrorDetailText, parseCoworkErrorDetail } from '../../../shared/cowork/errorDetail';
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
  /** 重发要一并带回的附件（图片 / 选文 / 浏览器标注）。 */
  retryPayload: {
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

const findRetrySource = (messages: CoworkMessage[], beforeIndex: number): CoworkMessage | null => {
  for (let index = beforeIndex - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.type === 'user' && hasText(message.content)) return message;
  }
  return null;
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
  return i18nService.t(key ?? 'coworkErrorUnknown');
};

const buildErrorDetailLine = (message: CoworkMessage): string | null => {
  const detail = parseCoworkErrorDetail(message.metadata?.errorDetail);
  if (!detail) return null;
  const rawLine = detail.providerErrorMessagePreview
    ?? detail.rawErrorPreview
    ?? detail.rawErrorMessage
    ?? '';
  const parts = [detail.model, rawLine].filter((part): part is string => hasText(part));
  if (parts.length === 0) return null;
  const line = parts.join(' | ');
  return line.length > DETAIL_LINE_MAX_CHARS ? `${line.slice(0, DETAIL_LINE_MAX_CHARS)}…` : line;
};

const buildErrorDetailText = (message: CoworkMessage): string | null => {
  const detail = parseCoworkErrorDetail(message.metadata?.errorDetail);
  if (!detail) return null;
  const text = formatCoworkErrorDetailText(detail);
  return text.trim() ? text : null;
};

/**
 * 尾部连着挂的那一组错误：从倒扫命中的那条错误起继续向上走，跨过工具调用/结果
 * 这类噪声，把仍属于同一段失败的错误消息一并收进来。中途撞到有内容的正常消息
 * 就停 —— 那个位置之前的错误已经被正常回复覆盖，不该并进这一组。
 */
const collectTrailingErrorGroup = (
  messages: CoworkMessage[],
  startIndex: number,
): CoworkMessage[] => {
  const group: CoworkMessage[] = [];
  for (let index = startIndex; index >= 0; index -= 1) {
    const message = messages[index];
    if (isStreamNoise(message)) continue;
    if (!isCoworkErrorBearingMessage(message)) break;
    group.unshift(message);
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
          title: i18nService.t('coworkErrorUnknown'),
          detailLine: null,
          detailText: null,
          suppressedMessageIds: [],
          retryPrompt: hasText(message.content) ? message.content : null,
          retryPayload: {
            imageAttachments: message.metadata?.imageAttachments,
            selectedTextSnippets: message.metadata?.selectedTextSnippets,
            browserAnnotations: message.metadata?.browserAnnotations,
          },
        };
      }
      return null;
    }

    const retrySource = findRetrySource(messages, index);
    const errorGroup = collectTrailingErrorGroup(messages, index);
    return {
      messageId: message.id,
      title: resolveErrorTitle(message),
      detailLine: mergeGroupErrorDetailLine(errorGroup),
      detailText: mergeGroupErrorDetailText(errorGroup),
      suppressedMessageIds: errorGroup.map(grouped => grouped.id),
      retryPrompt: retrySource && hasText(retrySource.content) ? retrySource.content : null,
      retryPayload: {
        imageAttachments: retrySource?.metadata?.imageAttachments,
        selectedTextSnippets: retrySource?.metadata?.selectedTextSnippets,
        browserAnnotations: retrySource?.metadata?.browserAnnotations,
      },
    };
  }

  return null;
};