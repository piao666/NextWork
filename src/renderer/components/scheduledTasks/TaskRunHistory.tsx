import {
  CheckCircleIcon,
  ChevronRightIcon,
  MinusCircleIcon,
  XCircleIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSelector } from 'react-redux';

import { ScheduledTaskDataStatus, TaskStatus } from '../../../scheduledTask/constants';
import { resolveTaskDisplayName } from '../../../scheduledTask/displayName';
import { createRunFilter } from '../../../scheduledTask/runFilter';
import type { RunFilter, ScheduledTask, ScheduledTaskRun } from '../../../scheduledTask/types';
import { i18nService } from '../../services/i18n';
import { RUN_PAGE_SIZE,scheduledTaskService } from '../../services/scheduledTask';
import { RootState } from '../../store';
import DateInput from './DateInput';
import RunSessionModal from './RunSessionModal';
import ScheduledTaskDataState from './ScheduledTaskDataState';
import { formatDateTime, formatDuration, formatScheduledTaskRunError, isLocalProviderSkippedError, isSlotOverlappedByManualRunError, type ScheduledTaskErrorEvidence, shouldShowRunDeliveryBadge } from './utils';

interface TaskRunHistoryProps {
  task: ScheduledTask;
  runs: ScheduledTaskRun[];
}

const STATUS_OPTIONS = [
  TaskStatus.Success,
  TaskStatus.Error,
  TaskStatus.Skipped,
  TaskStatus.Running,
] as const;

const statusLabelKeys: Record<TaskStatus, string> = {
  [TaskStatus.Success]: 'scheduledTasksStatusSuccess',
  [TaskStatus.Error]: 'scheduledTasksStatusError',
  [TaskStatus.Skipped]: 'scheduledTasksStatusSkipped',
  [TaskStatus.Running]: 'scheduledTasksStatusRunning',
};

const statusPillColors: Record<TaskStatus, string> = {
  [TaskStatus.Success]: 'bg-green-500/10 border-green-500/30 text-green-600 dark:text-green-400',
  [TaskStatus.Error]: 'bg-red-500/10 border-red-500/30 text-red-600 dark:text-red-400',
  [TaskStatus.Skipped]: 'bg-yellow-500/10 border-yellow-500/30 text-yellow-600 dark:text-yellow-400',
  [TaskStatus.Running]: 'bg-blue-500/10 border-blue-500/30 text-blue-600 dark:text-blue-400',
};

const RunStatusIcon: React.FC<{ status: TaskStatus }> = ({ status }) => {
  if (status === TaskStatus.Running) {
    return (
      <svg className="h-4 w-4 shrink-0 animate-spin text-blue-500" viewBox="0 0 24 24" fill="none">
        <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" className="opacity-25" />
        <path d="M4 12a8 8 0 018-8" stroke="currentColor" strokeWidth="4" strokeLinecap="round" className="opacity-75" />
      </svg>
    );
  }
  if (status === TaskStatus.Success) {
    return <CheckCircleIcon className="h-4 w-4 shrink-0 text-green-500" />;
  }
  if (status === TaskStatus.Error) {
    return <XCircleIcon className="h-4 w-4 shrink-0 text-red-500" />;
  }
  return <MinusCircleIcon className="h-4 w-4 shrink-0 text-yellow-500" />;
};

const deliveryStatusKeys: Record<string, string> = {
  delivered: 'scheduledTasksRunDeliveryDelivered',
  'not-delivered': 'scheduledTasksRunDeliveryNotDelivered',
  unknown: 'scheduledTasksRunDeliveryUnknown',
  'not-requested': 'scheduledTasksRunDeliveryNotRequested',
};

/**
 * [2026-11-18 用户拍板] 投递失败不再是红色报错/裸「未投递」：钉钉/微信私聊
 * 机器人登录态或发送凭证断了（如微信 context_token 过期）时，任务本体照常
 * 跑、结果照常落在会话里（按普通定时任务对待），徽标只给**行动指引**——
 * 告诉用户怎么恢复渠道，而不是让他以为任务坏了。渠道判不出来给通用文案。
 */
