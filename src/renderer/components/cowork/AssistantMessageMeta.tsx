import React from 'react';
import { useSelector } from 'react-redux';

import { stripLeakedCanvasIdPreamble } from '../../../shared/canvas/canvasIdPreamble';
import {
  type CoworkGoal,
  formatCoworkGoalCompletionDuration,
} from '../../../shared/cowork/goal';
import { i18nService } from '../../services/i18n';
import type { RootState } from '../../store';
import type { CoworkMessage, CoworkMessageMetadata } from '../../types/cowork';
import { stripTrailingDecorativeRules } from '../../utils/decorativeDivider';
import { stripInternalMediaOmissionLines } from '../../utils/internalMediaOmission';
import { resolveOpenClawModelRef } from '../../utils/openclawModelRef';
import { formatMessageDateTime } from '../../utils/tokenFormat';
import GoalIcon from '../icons/GoalIcon';
import MessageForkIcon from '../icons/MessageForkIcon';
import ModelIcon from '../ModelIcon';
import { MessageActionButton, MessageCopyButton } from './MessageActionButton';
import {
  getMessageModelLabel,
  MEDIA_TOKEN_DISPLAY_RE,
  messageMetaClassName,
  stripCanvasEmbedMarkers,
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
  // 旧版引擎写进正文的内部图片占位行、开头漏出的卡片 id 备忘，界面上不显示，复制出来也不该带。
  const proposedPlan = parseProposedPlanBlock(
    stripLeakedCanvasIdPreamble(stripInternalMediaOmissionLines(rawContent)),
  );
  // 与 AssistantMessageItem 同一条剥离:界面上没那条装饰横线,复制出来也不该有。
  // `[embed ...]` 在界面上渲染成卡片，复制时只要文字，不带卡片标记原文。
  const displayContent = stripTrailingDecorativeRules(
    stripCanvasEmbedMarkers(proposedPlan.visibleText.replace(MEDIA_TOKEN_DISPLAY_RE, '')),
  ).trimEnd();
  return [
    displayContent,
    proposedPlan.planText,
  ].filter((part): part is string => Boolean(part)).join('\n\n');
};

const ForkButton: React.FC<{
  onFork: () => void;
}> = ({ onFork }) => (
  <MessageActionButton
    label={i18nService.t('coworkForkFromMessage')}
    flush
    onClick={(event) => {
      event.stopPropagation();
      onFork();
    }}
  >
    <MessageForkIcon className="h-4 w-4" />
  </MessageActionButton>
);

const MessageModelIcon: React.FC<{ modelRef: string; modelLabel: string }> = ({ modelRef, modelLabel }) => {
  const models = useSelector((state: RootState) => state.model.availableModels);
  const model = resolveOpenClawModelRef(modelRef, models);

  return (
    <span aria-hidden="true">
      <ModelIcon model={model ?? { id: modelRef, name: modelLabel }} monochromeFallback />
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
  /**
   * 这一行显示的模型名的**最后回退**：仅当 modelOverride 与 metadata.model 都取不到
   * 时才用。给「这一轮只有思考段、没有正文，随后失败收尾」的回合用 —— 模型名只在
   * 正文段创建时写入消息，那种回合里最后一条助手消息没有模型名（2026-12-03 用户
   * 反馈「底下失败的时候没显示模型名称」）。值取自轮内报错条上的 metadata.model，
   * 见 collectTurnFailureDisplayModel。优先级：媒体模型 > 消息自己的模型 > 本值。
   */
  failureModelFallback?: string | null;
  completedGoal?: CoworkGoal | null;
  mapDisplayText?: (value: string) => string;
  /** 当前显示的译文（null = 显示原文）。复制按钮跟随界面所见。 */
  displayOverride?: string | null;
  onFork?: (messageId: string) => void;
  withTopMargin?: boolean;
  /**
   * 是否渲染末尾的消息时间戳。默认渲染；定时任务运行记录弹窗（RunSessionModal）
   * 传 false —— 那里的会话是 fetchSessionByKey 现拉的 transient 会话，所有消息的
   * timestamp 都是拉取时刻的 Date.now()，显示出来必然是「打开弹窗的当前时间」
   * （2026-11-06 用户报障），假数据不如不显示，真实运行时间看弹窗头部的「运行于」。
   */
  showTimestamp?: boolean;
}> = ({
  message,
  turnMetadata,
  modelOverride,
  failureModelFallback,
  completedGoal,
  mapDisplayText,
  displayOverride,
  onFork,
  withTopMargin = true,
  showTimestamp = true,
}) => {
  const overrideLabel = typeof modelOverride === 'string' ? modelOverride.trim() : '';
  const fallbackLabel = typeof failureModelFallback === 'string' ? failureModelFallback.trim() : '';
  // 媒体模型 > 消息自己的模型 > 失败回退（见 failureModelFallback 的说明）。
  const modelLabel = overrideLabel || getMessageModelLabel(turnMetadata) || fallbackLabel || null;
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
      <span className="-ml-1 inline-flex items-center gap-2">
        <MessageCopyButton
          flush
          content={copyContent}
        />
        {onFork && (
          <ForkButton
            onFork={() => onFork(message.id)}
          />
        )}
      </span>
      {modelLabel && (
        <span className="inline-flex items-center gap-1">
          <MessageModelIcon modelRef={modelIconRef} modelLabel={modelLabel} />
          <span>{modelLabel}</span>
        </span>
      )}
      {/* 2026-11-25（会话 7d755520 报障）：流式被应用重启打断的消息由
          interruptedStreamReconcile 收口成终态后带此标记。半截正文 + 正常
          模型名/时间看起来像「模型只回了半句」，这行小灰字把真相说清楚。 */}
      {turnMetadata?.interruptedByRestart === true && (
        <span className="inline-flex items-center gap-1">
          <span>{i18nService.t('coworkStreamInterruptedByRestart')}</span>
        </span>
      )}
      {showTimestamp && <span>{formatMessageDateTime(message.timestamp)}</span>}
    </div>
  );
};

export default AssistantMessageMeta;
