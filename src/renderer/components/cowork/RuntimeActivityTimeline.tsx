import React, { useEffect, useState } from 'react';

import {
  CoworkActivityStage,
  type CoworkActivityTimelineEntry,
} from '../../../shared/cowork/constants';
import { i18nService } from '../../services/i18n';
import type { CoworkMessage, SubagentSessionSummary } from '../../types/cowork';
import {
  formatElapsedDuration,
  getActivityStageStatusText,
  getStreamingActivityStatusText,
  hasText,
} from './messageDisplayUtils';

const MODEL_RESPONSE_WAITING_HINT_DELAY_MS = 30_000;

export const RuntimeActivityPlacement = {
  Preparation: 'preparation',
  Execution: 'execution',
} as const;
export type RuntimeActivityPlacement = (
  typeof RuntimeActivityPlacement[keyof typeof RuntimeActivityPlacement]
);

const PREPARATION_STAGES = new Set<CoworkActivityTimelineEntry['stage']>([
  CoworkActivityStage.PreparingRequest,
  CoworkActivityStage.ConnectingService,
  CoworkActivityStage.PreparingSession,
  CoworkActivityStage.BuildingContext,
  CoworkActivityStage.SendingRequest,
  CoworkActivityStage.WaitingForModel,
]);

const isTerminalStage = (stage: CoworkActivityTimelineEntry['stage']): boolean => (
  stage === CoworkActivityStage.Completed || stage === CoworkActivityStage.Failed
);

