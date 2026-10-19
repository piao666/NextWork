import React from 'react';
import { useSelector } from 'react-redux';

import {
  type CoworkGoal,
  formatCoworkGoalCompletionDuration,
} from '../../../shared/cowork/goal';
import { i18nService } from '../../services/i18n';
import type { RootState } from '../../store';
import type { CoworkMessage, CoworkMessageMetadata } from '../../types/cowork';
import { resolveOpenClawModelRef } from '../../utils/openclawModelRef';
import { formatMessageDateTime } from '../../utils/tokenFormat';
import GoalIcon from '../icons/GoalIcon';
import MessageForkIcon from '../icons/MessageForkIcon';
import ModelIcon from '../ModelIcon';
import { reportConversationMessageAction } from './conversationAnalytics';
import { MessageCopyButton } from './MessageActionButton';
import {
  getMessageModelLabel,
  MEDIA_TOKEN_DISPLAY_RE,
  messageMetaClassName,
} from './messageDisplayUtils';
import { parseProposedPlanBlock } from './proposedPlanParser';

/** 助手消息的可复制文本：正文（剥掉 MEDIA token）加计划块文本。 */
export const getAssistantMessageCopyContent = (
  message: CoworkMessage,
  mapDisplayText?: (value: string) => string,
  /** 当前显示的译文。有值时复制译文，让复制内容与界面所见一致。 */
  displayOverride?: string | null,
): string => {
  const rawContent = displayOverride
    ?? (mapDisplayText ? mapDisplayText(message.content) : message.content);
  const proposedPlan = parseProposedPlanBlock(rawContent);
  const displayContent = proposedPlan.visibleText.replace(MEDIA_TOKEN_DISPLAY_RE, '').trimEnd();
  return [
    displayContent,
    proposedPlan.planText,
  ].filter((part): part is string => Boolean(part)).join('\n\n');
};

const ForkButton: React.FC<{
  message: CoworkMessage;
  onFork: () => void;
}> = ({ message, onFork }) => (
  <button
    type="button"
    onClick={(event) => {
      event.stopPropagation();
      reportConversationMessageAction({
        actionType: 'fork_from_assistant_message',
        message,
      });
      onFork();
    }}
    className="rounded-md hover:bg-surface-raised transition-all duration-200 opacity-100"
    tabIndex={0}
    title={i18nService.t('coworkForkFromMessage')}
    aria-label={i18nService.t('coworkForkFromMessage')}
  >
    <MessageForkIcon className="h-4 w-4 text-secondary" />
  </button>
);

const MessageModelIcon: React.FC<{ modelRef: string; modelLabel: string }> = ({ modelRef, modelLabel }) => {
  const models = useSelector((state: RootState) => state.model.availableModels);
  const model = resolveOpenClawModelRef(modelRef, models);

  return (
    <span aria-hidden="true">
      <ModelIcon model={model ?? { id: modelRef, name: modelLabel }} />
    </span>
  );
};

/**
 * 助手回复底部的操作 / 状态行：复制、分叉、模型名、时间。
 *
 * 单独成组件是因为它不总紧贴正文 —— 设计上它排在整轮结果（正文、思考组、
 * 产物卡片）的最后，那种场合由 AssistantTurnBlock 在内容末尾渲染。
 */
const AssistantMessageMeta: React.FC<{
  message: CoworkMessage;
  turnMetadata?: CoworkMessageMetadata | null;
  /**
   * 覆盖这一行显示的模型（含图标）。媒体生成轮传真正干活的媒体模型
   * （如 wan2.7-image-pro），让标签显示「这轮干了活的模型」而不是驱动这一轮的
   * 对话模型（2026-10-10 用户要求）。空值时回落 metadata.model，行为与改造前一致。
   */
  modelOverride?: string | null;
  completedGoal?: CoworkGoal | null;
  mapDisplayText?: (value: string) => string;
  /** 当前显示的译文（null = 显示原文）。复制按钮跟随界面所见。 */
  displayOverride?: string | null;
  onFork?: (messageId: string) => void;
  withTopMargin?: boolean;
}> = ({
  message,
  turnMetadata,
  modelOverride,
  completedGoal,
  mapDisplayText,
  displayOverride,
  onFork,
  withTopMargin = true,
}) => {
  const overrideLabel = typeof modelOverride === 'string' ? modelOverride.trim() : '';
  const modelLabel = overrideLabel || getMessageModelLabel(turnMetadata);
  const modelIconRef = overrideLabel || turnMetadata?.model || modelLabel || '';
  const goalCompletionDuration = completedGoal
    ? formatCoworkGoalCompletionDuration(completedGoal)
    : null;
  const goalCompletionLabel = goalCompletionDuration
    ? i18nService.t('coworkGoalCompletedIn').replace('{duration}', goalCompletionDuration)
    : null;
  const copyContent = getAssistantMessageCopyContent(message, mapDisplayText, displayOverride);

  return (
    <div
      className={`${messageMetaClassName(true, 'left', 'gap-2', withTopMargin ? 'mt-4' : '')} cowork-assistant-message-meta`}
      data-cowork-search-exclude="true"
    >
      {goalCompletionLabel && (
        <span className="inline-flex items-center gap-1 text-secondary">
          <GoalIcon className="h-4 w-4" />
          <span>{goalCompletionLabel}</span>
        </span>
      )}
      {/* 拷贝 / 分叉两枚图标提到最前，彼此间距 6px；模型名与时间跟在其后。 */}
      <span className="inline-flex items-center gap-1.5">
        <MessageCopyButton
          flush
          content={copyContent}
          onCopy={(result) => reportConversationMessageAction({
            actionType: 'copy_message',
            message,
            params: {
              result,
              copySource: 'assistant_message',
              copiedLength: copyContent.length,
            },
          })}
        />
        {onFork && (
          <ForkButton
            message={message}
            onFork={() => onFork(message.id)}
          />
        )}
      </span>
      {modelLabel && (
        <span className="inline-flex items-center gap-1.5">
          <MessageModelIcon modelRef={modelIconRef} modelLabel={modelLabel} />
          <span>{modelLabel}</span>
        </span>
      )}
      <span>{formatMessageDateTime(message.timestamp)}</span>
    </div>
  );
};

export default AssistantMessageMeta;
