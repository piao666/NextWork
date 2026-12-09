import { ChevronRightIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useState } from 'react';

import { i18nService } from '../../services/i18n';
import ExecutionIcon from '../icons/ExecutionIcon';
import { ActivityLiveDetailLine, ActivityStepLine } from './ActivityStepLine';
import type { DiffStats } from './DiffView';
import {
  type ActivityChunkEntry,
  buildActivityRenderUnits,
  type ConsolidatedItem,
  getActivityGroupExpandedHeaderLabel,
  getActivityGroupHeaderLabel,
  getActivityGroupStatusIcon,
  getActivityLiveDetail,
  getLiveActivityWindow,
  isActivityItemLive,
} from './messageDisplayUtils';
import { getToolGroupDiffStats } from './toolDiffStats';

// Aggregate +N/-N line stats across the group's edit/write steps, shown in
// the collapsed header like the Claude Code app. Null when no step changed
// file content. 2026-11-09：改为走 toolDiffStats 的 getToolGroupDiffStats
// （live 计数优先 → edit 真 diff → write 按行），与步骤行/上游同源。
const getActivityGroupDiffStats = (items: ConsolidatedItem[]): DiffStats | null => {
  let added = 0;
  let removed = 0;
  let hasStats = false;
  for (const item of items) {
    if (item.type !== 'tool_group') continue;
    const stats = getToolGroupDiffStats(item.group);
    if (!stats) continue;
    added += stats.added;
    removed += stats.removed;
    hasStats = true;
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
 * 思考内容不再走这里：它各自成块在原位渲染（2026-10-19 改回逐条），调用方
 * 传进来的分组器已把思考项排除，下面的 isThoughtGroup 分支是历史兜底。
 *
 * 展开后的行还要再收一道：相邻的重复步骤（同一个文件被反复查看）合成一行、行尾
 * 挂「×N」，点徽标才摊开每一次。此前是 N 行一字排开，用户报「别人以为死循环」
 *（2026-10-21）。聚合规则与理由见 buildActivityRenderUnits。
 */
/**
 * 这一步的渲染结果是不是「什么都不显示」。
 *
 * 2026-12-09（会话 3349ddf2）：流式中 show_widget 的步骤行被调用方吞成 null
 *（卡片要等整轮结束、正文写好 [embed] 位置才出，见 AssistantTurnBlock 里
 * renderConversationItem 的 canvas 分支）。可它所在的活动组容器照常渲染，下面
 * 各分支的 `gap-4` 平铺列表就把这个 null 当成一个子项 —— 模型一步连调 4 次
 * show_widget，界面在「获取 www.ce.cn」与下一条「深度思考」之间凭空多出 4 段
 * 间距（实测约 40px），读起来像执行断开了。
 *
 * 所以进列表之前先剔掉这类条目：整组都空时连容器也不出。调用方靠返回 null
 * 表达「这一步不显示」的地方还有几处（被正文 embed 的卡片、合并进思考块的
 * 过渡正文、作废的旧图），此前每一处都会留一个空档。
 */
const isBlankRenderedEntry = (node: React.ReactNode): boolean => {
  if (node === null || node === undefined || typeof node === 'boolean') return true;
  if (typeof node === 'string') return node.trim() === '';
  if (Array.isArray(node)) return node.every(isBlankRenderedEntry);
  // Fragment 本身没有 DOM，只看它的 children（调用方常拿它当 key 的载体）。
  if (React.isValidElement(node)) {
    if (node.type === React.Fragment) return isBlankRenderedEntry(node.props.children);
    return false;
  }
  return false;
};

const ActivityGroupBlock: React.FC<{
  entries: ActivityChunkEntry[];
  isStreamingTail?: boolean;
  /** 尾部流式文本已静默（卡顿检测）：尾步不再按 live 读。抄自上游 isTailStalled。 */
  isTailStalled?: boolean;
  renderEntry: (
    entry: ActivityChunkEntry,
    options?: { initiallyExpanded?: boolean; compact?: boolean; repeatBadge?: React.ReactNode },
  ) => React.ReactNode;
}> = ({ entries, isStreamingTail = false, isTailStalled = false, renderEntry }) => {
  const [isExpanded, setIsExpanded] = useState(false);
  // 已摊开明细的重复行，按代表条目的原索引记（同 buildActivityRenderUnits 的 key）。
  const [expandedRepeatIndexes, setExpandedRepeatIndexes] = useState<number[]>([]);
  // live 窗口「显示更早的 N 步」的展开态。
  const [isEarlierExpanded, setIsEarlierExpanded] = useState(false);

  const showLiveAction = isStreamingTail;
  // 每一步先渲染一次、剔掉「什么都不显示」的（见 isBlankRenderedEntry）。下面的组头
  // 文案 / 图标 / live 窗口 / 展开行全部只看过滤后的条目。节点每次渲染现算，不缓存：
  // 「这一步显不显示」会随流式状态变（show_widget 跑完一轮后才出卡片），缓存会让它过期。
  const renderedEntries = entries.map((entry) => ({
    entry,
    node: renderEntry(entry, { compact: true }),
  }));
  const visibleEntries = renderedEntries.filter((rendered) => !isBlankRenderedEntry(rendered.node));
  const nodeByEntryIndex = new Map(visibleEntries.map((rendered) => [rendered.entry.index, rendered.node]));
  const items = visibleEntries.map((rendered) => rendered.entry.item);
  const visibleChunkEntries = visibleEntries.map((rendered) => rendered.entry);
  const diffStats = getActivityGroupDiffStats(items);
  // 组头图标走组内主语义：和组头文案同一个语义候选（生成 pdf=查看、删除=删除…）。
  const statusIcon = getActivityGroupStatusIcon(items);
  // 展开态的行序列：相邻的重复步骤已经收成一行（2026-10-21）。
  const units = buildActivityRenderUnits(visibleChunkEntries);

  // 组头文案分两态：折叠/流式镜像态用语义文案（此时它是摘要）；展开态换步骤
  // 计数摘要——语义文案抄的是组内最高分条目的行文案，展开后组头与组内第一行
  // 一字不差，就成了用户看到的「同一句上下两层」（2026-11-06 定案）。
  const headerLabel = isExpanded && !showLiveAction
    ? getActivityGroupExpandedHeaderLabel(items)
    : getActivityGroupHeaderLabel(items);
  // 组里只有思考项时 header 就是「深度思考」，给这行补一个语义图标。
  const isThoughtGroup = headerLabel === i18nService.t('coworkActivityThoughtProcess');

  const handleToggle = () => {
    setIsExpanded(!isExpanded);
  };

  const toggleRepeatDetails = (index: number) => {
    setExpandedRepeatIndexes((previous) => (
      previous.includes(index)
        ? previous.filter((value) => value !== index)
        : [...previous, index]
    ));
  };

  useEffect(() => {
    // The whole execution section follows the turn lifecycle. A tool result
    // only completes one row; it must not collapse the section between two
    // agent steps. Collapse once, when the complete turn stops streaming.
    setIsExpanded(isStreamingTail);
  }, [isStreamingTail]);

  // ── live 窗口（抄自上游 LobsterAI）：流式中只保留最新几步，更早的折进
  // 一行「显示更早的 N 步」。模型连调工具不写字时不再无限刷屏。 ──
  // 条目每次渲染都会重新过滤（见上面 renderedEntries），这里不缓存。
  const liveWindow = isStreamingTail ? getLiveActivityWindow(visibleChunkEntries) : null;
  // 整组都空（例如流式中一组全是 show_widget）时连容器都不出：空容器在父级的
  // gap-[10px] 列表里仍算一个子项，会凭空留一段空白。必须放在全部 hooks 之后。
  if (visibleEntries.length === 0) return null;
  if (liveWindow && liveWindow.earlierStepCount > 0) {
    const { earlier, earlierStepCount, recent } = liveWindow;
    const earlierLabelKey = isEarlierExpanded
      ? (earlierStepCount === 1 ? 'coworkActivityHideEarlierStep' : 'coworkActivityHideEarlierSteps')
      : (earlierStepCount === 1 ? 'coworkActivityShowEarlierStep' : 'coworkActivityShowEarlierSteps');
    // live 与否最终由 renderEntry 渲染的行自己表现（如 shimmer）；这里不判定。
    // isTailStalled 卡顿时尾步不按 live 读——尾步的弱化预览随之消失。
    const liveTailEntry = recent.length > 0 ? recent[recent.length - 1] : null;
    const liveTailDetail = liveTailEntry && !isTailStalled && isActivityItemLive(liveTailEntry.item)
      ? getActivityLiveDetail(liveTailEntry.item)
      : null;
    const renderLiveStep = (entry: ActivityChunkEntry): React.ReactNode => (
      <React.Fragment key={`live-step-${entry.index}`}>
        {nodeByEntryIndex.get(entry.index)}
      </React.Fragment>
    );
    return (
      <div className="flex flex-col gap-4" data-activity-run="live">
        <div data-activity-earlier-steps={earlierStepCount}>
          <ActivityStepLine
            label={i18nService.t(earlierLabelKey).replace('{count}', String(earlierStepCount))}
            isExpanded={isEarlierExpanded}
            onToggle={() => setIsEarlierExpanded(!isEarlierExpanded)}
            trailing={(
              <ChevronRightIcon
                className={`h-[0.9em] w-[0.9em] flex-shrink-0 transition-transform duration-200 ${
                  isEarlierExpanded ? 'rotate-90' : ''
                }`}
                aria-hidden="true"
              />
            )}
          />
          {isEarlierExpanded && (
            // 折叠摊开的每一步仍走既有 renderEntry（保留重复行收纳等全部定制），
            // 只缩进一级、收窄间距。
            <div className="mt-4 flex flex-col gap-4 pl-3" data-activity-folded-steps>
              {earlier.map((entry) => (
                <React.Fragment key={`earlier-step-${entry.index}`}>
                  {nodeByEntryIndex.get(entry.index)}
                </React.Fragment>
              ))}
            </div>
          )}
        </div>
        {recent.map(renderLiveStep)}
        {liveTailDetail && liveTailEntry && (
          // 尾步眼下在干什么：流式思考的尾部 / 命令刚打印的最后一行。
          // 抄自上游 LobsterAI 的 live 详情行。
          <div key={`live-detail-${liveTailEntry.index}`} className="-mt-2">
            <ActivityLiveDetailLine detail={liveTailDetail} />
          </div>
        )}
      </div>
    );
  }

  // 单条目组不套组头（2026-11-26 测试机报障「思考过程显示顺序不对」）：组头
  // 折叠态文案抄组内唯一一条的行文案，点开后组头换成「调用了 1 个工具」计数
  // 摘要、下面再摆一行同文案——用户看到同一句上下两层、组头点开变脸，收起时
  // 两层一起消失，读起来像顺序错乱。单条目时组头没有任何聚合价值，直接渲染
  // 那一步骤行本身：行自己可点开输入/输出详情，流式态自行表现 live。
  // 放在 live 窗口分支之后：多步组的 live 窗口语义不受影响，单步组也不需要
  // 「显示更早的 N 步」。
  if (visibleEntries.length === 1) {
    return (
      <div className="flex flex-col gap-4">
        {visibleEntries[0].node}
      </div>
    );
  }

  return (
    <div>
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
          <ExecutionIcon name={statusIcon} />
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
        <div className="mt-[10px] flex flex-col gap-[10px]">
          {units.map((unit) => {
            const repeatCount = unit.repeated.length + 1;
            const isRepeatOpen = expandedRepeatIndexes.includes(unit.entry.index);
            return (
              <div key={`activity-unit-${unit.entry.index}`}>
                {renderEntry(unit.entry, {
                  compact: true,
                  repeatBadge: repeatCount > 1 ? (
                    // 徽标活在整行那个 button 内部，只能用 span 顶替 button
                    //（button 不能嵌 button）；键盘与点击都就地拦下，别让整行跟着展开。
                    <span
                      role="button"
                      tabIndex={0}
                      aria-expanded={isRepeatOpen}
                      title={i18nService.t('coworkActivityRepeatBadgeHint')
                        .replace('{count}', String(repeatCount))}
                      onClick={(event) => {
                        event.stopPropagation();
                        toggleRepeatDetails(unit.entry.index);
                      }}
                      onKeyDown={(event) => {
                        if (event.key !== 'Enter' && event.key !== ' ') return;
                        event.preventDefault();
                        event.stopPropagation();
                        toggleRepeatDetails(unit.entry.index);
                      }}
                      className="shrink-0 cursor-pointer rounded px-1 text-xs tabular-nums hover:bg-surface-raised hover:text-foreground transition-colors"
                    >
                      {`×${repeatCount}`}
                    </span>
                  ) : undefined,
                })}
                {/* 收起来的每一次仍各占一行（缩进一级），点开照样能看输入/输出。
                    间距用 mt-4 而不是给外层加 gap：这一层可能什么也不渲染
                    （组里的孤儿工具结果会被吞成 null），gap 会在那种行前留出空档。 */}
                {isRepeatOpen && (
                  <div className="mt-[10px] flex flex-col gap-[10px]">
                    {unit.repeated.map((entry) => (
                      <div key={`activity-repeat-${entry.index}`} className="pl-4">
                        {renderEntry(entry, { compact: true })}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default ActivityGroupBlock;
