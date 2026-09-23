import { CheckIcon, ChevronRightIcon } from '@heroicons/react/24/outline';
import Lottie from 'lottie-react';
import React, { useMemo, useState } from 'react';
import { useSelector } from 'react-redux';

import mediaGeneratingAnimation from '../../assets/lottie/media-generating.json';
import { i18nService } from '../../services/i18n';
import { selectIsStreaming } from '../../store/selectors/coworkSelectors';
import {
  bucketLength,
  getMessageLineCount,
  reportConversationBlockAction,
} from './conversationAnalytics';
import DiffView, { extractDiffFromToolInput } from './DiffView';
import {
  formatToolInput,
  getLargeToolResultSummary,
  getMediaToolKind,
  getRetainedMediaPollCount,
  getToolActivityDetail,
  getToolActivityText,
  getToolDisplayName,
  getToolResultCollapsedDisplay,
  getToolResultDisplay,
  getToolResultLineCountSummary,
  getToolRowStatusIcon,
  hasText,
  isBashLikeToolName,
  isCronToolName,
  isMediaGenerateRunning,
  isMediaStatusPoll,
  isMediaStatusPollRunning,
  isTodoWriteToolName,
  type ParsedTodoItem,
  parseMediaStreamingInfo,
  parseTodoWriteItems,
  type TodoStatus,
  type ToolGroupItem,
  truncatePreview,
} from './messageDisplayUtils';

const getFriendlyToolLabel = (rawToolName: string): string => {
  const normalized = rawToolName.toLowerCase().replace(/[\s_]+/g, '');
  switch (normalized) {
    case 'cron':
      return '定时任务';
    case 'exec':
    case 'bash':
    case 'shell':
      return '命令执行';
    case 'read':
    case 'readfile':
      return '读取文件';
    case 'write':
    case 'writefile':
      return '写入文件';
    case 'edit':
    case 'editfile':
      return '编辑文件';
    case 'multiedit':
      return '批量编辑';
    case 'process':
      return '进程管理';
    case 'sessionsspawn':
      return '子代理';
    case 'nextclawimagegenerate':
    case 'nextworkimagegenerate':
    case 'mcpnextclawmediatoolsgenerateimage':
    case 'mcpnextworkmediatoolsgenerateimage':
    case 'lobsteraiimagegenerate':
      return '图片生成';
    case 'nextclawvideogenerate':
    case 'nextworkvideogenerate':
    case 'mcpnextclawmediatoolsgeneratevideo':
    case 'mcpnextworkmediatoolsgeneratevideo':
    case 'lobsteraivideogenerate':
      return '视频生成';
    default:
      return getToolDisplayName(rawToolName);
  }
};

const getFriendlyMediaSummary = (
  rawToolName: string,
  toolInput: unknown,
): string | null => {
  const mediaKind = getMediaToolKind(rawToolName);
  if (!mediaKind || !toolInput || typeof toolInput !== 'object') {
    return null;
  }
  const input = toolInput as Record<string, unknown>;
  const action = typeof input.action === 'string' ? input.action : '';
  const model = typeof input.model === 'string' ? input.model : '';
  const prompt = typeof input.prompt === 'string' ? input.prompt : '';
  const taskId = typeof input.taskId === 'string' ? input.taskId : '';

  if (action === 'list') {
    return '查询可用模型列表';
  }
  if (action === 'status') {
    return taskId ? `查询任务状态 · ${taskId.slice(0, 12)}...` : '查询任务状态';
  }
  if (action === 'cancel') {
    return taskId ? `取消任务 · ${taskId.slice(0, 12)}...` : '取消任务';
  }

  const parts = [model, prompt ? truncatePreview(prompt, 40) : ''].filter(Boolean);
  if (parts.length > 0) {
    return parts.join(' · ');
  }
  return mediaKind === 'image' ? '生成图片' : '生成视频';
};

// ── TodoWriteInputView ───────────────────────────────────────────────────────

