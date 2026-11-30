import { ExclamationTriangleIcon, PlayIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import { AUTO_FALLBACK_ERROR_THRESHOLD, AUTO_FALLBACK_MAX_CONSECUTIVE_ERRORS, DeliveryMode, TaskStatus } from '../../../scheduledTask/constants';
import { resolveTaskDisplayName } from '../../../scheduledTask/displayName';
import type {
  ScheduledTask,
  ScheduledTaskChannelOption,
  ScheduledTaskConversationOption,
} from '../../../scheduledTask/types';
import { i18nService } from '../../services/i18n';
import { scheduledTaskService } from '../../services/scheduledTask';
import { RootState } from '../../store';
import { setViewMode } from '../../store/slices/scheduledTaskSlice';
import { sanitizeUserVisibleBrandText } from '../../utils/brandSanitizer';
import EditIcon from '../icons/EditIcon';
import LoadingIcon from '../icons/LoadingIcon';
import TrashIcon from '../icons/TrashIcon';
import TaskRunHistory from './TaskRunHistory';
import TaskStatusChip from './TaskStatusChip';
import TaskToggle from './TaskToggle';
import {
  channelOptionMatchesSelection,
  formatDateTimeMinute,
  formatDeliveryLabel,
  formatDuration,
  formatElapsedDuration,
  formatNextRunRelative,
  formatScheduledTaskLastError,
  formatScheduleLabel,
  getTaskDisplayStatus,
  getTaskQueueAheadCount,
  isEngineInternalSessionKey,
  isLocalProviderSkippedError,
  isScheduledTaskBalanceShortageError,
  isScheduledTaskModelUnavailable,
  isSlotOverlappedByManualRunError,
  resolveScheduledTaskErrorDetail,
  type ScheduledTaskErrorEvidence,
} from './utils';

const lastRunStatusLabelKeys: Record<TaskStatus, string> = {
  [TaskStatus.Success]: 'scheduledTasksStatusSuccess',
  [TaskStatus.Error]: 'scheduledTasksStatusError',
  [TaskStatus.Skipped]: 'scheduledTasksStatusSkipped',
  [TaskStatus.Running]: 'scheduledTasksStatusRunning',
};

const lastRunStatusTones: Record<TaskStatus, string> = {
  [TaskStatus.Success]: 'text-green-600 dark:text-green-400',
  [TaskStatus.Error]: 'text-red-600 dark:text-red-400',
  [TaskStatus.Skipped]: 'text-yellow-600 dark:text-yellow-400',
  [TaskStatus.Running]: 'text-blue-600 dark:text-blue-400',
};

interface TaskDetailProps {
  task: ScheduledTask;
  onRequestDelete: (taskId: string, taskName: string) => void;
}

const TaskDetail: React.FC<TaskDetailProps> = ({ task, onRequestDelete }) => {
  const dispatch = useDispatch();
  const runs = useSelector((state: RootState) => state.scheduledTask.runs[task.id] ?? []);
  const availableModels = useSelector((state: RootState) => state.model.availableModels);

  // 已派发还没等到结局的手动运行（见 scheduledTaskService 的 pendingRunAtMs）：
  // 引擎状态里 runningAtMs 是空的，光看引擎状态按钮会在这段空窗里又变成可点。
  const pendingRunAtMs = useSelector(
    (state: RootState) => state.scheduledTask.pendingRunAtMs[task.id],
  );
  const displayStatus = getTaskDisplayStatus(task);
  // 标题与删除确认都给人看：displayName 优先（`name` 常是引擎里的英文 slug，
  // 见 src/scheduledTask/displayName.ts）。与列表卡片保持同一套取值。
  const taskTitle = resolveTaskDisplayName(task);
  const isRunning = displayStatus === 'running' || pendingRunAtMs !== undefined;
  // 排队信息（2026-11-16）：同一 IM 机器人被别的任务占着、本任务已到点在等。
  // null = 没在排队；isRunning 优先（真跑起来后排队让位给运行横幅）。
  const queueAhead = isRunning ? null : getTaskQueueAheadCount(task);
  // 计时从派发时刻起算：引擎的 runningAtMs 要等下一轮状态回来才写进来。
  const runningAtMs = task.state.runningAtMs ?? pendingRunAtMs;
  const runActionLabel = i18nService.t(
    isRunning ? 'scheduledTasksStatusRunning' : 'scheduledTasksRun',
  );
  // The banner is the single live "running" indicator; while it is visible the
  // header chip would duplicate it, so the chip only shows non-running status.
  const showRunningBanner = isRunning && Boolean(runningAtMs);

  // Tick every second while the task is running so the elapsed label stays live.
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!runningAtMs) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [runningAtMs]);

  useEffect(() => {
    void scheduledTaskService.loadRuns(task.id);
    // 历史总条数跟着任务走：挂载拉一次，切换任务时重拉。TaskRunHistory 的首批加载
    // effect 依赖是空的（只挂载跑一次），所以换个任务时的刷新落在这里。
    void scheduledTaskService.loadRunCount(task.id);
  }, [task.id]);

  // Resolve the delivery channel/target to the same friendly names the form
  // pickers show ("企业微信 · 2 号 · 私聊 · 张三") instead of raw ids.
  const { mode: deliveryMode, channel: deliveryChannel, accountId: deliveryAccountId, to: deliveryTo } = task.delivery;
  const [deliveryChannels, setDeliveryChannels] = useState<ScheduledTaskChannelOption[]>([]);
  const [deliveryConversations, setDeliveryConversations] = useState<
    ScheduledTaskConversationOption[]
  >([]);
  useEffect(() => {
    setDeliveryChannels([]);
    setDeliveryConversations([]);
    if (!deliveryChannel || deliveryMode === DeliveryMode.Webhook) return;
    let cancelled = false;
    void (async () => {
      const channels = await scheduledTaskService.listChannels();
      if (cancelled) return;
      setDeliveryChannels(channels);
      if (!deliveryTo) return;
      // Query conversations with the option's filterAccountId (like the form
      // does): some plugins persist mappings under a different account prefix
      // than the delivery-time accountId.
      const matched = channels.find(option =>
        channelOptionMatchesSelection(option, deliveryChannel, deliveryAccountId),
      );
      const conversations = await scheduledTaskService.listChannelConversations(
        deliveryChannel,
        deliveryAccountId,
        matched?.filterAccountId ?? deliveryAccountId,
      );
      if (!cancelled) setDeliveryConversations(conversations);
    })();
    return () => {
      cancelled = true;
    };
  }, [deliveryChannel, deliveryAccountId, deliveryTo, deliveryMode]);

  // Refresh the run list whenever the running flag flips (run started or
  // finished) so the history reflects the latest run without a manual reload.
  const wasRunningRef = useRef(Boolean(runningAtMs));
  useEffect(() => {
    const isRunningNow = Boolean(runningAtMs);
    if (wasRunningRef.current !== isRunningNow) {
      wasRunningRef.current = isRunningNow;
      void scheduledTaskService.loadRuns(task.id);
      // 刚跑完一轮，总数也多了一条 —— 不重拉的话「共 N 条」会一直差一条。
      void scheduledTaskService.loadRunCount(task.id);
    }
  }, [runningAtMs, task.id]);

  const handleEdit = React.useCallback(() => {
    dispatch(setViewMode('edit'));
  }, [dispatch]);

  const handleRunManually = React.useCallback(async () => {
    try {
      await scheduledTaskService.runManually(task.id);
    } catch {
      // The service already surfaced the failure to the user.
    }
  }, [task.id]);

  const handleToggle = React.useCallback(async () => {
    const targetEnabled = !task.enabled;
    try {
      await scheduledTaskService.toggleTask(task.id, targetEnabled);
    } catch {
      // The service already rolled back the optimistic flip and toasted.
    }
  }, [task.enabled, task.id]);

  // [2026-11-18] 移除触发条件脚本：显式动作（表单保存不带它——表单不拥有的
  // 字段沿用原值）。成功后返回的 task 已无 hasTriggerScript，本条横幅随之消失；
  // 成败都 toast —— 横幅消失是唯一视觉反馈，失败时不能静默。
  const [removingTriggerScript, setRemovingTriggerScript] = useState(false);
  const handleRemoveTriggerScript = React.useCallback(async () => {
    if (removingTriggerScript) return;
    setRemovingTriggerScript(true);
    try {
      await scheduledTaskService.updateTaskById(task.id, { clearTriggerScript: true });
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: i18nService.t('scheduledTasksTriggerScriptRemoved'),
      }));
    } catch {
      // updateTaskById 已把错误 dispatch 进列表状态；再补一条 toast 让人看见。
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: i18nService.t('scheduledTasksTriggerScriptRemoveFailed'),
      }));
    } finally {
      setRemovingTriggerScript(false);
    }
  }, [task.id, removingTriggerScript]);

  const promptText = task.payload.kind === 'systemEvent' ? task.payload.text : task.payload.message;
  const deliveryLabel = formatDeliveryLabel(task.delivery, {
    conversations: deliveryConversations,
    channels: deliveryChannels,
  });
  // [2026-11-16] Auto 兜底期间 payload.model 被清空，但「原来叫什么还是什么」——
  // 模型名显示台账里的原模型（autoFallbackOriginalModel），Auto 只是切换机制。
  const taskModelRef = task.payload.kind === 'agentTurn'
    ? (task.payload.model?.trim() || task.autoFallbackOriginalModel || '')
    : '';
  const taskModelLabel = taskModelRef
    ? (() => {
        const bareId = taskModelRef.includes('/') ? taskModelRef.slice(taskModelRef.indexOf('/') + 1) : taskModelRef;
        return availableModels.find((m) => m.id === bareId)?.name ?? bareId;
      })()
    : undefined;

  const lastStatus = task.state.lastStatus;
  const nextRunRelative = formatNextRunRelative(task.state.nextRunAtMs);
  // BUG-004 超时判定证据：任务级 lastDurationMs + payload 配的 timeoutSeconds。
  // 带上它，被引擎 chat 出口洗成「思考已完成，但没有输出内容」的超时失败会
  // 改写成超时文案（真实成因 2026-11-03 定案：LLM request timed out 跑满墙钟）。
  const taskErrorEvidence: ScheduledTaskErrorEvidence = {
    durationMs: task.state.lastDurationMs,
    timeoutSeconds: task.payload.kind === 'agentTurn' ? task.payload.timeoutSeconds : null,
  };
  // Delivery failures of jobs WITHOUT an explicit channel target are already
  // downgraded (state.lastError null) in the main process; whatever lastError
  // survives belongs to jobs that picked a channel/conversation or real
  // failures — show the banner for those.
  const showErrorBanner = Boolean(task.state.lastError && lastStatus === TaskStatus.Error);
  // [2026-11-26 用户/测试反馈，诊断包 定时 AI行业新闻 e5049c7e] 余额不足是账号
  // 层面的问题，不是任务本身跑坏了。现场（余额 ¥0.007926，预扣额 ¥0.037166）
  // 换哪个模型都跑不动，Auto 兜底也救不回来。
  //
  // [2026-11-26 用户第二次拍板] 这块**整块不显示**（含技术详情）：同一句已经在
  // 运行历史行里（formatScheduledTaskRunError 走同一套余额文案），对话里也有
  // 当轮真实报错，详情页再挂一块只是重复。判据复用 isScheduledTaskBalanceShortageError
  // （与 utils 的文案统一同源）。
  const balanceShortage = showErrorBanner
    && isScheduledTaskBalanceShortageError(task.state.lastError ?? '');
  const showErrorDetailBanner = showErrorBanner && !balanceShortage;
  const friendlyLastError = showErrorDetailBanner
    ? sanitizeUserVisibleBrandText(
      formatScheduledTaskLastError(task.state.lastError ?? '', taskErrorEvidence),
    )
    : '';
  // 友好文案之下的引擎原文（只有被替换过才有）。没有它时，一句「任务执行出错，
  // 请重试」就等于把失败原因彻底丢掉 —— 2026-09-27 用户就是找不到报错在哪。
  const errorDetail = showErrorDetailBanner
    ? resolveScheduledTaskErrorDetail(task.state.lastError, taskErrorEvidence)
    : null;
  const errorDetailBlock = errorDetail ? (
    <details className="mt-1.5">
      <summary className="cursor-pointer text-muted transition-colors hover:text-secondary">
        {i18nService.t('coworkErrorTechnicalDetails')}
      </summary>
      <pre className="mt-1.5 max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-surface-raised px-3 py-2 font-mono text-code text-secondary">
        {errorDetail}
      </pre>
    </details>
  ) : null;
  // 「跳过」的自助解释（2026-11-06 用户现场）：任务状态只剩「跳过」两个字，
  // 用户不知道是什么意思。引擎在本地 provider 探活失败（预检超时）时会写
  // lastError 并把 run 记成 skipped —— 那是「本地服务没响应上，下个计划时间
  // 自动重试」，不是任务坏了。命中这条判据才显示提示（黄色，不是错误红），
  // 其余跳过原因（disabled / not-due 等）引擎不落 lastError，保持原样。
  // 2026-11-19 产品第 2 条加入第二类：自动 slot 被同任务在飞手动轮盖住
  //（时间相近已暂停执行），同待遇黄字。
  const skippedNotice =
    lastStatus === TaskStatus.Skipped
      && task.state.lastError
      && (isLocalProviderSkippedError(task.state.lastError)
        || isSlotOverlappedByManualRunError(task.state.lastError))
      ? sanitizeUserVisibleBrandText(
        formatScheduledTaskLastError(task.state.lastError, taskErrorEvidence),
      )
      : null;
  // [2026-11-24 用户反馈] 失败 1 次时也要显示「已连续失败 1 次」，原先 >=2 的门槛
  // 导致第 1 次失败整个黄条不出现，用户无从得知失败已开始计数。
  const showConsecutiveWarning = task.state.consecutiveErrors >= 1;
  // Saved model no longer resolves against the current catalog: the next
  // trigger fails at the engine allowlist, so surface it here (not only in
  // the edit form) — otherwise the detail page looks healthy while the task
  // is effectively dead.
  // [2026-11-24] Auto 兜底恢复受阻（模型下架，任务留在 Auto 跑）也亮同一条：
  // isScheduledTaskModelUnavailable 读 payload.model，Auto 期间为空判不出，
  // autoFallbackRestoreBlocked 是 CronJobService 附加的显式标记。
  const modelUnavailable = isScheduledTaskModelUnavailable(task, availableModels)
    || task.autoFallbackRestoreBlocked === true;

  const sectionClass = 'rounded-xl border border-border bg-surface p-4';
  const sectionTitleClass = 'text-sm font-semibold text-foreground mb-3';
  const labelClass = 'text-xs text-secondary mb-0.5';
  const valueClass = 'text-sm text-foreground';

  return (
    <div className="mx-auto w-full max-w-[880px] space-y-4 px-6 py-5 sm:px-8 lg:px-10">
      {/* Header: name + status + actions */}
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <h2 className="truncate text-xl font-semibold text-foreground">{taskTitle}</h2>
            {!showRunningBanner && <TaskStatusChip status={displayStatus} />}
          </div>
          {task.description && (
            <p className="mt-1 whitespace-pre-wrap text-sm text-secondary">{task.description}</p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => void handleRunManually()}
            disabled={isRunning}
            className="rounded-lg p-2 text-secondary transition-colors hover:bg-primary/10 hover:text-primary disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-secondary"
            title={runActionLabel}
            aria-label={runActionLabel}
          >
            {/* 运行中把 ▶ 换成转圈：光是禁用+变淡看不出「已经发出去了」，
                用户网络一卡就会接着点。 */}
            {isRunning ? (
              <LoadingIcon className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <PlayIcon className="h-4 w-4" />
            )}
          </button>
          <TaskToggle
            enabled={task.enabled}
            onToggle={() => void handleToggle()}
            title={i18nService.t(task.enabled ? 'scheduledTasksEnabled' : 'scheduledTasksDisabled')}
          />
          <span className="h-4 w-px bg-border" />
          <button
            type="button"
            onClick={handleEdit}
            className="rounded-lg p-2 text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
            title={i18nService.t('scheduledTasksEdit')}
          >
            <EditIcon className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => onRequestDelete(task.id, taskTitle)}
            className="rounded-lg p-2 text-secondary transition-colors hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-900/20"
            title={i18nService.t('scheduledTasksDelete')}
          >
            <TrashIcon className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Live running banner */}
      {showRunningBanner && runningAtMs && (
        <div className="flex items-center gap-2 rounded-lg border border-blue-500/20 bg-blue-500/[0.07] px-3 py-2 text-sm text-blue-600 dark:text-blue-400">
          <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none">
            <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" className="opacity-25" />
            <path d="M4 12a8 8 0 018-8" stroke="currentColor" strokeWidth="4" strokeLinecap="round" className="opacity-75" />
          </svg>
          {i18nService
            .t('scheduledTasksRunningFor')
            .replace('{duration}', formatElapsedDuration(nowMs - runningAtMs))}
        </div>
      )}

      {/* Queue banner (2026-11-16): the IM bot this task delivers to is busy with
          other runs; this task is due and waiting. Blue is running, indigo is
          waiting-in-line — the two banners never show together (queued means
          not running). */}
      {queueAhead !== null && (
        <div className="flex items-center gap-2 rounded-lg border border-indigo-500/20 bg-indigo-500/[0.07] px-3 py-2 text-sm text-indigo-600 dark:text-indigo-400">
          <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M4 6h16M4 12h10M4 18h10"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            />
          </svg>
          {queueAhead > 0
            ? i18nService.t('scheduledTasksQueuedDetail').replace('{count}', String(queueAhead))
            : i18nService.t('scheduledTasksQueuedDetailNext')}
        </div>
      )}

      {/* Model-unavailable warning: the saved model no longer resolves, so the
          next trigger will fail at the engine allowlist. Shown here (not only
          in the edit form) with a shortcut to edit the task. */}
      {modelUnavailable && (
        <div className="flex items-start gap-2 rounded-lg border border-yellow-500/20 bg-yellow-500/[0.06] px-3 py-2 text-sm text-yellow-700 dark:text-yellow-400">
          <ExclamationTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="min-w-0 flex-1">
            {i18nService.t('scheduledTasksModelUnavailableBanner')}
          </span>
          <button
            type="button"
            onClick={handleEdit}
            className="shrink-0 rounded-md px-2 py-0.5 text-xs font-medium text-yellow-700 transition-colors hover:bg-yellow-500/10 dark:text-yellow-400"
          >
            {i18nService.t('scheduledTasksEdit')}
          </button>
        </div>
      )}

      {/* Prompt */}
      <div className={sectionClass}>
        <h3 className={sectionTitleClass}>{i18nService.t('scheduledTasksPrompt')}</h3>
        <div className="whitespace-pre-wrap rounded-lg bg-surface-raised/40 p-3 text-sm leading-6 text-foreground">
          {promptText}
        </div>
      </div>

      {/* Configuration */}
      <div className={sectionClass}>
        <h3 className={sectionTitleClass}>{i18nService.t('scheduledTasksConfiguration')}</h3>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          <div>
            <div className={labelClass}>{i18nService.t('scheduledTasksSchedule')}</div>
            <div className={valueClass}>{formatScheduleLabel(task.schedule)}</div>
          </div>
          {taskModelLabel && (
            <div className="min-w-0">
              <div className={labelClass}>{i18nService.t('scheduledTasksDetailModel')}</div>
              <div className={`${valueClass} truncate`} title={taskModelLabel}>
                {taskModelLabel}
              </div>
              {modelUnavailable && (
                <p className="text-xs text-red-500 mt-1">
                  {i18nService.t('scheduledTasksFormValidationModelUnavailable')}
                </p>
              )}
            </div>
          )}
          <div className="min-w-0">
            <div className={labelClass}>{i18nService.t('scheduledTasksDetailNotify')}</div>
            <div className={`${valueClass} truncate`} title={deliveryLabel}>
              {deliveryLabel}
            </div>
          </div>
          {/* 会话键是引擎内部路由标识，只在历史遗留的短形态上才展示；
              对话/IM 来源的任务一律过滤（见 isEngineInternalSessionKey）。 */}
          {task.sessionKey && !isEngineInternalSessionKey(task.sessionKey) && (
            <div className="col-span-full">
              <div className={labelClass}>{i18nService.t('scheduledTasksSessionKey')}</div>
              <div
                className={`${valueClass} truncate font-mono text-xs text-secondary`}
                title={task.sessionKey}
              >
                {task.sessionKey}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Run status */}
      <div className={sectionClass}>
        <h3 className={sectionTitleClass}>{i18nService.t('scheduledTasksStatus')}</h3>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          <div>
            <div className={labelClass}>{i18nService.t('scheduledTasksLastRun')}</div>
            <div className={valueClass}>
              {lastStatus ? (
                <>
                  <span className={`font-medium ${lastRunStatusTones[lastStatus]}`}>
                    {i18nService.t(lastRunStatusLabelKeys[lastStatus])}
                  </span>
                  {task.state.lastRunAtMs && (
                    <span className="ml-1.5 text-xs text-secondary">
                      {formatDateTimeMinute(new Date(task.state.lastRunAtMs))}
                    </span>
                  )}
                </>
              ) : (
                <span className="text-secondary">{i18nService.t('scheduledTasksStatusNever')}</span>
              )}
            </div>
          </div>
          <div>
            <div className={labelClass}>{i18nService.t('scheduledTasksNextRun')}</div>
            <div className={valueClass}>
              {task.state.nextRunAtMs ? (
                <>
                  {formatDateTimeMinute(new Date(task.state.nextRunAtMs))}
                  {nextRunRelative && (
                    <span className="ml-1.5 text-xs text-secondary">{nextRunRelative}</span>
                  )}
                </>
              ) : (
                '–'
              )}
            </div>
          </div>
          <div>
            <div className={labelClass}>{i18nService.t('scheduledTasksLastDuration')}</div>
            <div className={valueClass}>{formatDuration(task.state.lastDurationMs)}</div>
          </div>
        </div>
        {showErrorDetailBanner && (
          <div className="mt-3 break-words rounded-lg border border-red-500/20 bg-red-500/[0.06] px-3 py-2 text-xs leading-5 text-red-600 dark:text-red-400">
            {friendlyLastError}
            {errorDetailBlock}
          </div>
        )}
        {skippedNotice && (
          <div className="mt-3 break-words rounded-lg border border-yellow-500/20 bg-yellow-500/[0.06] px-3 py-2 text-xs leading-5 text-yellow-700 dark:text-yellow-400">
            {skippedNotice}
          </div>
        )}
        {/* [2026-11-18] 触发条件脚本横幅：引擎 job.trigger 存在即显示。带 trigger
            的任务条件不满足时整轮跳过（不执行/不产出/run 记 skipped），而任务状态
            芯片仍显「成功」——用户只看到「任务成功但啥都没发生」。横幅给出成因
            与自救动作（移除），黄色系与「跳过」提示同族、不是报错红。 */}
        {task.hasTriggerScript && (
          <div className="mt-3 flex items-start justify-between gap-3 rounded-lg border border-yellow-500/20 bg-yellow-500/[0.06] px-3 py-2 text-xs leading-5 text-yellow-700 dark:text-yellow-400">
            <span className="min-w-0 break-words">
              {i18nService.t('scheduledTasksTriggerScriptNotice')}
            </span>
            <button
              type="button"
              onClick={() => void handleRemoveTriggerScript()}
              disabled={removingTriggerScript}
              className="shrink-0 rounded-md border border-yellow-500/30 px-2 py-1 text-xs font-medium text-yellow-700 transition-colors hover:bg-yellow-500/10 disabled:cursor-not-allowed disabled:opacity-50 dark:text-yellow-400"
            >
              {removingTriggerScript ? (
                <LoadingIcon className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                i18nService.t('scheduledTasksTriggerScriptRemove')
              )}
            </button>
          </div>
        )}
        {showConsecutiveWarning && (
          <div className="mt-2 rounded-lg border border-yellow-500/20 bg-yellow-500/[0.06] px-3 py-2 text-xs leading-5 text-yellow-700 dark:text-yellow-400">
            {/* [2026-11-16] ≥3 = 已进入 Auto 兜底（自动换模型重试中，6 次后自动关闭），
                换成该机制的文案并带 N/6 计数。
                [2026-11-20 用户反馈] 剩余次数为 0（已到 6 次）时「再失败 0 次将自动
                关闭任务」读不通，换不带计数的那句（任务已自动关闭）。
                [2026-11-24 用户反馈] 1-2 次档文案与 ≥3 档句式统一：同样以
                「再失败 X 次将…」预告后续机制（X = 距 Auto 兜底阈值 3 的差值）。
                [2026-11-25 用户反馈] 失败 1 次时「已连续失败 1 次」读不通，
                单数档换用不带「连续」的文案。 */}
            {(() => {
              const consecutiveErrors = task.state.consecutiveErrors;
              if (consecutiveErrors < AUTO_FALLBACK_ERROR_THRESHOLD) {
                return i18nService
                  .t(consecutiveErrors === 1
                    ? 'scheduledTasksConsecutiveErrorsHintSingle'
                    : 'scheduledTasksConsecutiveErrorsHint')
                  .split('{count}').join(String(consecutiveErrors))
                  .split('{remaining}').join(String(AUTO_FALLBACK_ERROR_THRESHOLD - consecutiveErrors));
              }
              const remaining = Math.max(
                0,
                AUTO_FALLBACK_MAX_CONSECUTIVE_ERRORS - consecutiveErrors,
              );
              return i18nService
                .t(remaining > 0 ? 'scheduledTasksAutoFallbackHint' : 'scheduledTasksAutoFallbackHintLast')
                // split/join 全替换：hint 文案里 {count}/{max} 各出现多次，单个
                // replace 只换第一处（2026-11-16 现场截图：黄条里漏 {count}/{max}）。
                .split('{count}').join(String(consecutiveErrors))
                .split('{max}').join(String(AUTO_FALLBACK_MAX_CONSECUTIVE_ERRORS))
                .split('{remaining}').join(String(remaining));
            })()}
          </div>
        )}
      </div>

      {/* Run history */}
      <div className={sectionClass}>
        <h3 className={sectionTitleClass}>{i18nService.t('scheduledTasksRunHistory')}</h3>
        <TaskRunHistory task={task} runs={runs} />
      </div>
    </div>
  );
};

export default TaskDetail;