const RuntimeActivityTimeline: React.FC<{
  entries: CoworkActivityTimelineEntry[];
  messages: CoworkMessage[];
  placement?: RuntimeActivityPlacement;
  subagents?: SubagentSessionSummary[];
  /**
   * 这轮的失败已经由输入框上方的错误条接管（错误文案 + 技术详情 + 重试都在
   * 那里）。此时「任务执行失败」这行不再重复占位 —— 与「跑成功后不再留着
   * 状态行」同一个道理。没有错误条承接（比如用户已经点过重试、错误被收掉）
   * 时照常显示，免得失败彻底没痕迹。
   */
  suppressFailure?: boolean;
}> = ({
  entries,
  messages,
  placement = RuntimeActivityPlacement.Execution,
  subagents = [],
  suppressFailure = false,
}) => {
  const [now, setNow] = useState(() => Date.now());
  const [showLongWaitHint, setShowLongWaitHint] = useState(false);
  const latestEntry = entries[entries.length - 1];
  const isFinished = latestEntry ? isTerminalStage(latestEntry.stage) : false;

  useEffect(() => {
    if (!latestEntry || isFinished) return undefined;
    setNow(Date.now());
    const intervalId = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(intervalId);
  }, [isFinished, latestEntry]);

  useEffect(() => {
    setShowLongWaitHint(false);
    if (!latestEntry || isFinished) return undefined;
    const timeoutId = window.setTimeout(
      () => setShowLongWaitHint(true),
      MODEL_RESPONSE_WAITING_HINT_DELAY_MS,
    );
    return () => window.clearTimeout(timeoutId);
  }, [isFinished, latestEntry]);

  const runStartedAt = entries[0]?.timestamp ?? latestEntry?.timestamp ?? now;

  if (!latestEntry) return null;

  const isPreparation = PREPARATION_STAGES.has(latestEntry.stage);
  const runningSubagents = subagents.filter(subagent => subagent.status === 'running');
  // 本轮已经吐出了正文：失败行不再占位。
  //
  // 用户看到的是「东西出来了」+ 底下紧跟一句「任务执行失败」—— 既不像成功也不像
  // 失败，只会让人以为这一趟白跑了（2026-09-25 实机反馈：定时任务撞限流，正文照常
  // 产出，底部却挂着失败）。正文留下，模型名由这一轮的 meta 行承担，用户的原话是
  // 「只要显示对应的模型就行」。
  //
  // 只认真正的正文：思考/评论类消息不算产出（它们本来就随折叠组走），空内容也不算
  // —— 否则「只有思考没有正文」的失败轮会被误判成跑成功，失败彻底没痕迹。
  const hasAssistantOutput = messages.some(message => (
    message.type === 'assistant'
    && !message.metadata?.isThinking
    && !message.metadata?.isCommentary
    && hasText(message.content)
  ));
  // The tracker is transient. Once the run succeeds, the final assistant
  // answer is the only result shown to the user.
  if (latestEntry.stage === CoworkActivityStage.Completed && runningSubagents.length === 0) {
    return null;
  }
  // 失败行同理：错误条已经在输入框上方把这件事说清楚了，这里不再重复一行
  // 「任务执行失败」；本轮有正文产出时同样收掉（理由见 hasAssistantOutput）。
  // 后台还有子 agent 在跑时不收，那条状态另有信息量。
  if (
    (suppressFailure || hasAssistantOutput)
    && latestEntry.stage === CoworkActivityStage.Failed
    && runningSubagents.length === 0
  ) {
    return null;
  }
  if (
    placement === RuntimeActivityPlacement.Preparation
      ? !isPreparation
      : isPreparation && runningSubagents.length === 0
  ) {
    return null;
  }

  const failedSubagents = subagents.filter(subagent => (
    subagent.status === 'error' && subagent.createdAt >= runStartedAt
  ));
  const durationMs = isFinished
    ? Math.max(0, latestEntry.timestamp - runStartedAt)
    : Math.max(0, now - latestEntry.timestamp);
  const displayDurationMs = runningSubagents.length > 0
    ? Math.max(0, now - Math.min(...runningSubagents.map(subagent => subagent.createdAt)))
    : durationMs;
  const statusText = runningSubagents.length > 0
    ? i18nService.t(
        runningSubagents.length === 1
          ? 'coworkActivitySubagentBackgroundRunning'
          : 'coworkActivitySubagentsBackgroundRunning',
      ).replace('{count}', String(runningSubagents.length))
    : failedSubagents.length > 0 && !isFinished
      ? i18nService.t('coworkActivitySubagentFailedContinuing')
      : isFinished
        ? getActivityStageStatusText(latestEntry.stage) ?? ''
        : getStreamingActivityStatusText(messages, false, showLongWaitHint, latestEntry.stage);
  const isFailed = latestEntry.stage === CoworkActivityStage.Failed && runningSubagents.length === 0;
  const isCompleted = latestEntry.stage === CoworkActivityStage.Completed;
  const isActive = !isFinished || runningSubagents.length > 0;

  return (
    <div
      className={`flex min-h-7 items-center gap-2 py-1 pl-1 ${
        placement === RuntimeActivityPlacement.Execution && isActive
          ? 'sticky bottom-0 z-10 bg-background'
          : ''
      }`}
      data-runtime-activity-timeline
      data-runtime-activity-placement={placement}
      role={isActive ? 'status' : undefined}
      aria-live={isActive ? 'polite' : undefined}
    >
      {isFailed ? (
        <i
          className="iconfont icon-ico_error shrink-0 text-[16px] text-red-500"
          style={{ lineHeight: 1 }}
          aria-hidden="true"
        />
      ) : isActive ? (
        // 进行中的蓝点已隐藏，原实现留档备查。
        // <span className="activity-indicator-dot ml-1 h-2 w-2 shrink-0 rounded-full bg-primary" aria-hidden="true" />
        null
      ) : (
        <i
          className={`iconfont icon-NW_icon_duigou shrink-0 text-[16px] ${
            isCompleted ? 'text-green-600 dark:text-green-400' : 'text-muted'
          }`}
          style={{ lineHeight: 1 }}
          aria-hidden="true"
        />
      )}
      {/* 进行中的状态文案走扫光（思考中／执行中／生成中／整理上下文…），
          跑完或失败就落回静态灰：扫光只表示「还在动」。 */}
      <span className={`min-w-0 flex-1 truncate text-sm ${isActive ? 'shimmer-text' : 'text-muted'}`}>
        {statusText}
      </span>
      {(displayDurationMs >= 1_000 || isFinished) && (
        <span className="shrink-0 text-xs tabular-nums text-muted">
          {formatElapsedDuration(displayDurationMs)}
        </span>
      )}
    </div>
  );
};

export default RuntimeActivityTimeline;
