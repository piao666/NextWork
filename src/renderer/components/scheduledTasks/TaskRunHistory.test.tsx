import { renderToStaticMarkup } from 'react-dom/server';
import { Provider } from 'react-redux';
import { describe, expect, test, vi } from 'vitest';

import { TaskStatus } from '../../../scheduledTask/constants';
import type { ScheduledTask, ScheduledTaskRun } from '../../../scheduledTask/types';
import { store } from '../../store';
import { setRuns, setRunsTotal } from '../../store/slices/scheduledTaskSlice';
import TaskRunHistory from './TaskRunHistory';

// i18n 返回 key 本身：断言就能盯住文案槽位（TaskList.test.tsx 同款模式）。
vi.mock('../../services/i18n', () => ({ i18nService: { t: (key: string) => key, getLanguage: () => 'zh' } }));
// 运行历史首帧会拉一次 run 列表；这里直接把数据灌进 store，不发请求。
vi.mock('../../services/scheduledTask', () => ({
  scheduledTaskService: { loadRuns: () => Promise.resolve() },
  RUN_PAGE_SIZE: 20,
}));

const makeTask = (delivery: ScheduledTask['delivery']): ScheduledTask => ({
  id: 'task-1',
  name: '每日韩语学习（19:00）',
  description: '',
  enabled: true,
  schedule: { kind: 'cron', expr: '0 19 * * *' },
  // 与徽标判据无关（判据只看 delivery）；客户端类型里只有 main / isolated。
  sessionTarget: 'isolated',
  wakeMode: 'now',
  payload: { kind: 'agentTurn', message: '现在是每晚韩语学习时间' },
  delivery,
  agentId: 'ad0f3fd9-5237-4621-ac18-083186f554a8',
  sessionKey: 'agent:ad0f3fd9-5237-4621-ac18-083186f554a8:lobsterai:ef878797-5202-44c6-bbc7-d51ec7aa9b7d',
  state: {
    nextRunAtMs: 1796382000000,
    lastRunAtMs: 1796350701716,
    lastStatus: TaskStatus.Success,
    lastError: null,
    lastDurationMs: 31877,
    runningAtMs: null,
    consecutiveErrors: 0,
  },
  createdAt: '2026-12-04T02:35:28.000Z',
  updatedAt: '2026-12-04T02:35:28.000Z',
});

/**
 * 2026-12-04 10:58 那轮的 run 行原样：运行成功、引擎记 not-delivered，
 * deliveryChannel 是引擎替用户自动挑的钉钉（用户没选过任何渠道）。
 */
const makeRun = (overrides: Partial<ScheduledTaskRun> = {}): ScheduledTaskRun => ({
  id: 'bf18eeab-1ea1-49a3-939f-3c5ad5ef7ea8-1796350701749',
  taskId: 'task-1',
  sessionId: 'daa86ad4-f72a-4b75-bfbf-df74c7dd60ec',
  sessionKey: 'agent:ad0f3fd9-5237-4621-ac18-083186f554a8:cron:bf18eeab-1ea1-49a3-939f-3c5ad5ef7ea8',
  runId: 'abdca318-1e7e-4149-bd23-ce8686aa9a69',
  status: TaskStatus.Success,
  startedAt: '2026-12-04T02:58:21.749Z',
  finishedAt: '2026-12-04T02:58:53.590Z',
  durationMs: 31877,
  error: null,
  summary: '2026-12-04 韩语打卡',
  deliveryError: 'delivery target could not be resolved',
  model: 'deepseek-v4.1-flash-1017',
  deliveryStatus: 'not-delivered',
  delivered: false,
  deliveryChannel: 'dingtalk-connector',
  ...overrides,
});

function renderHistory(task: ScheduledTask, runs: ScheduledTaskRun[]): string {
  // setRuns 顺带把该任务的列表状态置为 Ready，否则组件会渲染成加载态。
  store.dispatch(setRuns({ taskId: task.id, runs, hasMore: false }));
  store.dispatch(setRunsTotal({ taskId: task.id, total: runs.length }));
  return renderToStaticMarkup(
    <Provider store={store}>
      <TaskRunHistory task={task} runs={runs} />
    </Provider>,
  );
}

describe('TaskRunHistory 投递徽标（2026-12-04「未投递 · 请重新连接钉钉」误报）', () => {
  test('本案：没选渠道的任务，运行成功后不显示「未投递」', () => {
    const html = renderHistory(makeTask({ mode: 'announce' }), [makeRun()]);
    // 运行历史行本身照常渲染。
    expect(html).toContain('deepseek-v4.1-flash-1017');
    expect(html).not.toContain('scheduledTasksRunDelivery');
  });

  test('用户选了渠道的任务，未投递照旧显示恢复指引', () => {
    const html = renderHistory(
      makeTask({
        mode: 'announce',
        channel: 'dingtalk-connector',
        to: '02362305322338046457',
      }),
      [makeRun()],
    );
    expect(html).toContain('scheduledTasksRunDeliveryNotDeliveredDingtalk');
  });

  test('没选渠道但引擎投递成功：绿标「已投递」照常显示', () => {
    const html = renderHistory(
      makeTask({ mode: 'announce' }),
      [makeRun({ deliveryStatus: 'delivered', delivered: true, deliveryError: null })],
    );
    expect(html).toContain('scheduledTasksRunDeliveryDelivered');
  });
});
