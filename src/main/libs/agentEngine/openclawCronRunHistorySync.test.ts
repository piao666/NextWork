import { describe, expect, test } from 'vitest';

import { OpenClawCronRunMetadataKey } from '../../../shared/cowork/openclawCronSessionKey';
import {
  findCronRunHistoryLocalIndexMatch,
  findCronRunHistoryLocalMatch,
  type CronRunLocalHistoryEntry,
} from './openclawCronRunHistorySync';
import { PENDING_SCHEDULED_TASK_RUN_FLAG } from './openclawConversationReconciliation';

const SESSION_KEY = 'agent:main:cron:fa5805df:run:5fbb5be5';

const localEntry = (
  id: string,
  overrides: Partial<CronRunLocalHistoryEntry> = {},
): CronRunLocalHistoryEntry => ({
  id,
  role: 'user',
  text: '',
  ...overrides,
});

const NO_USED_IDS: ReadonlySet<string> = new Set<string>();

/** 引擎回灌条：`[cron:…]` 前缀 + 时间块 + 前言。 */
const cronWrapped = (prompt: string): string => [
  `[cron:fa5805df 每日英语学习] ${prompt}`,
  '',
  'Current time: Thursday, November 5th, 2026 — 18:13 (Asia/Shanghai)',
  '',
  '你在无人值守模式下运行…',
].join('\n');

describe('findCronRunHistoryLocalIndexMatch', () => {
  /**
   * 2026-11-05 实机回归：18:13:48 第一次同步走 match=local，顺手把 entryIndex
   * 合并进那条「提前表面」的裸提示词消息；18:13:49 第二次同步又按 entryIndex
   * 认回同一条，随即无条件把正文换成 4945 字的包装版落库。用户看到的任务消息
   * 从「每日英语学习」变成一整段引擎前言。
   */
  test('不把「定时任务已发起」的合成条当成引擎条目', () => {
    const pending = localEntry('m-1', {
      text: '每日英语学习',
      metadata: {
        [PENDING_SCHEDULED_TASK_RUN_FLAG]: true,
        [OpenClawCronRunMetadataKey.SessionKey]: SESSION_KEY,
        [OpenClawCronRunMetadataKey.EntryIndex]: 0,
      },
    });

    const matched = findCronRunHistoryLocalIndexMatch(
      {
        role: 'user',
        text: cronWrapped('每日英语学习'),
        metadata: {
          [OpenClawCronRunMetadataKey.SessionKey]: SESSION_KEY,
          [OpenClawCronRunMetadataKey.EntryIndex]: 0,
        },
      },
      [pending],
      NO_USED_IDS,
      SESSION_KEY,
    );

    expect(matched).toBeUndefined();
  });

  test('仍然按 entryIndex 认引擎写入过的历史条目', () => {
    const imported = localEntry('m-2', {
      role: 'assistant',
      text: '今天的学习内容…',
      metadata: {
        [OpenClawCronRunMetadataKey.SessionKey]: SESSION_KEY,
        [OpenClawCronRunMetadataKey.EntryIndex]: 1,
      },
    });

    const matched = findCronRunHistoryLocalIndexMatch(
      {
        role: 'assistant',
        text: '今天的学习内容…',
        metadata: {
          [OpenClawCronRunMetadataKey.SessionKey]: SESSION_KEY,
          [OpenClawCronRunMetadataKey.EntryIndex]: 1,
        },
      },
      [imported],
      NO_USED_IDS,
      SESSION_KEY,
    );

    expect(matched?.id).toBe('m-2');
  });

  test('换了一条 run 的 entryIndex 不会被认成同一条', () => {
    const other = localEntry('m-3', {
      metadata: {
        [OpenClawCronRunMetadataKey.SessionKey]: 'agent:main:cron:fa5805df:run:other-run',
        [OpenClawCronRunMetadataKey.EntryIndex]: 0,
      },
    });

    expect(findCronRunHistoryLocalIndexMatch(
      {
        role: 'user',
        text: 'x',
        metadata: {
          [OpenClawCronRunMetadataKey.SessionKey]: SESSION_KEY,
          [OpenClawCronRunMetadataKey.EntryIndex]: 0,
        },
      },
      [other],
      NO_USED_IDS,
      SESSION_KEY,
    )).toBeUndefined();
  });
});

describe('findCronRunHistoryLocalMatch', () => {
  test('按裸提示词认回「提前表面」的那条', () => {
    const pending = localEntry('m-1', {
      text: '每日英语学习',
      metadata: { [PENDING_SCHEDULED_TASK_RUN_FLAG]: true },
    });

    const matched = findCronRunHistoryLocalMatch(
      { role: 'user', text: cronWrapped('每日英语学习') },
      [pending],
      NO_USED_IDS,
      SESSION_KEY,
    );

    expect(matched?.id).toBe('m-1');
  });

  /**
   * 宽松判据必须带「权威条真的带 `[cron:…]` 前缀」这一条：任务提示词常常就是
   * 一句普通话（「你好」），不带前缀的宽松比对会把会话里用户手打的同文消息
   * 当成回灌条，进而按它覆盖本地合成条的正文。
   */
  test('同文但没有 cron 前缀的消息不会被当成回灌条', () => {
    const pending = localEntry('m-1', {
      text: '你好',
      metadata: { [PENDING_SCHEDULED_TASK_RUN_FLAG]: true },
    });

    const matched = findCronRunHistoryLocalMatch(
      { role: 'user', text: '你好\n\nCurrent time: Thursday, November 5th, 2026' },
      [pending],
      NO_USED_IDS,
      SESSION_KEY,
    );

    expect(matched).toBeUndefined();
  });

  /**
   * 2026-11-09 e3f78708 定案：同一 job 每轮的裸提示词一字不差（65 字 ×21 条），
   * 从头认领会把本轮权威条匹配到**最早**那条僵尸 pending 上 —— 17:20 轮的 sync
   * 抢走 03:22 那条，runKey+entryIndex 写到错的消息，下一趟 match=indexed 跨轮
   * 覆盖正文（不改 created_at），运行历史弹窗随之串轮。本轮 surface 的 pending
   * 一定是最新那条：宽松支路必须尾部优先。
   */
  test('同文 pending 多条时认领最新的那条，而不是最早的', () => {
    const stale = localEntry('m-old', {
      text: '每日英语学习',
      metadata: { [PENDING_SCHEDULED_TASK_RUN_FLAG]: true },
    });
    const fresh = localEntry('m-new', {
      text: '每日英语学习',
      metadata: { [PENDING_SCHEDULED_TASK_RUN_FLAG]: true },
    });

    const matched = findCronRunHistoryLocalMatch(
      { role: 'user', text: cronWrapped('每日英语学习') },
      [stale, fresh],
      NO_USED_IDS,
      SESSION_KEY,
    );

    expect(matched?.id).toBe('m-new');
  });

  // 已带别轮 runKey 的 pending 不参与认领（178 行的既有闸，此处钉住行为）。
  test('已挂别轮 runKey 的 pending 不会被认领', () => {
    const otherRun = localEntry('m-other', {
      text: '每日英语学习',
      metadata: {
        [PENDING_SCHEDULED_TASK_RUN_FLAG]: true,
        [OpenClawCronRunMetadataKey.SessionKey]: 'agent:main:cron:fa5805df:run:another-run',
      },
    });

    const matched = findCronRunHistoryLocalMatch(
      { role: 'user', text: cronWrapped('每日英语学习') },
      [otherRun],
      NO_USED_IDS,
      SESSION_KEY,
    );

    expect(matched).toBeUndefined();
  });
});
