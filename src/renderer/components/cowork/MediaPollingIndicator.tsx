import { ChevronRightIcon } from '@heroicons/react/24/outline';
import Lottie from 'lottie-react';
import React, { useEffect, useState } from 'react';

import mediaGeneratingAnimation from '../../assets/lottie/media-generating.json';
import { i18nService } from '../../services/i18n';
import type { ToolGroupItem } from './messageDisplayUtils';
import { getMediaToolKind } from './messageDisplayUtils';

export type MediaPollingGroup = {
  type: 'media_polling_group';
  toolName: string;
  taskId: string;
  upstreamTaskId?: string;
  lastStatus?: string | null;
  pollCount: number;
  polls: ToolGroupItem[];
  isComplete: boolean;
};

const MediaPollingIndicator: React.FC<{
  group: MediaPollingGroup;
  isLastInSequence?: boolean;
}> = ({ group, isLastInSequence = true }) => {
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [isExpanded, setIsExpanded] = useState(false);
  const pollCount = group.pollCount > 1 ? group.pollCount : undefined;
  const collapsedPollCount = group.polls.length;
  const isVideo = getMediaToolKind(group.toolName) !== 'image';

  const canCancel = !group.isComplete && group.taskId
    && (group.lastStatus === 'queued' || (group.lastStatus == null && collapsedPollCount <= 1));

  const label = group.isComplete
    ? i18nService.t('mediaGenerationComplete')
    : isVideo
      ? i18nService.t('mediaGeneratingVideo')
      : i18nService.t('mediaGeneratingImage');

  const statusQueryText = pollCount == null
    ? ''
    : i18nService.t('mediaStatusQueryCount').replace('{count}', String(pollCount));
  const collapsedHistoryText = collapsedPollCount > 0
    ? `已折叠 ${collapsedPollCount} 条历史记录`
    : '';
  const detailTaskId = group.upstreamTaskId || group.taskId;
  const detailStatus = group.lastStatus || (group.isComplete ? 'completed' : 'running');

  useEffect(() => {
    if (!cancelError) return;
    const timer = setTimeout(() => setCancelError(null), 3000);
    return () => clearTimeout(timer);
  }, [cancelError]);

  const handleCancel = async () => {
    if (!group.taskId || cancelling) return;
    setCancelling(true);
    setCancelError(null);
    try {
      const result = await window.electron.cowork.cancelMediaTask(group.taskId);
      if (!result.success) {
        setCancelError(result.message || 'Cancel failed');
      }
    } catch {
      setCancelError('Cancel failed');
    } finally {
      setCancelling(false);
    }
  };

  return (
    <div className="relative py-1">
      {!isLastInSequence && (
        <div className="absolute left-[3.5px] top-[14px] bottom-[-8px] w-px bg-border" />
      )}
      <div className="w-full flex items-start gap-2 relative z-10">
        <span className="mt-0.5 w-[36px] h-[36px] flex-shrink-0 flex items-center justify-center">
          {group.isComplete ? (
            <span className="w-2 h-2 rounded-full bg-green-500" />
          ) : (
            <Lottie
              animationData={mediaGeneratingAnimation}
              loop
              autoplay
              style={{ width: 36, height: 36 }}
            />
          )}
        </span>
        <div className="flex-1 min-w-0 py-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[15px] font-medium text-[#868686]">
              {label}
            </span>
            <span className="text-xs text-muted break-all">
              taskid:{group.upstreamTaskId || group.taskId}{statusQueryText ? `  ${statusQueryText}` : ''}
            </span>
            {(collapsedHistoryText || group.isComplete) && (
              <button
                type="button"
                onClick={() => setIsExpanded((value) => !value)}
                className="group/media-heading inline-flex items-center gap-1 text-[15px] text-[#868686]"
                aria-expanded={isExpanded}
              >
                <ChevronRightIcon
                  className={`h-3 w-3 shrink-0 opacity-0 group-hover/media-heading:opacity-100 group-focus-visible/media-heading:opacity-100 transition-[transform,opacity] duration-200 ${isExpanded ? 'rotate-90' : ''}`}
                />
                {group.isComplete ? (isExpanded ? '收起详情' : '展开详情') : (isExpanded ? '收起历史记录' : collapsedHistoryText)}
              </button>
            )}
            {canCancel && (
              <button
                className="px-2 py-0.5 text-xs rounded border border-red-300 text-red-500 hover:bg-red-50 dark:hover:bg-red-950 disabled:opacity-50"
                onClick={handleCancel}
                disabled={cancelling}
              >
                {cancelling ? '...' : i18nService.t('mediaTaskCancel') || 'Cancel'}
              </button>
            )}
            {cancelError && (
              <span className="text-xs text-red-500">{cancelError}</span>
            )}
          </div>
          {!isExpanded && collapsedHistoryText && (
            <div className="mt-1 text-xs text-muted">
              {collapsedHistoryText}
            </div>
          )}
        </div>
      </div>
      {isExpanded && (
        <div className="ml-11 mt-2 rounded-lg border border-border bg-surface-raised px-3 py-3">
          <div className="space-y-1 text-xs text-secondary">
            <div className="font-medium text-foreground">{i18nService.t('coworkToolResult')}</div>
            <div>Task ID: {detailTaskId}</div>
            <div>Status: {detailStatus}</div>
            {pollCount != null && <div>Progress Query Count: {pollCount}</div>}
          </div>
          {collapsedPollCount > 0 && (
            <div className="mt-3 border-t border-border pt-3">
              <div className="mb-2 text-[11px] font-medium text-muted">历史记录</div>
              <div className="space-y-2">
                {group.polls.map((poll, index) => {
                  const pollTaskId = typeof poll.toolUse.metadata?.toolInput === 'object'
                    && poll.toolUse.metadata?.toolInput
                    && 'taskId' in (poll.toolUse.metadata.toolInput as Record<string, unknown>)
                    ? String((poll.toolUse.metadata.toolInput as Record<string, unknown>).taskId ?? '')
                    : '';
                  return (
                    <div key={`${poll.toolUse.id}-${index}`} className="rounded-md bg-background px-2 py-2 text-xs text-secondary">
                      <div>状态查询 · {pollTaskId || detailTaskId}</div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default MediaPollingIndicator;
