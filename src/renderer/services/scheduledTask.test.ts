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
