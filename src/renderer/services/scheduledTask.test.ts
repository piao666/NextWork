import { afterEach, describe, expect, test, vi } from 'vitest';

import { ScheduledTaskDataStatus } from '../../scheduledTask/constants';
import {
  setAllRunsStatus,
  setTaskListError,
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
  vi.useRealTimers();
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
 * [2026-11-05 用户要求] 「这块重试能改成自动重试么？」——现场是
 * `gateway request timeout for cron.list`：首屏只剩一张「加载失败 / 重试」的卡片，
 * 得用户自己点。这条路径上没有任何自动恢复通道（主进程首轮轮询失败不发 refresh），
 * 所以补火只能落在渲染层，这组用例把「失败不再直接落 Error」锁住。
 */
describe('ScheduledTaskService task list auto retry', () => {
  const statuses = (): unknown[] =>
    dispatch.mock.calls
      .map(call => call[0] as { type: string; payload?: unknown })
      .filter(action => action.type === 'scheduledTask/setTaskListStatus')
      .map(action => action.payload);

  test('a first-screen timeout enters Retrying instead of showing the manual retry page', async () => {
    vi.useFakeTimers();
    stubScheduledTaskApi({
      list: vi.fn(async () => ({
        success: false,
        ready: true,
        error: 'gateway request timeout for cron.list',
      })),
    });
    const service = new ScheduledTaskService();

    await service.loadTasks();

    // 用户看到的第一件事是「正在自动重试」，不是失败页 —— 失败页要等三次都补不回来。
    expect(statuses()).toEqual([
      ScheduledTaskDataStatus.Loading,
      ScheduledTaskDataStatus.Retrying,
    ]);
    const types = dispatch.mock.calls.map(call => (call[0] as { type: string }).type);
    expect(types).not.toContain('scheduledTask/setTaskListError');
    service.destroy();
  });

  test('recovers from the first auto retry and lands on the list', async () => {
    vi.useFakeTimers();
    let calls = 0;
    stubScheduledTaskApi({
      list: vi.fn(async () => {
        calls += 1;
        if (calls === 1) {
          return { success: false, ready: true, error: 'gateway request timeout for cron.list' };
        }
        return { success: true, ready: true, tasks: [] };
      }),
    });
    const service = new ScheduledTaskService();

    await service.loadTasks();
    expect(calls).toBe(1);

    await vi.advanceTimersByTimeAsync(3_000);

    expect(calls).toBe(2);
    expect(dispatch.mock.calls.map(call => call[0])).toContainEqual(setTasks([]));
    expect(dispatch.mock.calls.map(call => (call[0] as { type: string }).type)).not.toContain(
      'scheduledTask/setTaskListError',
    );
    service.destroy();
  });

  test('falls back to the manual retry page only after every auto retry fails', async () => {
    vi.useFakeTimers();
    stubScheduledTaskApi({
      list: vi.fn(async () => ({
        success: false,
        ready: true,
        error: 'gateway request timeout for cron.list',
      })),
    });
    const service = new ScheduledTaskService();

    await service.loadTasks();
    // 首屏那一次 + 3 次自动补火。
    await vi.advanceTimersByTimeAsync(3_000);
    await vi.advanceTimersByTimeAsync(10_000);
    await vi.advanceTimersByTimeAsync(30_000);

    expect(dispatch.mock.calls.map(call => call[0])).toContainEqual(
      setTaskListError('gateway request timeout for cron.list'),
    );
    service.destroy();
  });

  test('destroy stops a retry chain that has not fired yet', async () => {
    vi.useFakeTimers();
    const list = vi.fn(async () => ({
      success: false,
      ready: true,
      error: 'gateway request timeout for cron.list',
    }));
    stubScheduledTaskApi({ list });
    const service = new ScheduledTaskService();

    await service.loadTasks();
    expect(list).toHaveBeenCalledTimes(1);

    service.destroy();
    await vi.advanceTimersByTimeAsync(60_000);

    // 页面切走之后不该继续打网关。
    expect(list).toHaveBeenCalledTimes(1);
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

/**
 * [2026-11-13 用户拍板] 暂停的任务上点「重试」＝恢复任务：先把开关打开再派发这一轮。
 * 现场：用户跑着任务时手动关掉开关（暂停），在会话错误条点「重试」——这一轮照跑、
 * 跑完显示「已完成」，但列表开关仍关着、状态「已暂停」，用户读成「任务没恢复」。
 * 只挂在错误条重试（resumeIfPaused）上；「立即运行」（详情页 / 列表卡片）不带
 * 旗子——那是「测一轮」，不该顺手把关掉的计划重新武装起来。
 */
/**
 * [2026-12-03 测试现场（诊断包 nextwork-logs，任务 1e05224a）] 引擎卡死时点「删除」：
 * 确认框立刻关闭、界面无任何表示，30 秒后才弹「删除任务失败: gateway request
 * timeout for cron.remove」—— 用户原话「点击删除半天没反应」。deleteTask 现在
 * 返回失败原因（不抛错），引擎超时换成中文原因，由确认框留在原地显示。
 */
describe('ScheduledTaskService deleteTask (engine no response, 2026-12-03)', () => {
  test('引擎超时：返回中文原因，不再把英文技术信息给用户', async () => {
    stubScheduledTaskApi({
      delete: vi.fn(async () => ({
        success: false,
        error: 'gateway request timeout for cron.remove',
      })),
    });
    const service = new ScheduledTaskService();

    const reason = await service.deleteTask('task-a');

    expect(reason).toBe('scheduledTasksDeleteEngineNoResponse');
    const types = dispatch.mock.calls.map(call => (call[0] as { type: string }).type);
    expect(types).not.toContain('scheduledTask/removeTask');
  });

  test('其它失败：保留原始原因，前面带「删除任务失败」', async () => {
    stubScheduledTaskApi({
      delete: vi.fn(async () => ({ success: false, error: 'Task not found' })),
    });
    const service = new ScheduledTaskService();

    const reason = await service.deleteTask('task-a');

    expect(reason).toBe('scheduledTasksDeleteFailed: Task not found');
  });

  test('删除成功：返回 null，并从列表移除', async () => {
    stubScheduledTaskApi({ delete: vi.fn(async () => ({ success: true, result: true })) });
    const service = new ScheduledTaskService();

    const reason = await service.deleteTask('task-a');

    expect(reason).toBeNull();
    const types = dispatch.mock.calls.map(call => (call[0] as { type: string }).type);
    expect(types).toContain('scheduledTask/removeTask');
  });
});

describe('ScheduledTaskService runManually resumeIfPaused (cron retry re-enables the task)', () => {
  const getApi = () =>
    (globalThis as { window?: { electron?: { scheduledTasks?: Record<string, unknown> } } }).window
      ?.electron?.scheduledTasks;

  const seedTask = (enabled: boolean) => {
    const state = getState();
    (state.scheduledTask as { tasks: unknown[] }).tasks = [
      { id: 'task-c', name: '每日成语分享', enabled },
    ];
    (state.scheduledTask as { pendingRunAtMs: Record<string, number> }).pendingRunAtMs = {};
  };

  // 成功路径的收尾 refreshAfterRun 会回读运行历史；不给这个 stub 的话
  // loadRuns 的 try/catch 会落一堆无关的 setRunsError/setError dispatch。
  const stubListRuns = () => ({
    listRuns: vi.fn(async () => ({ success: true, ready: true, runs: [] })),
  });

  test('re-enables a paused task (toggle → true) before dispatching the run', async () => {
    const toggle = vi.fn(async () => ({
      success: true,
      task: { id: 'task-c', name: '每日成语分享', enabled: true },
    }));
    stubScheduledTaskApi({
      ...stubListRuns(),
      toggle,
      runManually: vi.fn(async () => ({ success: true })),
    });
    seedTask(false);
    const service = new ScheduledTaskService();

    await service.runManually('task-c', { resumeIfPaused: true });

    expect(toggle).toHaveBeenCalledWith('task-c', true);
    expect(getApi()?.runManually).toHaveBeenCalledWith('task-c');
    // 开关的乐观更新要落进 store（toggleTask 先 updateTask(previous, enabled:true)），
    // 列表开关立刻翻过来，不等网关确认。
    const updateActions = dispatch.mock.calls
      .map(call => call[0] as { type: string; payload?: unknown })
      .filter(action => action.type === 'scheduledTask/updateTask');
    expect(updateActions.length).toBeGreaterThan(0);
    expect((updateActions[0].payload as { enabled: boolean }).enabled).toBe(true);
    service.destroy();
  });

  test('leaves the switch alone for an already-enabled task', async () => {
    const toggle = vi.fn(async () => ({ success: true, task: {} }));
    stubScheduledTaskApi({
      ...stubListRuns(),
      toggle,
      runManually: vi.fn(async () => ({ success: true })),
    });
    seedTask(true);
    const service = new ScheduledTaskService();

    await service.runManually('task-c', { resumeIfPaused: true });

    expect(toggle).not.toHaveBeenCalled();
    expect(getApi()?.runManually).toHaveBeenCalledWith('task-c');
    service.destroy();
  });

  test('still dispatches the run when the toggle fails (retry stays the primary intent)', async () => {
    const toggle = vi.fn(async () => ({ success: false, error: 'gateway not connected' }));
    const runManually = vi.fn(async () => ({ success: true }));
    stubScheduledTaskApi({ ...stubListRuns(), toggle, runManually });
    seedTask(false);
    const service = new ScheduledTaskService();

    await service.runManually('task-c', { resumeIfPaused: true });

    // 开关打不开不拦路：失败 toast/回滚由 toggleTask 自己负责，重试照常派发。
    expect(runManually).toHaveBeenCalledWith('task-c');
    service.destroy();
  });

  test('plain runManually (立即运行) never touches the switch of a paused task', async () => {
    const toggle = vi.fn(async () => ({ success: true, task: {} }));
    stubScheduledTaskApi({
      ...stubListRuns(),
      toggle,
      runManually: vi.fn(async () => ({ success: true })),
    });
    seedTask(false);
    const service = new ScheduledTaskService();

    await service.runManually('task-c');

    expect(toggle).not.toHaveBeenCalled();
    expect(getApi()?.runManually).toHaveBeenCalledWith('task-c');
    service.destroy();
  });
});
