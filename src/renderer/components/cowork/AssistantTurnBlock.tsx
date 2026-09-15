import { ChevronDownIcon, ChevronUpIcon, FolderIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useMemo, useRef, useState } from 'react';

import { classifyErrorKey, CoworkErrorI18nKey } from '../../../common/coworkErrorClassify';
import { ContextCompactionStatus } from '../../../common/coworkSystemMessages';
import { getScheduledReminderDisplayText } from '../../../scheduledTask/reminderText';
import type { CoworkActivityTimelineEntry } from '../../../shared/cowork/constants';
import {
  type CoworkErrorDetail,
  CoworkErrorModelSource,
  formatCoworkErrorDetailText,
  parseCoworkErrorDetail,
} from '../../../shared/cowork/errorDetail';
import type { CoworkGoal } from '../../../shared/cowork/goal';
import { dedupeArtifactsForDisplay } from '../../services/artifactParser';
import { resolveFriendlyCoworkErrorText } from '../../services/coworkErrorDisplay';
import { getPortalPricingUrl } from '../../services/endpoints';
import { i18nService } from '../../services/i18n';
import type { Artifact } from '../../types/artifact';
import type {
  CoworkMessage,
  CoworkMessageMetadata,
  SubagentSessionSummary,
} from '../../types/cowork';
import { revealLocalPathWithToast } from '../../utils/localFileActions';
import { ArtifactPreviewCard } from '../artifacts';
import AbnormalIcon from '../icons/AbnormalIcon';
import ExclamationTriangleIcon from '../icons/ExclamationTriangleIcon';
import InformationCircleIcon from '../icons/InformationCircleIcon';
import MarkdownContent from '../MarkdownContent';
import ActivityGroupBlock from './ActivityGroupBlock';
import AssistantMessageItem from './AssistantMessageItem';
import EnginePreparingPanel from './EnginePreparingPanel';
import MediaPollingIndicator from './MediaPollingIndicator';
import { MessageCopyButton } from './MessageActionButton';
import {
  chunkConsolidatedItemsForDisplay,
  collectMediaPollCounts,
  consolidateMediaPolling,
  type ConversationTurn,
  COWORK_DETAIL_CONTENT_CLASS,
  COWORK_DETAIL_GUTTER_CLASS,
  getContextCompactionMessageLabel,
  getMediaCompletionDisplayText,
  getRetainedMediaPollCount,
  getToolResultDisplay,
  getToolResultLineCount,
  getToolResultLineCountSummary,
  getVideoPathArtifacts,
  getVisibleAssistantItems,
  hasText,
  isContextCompactionMessage,
  isDuplicateGeneratedVideoAssistantMessage,
  type ToolGroupItem,
} from './messageDisplayUtils';
import RuntimeActivityTimeline, { RuntimeActivityPlacement } from './RuntimeActivityTimeline';
import ThinkingBlock from './ThinkingBlock';
import ToolCallGroup from './ToolCallGroup';

const encodeLocalPathForUrl = (filePath: string): string => {
  return filePath
    .replace(/\\/g, '/')
    .split('/')
    .map((segment, index) => {
      if (index === 0 && segment === '') return '';
      if (/^[A-Za-z]:$/.test(segment)) return segment;
      return encodeURIComponent(segment);
    })
    .join('/');
};