const deliveryReconnectKeys = (channel: string | null | undefined): string => {
  const ch = (channel ?? '').toLowerCase();
  if (ch.includes('weixin') || ch.includes('wechat')) {
    // 微信 bot 协议：context_token 只随用户入站消息下发、约 2 小时过期，
    // 主动刷新做不到——给机器人发条消息是唯一恢复路径。
    return 'scheduledTasksRunDeliveryNotDeliveredWeixin';
  }
  if (ch.includes('dingtalk')) {
    return 'scheduledTasksRunDeliveryNotDeliveredDingtalk';
  }
  return 'scheduledTasksRunDeliveryNotDeliveredGeneric';
};

const deliveryBadgeClass: Record<string, string> = {
  delivered: 'text-emerald-600',
  'not-delivered': 'text-yellow-600 dark:text-yellow-400',
  unknown: 'text-yellow-600',
  'not-requested': 'text-secondary/60',
};

const EMPTY_FILTER: RunFilter = {};

const TaskRunHistory: React.FC<TaskRunHistoryProps> = ({ task, runs }) => {
  const taskId = task.id;
  const hasMore = useSelector(
    (state: RootState) => state.scheduledTask.runsHasMore[taskId] ?? false,
  );
  // 缺席（undefined）= 还没发起过请求，按旧行为渲染空态，避免首帧闪一下加载中。
  const runsStatus = useSelector(
    (state: RootState) =>
      state.scheduledTask.runsStatus[taskId] ?? ScheduledTaskDataStatus.Ready,
  );
  const runsError = useSelector(
    (state: RootState) => state.scheduledTask.runsError[taskId] ?? null,
  );
  // 引擎侧的历史总条数（不带筛选）。首屏拉不完时用它告诉用户下面还有多少 ——
  // 只显示一页却不说还有多少，用户会以为「历史就这些」。
  const runsTotal = useSelector(
    (state: RootState) => state.scheduledTask.runsTotal[taskId] ?? 0,
  );
  const [viewingRun, setViewingRun] = useState<ScheduledTaskRun | null>(null);
  const [filter, setFilter] = useState<RunFilter>(EMPTY_FILTER);
  // BUG-004 超时判定证据（任务级 timeoutSeconds + 单次 run 的 durationMs）：
  // 跑满墙钟上限的失败在 chat 出口被引擎洗成「思考已完成，但没有输出内容」，
  // 带上证据后 run 行改写成超时文案，原文仍留在技术详情里。
  const runErrorEvidence = useMemo<ScheduledTaskErrorEvidence>(
    () => ({
      durationMs: null, // 每条 run 自己的 durationMs 在调用处补
      timeoutSeconds: task.payload.kind === 'agentTurn' ? task.payload.timeoutSeconds : null,
    }),
    [task.payload],
  );

  const hasActiveFilter = Boolean(filter.startDate || filter.endDate || filter.status);
  // 还没拉到本地的条数。总数是引擎侧全量、不含筛选条件，所以只在无筛选时才算，
  // 否则「共 136 条」会和筛选后的 5 条并排显示，反而让人以为列表漏了。
  const remaining = !hasActiveFilter && runsTotal > runs.length ? runsTotal - runs.length : 0;

  const displayedRuns = useMemo(
    () => (hasActiveFilter ? runs.filter(createRunFilter(filter)) : runs),
    [runs, filter, hasActiveFilter],
  );

  const loadInitial = useCallback(
    (f: RunFilter) => {
      scheduledTaskService.loadRuns(taskId, RUN_PAGE_SIZE, 0, f);
    },
    [taskId],
  );

  useEffect(() => {
    loadInitial(filter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleFilterChange = (newFilter: RunFilter) => {
    setFilter(newFilter);
    loadInitial(newFilter);
  };

  const handleClearFilter = () => {
    handleFilterChange(EMPTY_FILTER);
  };

  const handleStatusToggle = (status: TaskStatus) => {
    const nextFilter = {
      ...filter,
      status: filter.status === status ? undefined : status,
    };
    handleFilterChange(nextFilter);
  };

  // 滚到底自动续页和手动按钮共用这一个入口。防重入是必须的：连续滚动时
// IntersectionObserver 会连着回调好几次，不拦就会同时发几个相同 offset 的请求。
  const loadingMoreRef = useRef(false);
  const handleLoadMore = useCallback(async () => {
    if (loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    try {
      await scheduledTaskService.loadRuns(taskId, RUN_PAGE_SIZE, runs.length, filter);
    } finally {
      loadingMoreRef.current = false;
    }
  }, [taskId, runs.length, filter]);

  // 列表末尾的哨兵：滚到跟前就自动续下一页。
  //
  // 「加载更多」以前只有按钮，而一次只来 20 条 —— 一百多条历史要点好几次，
  // 用户滚到底以为已经看完了（报障原话：「下滑到底下，结果下午两点的数据没展示」），
  // 反倒是一点状态筛选就"冒"出来，因为服务端筛选是边拉边滤直到凑够条数。
  // 这里让「滚到底」真的等于「看完」。
  const loadMoreRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!hasMore) return;
    const el = loadMoreRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) void handleLoadMore();
      },
      { rootMargin: '160px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMore, handleLoadMore]);

  const handleDateFilterChange = (newFilter: RunFilter) => {
    handleFilterChange(newFilter);
  };

  // 以前这里只有成功分支：网关没就绪或请求失败时，store 里留着空数组，
  // 界面照常渲染「暂无运行记录」——「查不到」和「没有」长得一模一样。
  if (runsStatus !== ScheduledTaskDataStatus.Ready) {
    return (
      <ScheduledTaskDataState
        status={runsStatus}
        error={runsError}
        onRetry={() => {
          loadInitial(filter);
        }}
      />
    );
  }

  return (
    <div>
      {/* Filter: status pills + date range, compact inline */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 mb-3">
        {/* Status pills */}
        <div className="flex items-center gap-1">
          {STATUS_OPTIONS.map(s => {
            const isActive = filter.status === s;
            return (
              <button
                key={s}
                type="button"
                onClick={() => handleStatusToggle(s)}
                className={`text-xs px-2 py-0.5 rounded-full border transition-colors ${
                  isActive
                    ? statusPillColors[s]
                    : 'border-transparent text-secondary hover:bg-surface-raised'
                }`}
              >
                {i18nService.t(statusLabelKeys[s])}
              </button>
            );
          })}
        </div>

        {/* Date range + clear */}
        <div className="flex items-center gap-1.5 ml-auto">
          <DateInput
            value={filter.startDate ?? ''}
            max={filter.endDate}
            onChange={v => handleDateFilterChange({ ...filter, startDate: v || undefined })}
            placeholder={i18nService.t('scheduledTasksFilterStartDate')}
          />
          <span className="text-xs text-secondary/50">–</span>
          <DateInput
            value={filter.endDate ?? ''}
            min={filter.startDate}
            onChange={v => handleDateFilterChange({ ...filter, endDate: v || undefined })}
            placeholder={i18nService.t('scheduledTasksFilterEndDate')}
          />
          {hasActiveFilter && (
            <button
              type="button"
              onClick={handleClearFilter}
              className="ml-0.5 p-0.5 rounded text-secondary hover:text-foreground hover:bg-surface-raised transition-colors"
              title={i18nService.t('scheduledTasksFilterClear')}
            >
              <XMarkIcon className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {displayedRuns.length === 0 ? (
        <div className="text-center py-6 text-sm text-secondary">
          {hasActiveFilter
            ? i18nService.t('scheduledTasksFilterNoResults')
            : i18nService.t('scheduledTasksNoRuns')}
        </div>
      ) : (
        <div className="divide-y divide-border/50">
          {displayedRuns.map(run => {
            // Delivery failures are already downgraded to success in the main
            // process for jobs without an explicit channel target (no channel
            // connected → no error shown, per product decision). Whatever
            // error text survives here belongs to jobs that DID pick a
            // channel/conversation (or real run failures) — show it.
            const canView = Boolean(run.sessionId || run.sessionKey || run.summary || run.error);
            return (
              <button
                key={run.id}
                type="button"
                disabled={!canView}
                onClick={() => {
                  setViewingRun(run);
                }}
                className="flex w-full items-center gap-3 rounded-md px-2 py-2.5 text-left transition-colors enabled:cursor-pointer enabled:hover:bg-surface-raised/60 disabled:cursor-default"
              >
                <RunStatusIcon status={run.status} />
                <span className="shrink-0 text-sm text-foreground">
                  {formatDateTime(new Date(run.startedAt))}
                </span>
                {/* 本轮实际跑的模型（自动兜底换过模型时，这里就是换后的那个，
                    而不是任务上配的）。老记录没有这个字段，所以可能缺席。 */}
                {run.model && (
                  <span
                    className="max-w-[11rem] shrink-0 truncate text-xs text-secondary"
                    title={run.model}
                  >
                    {run.model}
                  </span>
                )}
                {/* [P-48] 投递结果徽标：引擎 run 行已交付 deliveryStatus，此前被
                    mapGatewayRun 丢弃——「显示成功但群里没收到」无法区分。
                    2026-11-05 口径：not-requested（任务没配投递）不渲染——
                    「不投递」是这类任务的常态，挂出来用户当成报错
                    （用户原话：定时任务本来正常的，别让人以为是报错）。
                    2026-11-05 二次口径：unknown（投递结果未知）也不渲染——
                    它出现的场景几乎都是 run 被重启/中断打断、没跑到投递环节，
                    错误行已有红字终态，黄标挂着只会被读成第二份报错
                    （用户原话：不渲染这个状态）。
                    2026-11-18 三次口径（用户拍板）：not-delivered 不再是红色
                    报错，改成黄色行动指引——渠道断了给恢复路径（微信=给机器
                    人发条消息刷新凭证；钉钉=重新连接），任务本体成功、会话
                    照常可看，按普通定时任务对待。delivered 绿徽标照旧。
                    2026-12-04 四次口径：没选渠道的任务，not-delivered 不渲染
                    ——那一轮没有任何故障（模型跑完、结果已落对话），引擎记的
                    「未投递」是它替用户自动挑的渠道没发出去，用户从没配过
                    那个渠道。判据看 task.delivery，别用 run.deliveryChannel
                    （见 shouldShowRunDeliveryBadge）。 */}
                {shouldShowRunDeliveryBadge(task.delivery, run.deliveryStatus) && (
                  <span
                    className={`shrink-0 text-xs ${
                      // deliveryStatus 的类型含 null / undefined，不能直接当索引用。
                      // 上面的 shouldShowRunDeliveryBadge 已保证走到这里时它有值；
                      // 为空时直接取兜底样式，查表结果与原来一致。
                      (run.deliveryStatus != null
                        ? deliveryBadgeClass[run.deliveryStatus]
                        : undefined) ?? 'text-secondary/60'
                    }`}
                    title={
                      // [1110] 任务降级为「仅通知失败」后，投递错误只落
                      // deliveryError。指引徽标是线索入口，tooltip 带上具体
                      // 原因（引擎原文），否则用户只看到黄标不知道断在哪。
                      [run.deliveryChannel, run.deliveryError]
                        .filter(Boolean)
                        .join('\n') || undefined
                    }
                  >
                    {i18nService.t(
                      run.deliveryStatus === 'not-delivered'
                        ? deliveryReconnectKeys(run.deliveryChannel)
                        : // 同上：状态为空时不查表，直接用「未知」文案兜底。
                          ((run.deliveryStatus != null
                            ? deliveryStatusKeys[run.deliveryStatus]
                            : undefined) ?? 'scheduledTasksRunDeliveryUnknown'),
                    )}
                  </span>
                )}
                {run.status === 'error' && run.error && (
                  <span
                    className="min-w-0 flex-1 truncate text-xs text-red-500"
                    title={formatScheduledTaskRunError(run.error, {
                      ...runErrorEvidence,
                      durationMs: run.durationMs,
                    })}
                  >
                    {formatScheduledTaskRunError(run.error, {
                      ...runErrorEvidence,
                      durationMs: run.durationMs,
                    })}
                  </span>
                )}
                {/* 跳过的 run 行也带原因（2026-11-06 用户现场）：本地 provider
                    探活失败被引擎记成 skipped + run.error，行里只剩黄色「跳过」
                    徽标看不懂。同判据（isLocalProviderSkippedError）收窄，黄色
                    文本与徽标同色系，不会被读成报错。
                    2026-11-19 产品第 2 条加入第二类：自动 slot 被同任务在飞手动
                    轮盖住（时间相近已暂停执行），同样黄字说明。 */}
                {run.status === 'skipped' && run.error
                  && (isLocalProviderSkippedError(run.error) || isSlotOverlappedByManualRunError(run.error)) && (
                  <span
                    className="min-w-0 flex-1 truncate text-xs text-yellow-600 dark:text-yellow-400"
                    title={formatScheduledTaskRunError(run.error, {
                      ...runErrorEvidence,
                      durationMs: run.durationMs,
                    })}
                  >
                    {formatScheduledTaskRunError(run.error, {
                      ...runErrorEvidence,
                      durationMs: run.durationMs,
                    })}
                  </span>
                )}
                <span className="ml-auto flex shrink-0 items-center gap-2.5">
                  {run.durationMs !== null && (
                    <span className="text-xs tabular-nums text-secondary">
                      {formatDuration(run.durationMs)}
                    </span>
                  )}
                  {canView && <ChevronRightIcon className="h-3.5 w-3.5 text-secondary/50" />}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {!hasActiveFilter && runsTotal > 0 && (
        <div className="mt-2 text-center text-xs text-secondary">
          {i18nService
            .t('scheduledTasksRunsShown')
            .replace('{shown}', String(runs.length))
            .replace('{total}', String(runsTotal))}
        </div>
      )}

      {hasMore && (
        <div ref={loadMoreRef}>
          <button
            type="button"
            onClick={handleLoadMore}
            className="w-full py-2 mt-2 text-sm text-primary hover:text-primary-hover transition-colors"
          >
            {remaining > 0
              ? i18nService
                  .t('scheduledTasksLoadMoreRemaining')
                  .replace('{count}', String(remaining))
              : i18nService.t('scheduledTasksLoadMore')}
          </button>
        </div>
      )}

      {viewingRun && (
        <RunSessionModal
          // 弹窗标题给人看：displayName 优先，`name` 常是英文 slug
          // （见 src/scheduledTask/displayName.ts）。
          taskName={resolveTaskDisplayName(task)}
          runStartedAt={viewingRun.startedAt}
          sessionId={viewingRun.sessionId}
          sessionKey={viewingRun.sessionKey}
          runId={viewingRun.runId}
          runSummary={viewingRun.summary}
          runError={viewingRun.error}
          runStatus={viewingRun.status}
          runDurationMs={viewingRun.durationMs}
          runTimeoutSeconds={runErrorEvidence.timeoutSeconds ?? null}
          // 台账里本轮实际跑的模型（与列表行同源），弹窗里回填到 assistant 底部。
          runModel={viewingRun.model}
          onClose={() => setViewingRun(null)}
        />
      )}
    </div>
  );
};

export default TaskRunHistory;
