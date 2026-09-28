import { describe, expect, test } from 'vitest';

import type { ScheduledTask } from '../../../scheduledTask/types';
import reducer, {
  clearTaskRunning,
  markRunPending,
  markTaskRunning,
  resetPendingRuns,
} from './scheduledTaskSlice';

function makeState(taskOverrides: Partial<ScheduledTask['state']> = {}) {
  const task = {
    id: 'task-1',
    name: 'Task',
    description: '',
    enabled: true,
    schedule: { kind: 'cron', expr: '0 9 * * *' },
    sessionTarget: 'isolated',
    wakeMode: 'now',
    payload: { kind: 'agentTurn', message: 'hello' },
    delivery: { mode: 'none' },
    agentId: null,
    sessionKey: null,
    state: {
      nextRunAtMs: null,
      lastRunAtMs: null,
      lastStatus: null,
      lastError: null,
      lastDurationMs: null,
      runningAtMs: null,
      consecutiveErrors: 0,
      ...taskOverrides,
    },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  } as ScheduledTask;

  return {
    tasks: [task],
    selectedTaskId: null,
    viewMode: 'list' as const,
    runs: {},
    runsHasMore: {},
    runsTotal: {},
    runsStatus: {},
    runsError: {},
    allRuns: [],
    allRunsHasMore: false,
    pendingRunAtMs: {} as Record<string, number>,
    taskListStatus: 'ready' as const,
    allRunsStatus: 'ready' as const,
    taskListError: null,
    allRunsError: null,
    error: null,
  };
}

describe('markTaskRunning', () => {
  // 旧写法是 `if (!task.state.runningAtMs)`，重跑时起点停在上一轮不动，而详情页
  // 那句「已运行 {duration}」是拿 now - runningAtMs 现算的，用户点一次重跑会看到
  // 耗时从上一个起点继续往上滚（2026-09-27 报障：「我重跑结果…还显示执行 26 分钟」）。
  test('refreshes the start timestamp on every dispatch', () => {
    const previousStartMs = Date.now() - 26 * 60 * 1000;
    const state = makeState({ runningAtMs: previousStartMs });
    state.pendingRunAtMs['task-1'] = previousStartMs;

    const next = reducer(state, markTaskRunning('task-1'));

    expect(next.tasks[0].state.runningAtMs).toBeGreaterThan(previousStartMs);
  });

  test('clears the previous failure the moment a rerun is dispatched', () => {
    const state = makeState({ runningAtMs: 1, lastError: 'boom' });

    const next = reducer(state, markTaskRunning('task-1'));

    expect(next.tasks[0].state.lastError).toBeNull();
  });
});

describe('clearTaskRunning', () => {
  // pendingRunAtMs 以前只有进程内的 180s setTimeout 兜底，跑不到或 app 重启就永久
  // 残留；详情页的计时读的就是它，于是任务早停了界面还在滚已运行时间。
  test('drops both the local lock and the optimistic start timestamp', () => {
    const state = makeState({ runningAtMs: Date.now() });
    state.pendingRunAtMs['task-1'] = Date.now();

    const next = reducer(state, clearTaskRunning('task-1'));

    expect(next.pendingRunAtMs['task-1']).toBeUndefined();
    expect(next.tasks[0].state.runningAtMs).toBeNull();
  });

  test('still drops the lock for a task that is no longer in the list', () => {
    const state = makeState();
    state.tasks = [];
    state.pendingRunAtMs['task-1'] = Date.now();

    const next = reducer(state, clearTaskRunning('task-1'));

    expect(next.pendingRunAtMs['task-1']).toBeUndefined();
  });
});

describe('resetPendingRuns', () => {
  test('drops every dispatch lock left over from the previous process', () => {
    const state = makeState();
    reducer(state, markRunPending({ taskId: 'task-1', atMs: 1 }));
    reducer(state, markRunPending({ taskId: 'task-2', atMs: 2 }));

    const next = reducer(state, resetPendingRuns());

    expect(next.pendingRunAtMs).toEqual({});
  });
});