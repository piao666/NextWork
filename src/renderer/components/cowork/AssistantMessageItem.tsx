import React, { useCallback, useEffect, useState } from 'react';

import { type CoworkGoal } from '../../../shared/cowork/goal';
import { localizeEngineFallbackAssistantText } from '../../services/coworkErrorDisplay';
import type { CoworkMessage, CoworkMessageMetadata } from '../../types/cowork';
import MarkdownContent from '../MarkdownContent';
import AssistantMessageMeta from './AssistantMessageMeta';
import { reportConversationMessageAction } from './conversationAnalytics';
import ImagePreviewModal, { type ImagePreviewSource } from './ImagePreviewModal';
import { MEDIA_TOKEN_DISPLAY_RE } from './messageDisplayUtils';
import ProposedPlanBlock from './ProposedPlanBlock';
import { parseProposedPlanBlock } from './proposedPlanParser';

export { MessageCopyButton as CopyButton } from './MessageActionButton';

// ── AssistantMessageItem ─────────────────────────────────────────────────────

const AssistantMessageItem: React.FC<{
  message: CoworkMessage;
  resolveLocalFilePath?: (href: string, text: string) => string | null;
  mapDisplayText?: (value: string) => string;
  showCopyButton?: boolean;
  onFork?: (messageId: string) => void;
  turnMetadata?: CoworkMessageMetadata | null;
  completedGoal?: CoworkGoal | null;
  planConfirmationMessageId?: string | null;
  onConfirmPlan?: (messageId: string) => void;
  onAdjustPlan?: (messageId: string) => void;
  forceSearchExpanded?: boolean;
  /**
   * 插在正文与底部 meta 行（复制 / 分叉 / 模型名 / 时间）之间 ——
   * 「深度思考」折叠组要落在正文下面、操作行上面。
   */
  belowContentSlot?: React.ReactNode;
  /**
   * 把 meta 行交给父级渲染（排在整轮结果最后，即产物卡片之后）。
   * 父级用 AssistantMessageMeta 自行渲染，这里就一个都不输出。
   */
  deferMeta?: boolean;
}> = ({
  message,
  resolveLocalFilePath,
  mapDisplayText,
  showCopyButton = false,
  onFork,
  turnMetadata,
  completedGoal,
  planConfirmationMessageId,
  onConfirmPlan,
  onAdjustPlan,
  forceSearchExpanded = false,
  belowContentSlot,
  deferMeta = false,
}) => {
  const [expandedImage, setExpandedImage] = useState<ImagePreviewSource | null>(null);
  const mappedContent = mapDisplayText ? mapDisplayText(message.content) : message.content;
  // 引擎把「跑失败」的兜底文案写成一条普通 assistant 消息，错误文案链覆盖不到，
  // 这里补一次中文化（只认引擎那两条模板，普通英文回复不受影响）。
  const rawContent = localizeEngineFallbackAssistantText(mappedContent);
  const proposedPlan = parseProposedPlanBlock(rawContent);
  const displayContent = proposedPlan.visibleText.replace(MEDIA_TOKEN_DISPLAY_RE, '').trimEnd();
  const showMeta = showCopyButton && !deferMeta;
  const showPlanConfirmationActions = planConfirmationMessageId === message.id;
  const handleImageClick = useCallback((image: ImagePreviewSource) => {
    reportConversationMessageAction({
      actionType: 'open_message_image',
      message,
      params: {
        messageRole: 'assistant',
      },
    });
    setExpandedImage(image);
  }, [message]);
  useEffect(() => {
    if (!proposedPlan.didNormalizePlanText) return;
    window.electron?.log?.fromRenderer?.(
      'debug',
      'AssistantMessageItem',
      `Normalized inline section labels in proposed plan ${message.id}.`,
    );
  }, [message.id, proposedPlan.didNormalizePlanText]);
  useEffect(() => {
    if (!proposedPlan.ignoredInlineOpenTagCount) return;
    window.electron?.log?.fromRenderer?.(
      'debug',
      'AssistantMessageItem',
      `Ignored ${proposedPlan.ignoredInlineOpenTagCount} inline proposed plan tag mention(s) before block in message ${message.id}.`,
    );
  }, [message.id, proposedPlan.ignoredInlineOpenTagCount]);

  return (
    <div
      className="relative focus:outline-none"
      data-cowork-assistant-message-id={message.id}
      data-cowork-search-message-id={message.id}
      tabIndex={showCopyButton ? 0 : undefined}
    >
      <div className="text-foreground">
        {displayContent && (
          <div>
            <MarkdownContent
              content={displayContent}
              className="prose dark:prose-invert max-w-none"
              resolveLocalFilePath={resolveLocalFilePath}
              forceExpanded={forceSearchExpanded}
              onImageClick={handleImageClick}
            />
            {belowContentSlot}
            {showMeta && (
              <AssistantMessageMeta
                message={message}
                turnMetadata={turnMetadata}
                completedGoal={completedGoal}
                mapDisplayText={mapDisplayText}
                onFork={onFork}
              />
            )}
          </div>
        )}
        {proposedPlan.planText && (
          <div className={displayContent ? 'mt-4' : undefined}>
            <ProposedPlanBlock
              content={proposedPlan.planText}
              resolveLocalFilePath={resolveLocalFilePath}
              onImageClick={handleImageClick}
              showConfirmationActions={showPlanConfirmationActions}
              onConfirmExecution={showPlanConfirmationActions ? () => onConfirmPlan?.(message.id) : undefined}
              onAdjustPlan={showPlanConfirmationActions ? () => onAdjustPlan?.(message.id) : undefined}
              forceExpanded={forceSearchExpanded}
            />
          </div>
        )}
      </div>
      {showMeta && !displayContent && (
        <AssistantMessageMeta
          message={message}
          turnMetadata={turnMetadata}
          completedGoal={completedGoal}
          mapDisplayText={mapDisplayText}
          onFork={onFork}
        />
      )}
      <ImagePreviewModal image={expandedImage} onClose={() => setExpandedImage(null)} />
    </div>
  );
};

export default AssistantMessageItem;
