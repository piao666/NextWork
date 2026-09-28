import { expect, test } from 'vitest';

import {
  isOpenClawCronSessionKey,
  parseOpenClawCronSessionKey,
} from './openclawCronSessionKey';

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
