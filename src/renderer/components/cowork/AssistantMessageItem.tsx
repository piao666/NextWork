import React, { useCallback, useEffect, useState } from 'react';

import { stripLeakedCanvasIdPreamble } from '../../../shared/canvas/canvasIdPreamble';
import { type CoworkGoal } from '../../../shared/cowork/goal';
import { localizeEngineFallbackAssistantText } from '../../services/coworkErrorDisplay';
import type { CoworkMessage, CoworkMessageMetadata } from '../../types/cowork';
import { stripTrailingDecorativeRules } from '../../utils/decorativeDivider';
import { stripInternalMediaOmissionLines } from '../../utils/internalMediaOmission';
import MarkdownContent from '../MarkdownContent';
import AssistantMessageMeta from './AssistantMessageMeta';
import ImagePreviewModal, { type ImagePreviewSource } from './ImagePreviewModal';
import { type CanvasWidgetPayload, hidePartialTrailingCanvasEmbed, MEDIA_TOKEN_DISPLAY_RE, splitAssistantContentByCanvasEmbeds } from './messageDisplayUtils';
import ProposedPlanBlock from './ProposedPlanBlock';
import { parseProposedPlanBlock } from './proposedPlanParser';

export { MessageCopyButton as CopyButton } from './MessageActionButton';

// ── AssistantMessageItem ─────────────────────────────────────────────────────

