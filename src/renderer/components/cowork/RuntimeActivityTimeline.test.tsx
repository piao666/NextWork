import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import {
  CoworkActivityStage,
  type CoworkActivityTimelineEntry,
} from '../../../shared/cowork/constants';
import RuntimeActivityTimeline from './RuntimeActivityTimeline';

const expectInFlowStatus = (html: string) => {
  const containerClassName = html.match(/^<div class="([^"]*)"/)?.[1];
  expect(containerClassName).toBeDefined();
  expect(containerClassName).not.toMatch(/\b(?:sticky|fixed|absolute)\b/);
  expect(html).toContain('role="status"');
  expect(html).toContain('aria-live="polite"');
};

test.each(Object.values(CoworkActivityStage).filter(stage => (
  stage !== CoworkActivityStage.Completed && stage !== CoworkActivityStage.Failed
)))('keeps the active %s status in the message flow when scrolling', (stage) => {
  const html = renderToStaticMarkup(React.createElement(RuntimeActivityTimeline, {
    entries: [{
      sessionId: 'session-1',
      runId: 'run-1',
      stage,
      timestamp: 100,
    }],
    messages: [],
  }));

  expectInFlowStatus(html);
});

test('renders a truthful current runtime stage without elapsed time', () => {
  const entries: CoworkActivityTimelineEntry[] = [{
    sessionId: 'session-1',
    runId: 'run-1',
    stage: CoworkActivityStage.WaitingForModel,
    timestamp: Date.now() - 5_000,
  }];

  const html = renderToStaticMarkup(React.createElement(RuntimeActivityTimeline, {
    entries,
    messages: [],
  }));

  expect(html).toContain('正在等待模型响应');
  expect(html).toContain('text-[15px] text-[#868686]');
  expect(html).not.toContain('shimmer-text');
  expect(html).not.toContain('5s');
  expect(html).not.toContain('tabular-nums');
  expect(html).toContain('data-runtime-activity-timeline="true"');
});

test('shows only the current preparation stage instead of stacking completed stages', () => {
  const entries: CoworkActivityTimelineEntry[] = [{
    sessionId: 'session-1',
    runId: 'run-1',
    stage: CoworkActivityStage.ConnectingService,
    timestamp: 100,
    endedAt: 200,
  }, {
    sessionId: 'session-1',
    runId: 'run-1',
    stage: CoworkActivityStage.WaitingForModel,
    timestamp: Date.now() - 1_000,
  }];

  const html = renderToStaticMarkup(React.createElement(RuntimeActivityTimeline, {
    entries,
    messages: [],
  }));

  expect(html).toContain('正在等待模型响应');
  expect(html).not.toContain('AI 服务已连接');
});

test('removes the transient tracker once the final result is available', () => {
  const entries: CoworkActivityTimelineEntry[] = [{
    sessionId: 'session-1',
    runId: 'run-1',
    stage: CoworkActivityStage.ConnectingService,
    timestamp: 100,
    endedAt: 200,
  }, {
    sessionId: 'session-1',
    runId: 'run-1',
    stage: CoworkActivityStage.Completed,
    timestamp: 2_100,
  }];

  const html = renderToStaticMarkup(React.createElement(RuntimeActivityTimeline, {
    entries,
    messages: [],
  }));

  expect(html).toBe('');
  expect(html).not.toContain('AI 服务已连接');
});

test('maps running subagents to the bottom execution status', () => {
  const entries: CoworkActivityTimelineEntry[] = [{
    sessionId: 'session-1',
    runId: 'run-1',
    stage: CoworkActivityStage.Completed,
    timestamp: 2_100,
  }];

  const html = renderToStaticMarkup(React.createElement(RuntimeActivityTimeline, {
    entries,
    messages: [],
    subagents: [{
      id: 'child-1',
      agentId: 'researcher',
      task: 'Research',
      label: null,
      sessionKey: 'agent:researcher:subagent:child-1',
      parentSessionId: 'session-1',
      status: 'running',
      createdAt: 1_000,
      endedAt: null,
    }],
  }));

  expect(html).toContain('1 个子 Agent 正在后台执行');
  expect(html).not.toContain('任务已完成');
  expect(html).not.toContain('tabular-nums');
  expectInFlowStatus(html);
});

test('shows a retrying status instead of the failure row while a failed run is being re-run', () => {
  const entries: CoworkActivityTimelineEntry[] = [{
    sessionId: 'session-1',
    runId: 'run-1',
    stage: CoworkActivityStage.Failed,
    timestamp: Date.now() - 10_000,
  }];

  const html = renderToStaticMarkup(React.createElement(RuntimeActivityTimeline, {
    entries,
    messages: [],
    retrying: true,
  }));

  // 用户在重试窗口里看到的必须是「正在重试」，不能还是那条 ⊗ 任务执行失败
  //（2026-10-13 用户实证：加载中显示报错，以为又出错了）。
  expect(html).toContain('正在重试…');
  expect(html).not.toContain('任务执行失败');
  expect(html).not.toContain('icon-ico_error');
  expect(html).toContain('animate-spin');
  // 重试也是进行中：这一行照进行中的规矩报读屏。
  // 不再吸附视口底部 —— 2026-10-13 用户要求去掉（它浮在正文之上，用户滚正文时
  // 看着像错位），改成随整条会话自然排布，所以这里反过来钉住「没有吸附」。
  expectInFlowStatus(html);
});

