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

const isTerminalStage = (stage: CoworkActivityTimelineEntry['stage']): boolean => (
  stage === CoworkActivityStage.Completed || stage === CoworkActivityStage.Failed
);

/**
 * 本轮的状态行：**只有这一个位置**（本轮末尾，进行中时 sticky 贴底），本轮
 * 进行到哪个阶段都显示在这里 —— 准备阶段不再例外。
 *
 * 曾经准备阶段的行渲染在本轮顶部、只有执行阶段才落到这条底部状态行上。但
 * 「准备阶段」正是最需要反馈的时候：点输入框上方错误条的「重试」要先重连、
 * 要重新准备请求，这段时间对话内容都还没发出去。那行显示在本轮顶部 —— 长
 * 对话滚到底时它在视口外，用户点完重试看到的是错误条消失、底下空无一物，
 * 分不清点上没点上（2026-09-28 用户实证：「点击这块重试的时候，底下少个
 * 加载中的状态」）。现在准备阶段也在这条底部状态行上现身，扫光与秒数从点下
 * 重试那一刻就开始走。
 *
 * 只是「摆在哪」变了，状态本身没变：时间线、阶段判定（终态 / 失败行 / 正文
 * 产出）与收尾方式全部沿用原样，常规一轮（发消息 → 准备 → 执行 → 完成或失败）
 * 的节奏与判据不受影响；历史轮不传时间线，照旧不显示。
 */
const RuntimeActivityTimeline: React.FC<{
  entries: CoworkActivityTimelineEntry[];
  messages: CoworkMessage[];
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

  const failedSubagents = subagents.filter(subagent => (
    subagent.status === 'error' && subagent.createdAt >= runStartedAt
  ));
  // 未完成时显示**本轮从开始到现在**的总时长，不是「停留在当前阶段的时长」。
  //
  // 原来未完成走 `now - latestEntry.timestamp`：每来一个新的阶段事件就归零重算。
  // 可流式吐字**不推**阶段事件，于是一轮里只要模型在连续生成，这个数字就只涨不
  // 归零。2026-09-28 用户对着「模型仍在响应，请耐心等待... 2m 1s」问「这块很慢
  // 大概一分多钟」，又怀疑「人家返回了，结果我们一直保持了一个状态？」—— 那个
  // 2m1s 既不是本轮总时长（那一轮实际跑了 4 分钟，10 次工具循环），也不是真的卡
  // 了 2 分钟，只是「当前阶段」的停留时长，语义和用户的直觉对不上，反而把人引向
  // 「是不是卡住了」。
  //
  // 总时长只增不减，配上状态文案（已取回 N 项结果，正在组织回答…）才答得出
  // 「这轮到底跑到哪了」。完成态仍然用终态事件时间减去起点，**不要在完成态改用它
  // 的 now**：完成时上面那个 interval 已经停了，now 会冻在最后一次 tick 上，不再
  // 等于终态时刻（历史轮就是这么拿到「已完成 · Xs」的）。
  const durationMs = isFinished
    ? Math.max(0, latestEntry.timestamp - runStartedAt)
    : Math.max(0, now - runStartedAt);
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
        isActive ? 'sticky bottom-0 z-10 bg-background' : ''
      }`}
      data-runtime-activity-timeline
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
