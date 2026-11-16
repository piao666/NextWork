import { XCircleIcon as XCircleIconSolid } from '@heroicons/react/20/solid';
import {
  ClockIcon,
  EllipsisVerticalIcon,
  ExclamationTriangleIcon,
  MagnifyingGlassIcon,
  PlayIcon,
  PlusIcon,
} from '@heroicons/react/24/outline';
import React from 'react';
import { createPortal } from 'react-dom';
import { useDispatch, useSelector } from 'react-redux';

import { AUTO_FALLBACK_ERROR_THRESHOLD, AUTO_FALLBACK_MAX_CONSECUTIVE_ERRORS, ScheduledTaskDataStatus } from '../../../scheduledTask/constants';
import { resolveTaskDisplayName } from '../../../scheduledTask/displayName';
import type { ScheduledTask } from '../../../scheduledTask/types';
import { i18nService } from '../../services/i18n';
import { scheduledTaskService } from '../../services/scheduledTask';
import { RootState } from '../../store';
import { selectTask, setViewMode } from '../../store/slices/scheduledTaskSlice';
import EditIcon from '../icons/EditIcon';
import LoadingIcon from '../icons/LoadingIcon';
import TrashIcon from '../icons/TrashIcon';
import ScheduledTaskDataState from './ScheduledTaskDataState';
import TaskStatusChip from './TaskStatusChip';
import {
  SCHEDULED_TASK_TEMPLATES,
  type ScheduledTaskTemplate,
  templateIconComponents,
} from './taskTemplates';
import TaskToggle from './TaskToggle';
import {
  formatDateTimeMinute,
  formatNextRunRelative,
  formatScheduleLabel,
  getTaskDisplayStatus,
  getTaskPromptText,
  getTaskQueueAheadCount,
  isScheduledTaskModelUnavailable,
  TaskDisplayStatus,
} from './utils';

const listPageClass = 'px-6 py-5';
const listContentClass = 'mx-auto w-full max-w-[1120px]';
const cardGridClass = 'grid grid-cols-[repeat(auto-fill,minmax(320px,1fr))] gap-3';
/** Show the search field only once the list is big enough for it to help. */
const SEARCH_VISIBLE_MIN_TASKS = 6;
const menuWidthPx = 144;
const menuHeightEstimatePx = 156;
const menuEdgeGapPx = 8;
const menuTriggerGapPx = 4;
const menuItemClassName =
  'flex w-full items-center gap-2 whitespace-nowrap px-3 py-2 text-left text-[13px] text-foreground transition-colors hover:bg-surface-raised';
const destructiveMenuItemClassName =
  'flex w-full items-center gap-2 whitespace-nowrap px-3 py-2 text-left text-[13px] text-red-500 transition-colors hover:bg-surface-raised';
const menuIconClassName = 'h-3.5 w-3.5';

interface MenuPosition {
  top: number;
  left: number;
}

interface TaskCardProps {
  task: ScheduledTask;
  onRequestDelete: (taskId: string, taskName: string) => void;
}