const TodoWriteInputView: React.FC<{ items: ParsedTodoItem[] }> = ({ items }) => {
  const getStatusCheckboxClass = (status: TodoStatus): string => {
    switch (status) {
      case 'completed':
        return 'bg-green-500/10 border-green-500 text-green-500';
      case 'in_progress':
        return 'bg-transparent border-blue-500';
      case 'pending':
      case 'unknown':
      default:
        return 'bg-transparent border-border';
    }
  };

  return (
    <div className="space-y-2">
      {items.map((item, index) => (
        <div
          key={`todo-item-${index}`}
          className="flex items-start gap-2"
        >
          <span className={`mt-0.5 h-4 w-4 rounded-[4px] border flex-shrink-0 inline-flex items-center justify-center ${getStatusCheckboxClass(item.status)}`}>
            {item.status === 'completed' && <CheckIcon className="h-3 w-3 stroke-[2.5]" />}
          </span>
          <div className="min-w-0 flex-1">
            <div className={`text-xs whitespace-pre-wrap break-words leading-5 ${
              item.status === 'completed'
                ? 'text-muted'
                : 'text-foreground'
            }`}>
              {item.primaryText}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
};

// ── ToolCallGroup ────────────────────────────────────────────────────────────

const ToolCallGroup: React.FC<{
  group: ToolGroupItem;
  isLastInSequence?: boolean;
  mapDisplayText?: (value: string) => string;
  retainedMediaPollCounts?: Map<string, number>;
  footer?: React.ReactNode;
  initiallyExpanded?: boolean;
  /**
   * 活动组（步骤条）内的紧凑行：只出「已完成 xxx / N 行输出」这一行摘要，
   * 不给折叠交互 —— 组内只有「思考过程」可收起（2026-09-23 用户定的）。
   * 对话流里的常规工具行照旧可点开看详情。
   */
  compact?: boolean;
}> = ({
  group,
  isLastInSequence = true,
  mapDisplayText,
  retainedMediaPollCounts,
  footer,
  initiallyExpanded = false,
  compact = false,
}) => {
  const { toolUse, toolResult } = group;
  const shouldExpandByDefault = isMediaStatusPoll(group);
  const isSessionStreaming = useSelector(selectIsStreaming);
  const rawToolName = typeof toolUse.metadata?.toolName === 'string' ? toolUse.metadata.toolName : 'Tool';
  const toolName = getFriendlyToolLabel(rawToolName);
  const toolInput = toolUse.metadata?.toolInput;
  const isCronTool = isCronToolName(rawToolName);
  const isTodoWriteTool = isTodoWriteToolName(rawToolName);
  const todoItems = isTodoWriteTool ? parseTodoWriteItems(toolInput) : null;
  const mapText = mapDisplayText ?? ((value: string) => value);
  const friendlyMediaSummary = getFriendlyMediaSummary(rawToolName, toolInput);
  const toolInputDisplayRaw = friendlyMediaSummary ?? formatToolInput(rawToolName, toolInput);
  const toolInputDisplay = toolInputDisplayRaw ? mapText(toolInputDisplayRaw) : null;
  const [isExpandedState, setIsExpandedState] = useState(shouldExpandByDefault || initiallyExpanded);
  // 组内紧凑行恒为收起态，且没有触发展开的入口（chevron 也不渲染）。
  const isExpanded = !compact && isExpandedState;
  const collapsedToolResult = useMemo(
    () => toolResult ? getToolResultCollapsedDisplay(toolResult) : null,
    [toolResult],
  );
  const toolResultDisplayRaw = useMemo(
    () => toolResult && isExpanded ? getToolResultDisplay(toolResult) : '',
    [isExpanded, toolResult],
  );
  const toolResultDisplay = toolResultDisplayRaw ? mapText(toolResultDisplayRaw) : '';
  const hasExpandedToolResultText = hasText(toolResultDisplay);
  const hasToolResultText = isExpanded
    ? hasExpandedToolResultText
    : Boolean(collapsedToolResult?.hasText);
  const isToolError = Boolean(toolResult?.metadata?.isError || toolResult?.metadata?.error);
  const showNoDetailError = isToolError && !hasToolResultText;
  const toolResultFallback = showNoDetailError ? i18nService.t('coworkToolNoErrorDetail') : '';
  const displayToolResult = hasExpandedToolResultText ? toolResultDisplay : toolResultFallback;
  const collapsedToolResultPreview = collapsedToolResult?.text
    ? mapText(collapsedToolResult.text)
    : '';
  const toolResultSummary = (() => {
    if (!collapsedToolResult?.hasText) return null;
    if (isCronTool && hasText(collapsedToolResultPreview)) {
      return truncatePreview(collapsedToolResultPreview.replace(/\s+/g, ' '));
    }
    if (collapsedToolResult.isLarge && collapsedToolResult.sizeLabel) {
      return getLargeToolResultSummary(collapsedToolResult.sizeLabel);
    }
    return getToolResultLineCountSummary(collapsedToolResult.lineCount);
  })();

  const isBashTool = isBashLikeToolName(rawToolName);
  // 行首纯展示图标（不响应点击）：新生成的可预览产物走「查看」，其余按语义。
  const rowStatusIcon = getToolRowStatusIcon(
    rawToolName,
    toolInput as Record<string, unknown> | undefined,
  );
  const activityState = !toolResult
    ? 'running'
    : isToolError
      ? 'failed'
      : 'completed';
  const activityText = getToolActivityText(
    rawToolName,
    toolInput as Record<string, unknown> | undefined,
    activityState,
  );
  const activityDetail = getToolActivityDetail(
    rawToolName,
    toolInput as Record<string, unknown> | undefined,
  );

  const diffDataList = useMemo(
    () => extractDiffFromToolInput(rawToolName, toolInput as Record<string, unknown> | undefined),
    [rawToolName, toolInput],
  );
  const isEditWithDiff = diffDataList !== null && diffDataList.length > 0;
  const reportToolToggle = (nextExpanded: boolean) => {
    const resultLength = toolResultDisplayRaw.length || collapsedToolResult?.text?.length || 0;
    reportConversationBlockAction({
      actionType: nextExpanded ? 'tool_expand' : 'tool_collapse',
      blockType: 'tool',
      params: {
        toolName: rawToolName,
        displayToolName: toolName,
        hasResult: Boolean(toolResult),
        hasResultText: Boolean(collapsedToolResult?.hasText || hasExpandedToolResultText),
        isError: isToolError,
        isStreaming: isSessionStreaming,
        resultLengthBucket: bucketLength(resultLength),
        resultLineCount: getMessageLineCount(toolResultDisplayRaw || collapsedToolResult?.text || ''),
        isBashTool,
        isTodoWriteTool,
        isEditWithDiff,
      },
    });
  };

  // 行内容（图标 + 文案 + 摘要）两种形态共用：常规行包在 button 里可点开详情，
  // 组内紧凑行包在 div 里、只读。
  const rowContent = (
    <>
      {/* 语义图标：纯展示，不响应点击；认不出语义的行落到默认图标，不留空位。 */}
      <i
        className={`iconfont ${rowStatusIcon} flex-shrink-0 text-[16px] text-[#868686] -mr-0.5 mt-0.5`}
        style={{ lineHeight: 1 }}
        aria-hidden="true"
      />
      {/* 进行中的蓝点已隐藏（原实现留档备查），只保留完成态的红/绿点。
      <span className={`mt-1.5 w-2 h-2 rounded-full flex-shrink-0 ${
        !toolResult && isSessionStreaming
          ? 'bg-blue-500 animate-pulse'
          : !toolResult
            ? 'bg-blue-500'
            : isToolError
              ? 'bg-red-500'
              : 'bg-green-500'
      }`} />
      */}
      {toolResult && (
        <span className={`mt-1.5 w-2 h-2 rounded-full flex-shrink-0 ${
          isToolError ? 'bg-red-500' : 'bg-green-500'
        }`} />
      )}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-sm font-medium text-secondary">
            {activityText}
          </span>
          {activityDetail && (
            <span className="max-w-full truncate text-xs text-muted" title={activityDetail}>
              {activityDetail}
            </span>
          )}
        </div>
        {toolResult && !isTodoWriteTool && (hasToolResultText || showNoDetailError) && (
          <div className={`text-xs mt-0.5 ${
            hasToolResultText
              ? 'text-muted'
              : showNoDetailError
                ? 'text-red-500/80'
                : 'text-muted'
          }`}>
            {hasToolResultText
              ? toolResultSummary
              : toolResultFallback}
          </div>
        )}
      </div>
      {/* 折叠/展开指示：常规工具行常显、展开时右转 90°；组内紧凑行不收起，不给指示 */}
      {!compact && (
        <ChevronRightIcon
          className={`mt-0.5 h-3 w-3 shrink-0 text-secondary transition-transform duration-200 ${
            isExpanded ? 'rotate-90' : ''
          }`}
        />
      )}
    </>
  );

  return (
    <div className="relative py-1">
      {!isLastInSequence && (
        <div className="absolute left-[3.5px] top-[14px] bottom-[-8px] w-px bg-border" />
      )}
      {compact ? (
        <div className="w-full flex items-start gap-2 text-left relative z-10">
          {rowContent}
        </div>
      ) : (
        <button
          onClick={() => {
            const nextExpanded = !isExpanded;
            reportToolToggle(nextExpanded);
            setIsExpandedState(nextExpanded);
          }}
          className="w-full flex items-start gap-2 text-left group relative z-10"
        >
          {rowContent}
        </button>
      )}
      {footer && (
        <div className="ml-4 mt-2">
          {footer}
        </div>
      )}
      {isMediaGenerateRunning(group) && isSessionStreaming && (() => {
        const streamingInfo = parseMediaStreamingInfo(group);
        const pollCount = streamingInfo.pollCount ?? getRetainedMediaPollCount(streamingInfo, retainedMediaPollCounts);
        const mediaKind = getMediaToolKind(group.toolUse.metadata?.toolName);
        return (
          <div className="ml-4 mt-2 flex items-center gap-2">
            <Lottie
              animationData={mediaGeneratingAnimation}
              loop
              autoplay
              style={{ width: 36, height: 36 }}
            />
            <span className="shimmer-text text-sm font-medium">
              {i18nService.t(mediaKind === 'image' ? 'mediaGeneratingImage' : 'mediaGeneratingVideo')}
            </span>
            {streamingInfo.taskId && (
              <span className="text-xs text-muted break-all">taskid:{streamingInfo.upstreamTaskId || streamingInfo.taskId}</span>
            )}
            {pollCount != null && (
              <span className="text-xs text-muted">
                {i18nService.t('mediaStatusQueryCount').replace('{count}', String(pollCount))}
              </span>
            )}
          </div>
        );
      })()}
      {isMediaStatusPollRunning(group) && isSessionStreaming && (() => {
        const streamingInfo = parseMediaStreamingInfo(group);
        const pollCount = streamingInfo.pollCount ?? getRetainedMediaPollCount(streamingInfo, retainedMediaPollCounts);
        const displayTaskId = streamingInfo.upstreamTaskId || streamingInfo.taskId;
        const mediaToolName = group.toolUse.metadata?.toolName || '';
        const isVideo = getMediaToolKind(mediaToolName) !== 'image';
        return (
          <div className="ml-4 mt-2 flex items-center gap-2 flex-wrap">
            <Lottie
              animationData={mediaGeneratingAnimation}
              loop
              autoplay
              style={{ width: 36, height: 36 }}
            />
            <span className="shimmer-text text-sm font-medium">
              {i18nService.t(isVideo ? 'mediaGeneratingVideo' : 'mediaGeneratingImage')}
            </span>
            {displayTaskId && (
              <span className="text-xs text-muted break-all">taskid:{displayTaskId}</span>
            )}
            {pollCount != null && (
              <span className="text-xs text-muted">
                {i18nService.t('mediaStatusQueryCount').replace('{count}', String(pollCount))}
              </span>
            )}
          </div>
        );
      })()}
      {isExpanded && (
        <div className="ml-4 mt-2">
          {isBashTool ? (
            <div className="rounded-lg overflow-hidden border border-border">
              <div className="flex items-center gap-1.5 px-3 py-1.5 bg-surfaceInset">
                <div className="w-2.5 h-2.5 rounded-full bg-red-500" />
                <div className="w-2.5 h-2.5 rounded-full bg-yellow-500" />
                <div className="w-2.5 h-2.5 rounded-full bg-green-500" />
                <span className="ml-2 text-[10px] text-secondary font-medium">执行命令</span>
              </div>
              <div className="bg-surface-inset px-3 py-3 max-h-72 overflow-y-auto font-mono text-code">
                {toolInputDisplay && (
                  <div className="text-foreground">
                    <span className="text-primary select-none">$ </span>
                    <span className="whitespace-pre-wrap break-words">{toolInputDisplay}</span>
                  </div>
                )}
                {toolResult && (hasToolResultText || showNoDetailError) && (
                  <div className={`mt-1.5 whitespace-pre-wrap break-words ${
                    isToolError
                      ? 'text-red-400'
                      : hasToolResultText
                        ? 'text-secondary'
                        : 'text-muted italic'
                  }`}>
                    {displayToolResult}
                  </div>
                )}
                {!toolResult && (
                  <div className="text-muted mt-1.5 italic">
                    {i18nService.t('coworkToolRunning')}
                  </div>
                )}
              </div>
            </div>
          ) : isTodoWriteTool && todoItems ? (
            <TodoWriteInputView items={todoItems} />
          ) : isEditWithDiff && diffDataList ? (
            <div className="space-y-2">
              {diffDataList.map((diff, idx) => (
                <DiffView
                  key={idx}
                  oldStr={diff.oldStr}
                  newStr={diff.newStr}
                  filePath={diff.filePath}
                />
              ))}
              {toolResult && (hasToolResultText || showNoDetailError) && (
                <div>
                  <div className="text-[10px] font-medium dark:text-claude-darkTextSecondary/70 text-claude-textSecondary/70 uppercase tracking-wider mb-1">
                    {i18nService.t('coworkToolResult')}
                  </div>
                  <div className="max-h-32 overflow-y-auto">
                    <pre className={`text-code whitespace-pre-wrap break-words font-mono ${
                      isToolError
                        ? 'text-red-500'
                        : hasToolResultText
                          ? 'dark:text-claude-darkText text-claude-text'
                          : 'dark:text-claude-darkTextSecondary text-claude-textSecondary italic'
                    }`}>
                      {displayToolResult}
                    </pre>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              {toolInputDisplay && (
                <div>
                  <div className="text-[10px] font-medium text-muted uppercase tracking-wider mb-1">
                    {i18nService.t('coworkToolInput')}
                  </div>
                  <div className="max-h-48 overflow-y-auto">
                    <pre className="text-code text-foreground whitespace-pre-wrap break-words font-mono">
                      {toolInputDisplay}
                    </pre>
                  </div>
                </div>
              )}
              {toolResult && (hasToolResultText || showNoDetailError) && (
                <div>
                  <div className="text-[10px] font-medium text-muted uppercase tracking-wider mb-1">
                    {i18nService.t('coworkToolResult')}
                  </div>
                  <div className="max-h-64 overflow-y-auto">
                    <pre className={`text-code whitespace-pre-wrap break-words font-mono ${
                      isToolError
                        ? 'text-red-500'
                        : hasToolResultText
                          ? 'text-foreground'
                          : 'text-secondary italic'
                    }`}>
                      {displayToolResult}
                    </pre>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default ToolCallGroup;