const AssistantMessageItem: React.FC<{
  message: CoworkMessage;
  resolveLocalFilePath?: (href: string, text: string) => string | null;
  mapDisplayText?: (value: string) => string;
  /**
   * 本条消息的译文（已在父级清洗过、且判定为「翻成功」才传进来）。
   * 有值时整块顶掉正文显示；null/undefined = 显示原文。
   * 与 ThinkingBlock 的 externalTranslation 同构：译文只在显示层替换，不动 message.content。
   */
  displayOverride?: string | null;
  showCopyButton?: boolean;
  onFork?: (messageId: string) => void;
  turnMetadata?: CoworkMessageMetadata | null;
  /** 覆盖 meta 行显示的模型（媒体生成轮传真正干活的媒体模型）。见 AssistantMessageMeta。 */
  modelOverride?: string | null;
  /** 模型名的最后回退（这一轮只有思考段、没有正文时用）。见 AssistantMessageMeta。 */
  failureModelFallback?: string | null;
  completedGoal?: CoworkGoal | null;
  forceSearchExpanded?: boolean;
  /**
   * 把 meta 行交给父级渲染（排在整轮结果最后，即产物卡片之后）。
   * 父级用 AssistantMessageMeta 自行渲染，这里就一个都不输出。
   */
  deferMeta?: boolean;
  /**
   * 渲染正文里 `[embed ...]` 指向的 Canvas 卡片。父级传进来才渲染；
   * 不传时标记会被剥掉（至少不会把原始短代码露给用户）。
   */
  renderCanvasEmbed?: (payload: CanvasWidgetPayload, key: string) => React.ReactNode;
}> = ({
  message,
  resolveLocalFilePath,
  mapDisplayText,
  displayOverride,
  showCopyButton = false,
  onFork,
  turnMetadata,
  modelOverride,
  failureModelFallback,
  completedGoal,
  forceSearchExpanded = false,
  deferMeta = false,
  renderCanvasEmbed,
}) => {
  const [expandedImage, setExpandedImage] = useState<ImagePreviewSource | null>(null);
  const mappedContent = displayOverride
    ?? (mapDisplayText ? mapDisplayText(message.content) : message.content);
  // 引擎把「跑失败」的兜底文案写成一条普通 assistant 消息，错误文案链覆盖不到，
  // 这里补一次中文化（只认引擎那两条模板，普通英文回复不受影响）。
  const rawContent = localizeEngineFallbackAssistantText(mappedContent);
  // 旧版引擎回放时把展示用图片引用块转成内部英文占位（`[session:history] omitted
  // image payload: …`），已经落进存量消息。展示侧逐行剥掉，不回写 DB。
  const contentWithoutInternalOmits = stripInternalMediaOmissionLines(rawContent);
  // 模型偶尔把「新 view.id：图1: cv_…」这类卡片 id 备忘写在正文开头（几何重驱轮、无思考
  // 通道的模型），展示侧剥掉，见 stripLeakedCanvasIdPreamble。
  const proposedPlan = parseProposedPlanBlock(stripLeakedCanvasIdPreamble(contentWithoutInternalOmits));
  // 模型爱在结尾手打一条装饰横线(全角框线 / `---`),任务正文压根没要求 —— 展示侧统一剥掉。
  // 只动结尾的纯线条行,含汉字/字母/数字的行一律保留,详见 decorativeDivider.ts。
  const displayContent = stripTrailingDecorativeRules(
    proposedPlan.visibleText.replace(MEDIA_TOKEN_DISPLAY_RE, ''),
  ).trimEnd();
  // 流式中正文尾巴可能是还没写完的 `[embed …`，先不露原文（见 hidePartialTrailingCanvasEmbed）。
  const streamingSafeContent = message.metadata?.isStreaming
    ? hidePartialTrailingCanvasEmbed(displayContent)
    : displayContent;
  // 引擎在正文里用 `[embed ...]` 标卡片位置（见 messageDisplayUtils 的
  // splitAssistantContentByCanvasEmbeds）。有标记时按段渲染：文字 → 卡片 → 文字，
  // 卡片就落在模型指定的那一行，不再从 tool_result 路径堆到整轮最上面。
  const contentSegments = splitAssistantContentByCanvasEmbeds(streamingSafeContent);
  const hasCanvasEmbeds = contentSegments.some((segment) => segment.kind === 'canvas');
  const showMeta = showCopyButton && !deferMeta;
  const handleImageClick = useCallback((image: ImagePreviewSource) => {
    setExpandedImage(image);
  }, []);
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
            {hasCanvasEmbeds ? (
              <div className="flex flex-col gap-3">
                {contentSegments.map((segment, segmentIndex) => (
                  segment.kind === 'canvas' ? (
                    <React.Fragment key={`canvas-embed-${segmentIndex}`}>
                      {renderCanvasEmbed?.(segment.payload, `${message.id}-embed-${segmentIndex}`)}
                    </React.Fragment>
                  ) : (
                    <MarkdownContent
                      key={`canvas-text-${segmentIndex}`}
                      content={segment.text}
                      className="prose dark:prose-invert max-w-none [&>p]:my-[10px] [&>p:first-child]:mt-0 [&>p:last-child]:mb-0"
                      resolveLocalFilePath={resolveLocalFilePath}
                      forceExpanded={forceSearchExpanded}
                      onImageClick={handleImageClick}
                    />
                  )
                ))}
              </div>
            ) : (
              <MarkdownContent
                content={streamingSafeContent}
                className="prose dark:prose-invert max-w-none [&>p]:my-[10px] [&>p:first-child]:mt-0 [&>p:last-child]:mb-0"
                resolveLocalFilePath={resolveLocalFilePath}
                forceExpanded={forceSearchExpanded}
                onImageClick={handleImageClick}
              />
            )}
            {showMeta && (
              <AssistantMessageMeta
                message={message}
                turnMetadata={turnMetadata}
                modelOverride={modelOverride}
                failureModelFallback={failureModelFallback}
                completedGoal={completedGoal}
                mapDisplayText={mapDisplayText}
                displayOverride={displayOverride}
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
              forceExpanded={forceSearchExpanded}
            />
          </div>
        )}
      </div>
      {showMeta && !displayContent && (
        <AssistantMessageMeta
          message={message}
          turnMetadata={turnMetadata}
          modelOverride={modelOverride}
          failureModelFallback={failureModelFallback}
          completedGoal={completedGoal}
          mapDisplayText={mapDisplayText}
          displayOverride={displayOverride}
          onFork={onFork}
        />
      )}
      <ImagePreviewModal image={expandedImage} onClose={() => setExpandedImage(null)} />
    </div>
  );
};

export default AssistantMessageItem;
