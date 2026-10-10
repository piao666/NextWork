import { ChevronRightIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useMemo, useState } from 'react';

import { i18nService } from '../../services/i18n';
import { bucketCount, reportConversationBlockAction } from './conversationAnalytics';
import { computeDiffStats, type DiffStats, extractDiffFromToolInput } from './DiffView';
import {
  type ActivityChunkEntry,
  type ConsolidatedItem,
  getActivityGroupHeaderLabel,
  getActivityGroupStatusIcon,
  getActivityGroupSummary,
  normalizeToolName,
} from './messageDisplayUtils';

// Aggregate +N/-N line stats across the group's edit/write steps, shown in
// the collapsed header like the Claude Code app. Null when no step changed
// file content.
const getActivityGroupDiffStats = (items: ConsolidatedItem[]): DiffStats | null => {
  let added = 0;
  let removed = 0;
  let hasStats = false;
  for (const item of items) {
    if (item.type !== 'tool_group') continue;
    const rawName = item.group.toolUse.metadata?.toolName;
    const toolName = typeof rawName === 'string' ? rawName : undefined;
    const toolInput = item.group.toolUse.metadata?.toolInput;
    const diffs = extractDiffFromToolInput(toolName, toolInput);
    if (diffs && diffs.length > 0) {
      for (const diff of diffs) {
        const stats = computeDiffStats(diff.oldStr, diff.newStr);
        added += stats.added;
        removed += stats.removed;
      }
      hasStats = true;
      continue;
    }
    // Write tools create content wholesale; count their lines as additions.
    const normalized = toolName ? normalizeToolName(toolName) : '';
    if ((normalized === 'write' || normalized === 'writefile') && typeof toolInput?.content === 'string') {
      const content = toolInput.content;
      added += content.length === 0 ? 0 : content.split('\n').length;
      hasStats = true;
    }
  }
  return hasStats && (added > 0 || removed > 0) ? { added, removed } : null;
};

/**
 * Collapses a run of consecutive agent work items (tool calls, commentary,
 * media polling) behind a single summary line, following the Codex /
 * Claude Code app pattern: while streaming the header mirrors the latest
 * step; once done it becomes a natural-language summary ("Ran 3 commands,
 * read 2 files"). Expanding reveals a card with one row per step, and each
 * row can be expanded again for full detail — 组内行同样是可点开的（2026-09-24
 * 用户报「说有输出但点不开」，此前它们被写死为只读）。Tool errors stay on their
 * own step row (Codex app behavior); they do not color or expand this header.
 * 思考内容不再走这里：整轮所有思考并进顶部那一个「思考过程」块。
 */
const ActivityGroupBlock: React.FC<{
  entries: ActivityChunkEntry[];
  isStreamingTail?: boolean;
  renderEntry: (
    entry: ActivityChunkEntry,
    options?: { initiallyExpanded?: boolean; compact?: boolean },
  ) => React.ReactNode;
}> = ({ entries, isStreamingTail = false, renderEntry }) => {
  const [isExpanded, setIsExpanded] = useState(false);

  const items = useMemo(() => entries.map((entry) => entry.item), [entries]);
  const summary = useMemo(() => getActivityGroupSummary(items), [items]);
  const diffStats = useMemo(() => getActivityGroupDiffStats(items), [items]);
  // 组头图标走组内主语义：和组头文案同一个语义候选（生成 pdf=查看、删除=删除…）。
  const statusIcon = useMemo(() => getActivityGroupStatusIcon(items), [items]);

  const showLiveAction = isStreamingTail;
  const headerLabel = getActivityGroupHeaderLabel(items);
  // 组里只有思考项时 header 就是「深度思考」，给这行补一个语义图标。
  const isThoughtGroup = headerLabel === i18nService.t('coworkActivityThoughtProcess');

  const handleToggle = () => {
    const nextExpanded = !isExpanded;
    reportConversationBlockAction({
      actionType: nextExpanded ? 'activity_group_expand' : 'activity_group_collapse',
      blockType: 'activity_group',
      params: {
        stepCount: summary.stepCount,
        stepCountBucket: bucketCount(summary.stepCount),
        itemCount: entries.length,
        isStreaming: isStreamingTail,
      },
    });
    setIsExpanded(nextExpanded);
  };

  useEffect(() => {
    // The whole execution section follows the turn lifecycle. A tool result
    // only completes one row; it must not collapse the section between two
    // agent steps. Collapse once, when the complete turn stops streaming.
    setIsExpanded(isStreamingTail);
  }, [isStreamingTail]);

  return (
    <div className="py-1">
      <button
        onClick={handleToggle}
        className="flex max-w-full items-center gap-1.5 text-left text-[15px] font-[400] leading-6 text-[#868686] hover:text-foreground transition-colors group/activity-heading"
        aria-expanded={isExpanded}
      >
          {isThoughtGroup ? (
          <i
            className="iconfont icon-NW_icon_duihua_shendusikao inline-flex h-4 w-4 shrink-0 items-center justify-center"
            style={{ fontSize: 16, lineHeight: 1 }}
            aria-hidden="true"
          />
        ) : statusIcon && (
          <i
            className={`iconfont ${statusIcon} inline-flex h-4 w-4 shrink-0 items-center justify-center text-[16px]`}
            style={{ lineHeight: 1 }}
            aria-hidden="true"
          />
        )}
        <span className="min-w-0 truncate">
          {headerLabel}
        </span>
        {!showLiveAction && diffStats && (
          <span className="text-sm tabular-nums flex-shrink-0">
            {diffStats.added > 0 && (
              <span className="text-green-600 dark:text-green-400">+{diffStats.added}</span>
            )}
            {diffStats.added > 0 && diffStats.removed > 0 && ' '}
            {diffStats.removed > 0 && (
              <span className="text-red-500 dark:text-red-400">-{diffStats.removed}</span>
            )}
          </span>
        )}
        <ChevronRightIcon
          className={`h-3 w-3 flex-shrink-0 opacity-0 group-hover/activity-heading:opacity-100 group-focus-visible/activity-heading:opacity-100 transition-[transform,opacity] duration-200 ${
            isExpanded ? 'rotate-90' : ''
          }`}
        />
      </button>
      {isExpanded && (
        // 这里不再统一套左灰线：竖线只属于「思考过程」块自己（它已经不在这里
        // 渲染，整轮思考并进了顶部那一个块），工具行不该被步骤条包着（2026-09-23）。
        <div className="mt-2 space-y-1">
          {entries.map((entry) => renderEntry(entry, { compact: true }))}
        </div>
      )}
    </div>
  );
};

export default ActivityGroupBlock;
