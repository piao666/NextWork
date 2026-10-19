import { describe, expect, test } from 'vitest';

import {
  getScheduledTaskDisplayTitle,
  hasLegacyScheduledTaskTitle,
  isScheduledTaskSession,
} from './scheduledTaskSession';

describe('scheduled task session markers', () => {
  test('marks only top-level persisted or generated legacy scheduled sessions', () => {
    expect(isScheduledTaskSession('job-1', 'Renamed task')).toBe(true);
    expect(isScheduledTaskSession(null, '[定时] 科技早报')).toBe(true);
    expect(isScheduledTaskSession(undefined, '[Cron] Daily summary')).toBe(true);
    expect(isScheduledTaskSession('job-1', 'Renamed task', 'parent-session')).toBe(false);
    expect(isScheduledTaskSession(null, '[定时] 科技早报 (fork)', 'parent-session')).toBe(false);

    expect(isScheduledTaskSession('   ', 'Regular task')).toBe(false);
    expect(isScheduledTaskSession(null, '[定时]科技早报')).toBe(false);
    expect(isScheduledTaskSession(null, '[Cron]Daily summary')).toBe(false);
    expect(isScheduledTaskSession(null, ' [定时] 科技早报')).toBe(false);
    expect(hasLegacyScheduledTaskTitle('Regular task')).toBe(false);
  });

  test('replaces generated prefixes visually without changing unrelated titles', () => {
    expect(getScheduledTaskDisplayTitle('[定时] 科技早报')).toBe('科技早报');
    expect(getScheduledTaskDisplayTitle('[Cron] Daily summary')).toBe('Daily summary');
    expect(getScheduledTaskDisplayTitle('[定时]')).toBe('[定时]');
    expect(getScheduledTaskDisplayTitle('  Regular task  ')).toBe('  Regular task  ');
  });

  /**
   * 超限卡片「新建对话」在定时任务会话里的产物：新会话接任任务的绑定，并且被**提升**
   * 为顶层会话（`parent_session_id` 清空，见 coworkStore.rebindScheduledTaskSession）。
   *
   * 这一条钉住「刚换绑完的会话在侧边栏里仍算定时任务会话」—— 换绑若只写
   * scheduled_task_id 而没提升，这一行会判 false，任务行当场从侧边栏掉出去。
   */
  test('rebound session（接了任务绑定、已被提升）仍算定时任务会话', () => {
    expect(isScheduledTaskSession('job-1', 'Renamed task', null)).toBe(true);
    // 旧会话降级成普通历史：标题前缀被摘掉、绑定也摘掉了 —— 侧边栏不再挂两行任务。
    expect(isScheduledTaskSession(null, '科技早报', null)).toBe(false);
  });
});
