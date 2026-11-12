import { expect, test } from 'vitest';

import {
  extractOpenClawCronRunIdFromSessionKey,
  isOpenClawCronSessionKey,
  parseOpenClawCronSessionKey,
  resolveOpenClawCronRunHistoryKey,
} from './openclawCronSessionKey';

// 2026-11-09 b5cf3031 报障：run 行的 runId 在引擎台账自动轮恒缺席，弹窗切片
// 的一级锚定改从 sessionKey 的 run 段提取 —— 它与消息 metadata 里
// openclawCronRunSessionKey 的 run 段是同一个 UUID。
test('extractOpenClawCronRunIdFromSessionKey pulls the run segment, job keys return null', () => {
  expect(extractOpenClawCronRunIdFromSessionKey('agent:main:cron:job-a:run:33a69ee7'))
    .toBe('33a69ee7');
  expect(extractOpenClawCronRunIdFromSessionKey('cron:job-a')).toBeNull();
  expect(extractOpenClawCronRunIdFromSessionKey('agent:main:cron:job-a')).toBeNull();
  // 非 cron key 一律 null。
  expect(extractOpenClawCronRunIdFromSessionKey('agent:main:main')).toBeNull();
  expect(extractOpenClawCronRunIdFromSessionKey('')).toBeNull();
});

test('parseOpenClawCronSessionKey normalizes supported scheduled task session keys', () => {
  expect(parseOpenClawCronSessionKey('cron:daily-monitor')).toEqual({
    agentId: null,
    scheduledTaskId: 'daily-monitor',
    cacheKey: 'cron:daily-monitor',
  });
  expect(parseOpenClawCronSessionKey('agent:ops:cron:daily-monitor')).toEqual({
    agentId: 'ops',
    scheduledTaskId: 'daily-monitor',
    cacheKey: 'cron:daily-monitor',
  });
  expect(parseOpenClawCronSessionKey('agent:ops:cron:daily-monitor:run:run-1')).toEqual({
    agentId: 'ops',
    scheduledTaskId: 'daily-monitor',
    cacheKey: 'cron:daily-monitor',
  });
});

// 同一个 job 的 legacy 写法与 agent 写法必须落到同一个 cacheKey —— 它是「这个 job
// 的本地会话身份」。分开缓存会让同一个 job 长出两个本地会话，而 handleAgentEvent
// 的防串台闸（按 runId 解析 vs 按 sessionKey 解析）看到两个不同 sessionId 时会把
// 整轮流式事件逐条丢掉。2026-09-27 实测：cron:27822e75 与
// agent:main:cron:27822e75:run:xxx 各建了一个会话，当天丢弃 749 次。
test('parseOpenClawCronSessionKey gives one job a single cacheKey across key formats', () => {
  const legacy = parseOpenClawCronSessionKey('cron:daily-monitor');
  const agentBase = parseOpenClawCronSessionKey('agent:ops:cron:daily-monitor');
  const agentRun = parseOpenClawCronSessionKey('agent:ops:cron:daily-monitor:run:run-1');
  const otherAgent = parseOpenClawCronSessionKey('agent:other:cron:daily-monitor');

  expect(legacy?.cacheKey).toBe('cron:daily-monitor');
  expect(agentBase?.cacheKey).toBe(legacy?.cacheKey);
  expect(agentRun?.cacheKey).toBe(legacy?.cacheKey);
  expect(otherAgent?.cacheKey).toBe(legacy?.cacheKey);

  // agentId / runId 仍然各自保留，只是不参与 cacheKey。
  expect(legacy?.agentId).toBeNull();
  expect(agentBase?.agentId).toBe('ops');
  expect(otherAgent?.agentId).toBe('other');

  // 不同 job 之间不合并。
  expect(parseOpenClawCronSessionKey('cron:other-job')?.cacheKey).toBe('cron:other-job');
});

test('parseOpenClawCronSessionKey rejects non-cron and malformed keys', () => {
  const invalidKeys = [
    '',
    'cron:',
    'agent:ops:cron:',
    'agent:ops:slack:cron:daily-monitor:run:run-1',
    'agent:ops:lobsterai:session-1',
  ];

  invalidKeys.forEach((sessionKey) => {
    expect(parseOpenClawCronSessionKey(sessionKey)).toBeNull();
    expect(isOpenClawCronSessionKey(sessionKey)).toBe(false);
  });
});

// 2026-11-09 e3f78708 定案：run 级 key 的显式 run 段必须优先于 chat.history
// 返回的 sessionId —— gateway 对 base alias 的解析会漂到同 job 下的别的轮
// （实测整个 job 每轮都拿到同一个僵死 run sessionId），一旦让它覆盖显式
// run 段，每轮算出同一个 runHistoryKey，跨轮对账把本地库大面积写花。
test('resolveOpenClawCronRunHistoryKey prefers the explicit run segment over history sessionId', () => {
  const runKey = 'agent:main:cron:job-a:run:run-this-round';
  // history.sessionId 指向别的轮（僵死轮）—— 必须被显式 run 段否决。
  expect(resolveOpenClawCronRunHistoryKey(runKey, 'stale-run-id'))
    .toBe('cron:job-a:run:run-this-round');
  expect(resolveOpenClawCronRunHistoryKey(runKey, undefined))
    .toBe('cron:job-a:run:run-this-round');
});

test('resolveOpenClawCronRunHistoryKey falls back to history sessionId for job-level keys', () => {
  // job 级 key（无 run 段）才是 historySessionId 兜底的原设计场景：
  // base alias 推进后游标跟着新 sessionId 走，不丢记录。
  expect(resolveOpenClawCronRunHistoryKey('agent:main:cron:job-a', 'sess-1'))
    .toBe('cron:job-a:run:sess-1');
  expect(resolveOpenClawCronRunHistoryKey('cron:job-a', ''))
    .toBeNull();
});