test('keeps the failure row when nothing is being re-run', () => {
  const entries: CoworkActivityTimelineEntry[] = [{
    sessionId: 'session-1',
    runId: 'run-1',
    stage: CoworkActivityStage.Failed,
    timestamp: Date.now() - 10_000,
  }];

  const html = renderToStaticMarkup(React.createElement(RuntimeActivityTimeline, {
    entries,
    messages: [],
  }));

  expect(html).toContain('任务执行失败');
  expect(html).toContain('icon-ico_error');
  expect(html).not.toContain('正在重试…');
  expect(html).not.toContain('animate-spin');
});

test('ignores the retrying flag once the timeline is no longer on a failure', () => {
  const entries: CoworkActivityTimelineEntry[] = [{
    sessionId: 'session-1',
    runId: 'run-1',
    stage: CoworkActivityStage.WaitingForModel,
    timestamp: Date.now() - 1_000,
  }];

  const html = renderToStaticMarkup(React.createElement(RuntimeActivityTimeline, {
    entries,
    messages: [],
    retrying: true,
  }));

  // 末条是进行中的阶段时，这一轮本来就有自己的状态，不由重试标记改写。
  expect(html).toContain('正在等待模型响应');
  expect(html).not.toContain('正在重试…');
});

test('shows the retrying status from the Retrying stage itself (2026-11-06 公共重试状态)', () => {
  // 主进程在自愈排定的那一刻广播 Retrying（同模型重试退避 / 限流分钟级等待 /
  // 换模型重发 / 定时任务自愈挂起窗口）——组件不需要 retrying prop 也不需要末条
  // Failed，stage 本身就是「正在重试中」的权威信号（诊断包 307a8485 闪烁定案）。
  const entries: CoworkActivityTimelineEntry[] = [{
    sessionId: 'session-1',
    runId: 'run-1',
    stage: CoworkActivityStage.Retrying,
    timestamp: Date.now() - 2_000,
  }];

  const html = renderToStaticMarkup(React.createElement(RuntimeActivityTimeline, {
    entries,
    messages: [],
  }));

  expect(html).toContain('正在重试…');
  expect(html).toContain('animate-spin');
  expect(html).not.toContain('icon-ico_error');
  expect(html).not.toContain('任务执行失败');
  // 进行中：对读屏播报、不吸附视口底部。
  expectInFlowStatus(html);
});

test('the Retrying stage also wins when the turn already produced some output', () => {
  // 重试窗口里本轮可能已有部分正文 —— 状态行仍应说「正在重试」（与 Failed 行
  // 的 hasAssistantOutput 收行语义不同：重试还没终态，谈不上收掉）。
  const entries: CoworkActivityTimelineEntry[] = [{
    sessionId: 'session-1',
    runId: 'run-1',
    stage: CoworkActivityStage.Retrying,
    timestamp: Date.now() - 1_000,
  }];

  const html = renderToStaticMarkup(React.createElement(RuntimeActivityTimeline, {
    entries,
    messages: [{
      id: 'm-1',
      type: 'assistant',
      content: '部分产出',
      timestamp: 100,
    }],
  }));

  expect(html).toContain('正在重试…');
  expect(html).toContain('animate-spin');
});


test('prefers the upstream semantic streamStatusLabel over the stage-level text while active', () => {
  // 2026-11-09：上游语义状态行（正在读取文件…）接进真正在用的这条状态行。
  // 此前只挂 PendingActivityStatus（timeline 为空才渲染，工具轮永远轮不到），
  // 真机埋点 label 已算出但界面只显示旧阶段文案 —— 本用例锁定接线。
  const entries: CoworkActivityTimelineEntry[] = [{
    sessionId: 'session-1',
    runId: 'run-1',
    stage: CoworkActivityStage.ProcessingToolResult,
    timestamp: Date.now() - 1_000,
  }];

  const html = renderToStaticMarkup(React.createElement(RuntimeActivityTimeline, {
    entries,
    messages: [{
      id: 'm-1',
      type: 'tool_use',
      content: 'Using tool: read',
      timestamp: 100,
      metadata: { toolName: 'read', toolUseId: 'call-1' },
    }],
    streamStatusLabel: '正在读取文件',
  }));

  expect(html).toContain('正在读取文件');
  expect(html).toContain('data-runtime-activity-timeline="true"');
  expectInFlowStatus(html);
});

test('keeps the retrying text when streamStatusLabel is also present', () => {
  // 子代理/失败/重试档位优先级在语义状态行之前，不被覆盖。
  const entries: CoworkActivityTimelineEntry[] = [{
    sessionId: 'session-1',
    runId: 'run-1',
    stage: CoworkActivityStage.Retrying,
    timestamp: Date.now() - 1_000,
  }];

  const html = renderToStaticMarkup(React.createElement(RuntimeActivityTimeline, {
    entries,
    messages: [],
    streamStatusLabel: '正在读取文件',
  }));

  expect(html).toContain('正在重试…');
  expect(html).not.toContain('正在读取文件');
});