const TaskCard: React.FC<TaskCardProps> = ({ task, onRequestDelete }) => {
  const dispatch = useDispatch();
  const availableModels = useSelector((state: RootState) => state.model.availableModels);
  const [showMenu, setShowMenu] = React.useState(false);
  const [menuPosition, setMenuPosition] = React.useState<MenuPosition | null>(null);
  const menuButtonRef = React.useRef<HTMLButtonElement>(null);
  const menuRef = React.useRef<HTMLDivElement>(null);

  const updateMenuPosition = React.useCallback(() => {
    if (!menuButtonRef.current) return;

    const rect = menuButtonRef.current.getBoundingClientRect();
    const maxLeft = window.innerWidth - menuWidthPx - menuEdgeGapPx;
    const left = Math.max(
      menuEdgeGapPx,
      Math.min(rect.right - menuWidthPx, maxLeft),
    );
    const spaceBelow = window.innerHeight - rect.bottom;
    const hasMoreSpaceAbove = rect.top > spaceBelow;
    const openAbove = spaceBelow < menuHeightEstimatePx + menuTriggerGapPx && hasMoreSpaceAbove;
    const preferredTop = openAbove
      ? rect.top - menuHeightEstimatePx - menuTriggerGapPx
      : rect.bottom + menuTriggerGapPx;
    const maxTop = window.innerHeight - menuHeightEstimatePx - menuEdgeGapPx;

    setMenuPosition({
      top: Math.max(menuEdgeGapPx, Math.min(preferredTop, maxTop)),
      left,
    });
  }, []);

  React.useLayoutEffect(() => {
    if (showMenu) {
      updateMenuPosition();
    } else {
      setMenuPosition(null);
    }
  }, [showMenu, updateMenuPosition]);

  React.useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        menuButtonRef.current &&
        !menuButtonRef.current.contains(target) &&
        menuRef.current &&
        !menuRef.current.contains(target)
      ) {
        setShowMenu(false);
      }
    };
    if (showMenu) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showMenu]);

  React.useEffect(() => {
    if (!showMenu) return;

    const handleViewportChange = () => setShowMenu(false);
    window.addEventListener('resize', handleViewportChange);
    document.addEventListener('scroll', handleViewportChange, true);

    return () => {
      window.removeEventListener('resize', handleViewportChange);
      document.removeEventListener('scroll', handleViewportChange, true);
    };
  }, [showMenu]);

  const displayStatus = getTaskDisplayStatus(task);
  // 卡片标题给人看：displayName 优先（name 常是引擎里的英文 slug，
  // 见 src/scheduledTask/displayName.ts）。删除确认也用它，才和卡片一致。
  const taskTitle = resolveTaskDisplayName(task);
  // 手动运行派发后到引擎真正跑起来之间，引擎状态里还没有 runningAtMs；
  // 只看引擎状态的话这段空窗里「立即运行」又是可点的（见 pendingRunAtMs）。
  const pendingRunAtMs = useSelector(
    (state: RootState) => state.scheduledTask.pendingRunAtMs[task.id],
  );
  const isRunning = displayStatus === 'running' || pendingRunAtMs !== undefined;
  // 排队信息（2026-11-16）：同一 IM 机器人被别的任务占着、本任务已到点在等。
  // null = 没在排队。isRunning 优先：真跑起来后排队徽标就该让位给运行态。
  const queueAhead = isRunning ? null : getTaskQueueAheadCount(task);
  const queuedTooltip = queueAhead
    ? i18nService.t('scheduledTasksQueuedDetail').replace('{count}', String(queueAhead))
    : i18nService.t('scheduledTasksQueuedDetailNext');
  const promptText = getTaskPromptText(task);
  const nextRunLabel = task.enabled ? formatNextRunRelative(task.state.nextRunAtMs) : null;
  // Saved model no longer resolves: flag it on the card so the problem is
  // visible from the list, not only after opening the edit form.
  const modelUnavailable = isScheduledTaskModelUnavailable(task, availableModels);

  const handleSelectTask = React.useCallback(() => {
    dispatch(selectTask(task.id));
  }, [dispatch, task.id]);

  const handleToggleTask = React.useCallback(async () => {
    const targetEnabled = !task.enabled;
    try {
      await scheduledTaskService.toggleTask(task.id, targetEnabled);
    } catch {
      // The service already rolled back the optimistic flip and toasted.
    }
  }, [task.enabled, task.id]);

  const handleRunManually = React.useCallback(async () => {
    try {
      await scheduledTaskService.runManually(task.id);
    } catch {
      // The service already surfaced the failure to the user.
    }
  }, [task.id]);

  const handleCardKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      // Nested controls (toggle, menu) handle their own keys.
      if (event.target !== event.currentTarget) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        handleSelectTask();
      }
    },
    [handleSelectTask],
  );

  return (
    <div
      role="button"
      tabIndex={0}
      className="group flex cursor-pointer flex-col rounded-xl border border-border bg-surface p-4 shadow-subtle transition hover:border-primary/50 hover:shadow-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      onClick={handleSelectTask}
      onKeyDown={handleCardKeyDown}
    >
      <div className="flex items-start justify-between gap-3">
        <h3
          className={`min-w-0 flex-1 truncate text-sm font-semibold ${
            task.enabled ? 'text-foreground' : 'text-secondary'
          }`}
        >
          {taskTitle}
        </h3>
        <div className="flex shrink-0 items-center gap-1">
          <TaskToggle
            enabled={task.enabled}
            onToggle={() => void handleToggleTask()}
            title={i18nService.t(task.enabled ? 'scheduledTasksEnabled' : 'scheduledTasksDisabled')}
          />
          <div className="relative">
            <button
              ref={menuButtonRef}
              type="button"
              aria-label={i18nService.t('scheduledTasksMoreActions')}
              title={i18nService.t('scheduledTasksMoreActions')}
              onClick={event => {
                event.stopPropagation();
                setShowMenu(value => !value);
              }}
              className="rounded-md p-1 text-secondary/70 transition-colors hover:bg-surface-raised hover:text-foreground"
            >
              <EllipsisVerticalIcon className="h-4 w-4" />
            </button>
            {showMenu && menuPosition && (
              createPortal(
                <div
                  ref={menuRef}
                  onClick={event => event.stopPropagation()}
                  className="fixed z-[9999] w-36 rounded-lg border border-border bg-surface py-1 shadow-lg"
                  style={{ top: menuPosition.top, left: menuPosition.left }}
                >
                  <button
                    type="button"
                    onClick={event => {
                      event.stopPropagation();
                      setShowMenu(false);
                      void handleRunManually();
                    }}
                    disabled={isRunning}
                    className={`${menuItemClassName} disabled:opacity-50`}
                  >
                    {/* 运行中换成转圈 + 「运行中」：只是变淡的话，用户会以为没点上。 */}
                    {isRunning ? (
                      <LoadingIcon className={`${menuIconClassName} animate-spin`} aria-hidden="true" />
                    ) : (
                      <PlayIcon className={menuIconClassName} />
                    )}
                    {i18nService.t(
                      isRunning ? 'scheduledTasksStatusRunning' : 'scheduledTasksRun',
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={event => {
                      event.stopPropagation();
                      setShowMenu(false);
                      dispatch(selectTask(task.id));
                      dispatch(setViewMode('edit'));
                    }}
                    className={menuItemClassName}
                  >
                    <EditIcon className={menuIconClassName} />
                    {i18nService.t('scheduledTasksEdit')}
                  </button>
                  <button
                    type="button"
                    onClick={event => {
                      event.stopPropagation();
                      setShowMenu(false);
                      onRequestDelete(task.id, taskTitle);
                    }}
                    className={destructiveMenuItemClassName}
                  >
                    <TrashIcon className={menuIconClassName} />
                    {i18nService.t('scheduledTasksDelete')}
                  </button>
                </div>,
                document.body,
              )
            )}
          </div>
        </div>
      </div>

      <p className="mt-1.5 min-h-[40px] text-[13px] leading-5 text-secondary line-clamp-2">
        {task.description || promptText}
      </p>

      <div className="mt-3 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 text-xs text-secondary">
          <ClockIcon className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">
            {formatScheduleLabel(task.schedule)}
            {nextRunLabel && <span className="text-secondary/60"> · {nextRunLabel}</span>}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {modelUnavailable && (
            <span
              title={i18nService.t('scheduledTasksModelUnavailableBanner')}
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-yellow-500/10 px-2 py-0.5 text-xs font-medium text-yellow-600 dark:text-yellow-400"
            >
              <ExclamationTriangleIcon className="h-3 w-3" />
              {i18nService.t('scheduledTasksModelUnavailableChip')}
            </span>
          )}
          {/* 排队徽标（2026-11-16）：同一 IM 机器人被占、任务已到点在等待。
              与状态芯片分开摆 —— 芯片回答「上次运行结果」，它回答「为什么还没跑」。 */}
          {queueAhead !== null && (
            <span
              title={queuedTooltip}
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-indigo-500/10 px-2 py-0.5 text-xs font-medium text-indigo-600 dark:text-indigo-400"
            >
              <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M4 6h16M4 12h10M4 18h10"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
              </svg>
              {i18nService.t('scheduledTasksQueuedAheadChip').replace(
                '{count}',
                String(queueAhead + 1),
              )}
            </span>
          )}
          {/* [2026-11-16] Auto 兜底徽标：连续失败 ≥3（进入自动换模型阶段）才显示
              计数，1-2 次不显示（用户口径：报错大于等于 3 的时候才开始显示这个
              计数）。达到 6 后任务被自动关闭（enabled=false），徽标随之消失。 */}
          {task.state.consecutiveErrors >= AUTO_FALLBACK_ERROR_THRESHOLD && task.enabled && (
            <span
              title={i18nService.t('scheduledTasksAutoFallbackBadgeTitle')}
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary"
            >
              <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              {i18nService
                .t('scheduledTasksAutoFallbackBadge')
                // replaceAll 不是装饰：占位符在文案里可出现多次（首个 replace 只换
                // 第一处，2026-11-16 实测徽标漏过 {count}）。用 split/join 全替换。
                .split('{count}').join(String(task.state.consecutiveErrors))
                .split('{max}').join(String(AUTO_FALLBACK_MAX_CONSECUTIVE_ERRORS))}
            </span>
          )}
          <TaskStatusChip
            status={isRunning ? TaskDisplayStatus.Running : displayStatus}
            title={
              task.state.lastRunAtMs
                ? `${i18nService.t('scheduledTasksLastRun')} · ${formatDateTimeMinute(new Date(task.state.lastRunAtMs))}`
                : undefined
            }
          />
        </div>
      </div>
    </div>
  );
};

interface TemplateGalleryProps {
  onCreateFromTemplate: (template: ScheduledTaskTemplate) => void;
  /** When set, append a dashed "start from scratch" tile to the grid. */
  onCreateBlank?: () => void;
  /** Hide the section label when the gallery is the page's main content. */
  showHeader?: boolean;
}

const TemplateGallery: React.FC<TemplateGalleryProps> = ({
  onCreateFromTemplate,
  onCreateBlank,
  showHeader = true,
}) => (
  <div>
    {showHeader && (
      <div className="mb-3 flex items-center gap-3">
        <span className="text-xs font-medium text-secondary">
          {i18nService.t('scheduledTasksTemplatesSection')}
        </span>
        <div className="h-px flex-1 bg-border-subtle" />
      </div>
    )}
    <div className={cardGridClass}>
      {SCHEDULED_TASK_TEMPLATES.map(template => {
        const Icon = templateIconComponents[template.icon];
        return (
          <button
            key={template.id}
            type="button"
            onClick={() => onCreateFromTemplate(template)}
            className="group flex items-start gap-3 rounded-xl border border-border bg-surface p-3 text-left shadow-subtle transition hover:border-primary/50 hover:shadow-card"
          >
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface-raised text-secondary transition-colors group-hover:bg-primary/10 group-hover:text-primary">
              <Icon className="h-[18px] w-[18px]" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium text-foreground">
                {i18nService.t(template.titleKey)}
              </div>
              <div className="mt-0.5 text-xs leading-5 text-secondary line-clamp-2">
                {i18nService.t(template.descriptionKey)}
              </div>
              <div className="mt-1.5 flex items-center gap-1 text-xs text-secondary/70">
                <ClockIcon className="h-3 w-3" />
                {i18nService.t(template.scheduleLabelKey)}
              </div>
            </div>
          </button>
        );
      })}
      {onCreateBlank && (
        <button
          type="button"
          onClick={onCreateBlank}
          className="group flex items-start gap-3 rounded-xl border border-dashed border-border p-3 text-left transition hover:border-primary/50 hover:bg-surface"
        >
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface-raised text-secondary transition-colors group-hover:bg-primary/10 group-hover:text-primary">
            <PlusIcon className="h-[18px] w-[18px]" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium text-foreground">
              {i18nService.t('scheduledTasksBlankCreate')}
            </div>
            <div className="mt-0.5 text-xs leading-5 text-secondary line-clamp-2">
              {i18nService.t('scheduledTasksBlankCreateHint')}
            </div>
          </div>
        </button>
      )}
    </div>
  </div>
);

interface TaskListProps {
  onRequestDelete: (taskId: string, taskName: string) => void;
  onCreateNew: () => void;
  onCreateFromTemplate: (template: ScheduledTaskTemplate) => void;
}

const TaskList: React.FC<TaskListProps> = ({
  onRequestDelete,
  onCreateNew,
  onCreateFromTemplate,
}) => {
  const tasks = useSelector((state: RootState) => state.scheduledTask.tasks);
  const status = useSelector((state: RootState) => state.scheduledTask.taskListStatus);
  const error = useSelector((state: RootState) => state.scheduledTask.taskListError);
  const [searchText, setSearchText] = React.useState('');

  // Re-render every 30s so the relative "next run" labels on the cards stay
  // honest while the list is left open.
  const [, setRelativeTimeTick] = React.useState(0);
  React.useEffect(() => {
    const timer = setInterval(() => setRelativeTimeTick(tick => tick + 1), 30_000);
    return () => clearInterval(timer);
  }, []);

  const sortedTasks = React.useMemo(() => {
    const rank = (task: ScheduledTask): number => {
      if (task.state.runningAtMs) return 0;
      if (task.enabled && task.state.nextRunAtMs !== null) return 1;
      if (task.enabled) return 2;
      return 3;
    };
    return [...tasks].sort((a, b) => {
      const rankDiff = rank(a) - rank(b);
      if (rankDiff !== 0) return rankDiff;
      const nextA = a.state.nextRunAtMs ?? Number.MAX_SAFE_INTEGER;
      const nextB = b.state.nextRunAtMs ?? Number.MAX_SAFE_INTEGER;
      if (nextA !== nextB) return nextA - nextB;
      return resolveTaskDisplayName(a).localeCompare(resolveTaskDisplayName(b));
    });
  }, [tasks]);

  const normalizedSearch = searchText.trim().toLowerCase();
  const visibleTasks = React.useMemo(() => {
    if (!normalizedSearch) return sortedTasks;
    return sortedTasks.filter(task =>
      [resolveTaskDisplayName(task), task.name, task.description, getTaskPromptText(task)]
        .join('\n')
        .toLowerCase()
        .includes(normalizedSearch),
    );
  }, [normalizedSearch, sortedTasks]);

  if (status === ScheduledTaskDataStatus.Loading) {
    return (
      <div className={listPageClass}>
        <div className={listContentClass}>
          <div className={cardGridClass} aria-hidden="true">
            {Array.from({ length: 4 }).map((_, idx) => (
              <div key={idx} className="animate-pulse rounded-xl border border-border bg-surface p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="h-4 w-1/2 rounded bg-surface-raised" />
                  <div className="h-4 w-8 rounded-full bg-surface-raised" />
                </div>
                <div className="mt-3 space-y-2">
                  <div className="h-3 w-full rounded bg-surface-raised" />
                  <div className="h-3 w-2/3 rounded bg-surface-raised" />
                </div>
                <div className="mt-4 flex items-center justify-between">
                  <div className="h-3 w-1/3 rounded bg-surface-raised" />
                  <div className="h-4 w-12 rounded-full bg-surface-raised" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (status !== ScheduledTaskDataStatus.Ready) {
    return (
      <div className={listPageClass}>
        <div className={listContentClass}>
          <ScheduledTaskDataState
            status={status}
            error={error}
            onRetry={() => {
              void scheduledTaskService.loadTasks();
            }}
          />
        </div>
      </div>
    );
  }

  if (tasks.length === 0) {
    return (
      <div className={listPageClass}>
        <div className={`${listContentClass} space-y-5`}>
          {/* First-run funnel: a compact intro, then templates as the primary creation path. */}
          <div className="flex flex-col items-center pt-4 text-center">
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-primary/10">
              <ClockIcon className="h-6 w-6 text-primary" />
            </div>
            <p className="text-base font-semibold text-foreground">
              {i18nService.t('scheduledTasksEmptyState')}
            </p>
            <p className="mt-1 text-sm text-secondary">
              {i18nService.t('scheduledTasksEmptyHint')}
            </p>
          </div>
          <TemplateGallery
            onCreateFromTemplate={onCreateFromTemplate}
            onCreateBlank={onCreateNew}
            showHeader={false}
          />
        </div>
      </div>
    );
  }

  return (
    <div className={listPageClass}>
      <div className={`${listContentClass} space-y-8`}>
        <div className="space-y-3">
          {tasks.length >= SEARCH_VISIBLE_MIN_TASKS && (
            <div className="relative">
              <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-secondary/60" />
              <input
                type="text"
                value={searchText}
                onChange={event => setSearchText(event.target.value)}
                placeholder={i18nService.t('scheduledTasksSearchPlaceholder')}
                className="h-9 w-full rounded-lg border border-border bg-surface pl-9 pr-8 text-sm text-foreground placeholder:text-secondary/60 focus:border-primary/50 focus:outline-none focus:ring-2 focus:ring-primary/20"
              />
              {searchText && (
                <button
                  type="button"
                  onClick={() => setSearchText('')}
                  aria-label={i18nService.t('scheduledTasksClearSearch')}
                  title={i18nService.t('scheduledTasksClearSearch')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-secondary transition-colors hover:text-primary"
                >
                  <XCircleIconSolid className="h-4 w-4" />
                </button>
              )}
            </div>
          )}

          {visibleTasks.length === 0 ? (
            <div className="flex flex-col items-center rounded-xl border border-border px-6 py-10 text-center">
              <p className="text-sm text-secondary">
                {i18nService.t('scheduledTasksSearchNoResults')}
              </p>
              <button
                type="button"
                onClick={() => setSearchText('')}
                className="mt-3 text-sm text-primary transition-colors hover:text-primary-hover"
              >
                {i18nService.t('scheduledTasksClearSearch')}
              </button>
            </div>
          ) : (
            <div className={cardGridClass}>
              {visibleTasks.map(task => (
                <TaskCard key={task.id} task={task} onRequestDelete={onRequestDelete} />
              ))}
            </div>
          )}
        </div>

        <TemplateGallery onCreateFromTemplate={onCreateFromTemplate} />
      </div>
    </div>
  );
};

export default TaskList;
