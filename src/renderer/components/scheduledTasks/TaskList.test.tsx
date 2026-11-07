import { renderToStaticMarkup } from 'react-dom/server';
import { Provider } from 'react-redux';
import { describe, expect, test, vi } from 'vitest';

import { ScheduledTaskDataStatus, TaskStatus } from '../../../scheduledTask/constants';
import type { ScheduledTask } from '../../../scheduledTask/types';
import { store } from '../../store';
import {
  setTaskListError,
  setTaskListStatus,
  setTasks,
} from '../../store/slices/scheduledTaskSlice';
import TaskList from './TaskList';

// i18n 返回 key 本身：断言就能盯住文案槽位（EnginePreparingPanel.test 同款模式）。
vi.mock('../../services/i18n', () => ({ i18nService: { t: (key: string) => key, getLanguage: () => 'zh' } }));
// 列表卡片会跑相对时间格式化与 analytics 上报，mock 掉避免碰真实依赖。
vi.mock('../../services/scheduledTask', () => ({
  scheduledTaskService: { listChannels: () => Promise.resolve([]) },
  RUN_PAGE_SIZE: 200,
}));
vi.mock('./analytics', () => ({
  getTaskAnalyticsParams: () => ({}),
  reportScheduledTaskAction: () => {},
}));

/**
 * [附录C#6/#15 回归锁] 2026-10-20 ST-T012：TaskList 三态渲染此前零测试——
 * 「切页面回来空白」（#6：Loading 骨架 / Starting / Error 三态与快照兜底路径）与
 * 「模型胶囊如实显示实际在跑的模型」（#15）的展示层回归无锁。
 */
function renderListWithStore(overrides: {
  status?: (typeof ScheduledTaskDataStatus)[keyof typeof ScheduledTaskDataStatus];
  tasks?: ScheduledTask[];
  error?: string | null;
}): string {
  if (overrides.tasks) {
    store.dispatch(setTasks(overrides.tasks));
  } else if (overrides.status === ScheduledTaskDataStatus.Error && overrides.error) {
    store.dispatch(setTaskListError(overrides.error));
  } else if (overrides.status) {
    store.dispatch(setTaskListStatus(overrides.status));
  }
  return renderToStaticMarkup(
    <Provider store={store}>
      <TaskList onRequestDelete={() => {}} onCreateNew={() => {}} onCreateFromTemplate={() => {}} />
    </Provider>,
  );
}

const makeTask = (overrides: Partial<ScheduledTask> = {}): ScheduledTask => ({
  id: 'task-1',
  name: '每日英语练习',
  description: '',
  enabled: true,
  schedule: { kind: 'cron', expr: '0 9 * * *' },
  sessionTarget: 'isolated',
  wakeMode: 'now',
  payload: { kind: 'agentTurn', message: '请练习英语' },
  delivery: { mode: 'none' },
  agentId: null,
  sessionKey: null,
  state: {
    nextRunAtMs: null,
    lastRunAtMs: 1700000000000,
    lastStatus: TaskStatus.Success,
    lastError: null,
    lastDurationMs: 5000,
    runningAtMs: null,
    consecutiveErrors: 0,
  },
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
  ...overrides,
});

describe('TaskList rendering states (bug #6/#15 regression lock)', () => {
  test('Ready with tasks renders the task card, not a blank page', () => {
    const html = renderListWithStore({
      status: ScheduledTaskDataStatus.Ready,
      tasks: [makeTask()],
    });
    expect(html).toContain('每日英语练习');
  });

  test('Loading renders the skeleton grid, not a blank page', () => {
    const html = renderListWithStore({ status: ScheduledTaskDataStatus.Loading });
    // 骨架卡片用 aria-hidden 占位（4 张 pulse 卡）。
    expect(html).toContain('animate-pulse');
    expect(html).toContain('aria-hidden="true"');
  });

  test('Starting renders the data-state placeholder with the starting copy', () => {
    const html = renderListWithStore({ status: ScheduledTaskDataStatus.Starting });
    expect(html).toContain('scheduledTasksServiceStarting');
  });

  test('Error renders the failure copy, the error text and a retry button', () => {
    const html = renderListWithStore({
      status: ScheduledTaskDataStatus.Error,
      error: 'gateway not connected',
    });
    expect(html).toContain('scheduledTasksLoadFailed');
    expect(html).toContain('gateway not connected');
    expect(html).toContain('scheduledTasksRetry');
  });

  // [2026-11-05] 首屏超时改成自动补火：重试期间要给「正在自动重试」的文案，
  // 且不能出现手动「重试」按钮 —— 一出现就等于告诉用户「后台没人管了」。
  test('Retrying renders the auto-retry copy without the manual retry button', () => {
    const html = renderListWithStore({ status: ScheduledTaskDataStatus.Retrying });
    expect(html).toContain('scheduledTasksAutoRetrying');
    expect(html).not.toContain('scheduledTasksLoadFailed');
    expect(html).not.toContain('scheduledTasksRetry');
    // 补火期间不用骨架卡：骨架暗示「马上就好」，而这条路可能还要转几分钟。
    expect(html).not.toContain('animate-pulse');
  });

  // 2026-11-07 用户截图：列表里一个任务显示成英文 `daily-idiom-share`。
  // 引擎的 name 是路由/去重身份（对话里由模型建的任务常是英文 slug），
  // displayName 才是给人看的标签 —— 卡片标题必须走后者。
  test('卡片标题用 displayName，不用引擎里的英文 slug', () => {
    const html = renderListWithStore({
      status: ScheduledTaskDataStatus.Ready,
      tasks: [makeTask({ name: 'daily-idiom-share', displayName: '每日成语分享' })],
    });
    expect(html).toContain('每日成语分享');
    expect(html).not.toContain('daily-idiom-share');
  });
});
