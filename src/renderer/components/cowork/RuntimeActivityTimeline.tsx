import React, { useEffect, useState } from 'react';

import {
  CoworkActivityStage,
  type CoworkActivityTimelineEntry,
} from '../../../shared/cowork/constants';
import { i18nService } from '../../services/i18n';
import type { CoworkMessage, SubagentSessionSummary } from '../../types/cowork';
import LoadingIcon from '../icons/LoadingIcon';
import {
  getActivityStageStatusText,
  getStreamingActivityStatusText,
  hasText,
} from './messageDisplayUtils';

const MODEL_RESPONSE_WAITING_HINT_DELAY_MS = 30_000;

const isTerminalStage = (stage: CoworkActivityTimelineEntry['stage']): boolean => (
  stage === CoworkActivityStage.Completed || stage === CoworkActivityStage.Failed
);

/**
 * 本轮的状态行：**只有这一个位置**（本轮末尾，随消息内容滚动），本轮
 * 进行到哪个阶段都显示在这里 —— 准备阶段不再例外。
 *
 * 曾经准备阶段的行渲染在本轮顶部、只有执行阶段才落到这条底部状态行上。但
 * 「准备阶段」正是最需要反馈的时候：点输入框上方错误条的「重试」要先重连、
 * 要重新准备请求，这段时间对话内容都还没发出去。那行显示在本轮顶部 —— 长
 * 对话滚到底时它在视口外，用户点完重试看到的是错误条消失、底下空无一物，
 * 分不清点上没点上（2026-09-28 用户实证：「点击这块重试的时候，底下少个
 * 加载中的状态」）。现在准备阶段也在这条底部状态行上现身，扫光从点下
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
  /**
   * 上游抄来的语义状态行（2026-11-09 26fb00b5d）：调用方从消息流算出的
   * 「正在读取文件 / 正在写入文件 / 等待子 Agent 完成」等细粒度文案。此前它
   * 只挂在 PendingActivityStatus 上，而那条分支只在 activityTimeline 为空时
   * 渲染——工具一跑 timeline 必非空，语义状态行永远轮不到（真机 11-09 实证：
   * 埋点 label 已算出但界面只有旧阶段文案）。这里接进真正在用的状态行：
   * 活跃流式段优先用它，回退旧 getStreamingActivityStatusText。
   */
  streamStatusLabel?: string | null;
  /**
   * 这一轮**失败之后又被跑起来了**：定时任务撞错（模型不可用 / 上游 403）时，
   * 主进程会换一个模型把任务重新跑一遍（见 main.ts 的 handleCronModelUnavailableFailure），
   * 引擎随即广播新一轮的 cron started —— 会话回到「执行中」，可活动时间线还停在
   * 上一条 Failed 上（定时任务的轮次不走 cowork 的活动事件通道，`setActivity` 的
   * 「上一轮已终态」守卫也不会放新条目进来）。
   *
   * 不认这个信号的话，重试那几分钟里用户看到的是「明明在加载、底下却写着
   * 任务执行失败」，以为又挂了一次（2026-10-13 用户实证截图：定时任务「娱乐新闻」
   * 失败后自动换模型重跑，底部一直挂着 ⊗ 任务执行失败）。
   *
   * 判据由调用方算（会话处于 running + 本方时间线末条是 Failed），组件只负责呈现。
   */
  retrying?: boolean;
}> = ({
  entries,
  messages,
  subagents = [],
  suppressFailure = false,
  retrying = false,
  streamStatusLabel = null,
}) => {
  const [showLongWaitHint, setShowLongWaitHint] = useState(false);
  const latestEntry = entries[entries.length - 1];
  const isFinished = latestEntry ? isTerminalStage(latestEntry.stage) : false;

  useEffect(() => {
    setShowLongWaitHint(false);
    if (!latestEntry || isFinished) return undefined;
    const timeoutId = window.setTimeout(
      () => setShowLongWaitHint(true),
      MODEL_RESPONSE_WAITING_HINT_DELAY_MS,
    );
    return () => window.clearTimeout(timeoutId);
  }, [isFinished, latestEntry]);

  if (!latestEntry) return null;

  const runStartedAt = entries[0]?.timestamp ?? latestEntry.timestamp;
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
  // 「失败之后又被跑起来了」：终态是 Failed，但会话在跑（见 retrying 的说明）。
  // 只认这一种组合 —— 末条不是 Failed 时这一轮本来就有自己的进行中/已完成状态，
  // 不由这里改写。
  const isRetrying = retrying
    && latestEntry.stage === CoworkActivityStage.Failed
    && runningSubagents.length === 0;
  // 公共重试状态（2026-11-06）：主进程在自愈排定的那一刻广播了 Retrying stage
  //（同模型重试退避 / 限流分钟级等待 / 换模型重发 / 定时任务自愈挂起窗口）。这
  // 条**不是**「失败后又被跑起来」的推断 —— 是主进程权威宣布的「正在重试中」，
  // 会话还在 running、失败终态还没落。终态（Completed/Failed）一到本条自然被
  // 覆盖，不需要清除。
  const isStageRetrying = latestEntry.stage === CoworkActivityStage.Retrying;
  const showRetrying = (isRetrying || isStageRetrying) && runningSubagents.length === 0;
  const statusText = runningSubagents.length > 0
    ? i18nService.t(
        runningSubagents.length === 1
          ? 'coworkActivitySubagentBackgroundRunning'
          : 'coworkActivitySubagentsBackgroundRunning',
      ).replace('{count}', String(runningSubagents.length))
    : failedSubagents.length > 0 && !isFinished
      ? i18nService.t('coworkActivitySubagentFailedContinuing')
      : showRetrying
        ? i18nService.t('coworkActivityRetrying')
        : isFinished
          ? getActivityStageStatusText(latestEntry.stage) ?? ''
          // 活跃流式段：优先上游语义状态行（正在读取文件/等待子 Agent…），
          // 没算出来再回退旧的阶段级文案。子代理/失败/重试档位在它前面，
          // 不被覆盖。
          : streamStatusLabel
            ?? getStreamingActivityStatusText(messages, false, showLongWaitHint, latestEntry.stage);
  const isFailed = !showRetrying
    && latestEntry.stage === CoworkActivityStage.Failed
    && runningSubagents.length === 0;
  const isCompleted = latestEntry.stage === CoworkActivityStage.Completed;
  // 重试也是「进行中」：这一行照进行中的规矩来 —— 对读屏播报。
  // （原先还要「贴着视口底部」，2026-10-13 用户要求去掉，见下面 className 的注释。）
  const isActive = !isFinished || runningSubagents.length > 0 || showRetrying;

  return (
    // 不再贴视口底部（2026-10-13）：原先进行中时挂 `sticky bottom-0 z-10` 加一层
    // 不透明底色，这行会浮在会话正文之上 —— 用户在正文里滚动时它压着内容不动，
    // 看着像错位（与 ThinkingBlock 去掉限高内滚是同一类问题）。现在跟其它块一样
    // 随整条会话自然排布。role/aria-live 照旧：读屏播报与「是否悬浮」无关。
    <div
      className="flex min-h-7 items-center gap-2 py-1 pl-1"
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
      ) : showRetrying ? (
        // 失败之后又在跑的这段窗口（含主进程广播的 Retrying stage）：换成转圈，
        // 别让「加载中」和红叉同时挂在屏幕上（用户 2026-10-13 的原话：「不然加载
        // 中显示报错，以为出错了」）。
        <LoadingIcon className="h-4 w-4 shrink-0 animate-spin text-secondary" aria-hidden="true" />
      ) : isActive ? (
        // 进行中必须有动效。这个蓝点 2026-09-22（342a0fa8f）被隐藏过：那时只有执行
        // 阶段落到这条行上，而执行阶段模型正在流式输出、别处已经有动效，底部再挂
        // 一个显得重复。前提后来变了 —— 准备阶段也走这条行（2026-09-28），子 Agent
        // 在后台接力时主会话更是**完全没有流式输出**，整屏只剩一句灰字、没有任何
        // 在动的东西，用户以为连接断了（2026-10-22 测试反馈：「没有加载中的状态，
        // 结果后来完成了…别人家用户以为断开了」）。故恢复，沿用原实现与现成的
        // `activity-indicator-dot` 呼吸动画；「失败后重试」继续用转圈，两档语义不同。
        <span
          className="activity-indicator-dot ml-1 h-2 w-2 shrink-0 rounded-full bg-primary"
          aria-hidden="true"
        />
      ) : (
        <i
          className={`iconfont icon-NW_icon_duigou shrink-0 text-[16px] ${
            isCompleted ? 'text-green-600 dark:text-green-400' : 'text-muted'
          }`}
          style={{ lineHeight: 1 }}
          aria-hidden="true"
        />
      )}
      <span className="min-w-0 flex-1 truncate text-[15px] text-[#868686]">
        {statusText}
      </span>
    </div>
  );
};

export default RuntimeActivityTimeline;
