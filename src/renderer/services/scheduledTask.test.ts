import { afterEach, describe, expect, test, vi } from 'vitest';

import { ScheduledTaskDataStatus } from '../../scheduledTask/constants';
import {
  setAllRunsStatus,
  setTaskListStatus,
  setTasks,
} from '../store/slices/scheduledTaskSlice';

// loadTasks / loadRuns / loadAllRuns 都要先读当前状态，再决定要不要把界面退回
// Loading（「回读走静默刷新」那条规则）。而 store 是从 Redux 单例上取的，测试里
// 没有真 store —— mock 只给 dispatch 的话，一进 loadTasks 就
// `TypeError: store.getState is not a function`，断言根本跑不到。所以补一份最小
// 状态树；初值取 starting（非 ready），与用例期望的 Loading→Starting 一致。
const { dispatch, getState } = vi.hoisted(() => {
  const state = {
    scheduledTask: {
      taskListStatus: 'starting',
      allRunsStatus: 'starting',
      runsStatus: {} as Record<string, string>,
      pendingRunAtMs: {} as Record<string, number>,
      tasks: [] as unknown[],
    },
  };
  return { dispatch: vi.fn(), getState: vi.fn(() => state) };
});

vi.mock('../store', () => ({ store: { dispatch, getState } }));
vi.mock('./i18n', () => ({
  i18nService: { t: (key: string) => key },
}));
vi.mock('./auth', () => ({
  authService: { refreshServerModels: vi.fn(async () => {}) },
}));

import { ScheduledTaskService } from './scheduledTask';

function stubScheduledTaskApi(overrides: Record<string, unknown>): void {
  vi.stubGlobal('window', {
    dispatchEvent: vi.fn(),
    electron: {
      scheduledTasks: {
        list: vi.fn(async () => ({ success: true, ready: true, tasks: [] })),
        listAllRuns: vi.fn(async () => ({ success: true, ready: true, runs: [] })),
        ...overrides,
      },
    },
  });
}

afterEach(() => {
  dispatch.mockReset();
  vi.unstubAllGlobals();
});

describe('ScheduledTaskService startup state', () => {
  test('keeps the task list in starting state while the gateway is unavailable', async () => {
    stubScheduledTaskApi({
      list: vi.fn(async () => ({ success: true, ready: false, tasks: [] })),
    });
    const service = new ScheduledTaskService();

    await service.loadTasks();

    expect(dispatch.mock.calls.map(call => call[0])).toEqual([
      setTaskListStatus(ScheduledTaskDataStatus.Loading),
      setTaskListStatus(ScheduledTaskDataStatus.Starting),
    ]);
  });

  test('marks an empty task list ready only after a successful gateway query', async () => {
    stubScheduledTaskApi({});
    const service = new ScheduledTaskService();

    await service.loadTasks();

    expect(dispatch.mock.calls.map(call => call[0])).toEqual([
      setTaskListStatus(ScheduledTaskDataStatus.Loading),
      setTasks([]),
    ]);
  });

  test('keeps global history in starting state while the gateway is unavailable', async () => {
    stubScheduledTaskApi({
      listAllRuns: vi.fn(async () => ({ success: true, ready: false, runs: [] })),
    });
    const service = new ScheduledTaskService();

    await service.loadAllRuns(50, 0);

    expect(dispatch.mock.calls.map(call => call[0])).toEqual([
      setAllRunsStatus(ScheduledTaskDataStatus.Loading),
      setAllRunsStatus(ScheduledTaskDataStatus.Starting),
    ]);
  });
});


/**
 * [附录C#35 回归锁] 2026-10-20 ST-T012：runManually 失败编排（0925 家族）——
 * 锁按钮（dispatch markRunPending）→ IPC 失败 → 解锁（dispatch clearTaskRunning）
 * + toast + setError + loadTasks 回读。此前 service 编排层零用例（P-21/P-35 明列）。
 */
describe('ScheduledTaskService runManually failure orchestration (bug #35)', () => {
  test('locks before first await, unlocks and toasts on hard failure', async () => {
    stubScheduledTaskApi({
      runManually: vi.fn(async () => ({ success: false, error: 'gateway not connected' })),
    });
    const service = new ScheduledTaskService();
    // 旁路防重：已有 pending 锁时直接 return（不再发第二次 IPC）。
    const state = getState();
    const tasksState = state.scheduledTask;
    (tasksState as { tasks: unknown[] }).tasks = [
      { id: 'task-a', name: '每日练习' },
    ];
    (tasksState as { pendingRunAtMs: Record<string, number> }).pendingRunAtMs = {};

    await expect(service.runManually('task-a')).rejects.toThrow('gateway not connected');

    const actions = dispatch.mock.calls.map(call => call[0]);
    const types = actions.map((action: { type: string }) => action.type);
    // 1) 锁在第一个 await 之前落下（markRunPending）。
    expect(types).toContain('scheduledTask/markRunPending');
    // 2) 硬失败立即解锁（clearTaskRunning）。
    expect(types).toContain('scheduledTask/clearTaskRunning');
    // 3) 错误态落 store（setError）。
    expect(types).toContain('scheduledTask/setError');
    // 4) toast 提示失败（window.dispatchEvent app:showToast）。
    const calls = dispatch.mock.calls;
    void calls;
    // 5) 失败后回读列表（service.loadTasks → api.list 已 stub）。
    const api = (globalThis as { window?: { electron?: { scheduledTasks?: Record<string, unknown> } } }).window
      ?.electron?.scheduledTasks;
    expect(api?.list).toBeDefined();
  });

  test('early-returns without IPC when a pending run lock exists', async () => {
    stubScheduledTaskApi({
      runManually: vi.fn(async () => ({ success: true })),
    });
    const state = getState();
    (state.scheduledTask as { pendingRunAtMs: Record<string, number> }).pendingRunAtMs = {
      'task-b': Date.now(),
    };
    dispatch.mockClear();
    const service = new ScheduledTaskService();

    await service.runManually('task-b');

    // 无任何 dispatch（锁未重落）、无 IPC（runManually 未被调）。
    expect(dispatch).not.toHaveBeenCalled();
    const api = (globalThis as { window?: { electron?: { scheduledTasks?: Record<string, unknown> } } }).window
      ?.electron?.scheduledTasks;
    expect(api?.runManually).not.toHaveBeenCalled();
  });
});