const toLocalFileSrc = (filePath: string): string => {
  const normalized = filePath.trim().replace(/^file:\/\//i, '').replace(/^localfile:\/\//i, '');
  const withoutLeadingDriveSlash = /^\/[A-Za-z]:/.test(normalized) ? normalized.slice(1) : normalized;
  const encoded = encodeLocalPathForUrl(withoutLeadingDriveSlash);
  if (/^[A-Za-z]:/.test(withoutLeadingDriveSlash)) {
    return `localfile:///${encoded}`;
  }
  if (encoded.startsWith('/')) {
    return `localfile://${encoded}`;
  }
  return `localfile:///${encoded}`;
};

// ── ContextCompressionIcon ───────────────────────────────────────────────────

const ContextCompressionIcon: React.FC<React.SVGProps<SVGSVGElement>> = (props) => (
  <svg viewBox="0 0 34 34" fill="none" aria-hidden="true" {...props}>
    <path
      d="M6 5V24C6 26.2091 7.79086 28 10 28H22.5M28 29V10C28 7.79086 26.2091 6 24 6H11.5"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
    />
    <path
      d="M11.5 13.5H21"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="M11.5 19H17"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <circle cx="6" cy="5" r="2" fill="currentColor" />
    <circle cx="28" cy="29" r="2" fill="currentColor" />
  </svg>
);

// ── ContextCompactionDivider ─────────────────────────────────────────────────

const ContextCompactionDivider: React.FC<{ label: string; active?: boolean }> = ({
  label,
  active = false,
}) => (
  <div
    className="flex w-full items-center gap-3 py-3 text-secondary"
    role={active ? 'status' : undefined}
    aria-live={active ? 'polite' : undefined}
  >
    <div className="h-px min-w-0 flex-1 bg-border" />
    <div className="flex max-w-[min(100%,360px)] flex-col items-center gap-1.5 bg-background px-2">
      <div className="inline-flex max-w-full items-center gap-2 text-sm font-normal leading-[var(--lobster-leading-promptLarge)] text-foreground/95">
        <ContextCompressionIcon className={`h-3.5 w-3.5 flex-shrink-0 text-foreground/70 ${active ? 'animate-pulse' : ''}`} />
        <span className="truncate">{label}</span>
      </div>
      {active && (
        <div className="context-compaction-progress w-44 max-w-full" aria-hidden="true" />
      )}
    </div>
    <div className="h-px min-w-0 flex-1 bg-border" />
  </div>
);

// ── TypingDots ───────────────────────────────────────────────────────────────

const TypingDots: React.FC = () => (
  <div className="flex items-center space-x-1.5 py-1">
    <div className="w-2 h-2 rounded-full bg-primary animate-bounce" style={{ animationDelay: '0ms' }} />
    <div className="w-2 h-2 rounded-full bg-primary animate-bounce" style={{ animationDelay: '150ms' }} />
    <div className="w-2 h-2 rounded-full bg-primary animate-bounce" style={{ animationDelay: '300ms' }} />
  </div>
);

const CommentaryBlock: React.FC<{
  message: CoworkMessage;
  mapDisplayText?: (value: string) => string;
  resolveLocalFilePath?: (href: string, text: string) => string | null;
}> = ({ message, mapDisplayText, resolveLocalFilePath }) => {
  const content = mapDisplayText ? mapDisplayText(message.content) : message.content;
  if (!content.trim()) return null;
  return (
    <div
      className="py-1 text-sm leading-6 text-foreground/90"
      data-commentary-block
      aria-label={i18nService.t('coworkCommentary')}
    >
      <MarkdownContent
        content={content}
        resolveLocalFilePath={resolveLocalFilePath}
        className="[&_p]:!my-1 [&_p]:!leading-6 [&_ul]:!my-1 [&_ol]:!my-1"
      />
    </div>
  );
};

const getSystemMessageDisplayContent = (message: CoworkMessage, content: string): string => {
  return resolveFriendlyCoworkErrorText({
    content,
    error: typeof message.metadata?.error === 'string' ? message.metadata.error : undefined,
    errorDetail: message.metadata?.errorDetail,
  });
};

const getSystemMessageErrorKey = (message: CoworkMessage, content: string): string | null => {
  const errorText = typeof message.metadata?.error === 'string' ? message.metadata.error : null;
  if (!errorText) return classifyErrorKey(content);
  return classifyErrorKey(errorText) ?? classifyErrorKey(content);
};

const isCreditQuotaExhaustedKey = (key: string | null): boolean => (
  key === CoworkErrorI18nKey.QuotaExhausted
  || key === CoworkErrorI18nKey.FreeQuotaExhausted
);

const logCreditQuotaBannerEvent = (
  level: 'debug' | 'warn',
  message: string,
  error?: unknown,
): void => {
  if (level === 'warn') {
    if (error === undefined) {
      console.warn(`[CreditQuotaBanner] ${message}`);
    } else {
      console.warn(`[CreditQuotaBanner] ${message}`, error);
    }
  } else {
    console.debug(`[CreditQuotaBanner] ${message}`);
  }

  try {
    const errorSuffix = error instanceof Error ? `: ${error.message}` : '';
    window.electron?.log?.fromRenderer?.(
      level,
      'CreditQuotaBanner',
      `${message}${errorSuffix}`.slice(0, 500),
    );
  } catch {
    // Renderer diagnostics must never interrupt the conversation UI.
  }
};

const CreditQuotaExhaustedBanner: React.FC = () => {
  const handlePurchase = async () => {
    const pricingUrl = getPortalPricingUrl();
    logCreditQuotaBannerEvent('debug', 'purchase action clicked');
    try {
      const result = await window.electron?.shell?.openExternal(pricingUrl);
      if (!result?.success) {
        logCreditQuotaBannerEvent(
          'warn',
          `pricing page open failed: ${result?.error ?? 'unknown error'}`,
        );
      }
    } catch (error) {
      logCreditQuotaBannerEvent('warn', 'pricing page open threw an error', error);
    }
  };

  return (
    <div className="rounded-lg border border-border bg-background px-4 py-3 shadow-sm">
      <div className="flex items-center gap-3">
        <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-md bg-surface-raised text-secondary">
          <AbnormalIcon className="h-6 w-6" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold leading-5 text-foreground">
            {i18nService.t('coworkCreditQuotaBannerTitle')}
          </div>
          <div className="mt-1 text-xs leading-5 text-secondary">
            {i18nService.t('coworkCreditQuotaBannerDescription')}
          </div>
        </div>
        <button
          type="button"
          onClick={handlePurchase}
          className="ml-2 inline-flex h-8 flex-shrink-0 items-center justify-center rounded-full bg-foreground px-5 text-xs font-medium text-background transition-opacity hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          {i18nService.t('coworkCreditQuotaBannerAction')}
        </button>
      </div>
    </div>
  );
};

// ── SystemErrorTechnicalDetail ───────────────────────────────────────────────

/**
 * User-facing model source label. Users only need two buckets — the LobsterAI
 * plan vs. a model they configured themselves; finer detail (provider name,
 * Coding Plan, OAuth) goes into the parenthesized qualifier.
 */
const buildErrorModelSourceLabel = (detail: CoworkErrorDetail): string | null => {
  if (!detail.modelSource) return null;
  if (detail.modelSource === CoworkErrorModelSource.LobsterAIPlan) {
    return null;
  }

  const qualifiers: string[] = [];
  if (detail.providerDisplayName) qualifiers.push(detail.providerDisplayName);
  if (detail.modelSource === CoworkErrorModelSource.CodingPlan) qualifiers.push('Coding Plan');
  if (detail.modelSource === CoworkErrorModelSource.BuiltinOAuth) qualifiers.push('OAuth');

  const base = i18nService.t('coworkErrorModelSourceCustomModel');
  return qualifiers.length > 0 ? `${base} (${qualifiers.join(' · ')})` : base;
};

/** "Model: glm-5 · Custom model (Zhipu · Coding Plan)" line shown without expanding details. */
const buildErrorModelLine = (detail: CoworkErrorDetail): string | null => {
  const sourceLabel = buildErrorModelSourceLabel(detail);
  if (!detail.model && !sourceLabel) return null;

  const parts: string[] = [];
  if (detail.model) {
    parts.push(`${i18nService.t('coworkErrorModelLabel')}: ${detail.model}`);
  }
  if (sourceLabel) {
    parts.push(sourceLabel);
  }
  return parts.join(' · ');
};

const SystemErrorTechnicalDetail: React.FC<{ detail: CoworkErrorDetail }> = ({ detail }) => {
  const [expanded, setExpanded] = useState(false);
  const detailText = useMemo(() => formatCoworkErrorDetailText(detail), [detail]);
  if (!detailText) return null;

  return (
    <div className="mt-1.5 pl-6">
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        className="flex items-center gap-1 text-xs text-muted transition-colors hover:text-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 rounded"
        aria-expanded={expanded}
      >
        {expanded
          ? <ChevronUpIcon className="h-3 w-3 flex-shrink-0" />
          : <ChevronDownIcon className="h-3 w-3 flex-shrink-0" />
        }
        <span>{i18nService.t('coworkErrorTechnicalDetails')}</span>
      </button>
      {expanded && (
        <div className="relative mt-1.5 rounded-md bg-surface-raised px-3 py-2">
          <div className="absolute right-1 top-1">
            <MessageCopyButton content={detailText} />
          </div>
          <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words pr-8 font-mono text-code text-secondary">
            {detailText}
          </pre>
        </div>
      )}
    </div>
  );
};

// ── VideoArtifactPathList ────────────────────────────────────────────────────

const VideoArtifactPathList: React.FC<{ artifacts: Artifact[] }> = ({ artifacts }) => {
  if (artifacts.length === 0) return null;

  const getDisplayPath = (filePath: string): string => {
    const lastSlash = filePath.lastIndexOf('/');
    return lastSlash >= 0 ? filePath.slice(lastSlash + 1) : filePath;
  };

  return (
    <div className="space-y-1">
      {artifacts.map(artifact => (
        <div
          key={artifact.id}
          className="flex items-center gap-2 text-xs text-secondary"
        >
          <span className="truncate">{getDisplayPath(artifact.filePath!)}</span>
          <button
            className="flex items-center gap-1 text-primary hover:underline flex-shrink-0"
            onClick={() => void revealLocalPathWithToast(artifact.filePath!)}
          >
            <FolderIcon className="h-3.5 w-3.5" />
            <span>{i18nService.t('showInFolder')}</span>
          </button>
        </div>
      ))}
    </div>
  );
};

// ── MediaImageInline ────────────────────────────────────────────────────────

const MediaImageInline: React.FC<{ artifacts: Artifact[] }> = ({ artifacts }) => {
  if (artifacts.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {artifacts.map(artifact => {
        const src = artifact.filePath
          ? toLocalFileSrc(artifact.filePath)
          : artifact.content;
        if (!src) return null;
        return (
          <img
            key={artifact.id}
            src={src}
            alt={artifact.title || ''}
            className="max-w-[320px] max-h-[240px] rounded-lg border border-border object-contain"
          />
        );
      })}
    </div>
  );
};

// ── AssistantTurnBlock ───────────────────────────────────────────────────────

const AssistantTurnBlock: React.FC<{
  turn: ConversationTurn;
  artifacts?: Artifact[];
  resolveLocalFilePath?: (href: string, text: string) => string | null;
  mapDisplayText?: (value: string) => string;
  localServiceDirectory?: string;
  onOpenLocalService?: (artifact: Artifact) => void;
  onDeployLocalService?: (artifact: Artifact) => void;
  onOpenHtmlFile?: (artifact: Artifact) => void;
  onOpenArtifactPreview?: (artifact: Artifact) => void;
  onForkMessage?: (messageId: string) => void;
  planConfirmationMessageId?: string | null;
  onConfirmPlan?: (messageId: string) => void;
  onAdjustPlan?: (messageId: string) => void;
  renderToolGroupFooter?: (group: ToolGroupItem) => React.ReactNode;
  showTypingIndicator?: boolean;
  /**
   * 引擎还在启动窗口期（消息正排队等引擎就绪）。此时把跳动的圆点换成
   * "环境准备中"面板 —— 冷启动要 20～40 秒，只转圈会被当成卡死。
   */
  enginePreparing?: boolean;
  activityTimeline?: CoworkActivityTimelineEntry[];
  subagents?: SubagentSessionSummary[];
  showCopyButtons?: boolean;
  showActivityIndicator?: boolean;
  isStreamingTurn?: boolean;
  completedGoal?: CoworkGoal | null;
}> = ({
  turn,
  artifacts,
  resolveLocalFilePath,
  mapDisplayText,
  localServiceDirectory,
  onOpenLocalService,
  onDeployLocalService,
  onOpenHtmlFile,
  onOpenArtifactPreview,
  onForkMessage,
  planConfirmationMessageId,
  onConfirmPlan,
  onAdjustPlan,
  renderToolGroupFooter,
  showTypingIndicator = false,
  enginePreparing = false,
  activityTimeline = [],
  subagents = [],
  showCopyButtons = true,
  showActivityIndicator = false,
  isStreamingTurn = false,
  completedGoal,
}) => {
  const [artifactCardsExpanded, setArtifactCardsExpanded] = useState(false);
  const visibleAssistantItems = getVisibleAssistantItems(turn.assistantItems);
  const consolidatedItems = useMemo(
    () => consolidateMediaPolling(visibleAssistantItems),
    [visibleAssistantItems],
  );
  const displayChunks = useMemo(
    () => chunkConsolidatedItemsForDisplay(consolidatedItems),
    [consolidatedItems],
  );
  const activityMessages = useMemo(() => consolidatedItems.flatMap((item) => (
    item.type === 'tool_group'
      ? [item.group.toolUse, ...(item.group.toolResult ? [item.group.toolResult] : [])]
      : item.type === 'assistant' || item.type === 'system' || item.type === 'tool_result'
        ? [item.message]
        : []
  )), [consolidatedItems]);
  const videoPathArtifacts = useMemo(
    () => getVideoPathArtifacts(artifacts),
    [artifacts],
  );
  const artifactCards = useMemo(
    () => !isStreamingTurn && artifacts
      ? dedupeArtifactsForDisplay(
          artifacts,
          { defaultProjectDirectory: localServiceDirectory },
        )
      : [],
    [artifacts, isStreamingTurn, localServiceDirectory],
  );
  const visibleArtifactCards = useMemo(() => {
    return artifactCardsExpanded ? artifactCards : artifactCards.slice(0, 3);
  }, [artifactCards, artifactCardsExpanded]);
  const hiddenArtifactCardCount = Math.max(0, artifactCards.length - visibleArtifactCards.length);
  const retainedMediaPollCountsRef = useRef<Map<string, number>>(new Map());
  const currentMediaPollCounts = useMemo(
    () => collectMediaPollCounts(consolidatedItems),
    [consolidatedItems],
  );
  const retainedMediaPollCounts = useMemo(() => {
    const next = new Map(retainedMediaPollCountsRef.current);
    for (const [key, pollCount] of currentMediaPollCounts) {
      next.set(key, Math.max(next.get(key) ?? 0, pollCount));
    }
    return next;
  }, [currentMediaPollCounts]);

  useEffect(() => {
    retainedMediaPollCountsRef.current = retainedMediaPollCounts;
  }, [retainedMediaPollCounts]);

  useEffect(() => {
    setArtifactCardsExpanded(false);
  }, [turn.id]);

  const renderSystemMessage = (message: CoworkMessage) => {
    const isError = !hasText(message.content) && typeof message.metadata?.error === 'string';
    const rawContent = hasText(message.content)
      ? message.content
      : (typeof message.metadata?.error === 'string' ? message.metadata.error : '');
    if (getMediaCompletionDisplayText(message, rawContent)) {
      return null;
    }
    const normalizedContent = getScheduledReminderDisplayText(rawContent) ?? rawContent;
    const errorKey = getSystemMessageErrorKey(message, normalizedContent);
    if (isCreditQuotaExhaustedKey(errorKey)) {
      return <CreditQuotaExhaustedBanner />;
    }
    const displayContent = getSystemMessageDisplayContent(message, normalizedContent);
    const content = mapDisplayText ? mapDisplayText(displayContent) : displayContent;
    if (!content.trim() && !isContextCompactionMessage(message)) return null;

    if (isContextCompactionMessage(message)) {
      const status = message.metadata?.status;
      return (
        <ContextCompactionDivider
          label={getContextCompactionMessageLabel(message, content)}
          active={status === ContextCompactionStatus.Running}
        />
      );
    }

    const errorDetail = parseCoworkErrorDetail(message.metadata?.errorDetail);
    const errorModelLine = errorDetail ? buildErrorModelLine(errorDetail) : null;

    return (
      <div className="rounded-lg border border-border bg-background px-3 py-2">
        <div className="flex items-center gap-2">
          {isError
            ? <ExclamationTriangleIcon className="h-4 w-4 text-secondary flex-shrink-0" />
            : <InformationCircleIcon className="h-4 w-4 text-secondary flex-shrink-0" />
          }
          <div className="min-w-0 text-xs text-secondary">
            <MarkdownContent
              content={content}
              className="!text-xs !leading-5 [&_a]:!text-primary [&_p]:!my-0 [&_p]:!text-secondary [&_p]:!leading-5"
              resolveLocalFilePath={resolveLocalFilePath}
              showRevealInFolderAction
            />
          </div>
        </div>
        {errorModelLine && (
          <div className="mt-1 pl-6 text-xs text-muted">{errorModelLine}</div>
        )}
        {errorDetail && <SystemErrorTechnicalDetail detail={errorDetail} />}
      </div>
    );
  };

  const renderOrphanToolResult = (message: CoworkMessage) => {
    const toolResultDisplayRaw = getToolResultDisplay(message);
    const toolResultDisplay = mapDisplayText ? mapDisplayText(toolResultDisplayRaw) : toolResultDisplayRaw;
    const isToolError = Boolean(message.metadata?.isError || message.metadata?.error);
    const hasToolResultText = hasText(toolResultDisplay);
    const resultLineCount = hasToolResultText ? getToolResultLineCount(toolResultDisplay) : 0;
    const showNoDetailError = isToolError && !hasToolResultText;
    const fallbackText = showNoDetailError ? i18nService.t('coworkToolNoErrorDetail') : '';
    const displayText = hasToolResultText ? toolResultDisplay : fallbackText;
    return (
      <div className="py-1">
        <div className="flex items-start gap-2">
          <span className={`mt-1.5 w-2 h-2 rounded-full flex-shrink-0 ${
            isToolError ? 'bg-red-500' : 'bg-surface-raised'
          }`} />
          <div className="flex-1 min-w-0">
            <div className="text-sm font-medium text-secondary">
              {i18nService.t('coworkToolResult')}
            </div>
            {resultLineCount > 0 && (
              <div className="text-xs text-muted mt-0.5">
                {getToolResultLineCountSummary(resultLineCount)}
              </div>
            )}
            {resultLineCount === 0 && showNoDetailError && (
              <div className={`text-xs mt-0.5 ${
                isToolError
                  ? 'text-red-500/80'
                  : 'text-muted'
              }`}>
                {fallbackText}
              </div>
            )}
            {(hasToolResultText || showNoDetailError) && (
              <div className="mt-2 px-3 py-2 rounded-lg bg-surface-raised max-h-64 overflow-y-auto">
                <pre className={`text-code whitespace-pre-wrap break-words font-mono ${
                  isToolError
                    ? 'text-red-500'
                    : hasToolResultText
                      ? 'text-foreground'
                      : 'text-secondary italic'
                }`}>
                  {displayText}
                </pre>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  };

  const renderConversationItem = (
    item: typeof consolidatedItems[number],
    index: number,
    items: typeof consolidatedItems,
    options: { initiallyExpanded?: boolean; compact?: boolean } = {},
  ) => {
    if (item.type === 'media_polling_group') {
      const nextItem = items[index + 1];
      const isLastInSequence = !nextItem || (nextItem.type !== 'tool_group' && nextItem.type !== 'media_polling_group');
      const retainedPollCount = getRetainedMediaPollCount(
        { taskId: item.group.taskId, upstreamTaskId: item.group.upstreamTaskId },
        retainedMediaPollCounts,
      );
      return (
        <MediaPollingIndicator
          key={`media-poll-${item.group.taskId}-${index}`}
          group={{
            ...item.group,
            pollCount: retainedPollCount ?? item.group.pollCount,
          }}
          isLastInSequence={isLastInSequence}
        />
      );
    }

    if (item.type === 'assistant') {
      if (item.message.metadata?.isThinking) {
        return (
          <ThinkingBlock
            key={item.message.id}
            message={item.message}
            mapDisplayText={mapDisplayText}
            compact={options.compact}
          />
        );
      }

      if (isDuplicateGeneratedVideoAssistantMessage(item.message, videoPathArtifacts)) {
        return null;
      }

      const imageArtifacts = artifacts?.filter(a =>
        a.type === 'image' && a.messageId === item.message.id,
      );
      if (imageArtifacts && imageArtifacts.length > 0 && !item.message.content.replace(/\s*MEDIA\s*/gi, '').trim()) {
        return (
          <MediaImageInline key={item.message.id} artifacts={imageArtifacts} />
        );
      }

      const hasToolGroupAfter = items
        .slice(index + 1)
        .some(laterItem => laterItem.type === 'tool_group' || laterItem.type === 'media_polling_group');
      const isLastAssistant = showCopyButtons && !hasToolGroupAfter;
      const hasAssistantAfter = items
        .slice(index + 1)
        .some(laterItem => laterItem.type === 'assistant');

      return (
        item.message.metadata?.isCommentary || hasToolGroupAfter ? (
          <CommentaryBlock
            key={item.message.id}
            message={item.message}
            mapDisplayText={mapDisplayText}
            resolveLocalFilePath={resolveLocalFilePath}
          />
        ) : (
          <AssistantMessageItem
            key={item.message.id}
            message={item.message}
            resolveLocalFilePath={resolveLocalFilePath}
            mapDisplayText={mapDisplayText}
            showCopyButton={isLastAssistant}
            onFork={isLastAssistant ? onForkMessage : undefined}
            turnMetadata={isLastAssistant ? (item.message.metadata as CoworkMessageMetadata) : undefined}
            completedGoal={isLastAssistant && !hasAssistantAfter ? completedGoal : null}
            planConfirmationMessageId={planConfirmationMessageId}
            onConfirmPlan={onConfirmPlan}
            onAdjustPlan={onAdjustPlan}
          />
        )
      );
    }

    if (item.type === 'tool_group') {
      const nextItem = items[index + 1];
      const isLastInSequence = !nextItem || (nextItem.type !== 'tool_group' && nextItem.type !== 'media_polling_group');
      return (
        <ToolCallGroup
          key={`tool-${item.group.toolUse.id}`}
          group={item.group}
          isLastInSequence={isLastInSequence}
          mapDisplayText={mapDisplayText}
          retainedMediaPollCounts={retainedMediaPollCounts}
          footer={renderToolGroupFooter?.(item.group)}
          initiallyExpanded={options.initiallyExpanded}
        />
      );
    }

    if (item.type === 'system') {
      const systemMessage = renderSystemMessage(item.message);
      if (!systemMessage) {
        return null;
      }
      return (
        <div key={item.message.id}>
          {systemMessage}
        </div>
      );
    }

    return (
      <div key={item.message.id}>
        {renderOrphanToolResult(item.message)}
      </div>
    );
  };

  return (
    <div className={`py-2 ${COWORK_DETAIL_GUTTER_CLASS}`}>
      <div className={COWORK_DETAIL_CONTENT_CLASS}>
        <div className="flex items-start gap-3">
          <div className="flex-1 min-w-0 py-3 space-y-3">
            {activityTimeline.length > 0 ? (
              <RuntimeActivityTimeline
                entries={activityTimeline}
                messages={activityMessages}
                placement={RuntimeActivityPlacement.Preparation}
              />
            ) : null}
            {displayChunks.map((chunk, chunkIndex) => (
              chunk.kind === 'activity_group' ? (
                <ActivityGroupBlock
                  key={`activity-group-${chunk.entries[0]?.index ?? chunkIndex}`}
                  entries={chunk.entries}
                  isStreamingTail={isStreamingTurn && chunkIndex === displayChunks.length - 1}
                  renderEntry={(entry, options) => renderConversationItem(
                    entry.item,
                    entry.index,
                    consolidatedItems,
                    options,
                  )}
                />
              ) : renderConversationItem(chunk.item, chunk.index, consolidatedItems)
            ))}
            {artifacts && artifacts.length > 0 && (
              <div className="space-y-2 pt-1">
                <VideoArtifactPathList artifacts={videoPathArtifacts} />
                <div className="artifact-preview-card-group w-full overflow-hidden rounded-lg border border-border">
                  <div className="divide-y divide-border">
                    {visibleArtifactCards.map(artifact => (
                      <ArtifactPreviewCard
                        key={artifact.id}
                        artifact={artifact}
                        localServiceDirectory={localServiceDirectory}
                        onOpenLocalService={onOpenLocalService}
                        onDeployLocalService={onDeployLocalService}
                        onOpenHtmlFile={onOpenHtmlFile}
                        onOpenPreview={onOpenArtifactPreview}
                      />
                    ))}
                  </div>
                  {(hiddenArtifactCardCount > 0 || (artifactCardsExpanded && artifactCards.length > 3)) && (
                    <div className="border-t border-border px-4 py-2 text-center">
                      {hiddenArtifactCardCount > 0 ? (
                        <button
                          type="button"
                          onClick={() => setArtifactCardsExpanded(true)}
                          className="inline-flex items-center justify-center gap-1 rounded-md px-2 py-1 text-sm font-medium text-secondary hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.035] transition-colors"
                        >
                          <span>{i18nService.t('artifactPreviewCardShowMore').replace('{count}', String(hiddenArtifactCardCount))}</span>
                          <ChevronDownIcon className="h-4 w-4" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setArtifactCardsExpanded(false)}
                          className="inline-flex items-center justify-center gap-1 rounded-md px-2 py-1 text-sm font-medium text-secondary hover:bg-black/[0.04] hover:text-foreground dark:hover:bg-white/[0.035] transition-colors"
                        >
                          <span>{i18nService.t('artifactPreviewCardShowLess')}</span>
                          <ChevronUpIcon className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
            {activityTimeline.length > 0 ? (
              <RuntimeActivityTimeline
                entries={activityTimeline}
                messages={activityMessages}
                placement={RuntimeActivityPlacement.Execution}
                subagents={subagents}
              />
            ) : enginePreparing ? (
              <EnginePreparingPanel />
            ) : (showTypingIndicator || showActivityIndicator || isStreamingTurn) ? (
              <TypingDots />
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
};

export { ContextCompactionDivider };

/**
 * Streaming activity indicator for a turn/btw entry that has not produced
 * content yet. Rendered by CoworkBtwFloatingPanel while a pending entry waits
 * for the first streamed chunk.
 */
export const ActivityIndicator: React.FC<{
  fingerprint: string;
  hasContent: boolean;
  startTimestamp?: number;
}> = ({ hasContent }) => {
  if (hasContent) return null;
  return (
    <div className="flex items-center py-1" data-activity-indicator>
      <TypingDots />
    </div>
  );
};

export default AssistantTurnBlock;
