import { describe, expect, test } from 'vitest';

import {
  collectLocalOnlyTailEntries,
  findTailAlignment,
  isCronPromptCoveredBy,
  isCronRunPromptEntryFor,
  mergePendingScheduledTaskRunEntries,
  PENDING_SCHEDULED_TASK_RUN_FLAG,
  type ReconciledConversationEntry,
} from './openclawConversationReconciliation';

const pendingEntry = (text: string): ReconciledConversationEntry => ({
  role: 'user',
  text,
  metadata: { [PENDING_SCHEDULED_TASK_RUN_FLAG]: true },
});

const userEntry = (text: string): ReconciledConversationEntry => ({ role: 'user', text });

const assistantEntry = (text: string): ReconciledConversationEntry => ({ role: 'assistant', text });

/** 引擎回灌条：路由前缀 + 时间块 + 无人值守前言。 */
const cronWrapped = (prompt: string): string => [
  `[cron:180f5cd6 你好] ${prompt}`,
  '',
  'Current time: Thursday, November 5th, 2026 — 17:00 (Asia/Shanghai)',
  '',
  '你在无人值守模式下运行…',
].join('\n');

describe('isCronRunPromptEntryFor', () => {
  test('只认带 [cron:…] 前缀的权威条', () => {
    expect(isCronRunPromptEntryFor(cronWrapped('你好'), '你好')).toBe(true);
    expect(isCronRunPromptEntryFor('你好', '你好')).toBe(false);
  });

  test('前缀之外还要求正文真的覆盖提示词', () => {
    expect(isCronRunPromptEntryFor('[cron:1 别的任务] 别的内容', '你好')).toBe(false);
  });

  test('提示词是权威条正文的前缀但被截断在词中间时不算覆盖', () => {
    expect(isCronPromptCoveredBy('[cron:1 x] 你好呀', '你好')).toBe(false);
    expect(isCronPromptCoveredBy('[cron:1 x] 你好\n后续', '你好')).toBe(true);
  });
});

describe('mergePendingScheduledTaskRunEntries', () => {
  /**
   * 2026-11-05 实机回归：任务提示词「你好」与两小时前用户手打的「你好」一字不差。
   * 旧判据按「role+text 已在权威里」认为 pending 条已存在，顺手把它丢掉，紧接着的
   * full replace 就把钉钉私聊里刚露出来的任务消息整条抹掉了。
   */
  test('权威里有同文普通消息时，pending 条仍然保留', () => {
    const authoritative = [
      userEntry('你好'),
      assistantEntry('在的，有什么可以帮你？'),
      userEntry(cronWrapped('你好')),
      assistantEntry('晚上好。这个时段适合处理收尾类的事情。'),
    ];
    const local = [
      userEntry('你好'),
      assistantEntry('在的，有什么可以帮你？'),
      pendingEntry('你好'),
      assistantEntry('晚上好。这个时段适合处理收尾类的事情。'),
    ];

    const merged = mergePendingScheduledTaskRunEntries(authoritative, local);
    const taskIndexes = merged
      .map((entry, index) => (entry.text === '你好' ? index : -1))
      .filter((index) => index >= 0);

    // 历史那条 + 本轮任务条，两条各归各位。
    expect(taskIndexes).toHaveLength(2);
    expect(merged.filter((entry) => entry.metadata?.[PENDING_SCHEDULED_TASK_RUN_FLAG])).toHaveLength(1);
    // 任务条排在最后一条 assistant 之前（结果在它之后）。
    expect(merged[merged.length - 1]).toMatchObject({ role: 'assistant' });
    expect(merged[merged.length - 2]?.text).toBe('你好');
  });

  test('权威里有回灌条时，原地换成裸提示词并并走权威 metadata', () => {
    const authoritative = [
      {
        role: 'user' as const,
        text: cronWrapped('每日英语学习'),
        metadata: { openclawCronRunEntryIndex: 0, openclawCronRunSessionKey: 'agent:main:cron:x:run:y' },
      },
      assistantEntry('今天的学习内容…'),
    ];
    const local = [pendingEntry('每日英语学习'), assistantEntry('今天的学习内容…')];

    const merged = mergePendingScheduledTaskRunEntries(authoritative, local);

    expect(merged).toHaveLength(2);
    expect(merged[0].text).toBe('每日英语学习');
    expect(merged[0].metadata).toEqual(expect.objectContaining({
      [PENDING_SCHEDULED_TASK_RUN_FLAG]: true,
      openclawCronRunEntryIndex: 0,
      openclawCronRunSessionKey: 'agent:main:cron:x:run:y',
    }));
    expect(merged[1]).toEqual(assistantEntry('今天的学习内容…'));
  });

  test('权威里没有回灌条（投递到 IM 的 run）时，插在最后一条 assistant 之前', () => {
    const authoritative = [userEntry('上一轮'), assistantEntry('上一轮的回复'), assistantEntry('本轮结果')];
    const local = [userEntry('上一轮'), assistantEntry('上一轮的回复'), pendingEntry('今天的任务'), assistantEntry('本轮结果')];

    const merged = mergePendingScheduledTaskRunEntries(authoritative, local);

    expect(merged.map((entry) => entry.text)).toEqual([
      '上一轮',
      '上一轮的回复',
      '今天的任务',
      '本轮结果',
    ]);
  });

  test('权威里一条 assistant 都没有时追加到末尾', () => {
    const merged = mergePendingScheduledTaskRunEntries([], [pendingEntry('你好')]);
    expect(merged).toEqual([pendingEntry('你好')]);
  });

  test('幂等：同一份输入调用两次结果一致', () => {
    const authoritative = [userEntry('你好'), userEntry(cronWrapped('你好')), assistantEntry('晚上好')];
    const local = [userEntry('你好'), pendingEntry('你好'), assistantEntry('晚上好')];

    const first = mergePendingScheduledTaskRunEntries(authoritative, local);
    const second = mergePendingScheduledTaskRunEntries(first, local);
    expect(second).toEqual(first);
  });

  test('一条 pending 只消费一条回灌条', () => {
    const authoritative = [userEntry(cronWrapped('你好')), assistantEntry('一'), userEntry(cronWrapped('你好')), assistantEntry('二')];
    const local = [pendingEntry('你好')];

    const merged = mergePendingScheduledTaskRunEntries(authoritative, local);
    expect(merged.filter((entry) => entry.metadata?.[PENDING_SCHEDULED_TASK_RUN_FLAG])).toHaveLength(1);
    expect(merged.filter((entry) => entry.role === 'user' && !entry.metadata?.[PENDING_SCHEDULED_TASK_RUN_FLAG])).toHaveLength(1);
  });
});

describe('tail collection', () => {
  test('pending 条不进 local-only tail', () => {
    const authoritative = [userEntry('上一轮'), assistantEntry('上一轮的回复')];
    const local = [...authoritative, pendingEntry('今天的任务'), assistantEntry('本轮结果')];

    const tail = collectLocalOnlyTailEntries(authoritative, local);
    expect(tail.map((entry) => entry.text)).toEqual(['本轮结果']);
  });

  test('findTailAlignment 在只有 assistant 前缀错位时仍能对上前缀', () => {
    const alignment = findTailAlignment(
      [assistantEntry('孤儿'), userEntry('问题'), assistantEntry('答案')],
      [userEntry('问题'), assistantEntry('答案')],
    );
    expect(alignment).toEqual({ localIdx: 1, authIdx: 0 });
  });
});
