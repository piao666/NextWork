import { beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
}));

// 目录快照换成替身：这一块的判据只有「原模型还在不在清单里」，而真实现读的是
// main 进程里的一个模块级缓存（claudeSettings 的 serverModelMetadataCache），
// 测试里没法直接喂。
vi.mock('../main/libs/claudeSettings', () => ({
  getAllServerModelMetadata: vi.fn(() => []),
}));

import { getAllServerModelMetadata } from '../main/libs/claudeSettings';
import {
  __openClawTokenProxyTestUtils,
  consumeRecentOpenClawTokenProxyQuotaError,
} from '../main/libs/openclawTokenProxy';
import {
  DeliveryMode,
  GatewayStatus,
  OpenClawSystemPayloadKind,
  PayloadKind,
  SessionTarget,
  TaskStatus,
  WakeMode,
} from './constants';
import {
  buildGatewayJobRepairPatch,
  CronJobService,
  isInternalScheduledTaskJob,
  mapGatewayJob,
  mapGatewayRun,
  mapGatewayTaskState,
  normalizeScheduledTaskRuntimePaths,
} from './cronJobService';

function makeGatewayJob(overrides: Record<string, unknown> = {}) {
  return {
    id: 'job-1',
    name: 'Morning brief',
    description: 'Send a summary',
    enabled: true,
    schedule: { kind: 'cron', expr: '0 9 * * *', tz: 'Asia/Shanghai' },
    sessionTarget: SessionTarget.Isolated,
    wakeMode: WakeMode.Now,
    payload: { kind: PayloadKind.AgentTurn, message: 'Summarize updates' },
    delivery: { mode: DeliveryMode.None },
    agentId: null,
    sessionKey: null,
    state: {},
    createdAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_100_000,
    ...overrides,
  };
}

describe('isInternalScheduledTaskJob', () => {
  test('detects memory-core managed descriptions', () => {
    expect(
      isInternalScheduledTaskJob(
        makeGatewayJob({
          description: '[managed-by=memory-core.short-term-promotion] Promote recalls',
        }),
      ),
    ).toBe(true);
  });

  test('detects memory-core payload sentinels', () => {
    expect(
      isInternalScheduledTaskJob(
        makeGatewayJob({
          description: '',
          payload: {
            kind: PayloadKind.AgentTurn,
            message: '__openclaw_memory_core_short_term_promotion_dream__',
          },
        }),
      ),
    ).toBe(true);
  });

  test.each(Object.values(OpenClawSystemPayloadKind))(
    'detects OpenClaw-owned %s jobs',
    payloadKind => {
      expect(
        isInternalScheduledTaskJob(
          makeGatewayJob({
            description: '',
            payload: { kind: payloadKind },
          }),
        ),
      ).toBe(true);
    },
  );

  test('does not hide regular user tasks', () => {
    expect(isInternalScheduledTaskJob(makeGatewayJob())).toBe(false);
  });
});

describe('CronJobService internal task filtering', () => {
  test('hides OpenClaw-owned system jobs from the task list', async () => {
    const userJob = makeGatewayJob({ id: 'user-job', name: 'User task' });
    const heartbeatJob = makeGatewayJob({
      id: 'heartbeat-main',
      name: 'Heartbeat',
      payload: { kind: OpenClawSystemPayloadKind.Heartbeat },
    });
    const skillReviewJob = makeGatewayJob({
      id: 'skill-collection-review-main',
      name: 'Skill collection review',
      payload: { kind: OpenClawSystemPayloadKind.SkillCollectionReview },
    });
    const service = new CronJobService({
      getGatewayClient: () => ({
        request: async <T>() => ({ jobs: [heartbeatJob, skillReviewJob, userJob] }) as T,
      }),
      ensureGatewayReady: async () => {},
    });

    const jobs = await service.listJobs();

    expect(jobs.map(job => job.id)).toEqual(['user-job']);
  });

  test('hides memory-core tasks from the task list', async () => {
    const userJob = makeGatewayJob({ id: 'user-job', name: 'User task' });
    const internalJob = makeGatewayJob({
      id: 'dream-job',
      name: 'Memory Dreaming Promotion',
      description: '[managed-by=memory-core.short-term-promotion] Promote recalls',
      payload: {
        kind: PayloadKind.AgentTurn,
        message: '__openclaw_memory_core_short_term_promotion_dream__',
      },
    });
    const service = new CronJobService({
      getGatewayClient: () => ({
        request: async <T>() => ({ jobs: [internalJob, userJob] }) as T,
      }),
      ensureGatewayReady: async () => {},
    });

    const jobs = await service.listJobs();

    expect(jobs.map(job => job.id)).toEqual(['user-job']);
  });

  test('hides memory-core runs from the global run history', async () => {
    const userJob1 = makeGatewayJob({ id: 'user-job-1', name: 'User task 1' });
    const userJob2 = makeGatewayJob({ id: 'user-job-2', name: 'User task 2' });
    const internalJob = makeGatewayJob({
      id: 'dream-job',
      name: 'Memory Dreaming Promotion',
      description: '[managed-by=memory-core.short-term-promotion] Promote recalls',
      payload: {
        kind: PayloadKind.AgentTurn,
        message: '__openclaw_memory_core_short_term_promotion_dream__',
      },
    });
    const entries = [
      { ts: 4, jobId: 'dream-job', status: GatewayStatus.Ok, runAtMs: 4 },
      { ts: 3, jobId: 'user-job-1', status: GatewayStatus.Ok, runAtMs: 3 },
      { ts: 2, jobId: 'dream-job', status: GatewayStatus.Ok, runAtMs: 2 },
      { ts: 1, jobId: 'user-job-2', status: GatewayStatus.Ok, runAtMs: 1 },
    ];
    const service = new CronJobService({
      getGatewayClient: () => ({
        request: async <T>(method: string, params?: unknown) => {
          if (method === 'cron.list') {
            return { jobs: [internalJob, userJob1, userJob2] } as T;
          }
          if (method === 'cron.runs') {
            const runParams = params as { offset?: number; limit?: number } | undefined;
            const start = runParams?.offset ?? 0;
            const end = start + (runParams?.limit ?? entries.length);
            return { entries: entries.slice(start, end) } as T;
          }
          return {} as T;
        },
      }),
      ensureGatewayReady: async () => {},
    });

    const runs = await service.listAllRuns(2, 0);

    expect(runs.map(run => run.taskId)).toEqual(['user-job-1', 'user-job-2']);
    expect(runs.map(run => run.taskName)).toEqual(['User task 1', 'User task 2']);
  });

  test('applies global run offsets after internal runs are hidden', async () => {
    const userJob1 = makeGatewayJob({ id: 'user-job-1', name: 'User task 1' });
    const userJob2 = makeGatewayJob({ id: 'user-job-2', name: 'User task 2' });
    const internalJob = makeGatewayJob({
      id: 'dream-job',
      name: 'Memory Dreaming Promotion',
      description: '[managed-by=memory-core.short-term-promotion] Promote recalls',
    });
    const entries = [
      { ts: 3, jobId: 'user-job-1', status: GatewayStatus.Ok, runAtMs: 3 },
      { ts: 2, jobId: 'dream-job', status: GatewayStatus.Ok, runAtMs: 2 },
      { ts: 1, jobId: 'user-job-2', status: GatewayStatus.Ok, runAtMs: 1 },
    ];
    const service = new CronJobService({
      getGatewayClient: () => ({
        request: async <T>(method: string, params?: unknown) => {
          if (method === 'cron.list') {
            return { jobs: [internalJob, userJob1, userJob2] } as T;
          }
          if (method === 'cron.runs') {
            const runParams = params as { offset?: number; limit?: number } | undefined;
            const start = runParams?.offset ?? 0;
            const end = start + (runParams?.limit ?? entries.length);
            return { entries: entries.slice(start, end) } as T;
          }
          return {} as T;
        },
      }),
      ensureGatewayReady: async () => {},
    });

    const runs = await service.listAllRuns(1, 1);

    expect(runs.map(run => run.taskId)).toEqual(['user-job-2']);
  });
});

describe('CronJobService gateway readiness', () => {
  test('polls immediately when the gateway becomes ready after polling started', async () => {
    let gatewayClient: { request: <T>() => Promise<T> } | null = null;
    const request = vi.fn(async <T>() => ({ jobs: [] }) as T);
    const service = new CronJobService({
      getGatewayClient: () => gatewayClient,
      ensureGatewayReady: async () => {},
    });

    service.startPolling();
    await Promise.resolve();
    expect(request).not.toHaveBeenCalled();

    gatewayClient = { request };
    service.notifyGatewayReady();

    await vi.waitFor(() =>
      expect(request).toHaveBeenCalledWith('cron.list', {
        includeDeliveryPreviews: false,
        includeDisabled: true,
        limit: 200,
      }),
    );
    service.stopPolling();
  });
});

describe('CronJobService run history filtering', () => {
  test('filters global runs by application status after reading gateway entries', async () => {
    const job = makeGatewayJob({ id: 'job-1', name: 'User task' });
    const entries = [
      { ts: 4, jobId: 'job-1', status: GatewayStatus.Skipped, runAtMs: 4 },
      { ts: 3, jobId: 'job-1', status: GatewayStatus.Ok, runAtMs: 3 },
      {
        // 这条样本要的是「原始 Error、映射后 Success」来验证 status 过滤发生在
        // 映射**之后**。2026-10-19 起「error === deliveryError」不再构成降级
        // 理由（见 isNoTargetDeliveryFailure），于是改用无显式目标的任务上
        // 唯一仍会降级的形态：引擎的渠道解析失败文本。
        ts: 2,
        jobId: 'job-1',
        status: GatewayStatus.Error,
        runAtMs: 2,
        error: 'Channel is required (no configured channels detected).',
      },
      { ts: 1, jobId: 'job-1', status: GatewayStatus.Error, runAtMs: 1, error: 'agent failed' },
    ];
    const runRequests: unknown[] = [];
    const service = new CronJobService({
      getGatewayClient: () => ({
        request: async <T>(method: string, params?: unknown) => {
          if (method === 'cron.list') {
            return { jobs: [job] } as T;
          }
          if (method === 'cron.runs') {
            runRequests.push(params);
            return { entries } as T;
          }
          return {} as T;
        },
      }),
      ensureGatewayReady: async () => {},
    });

    const runs = await service.listAllRuns(10, 0, { status: TaskStatus.Success });

    expect(runs.map(run => run.id)).toEqual(['job-1-3', 'job-1-2']);
    expect(runRequests.every(params => !('status' in (params as Record<string, unknown>)))).toBe(
      true,
    );
  });

  test('synthesizes global running runs from active gateway jobs', async () => {
    const runningAtMs = 1_700_000_000_000;
    const job = makeGatewayJob({
      id: 'job-1',
      name: 'Running task',
      state: { runningAtMs },
    });
    const service = new CronJobService({
      getGatewayClient: () => ({
        request: async <T>(method: string) => {
          if (method === 'cron.list') {
            return { jobs: [job] } as T;
          }
          if (method === 'cron.runs') {
            return { entries: [] } as T;
          }
          return {} as T;
        },
      }),
      ensureGatewayReady: async () => {},
    });

    const runs = await service.listAllRuns(10, 0, { status: TaskStatus.Running });

    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      id: `job-1-running-${runningAtMs}`,
      taskId: 'job-1',
      taskName: 'Running task',
      status: TaskStatus.Running,
      finishedAt: null,
    });
  });

  test('applies job run offsets after status filtering', async () => {
    const job = makeGatewayJob({ id: 'job-1', name: 'User task' });
    const entries = [
      { ts: 4, jobId: 'job-1', status: GatewayStatus.Ok, runAtMs: 4 },
      { ts: 3, jobId: 'job-1', status: GatewayStatus.Error, runAtMs: 3 },
      { ts: 2, jobId: 'job-1', status: GatewayStatus.Ok, runAtMs: 2 },
    ];
    const runRequests: unknown[] = [];
    const service = new CronJobService({
      getGatewayClient: () => ({
        request: async <T>(method: string, params?: unknown) => {
          if (method === 'cron.list') {
            return { jobs: [job] } as T;
          }
          if (method === 'cron.runs') {
            runRequests.push(params);
            return { entries } as T;
          }
          return {} as T;
        },
      }),
      ensureGatewayReady: async () => {},
    });

    const runs = await service.listRuns('job-1', 1, 1, { status: TaskStatus.Success });

    expect(runs.map(run => run.id)).toEqual(['job-1-2']);
    expect(runRequests.every(params => !('status' in (params as Record<string, unknown>)))).toBe(
      true,
    );
  });

  test('synthesizes job running runs from active gateway job state', async () => {
    const runningAtMs = 1_700_000_000_000;
    const job = makeGatewayJob({
      id: 'job-1',
      state: { runningAtMs },
    });
    const service = new CronJobService({
      getGatewayClient: () => ({
        request: async <T>(method: string) => {
          if (method === 'cron.list') {
            return { jobs: [job] } as T;
          }
          if (method === 'cron.runs') {
            return { entries: [] } as T;
          }
          return {} as T;
        },
      }),
      ensureGatewayReady: async () => {},
    });

    const runs = await service.listRuns('job-1', 10, 0, { status: TaskStatus.Running });

    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      id: `job-1-running-${runningAtMs}`,
      taskId: 'job-1',
      status: TaskStatus.Running,
      finishedAt: null,
    });
  });

  test('filters global runs by date without sending unsupported gateway params', async () => {
    const job = makeGatewayJob({ id: 'job-1', name: 'User task' });
    const inRangeTs = Date.parse('2026-07-10T12:00:00.000Z');
    const entries = [
      { ts: Date.parse('2026-07-11T12:00:00.000Z'), jobId: 'job-1', status: GatewayStatus.Ok },
      { ts: inRangeTs, jobId: 'job-1', status: GatewayStatus.Ok },
      { ts: Date.parse('2026-07-09T12:00:00.000Z'), jobId: 'job-1', status: GatewayStatus.Ok },
    ];
    const runRequests: unknown[] = [];
    const service = new CronJobService({
      getGatewayClient: () => ({
        request: async <T>(method: string, params?: unknown) => {
          if (method === 'cron.list') {
            return { jobs: [job] } as T;
          }
          if (method === 'cron.runs') {
            runRequests.push(params);
            return { entries } as T;
          }
          return {} as T;
        },
      }),
      ensureGatewayReady: async () => {},
    });

    const runs = await service.listAllRuns(10, 0, {
      startDate: '2026-07-10',
      endDate: '2026-07-10',
    });

    expect(runs.map(run => run.id)).toEqual([`job-1-${inRangeTs}`]);
    expect(
      runRequests.every(params => {
        const record = params as Record<string, unknown>;
        return !('startMs' in record) && !('endMs' in record);
      }),
    ).toBe(true);
  });
});

describe('CronJobService delivery cache', () => {
  test('caches delivery routing on add and update for synchronous lookups', async () => {
    const added = makeGatewayJob({
      id: 'wx-job',
      delivery: {
        mode: DeliveryMode.Announce,
        channel: 'openclaw-weixin',
        to: 'WxId_ZhangSan@im.wechat',
      },
    });
    const updated = makeGatewayJob({ id: 'wx-job', delivery: { mode: DeliveryMode.None } });
    const service = new CronJobService({
      getGatewayClient: () => ({
        request: async <T>(method: string) => (method === 'cron.add' ? added : updated) as T,
      }),
      ensureGatewayReady: async () => {},
    });

    await service.addJob({
      name: 'WeChat brief',
      description: '',
      enabled: true,
      schedule: { kind: 'cron', expr: '0 13 * * *' },
      sessionTarget: SessionTarget.Isolated,
      wakeMode: WakeMode.Now,
      payload: { kind: PayloadKind.AgentTurn, message: 'brief' },
      delivery: { mode: DeliveryMode.Announce, channel: 'openclaw-weixin', to: 'x@im.wechat' },
    });
    // `to` 也要跟着缓存：它是投递配置本身的一部分，缓存里缺了就和引擎那边的
    // delivery 配置对不上（2026-10-13 之前，归属判定 OpenClawChannelSessionSync
    // 的 resolveImDeliverySession 还要靠它解析目标会话；那条路已随投递镜像下线，
    // 但字段照旧如实带出来）。
    expect(service.getJobDeliverySync('wx-job')).toEqual({
      mode: DeliveryMode.Announce,
      channel: 'openclaw-weixin',
      to: 'WxId_ZhangSan@im.wechat',
    });

    await service.updateJob('wx-job', { delivery: { mode: DeliveryMode.None } });
    expect(service.getJobDeliverySync('wx-job')).toEqual({ mode: DeliveryMode.None });

    expect(service.getJobDeliverySync('missing-job')).toBeNull();
  });
});

describe('CronJobService none-mode delivery residue self-heal', () => {
  const residualJob = makeGatewayJob({
    id: 'none-job',
    delivery: {
      mode: DeliveryMode.None,
      channel: 'moltbot-dingtalk',
      to: 'user-123',
      accountId: 'acct-1',
    },
  });

  test('clears gateway residue on none-mode jobs when listing', async () => {
    const request = vi.fn(async <T>(method: string) => {
      if (method === 'cron.list') return { jobs: [residualJob] } as T;
      if (method === 'cron.update') return residualJob as T;
      return {} as T;
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }),
      ensureGatewayReady: async () => {},
    });

    const jobs = await service.listJobs();

    expect(jobs[0].delivery).toEqual({ mode: DeliveryMode.None });
    expect(request).toHaveBeenCalledWith('cron.update', {
      id: 'none-job',
      patch: {
        delivery: {
          mode: DeliveryMode.None,
          channel: null,
          to: null,
          threadId: null,
          accountId: null,
        },
      },
    });
  });

  test('does not send the repair patch again once the residue is gone', async () => {
    const cleanJob = makeGatewayJob({ id: 'none-job', delivery: { mode: DeliveryMode.None } });
    const request = vi.fn(async <T>(method: string) => {
      if (method === 'cron.list') return { jobs: [cleanJob] } as T;
      return {} as T;
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }),
      ensureGatewayReady: async () => {},
    });

    await service.listJobs();

    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith('cron.list', {
      includeDeliveryPreviews: false,
      includeDisabled: true,
      limit: 200,
    });
  });

  test('patches explicit null routing fields when editing a task to none', async () => {
    const updated = makeGatewayJob({ id: 'wx-job', delivery: { mode: DeliveryMode.None } });
    const request = vi.fn(async <T>(method: string) => (method === 'cron.update' ? updated : ({} as T)));
    const service = new CronJobService({
      getGatewayClient: () => ({ request }),
      ensureGatewayReady: async () => {},
    });

    await service.updateJob('wx-job', { delivery: { mode: DeliveryMode.None } });

    const updateCall = request.mock.calls.find(([method]) => method === 'cron.update');
    expect(updateCall?.[1]).toEqual({
      id: 'wx-job',
      patch: {
        delivery: {
          mode: DeliveryMode.None,
          channel: null,
          to: null,
          threadId: null,
          accountId: null,
        },
      },
    });
  });

  test('creates a none-mode job without null routing fields', async () => {
    // cron.add validates the full delivery object: null routing fields fail
    // its schema ("must be string ... must match a schema in anyOf"). Only
    // cron.update's patch semantics want null as the clear-this-field
    // sentinel, so a create must send a bare { mode: 'none' }.
    const added = makeGatewayJob({ id: 'none-new-job', delivery: { mode: DeliveryMode.None } });
    const request = vi.fn(async <T>(method: string) => (method === 'cron.add' ? added : ({} as T)));
    const service = new CronJobService({
      getGatewayClient: () => ({ request }),
      ensureGatewayReady: async () => {},
    });

    await service.addJob({
      name: 'Silent job',
      description: '',
      enabled: true,
      schedule: { kind: 'cron', expr: '0 9 * * *' },
      sessionTarget: SessionTarget.Isolated,
      wakeMode: WakeMode.Now,
      payload: { kind: PayloadKind.AgentTurn, message: 'run' },
      delivery: { mode: DeliveryMode.None },
    });

    const addCall = request.mock.calls.find(([method]) => method === 'cron.add');
    expect(addCall?.[1].delivery).toEqual({ mode: DeliveryMode.None });
  });
});

describe('mapGatewayRun', () => {
  const baseEntry = {
    ts: 1700000000000,
    jobId: 'job-1',
    status: GatewayStatus.Ok,
    sessionId: 'sess-1',
    runAtMs: 1699999990000,
    durationMs: 10000,
    summary: 'All good',
  };

  test('maps ok status to success', () => {
    const run = mapGatewayRun(baseEntry);
    expect(run.status).toBe(TaskStatus.Success);
    expect(run.error).toBeNull();
    expect(run.summary).toBe('All good');
  });

  // [P-48/#52 回归锁] 引擎已交付的 model/deliveryStatus/delivered/trace 渠道
  // 必须映射进运行历史——此前 mapGatewayRun 只挑 11 个字段整块丢弃。
  test('maps model and delivery outcome fields', () => {
    const run = mapGatewayRun({
      ...baseEntry,
      model: 'glm-5.3',
      delivered: true,
      deliveryStatus: 'delivered',
      delivery: { intended: { channel: 'dingtalk-connector' }, resolved: { channel: 'dingtalk-connector' } },
    });
    expect(run.model).toBe('glm-5.3');
    expect(run.deliveryStatus).toBe('delivered');
    expect(run.delivered).toBe(true);
    expect(run.deliveryChannel).toBe('dingtalk-connector');
  });

  test('falls back to the intended trace channel and nulls absent delivery fields', () => {
    const run = mapGatewayRun({
      ...baseEntry,
      delivery: { intended: { channel: 'feishu' } },
    });
    expect(run.deliveryChannel).toBe('feishu');
    expect(run.deliveryStatus).toBeNull();
    expect(run.delivered).toBeNull();
    expect(run.model).toBeNull();
  });

  test('maps error status to error', () => {
    const run = mapGatewayRun({
      ...baseEntry,
      status: GatewayStatus.Error,
      error: 'something broke',
    });
    expect(run.status).toBe(TaskStatus.Error);
    expect(run.error).toBe('something broke');
  });

  test('maps running action to running', () => {
    const run = mapGatewayRun({ ...baseEntry, action: 'started' });
    expect(run.status).toBe(TaskStatus.Running);
  });

  test('does not treat matching error/deliveryError slots as a delivery-only failure', () => {
    // 2026-10-19 删掉了「error === deliveryError ⇒ 这只是投递失败」这条判据：
    // 真·纯投递失败（agent 跑完、通知没送出）两槽**不会**相等 —— 引擎写
    // lastDeliveryError 的来源是 resolveDeliveryState({ error:
    // result.deliveryError ?? result.error })，跑完的那轮 result.error 为空，
    // 两边必然不等。两槽相等只出现在**运行失败**上，降级即把失败记成成功。
    // 详见 isNoTargetDeliveryFailure 的 JSDoc。
    const deliveryError = 'Message delivery failed';
    const run = mapGatewayRun({
      ...baseEntry,
      status: GatewayStatus.Error,
      error: deliveryError,
      deliveryStatus: 'not-delivered',
      deliveryError,
      summary: 'Agent produced a valid summary',
    });
    expect(run.status).toBe(TaskStatus.Error);
    expect(run.error).toBe(deliveryError);
    expect(run.deliveryError).toBe(deliveryError);
  });

  test('never downgrades a run interrupted by an app restart, even when both slots match', () => {
    // 引擎启动恢复（markInterruptedStartupRun）把同一常量同时填进 error 与
    // deliveryError —— 在这里「两槽相等」不代表投递失败，而是**硬中断**：
    // 这轮根本没跑完，没有 model，耗时是挂起时长。
    // 2026-10-16「每日古诗」16:35 那轮实测：绿勾 + 无模型名 + 7m。
    const interrupted = 'cron: job interrupted by gateway restart';
    const run = mapGatewayRun(
      {
        ...baseEntry,
        status: GatewayStatus.Error,
        error: interrupted,
        deliveryStatus: 'unknown',
        deliveryError: interrupted,
        durationMs: 414000,
      },
      DeliveryMode.None,
    );
    expect(run.status).toBe(TaskStatus.Error);
    expect(run.error).toBe(interrupted);
    expect(run.model).toBeNull();
    expect(run.durationMs).toBe(414000);
  });

  test('never downgrades a plain run failure on an announce job without an explicit target', () => {
    // 同族的第二种形态，与上面那条一并堵住：引擎 resolveCronDeliveryPlan 对
    // announce 恒 requested=true（openclaw/src/cron/delivery-plan.ts），于是
    // 运行失败那轮会走到 resolveDeliveryState 的 runStatus==="error" 分支，
    // 把 result.error 原样回填进 lastDeliveryError → 两槽相等。删掉「两槽相等
    // ⇒ 纯投递失败」这条判据后，它不再被降级成成功。
    const run = mapGatewayRun(
      {
        ...baseEntry,
        status: GatewayStatus.Error,
        error: 'agent crashed mid-turn',
        deliveryStatus: 'not-delivered',
        deliveryError: 'agent crashed mid-turn',
      },
      { mode: DeliveryMode.Announce },
    );
    expect(run.status).toBe(TaskStatus.Error);
    expect(run.error).toBe('agent crashed mid-turn');
  });

  test('downgrades engine channel-required failure for a none-mode job run', () => {
    const rawError =
      'Channel is required (no configured channels detected). Run 企业AI工作台 channels add to configure one.';
    const run = mapGatewayRun(
      {
        ...baseEntry,
        status: GatewayStatus.Error,
        error: rawError,
        summary: 'Agent produced a valid summary',
      },
      DeliveryMode.None,
    );
    expect(run.status).toBe(TaskStatus.Success);
    expect(run.error).toBeNull();
    expect(run.summary).toBe('Agent produced a valid summary');
  });

  test('keeps the channel-required failure visible for an announce job run', () => {
    const rawError = 'Channel is required (no configured channels detected).';
    const run = mapGatewayRun(
      {
        ...baseEntry,
        status: GatewayStatus.Error,
        error: rawError,
        summary: 'Agent produced a valid summary',
      },
      DeliveryMode.Announce,
    );
    expect(run.status).toBe(TaskStatus.Error);
    expect(run.error).toBe(rawError);
  });

  test('downgrades channel-required failure for an announce run without an explicit target', () => {
    // The job has no channel/to: the engine routes it to "channel: last"
    // (whatever session was recently active). The user never picked a channel,
    // so a channel-resolution failure must not show up as a failed run.
    const run = mapGatewayRun(
      {
        ...baseEntry,
        status: GatewayStatus.Error,
        error: 'Channel is required (no configured channels detected).',
        summary: 'Agent produced a valid summary',
      },
      { mode: DeliveryMode.Announce },
    );
    expect(run.status).toBe(TaskStatus.Success);
    expect(run.error).toBeNull();
  });

  test('downgrades channel-required failure for an announce run routed to last', () => {
    const run = mapGatewayRun(
      {
        ...baseEntry,
        status: GatewayStatus.Error,
        error: 'Channel is required (no configured channels detected).',
        summary: 'Agent produced a valid summary',
      },
      { mode: DeliveryMode.Announce, channel: 'last' },
    );
    expect(run.status).toBe(TaskStatus.Success);
    expect(run.error).toBeNull();
  });

  test('keeps delivery failure visible for an announce run with an explicit target', () => {
    const rawError = 'Channel is required (no configured channels detected).';
    const run = mapGatewayRun(
      {
        ...baseEntry,
        status: GatewayStatus.Error,
        error: rawError,
        summary: 'Agent produced a valid summary',
      },
      { mode: DeliveryMode.Announce, channel: 'moltbot-dingtalk', to: 'user-1' },
    );
    expect(run.status).toBe(TaskStatus.Error);
    expect(run.error).toBe(rawError);
  });

  test('does not suppress error when error differs from deliveryError', () => {
    const run = mapGatewayRun({
      ...baseEntry,
      status: GatewayStatus.Error,
      error: 'agent crashed',
      deliveryStatus: 'not-delivered',
      deliveryError: '鈿狅笍 鉁夛笍 Message failed',
    });
    expect(run.status).toBe(TaskStatus.Error);
    expect(run.error).toBe('agent crashed');
  });

  test('does not suppress error when no deliveryError is present', () => {
    const run = mapGatewayRun({
      ...baseEntry,
      status: GatewayStatus.Error,
      error: 'timeout',
    });
    expect(run.status).toBe(TaskStatus.Error);
    expect(run.error).toBe('timeout');
  });
});

describe('mapGatewayJob', () => {

  // [附录C#25 回归锁] 对话内由模型创建的任务，名称/描述/提示词在读取层过品牌消毒
  // （repair 当年只盖了对话消息与报错面，任务文本三字段漏网——内部名直出任务 UI）。
  test('sanitizes brand words from task name, description and prompt text', () => {
    const task = mapGatewayJob(
      makeGatewayJob({
        name: 'LobsterAI 每日英语练习',
        description: 'openclaw 引擎的任务',
        payload: {
          kind: PayloadKind.AgentTurn,
          message: '请帮我练习 lobsterai-server/qwen3.6-flash 的英语口语',
        },
      }),
    );
    expect(task.name).toBe('NextWork 每日英语练习');
    expect(task.description).toBe('NextWork 引擎的任务');
    expect(task.payload.kind).toBe(PayloadKind.AgentTurn);
    if (task.payload.kind === PayloadKind.AgentTurn) {
      // provider 前缀剥离、模型 id 保留：qwen3.6-flash 而非 lobsterai-server/qwen3.6-flash。
      expect(task.payload.message).toBe('请帮我练习 qwen3.6-flash 的英语口语');
    }
  });
  test('keeps native cron fields without legacy wrappers', () => {
    const job = mapGatewayJob({
      id: 'job-1',
      name: 'Morning brief',
      description: 'Send a summary',
      enabled: true,
      schedule: { kind: 'cron', expr: '0 9 * * *', tz: 'Asia/Shanghai' },
      sessionTarget: 'isolated',
      wakeMode: 'now',
      payload: { kind: 'agentTurn', message: 'Summarize updates', timeoutSeconds: 45 },
      delivery: { mode: 'announce', channel: 'last', to: 'chat-1' },
      agentId: 'agent-42',
      sessionKey: 'session-1',
      state: {
        nextRunAtMs: 100,
        lastRunAtMs: 90,
        lastRunStatus: 'skipped',
      },
      createdAtMs: 1_700_000_000_000,
      updatedAtMs: 1_700_000_100_000,
    });

    expect(job.schedule.kind).toBe('cron');
    expect((job.schedule as { expr: string }).expr).toBe('0 9 * * *');
    expect((job.schedule as { tz: string }).tz).toBe('Asia/Shanghai');
    expect(job.payload.kind).toBe('agentTurn');
    expect((job.payload as { timeoutSeconds: number }).timeoutSeconds).toBe(45);
    expect(job.delivery).toEqual({
      mode: 'announce',
      channel: 'last',
      to: 'chat-1',
    });
    expect(job.agentId).toBe('agent-42');
    expect(job.sessionKey).toBe('session-1');
    expect(job.state.lastStatus).toBe('skipped');
  });

  test('strips stale channel/to when delivery mode is none', () => {
    // The gateway patch-merges delivery on cron.update and cannot clear a
    // previously-set channel/to, so a job switched to "不通知" still returns
    // the old target. mapGatewayJob must drop it so the edit form shows none.
    const job = mapGatewayJob(
      makeGatewayJob({
        delivery: {
          mode: DeliveryMode.None,
          channel: 'moltbot-popo',
          to: 'zhangsan@corp.example.com',
          accountId: 'acc-1',
          bestEffort: true,
        },
      }),
    );

    expect(job.delivery).toEqual({ mode: DeliveryMode.None });
  });

  test('does not infer channel from sessionKey when delivery mode is none', () => {
    const job = mapGatewayJob(
      makeGatewayJob({
        delivery: { mode: DeliveryMode.None },
        sessionKey: 'popo:ou_someuser',
      }),
    );

    expect(job.delivery).toEqual({ mode: DeliveryMode.None });
  });
});

describe('normalizeScheduledTaskRuntimePaths', () => {
  test('rewrites legacy macOS OpenClaw userData paths to the current app profile and engine home', () => {
    const input = [
      'save to ~/Library/Application Support/NextClaw/openclaw/state/workspace-main/reports/',
      'run /Users/du/Library/Application Support/LobsterAI/openclaw/state/workspace-main/reports/generate.py',
    ].join('\n');

    expect(normalizeScheduledTaskRuntimePaths(input)).toBe([
      'save to ~/Library/Application Support/NextWork/openclaw-8.1/state/workspace-main/reports/',
      'run /Users/du/Library/Application Support/NextWork/openclaw-8.1/state/workspace-main/reports/generate.py',
    ].join('\n'));
  });

  test('is idempotent for a path that already names the current engine home', () => {
    const input = 'C:\\Users\\du\\AppData\\Roaming\\NextWork\\openclaw-8.1\\state\\workspace-main\\out.md';
    expect(normalizeScheduledTaskRuntimePaths(input)).toBe(input);
  });

  test('leaves ordinary project paths unchanged', () => {
    const input = 'write /Users/du/NextClaw/project/report.md and C:/Users/du/NextWork/project/out.html';
    expect(normalizeScheduledTaskRuntimePaths(input)).toBe(input);
  });
});

describe('buildGatewayJobRepairPatch', () => {
  test('upgrades a legacy managed UI session binding to a persistent session target', () => {
    const patch = buildGatewayJobRepairPatch(makeGatewayJob({
      sessionTarget: SessionTarget.Main,
      sessionKey: 'agent:research:lobsterai:session-42',
      delivery: { mode: DeliveryMode.None },
    }) as never);

    expect(patch).toEqual({
      sessionTarget: 'session:agent:research:lobsterai:session-42',
    });
  });

  test('pulls an agentTurn job off the main target, IM announce included', () => {
    // agentTurn + main 是引擎拒收的组合（jobs-validation 的 assertSupportedJobSpec），
    // 与投递方式无关，所以 IM announce 任务同样要拉回来 —— 投递走的是 delivery 字段，
    // 换 sessionTarget 不影响它投到哪个渠道。
    const patch = buildGatewayJobRepairPatch(makeGatewayJob({
      sessionTarget: SessionTarget.Main,
      sessionKey: 'agent:main:lobsterai:session-42',
      delivery: { mode: DeliveryMode.Announce, channel: 'feishu', to: 'oc_group' },
    }) as never);

    expect(patch).toEqual({ sessionTarget: SessionTarget.Isolated });
  });

  test('leaves a legal session target alone', () => {
    expect(
      buildGatewayJobRepairPatch(makeGatewayJob({
        sessionTarget: SessionTarget.Isolated,
      }) as never),
    ).toBeNull();
    // 刻意绑定的会话（非 cron: 前缀）是合法目标，不能被归一化掉。
    expect(
      buildGatewayJobRepairPatch(makeGatewayJob({
        sessionTarget: 'session:agent:main:lobsterai:session-42',
      }) as never),
    ).toBeNull();
  });

  test('retires the legacy session:cron:<jobId> target', () => {
    // 0925 实验留下的形态：引擎接受保存，但每次运行都在 admission 阶段失败。
    const patch = buildGatewayJobRepairPatch(makeGatewayJob({
      sessionTarget: 'session:cron:job-1',
    }) as never);

    expect(patch).toEqual({ sessionTarget: SessionTarget.Isolated });
  });
});

describe('mapGatewayTaskState', () => {
  test('maps ok status to success', () => {
    const state = mapGatewayTaskState({
      lastRunStatus: GatewayStatus.Ok,
      lastRunAtMs: 1700000000000,
    });
    expect(state.lastStatus).toBe(TaskStatus.Success);
    expect(state.lastError).toBeNull();
  });

  test('maps error status to error', () => {
    const state = mapGatewayTaskState({ lastRunStatus: GatewayStatus.Error, lastError: 'fail' });
    expect(state.lastStatus).toBe(TaskStatus.Error);
    expect(state.lastError).toBe('fail');
  });

  test('maps running state', () => {
    const state = mapGatewayTaskState({ runningAtMs: Date.now(), lastRunStatus: GatewayStatus.Ok });
    expect(state.lastStatus).toBe(TaskStatus.Running);
  });

  test('does not downgrade matching error/deliveryError slots for mode none', () => {
    // 同 mapGatewayRun：两槽相等不构成投递证据。mode=none 上唯一会两槽同填的
    // 路径是应用重启的硬中断（emitInterruptedRun 手工构造事件的形态）。
    const state = mapGatewayTaskState(
      {
        lastRunStatus: GatewayStatus.Error,
        lastError: 'Message delivery failed',
        lastDeliveryStatus: 'not-delivered',
        lastDeliveryError: 'Message delivery failed',
      },
      DeliveryMode.None,
    );
    expect(state.lastStatus).toBe(TaskStatus.Error);
    expect(state.lastError).toBe('Message delivery failed');
  });

  test('does not suppress delivery error when delivery mode is announce', () => {
    const state = mapGatewayTaskState(
      {
        lastRunStatus: GatewayStatus.Error,
        lastError: '鈿狅笍 鉁夛笍 Message failed',
        lastDeliveryStatus: 'not-delivered',
        lastDeliveryError: '鈿狅笍 鉁夛笍 Message failed',
      },
      DeliveryMode.Announce,
    );
    expect(state.lastStatus).toBe(TaskStatus.Error);
    expect(state.lastError).toBe('鈿狅笍 鉁夛笍 Message failed');
  });

  test('does not suppress non-delivery errors even for mode none', () => {
    const state = mapGatewayTaskState(
      {
        lastRunStatus: GatewayStatus.Error,
        lastError: 'agent timeout',
      },
      DeliveryMode.None,
    );
    expect(state.lastStatus).toBe(TaskStatus.Error);
    expect(state.lastError).toBe('agent timeout');
  });

  test('never downgrades an app-restart interruption to success', () => {
    // 两例同源：2026-10-14「娱乐新闻」（记成成功 / 16m）与 2026-10-16
    // 「每日古诗」（记成成功 / 7m）。两槽里是同一句常量，旧判据据此判成
    // 「纯投递失败」→ 绿勾 + 错误文案被抹掉。consecutiveErrors 也不能跟着清零：
    // 那些失败是真实的，清零会让「连续失败将自动停用」的提示说谎。
    const interrupted = 'cron: job interrupted by gateway restart';
    const state = mapGatewayTaskState(
      {
        lastRunStatus: GatewayStatus.Error,
        lastError: interrupted,
        lastDeliveryStatus: 'unknown',
        lastDeliveryError: interrupted,
        lastDurationMs: 414000,
        consecutiveErrors: 1,
      },
      DeliveryMode.None,
    );
    expect(state.lastStatus).toBe(TaskStatus.Error);
    expect(state.lastError).toBe(interrupted);
    expect(state.consecutiveErrors).toBe(1);
  });

  test('downgrades engine channel-required failure to success for mode none', () => {
    const rawError =
      'Channel is required (no configured channels detected). Run 企业AI工作台 channels add to configure one, or pass --channel <channel> after enabling a channel.';
    const state = mapGatewayTaskState(
      {
        lastRunStatus: GatewayStatus.Error,
        lastError: rawError,
        // The engine marks none-mode delivery "not-requested" and never fills
        // lastDeliveryError, so the error===deliveryError suppression cannot
        // fire — this is the shape that leaked red rows to users.
        lastDeliveryStatus: 'not-requested',
        consecutiveErrors: 16,
      },
      DeliveryMode.None,
    );
    expect(state.lastStatus).toBe(TaskStatus.Success);
    expect(state.lastError).toBeNull();
    // The visible streak must reset with the downgrade, or the auto-disable
    // hint keeps showing "16 consecutive failures".
    expect(state.consecutiveErrors).toBe(0);
  });

  test('keeps the channel-required failure visible for announce tasks', () => {
    const rawError =
      'Channel is required (no configured channels detected). Run 企业AI工作台 channels add to configure one.';
    const state = mapGatewayTaskState(
      {
        lastRunStatus: GatewayStatus.Error,
        lastError: rawError,
        lastDeliveryStatus: 'not-requested',
        consecutiveErrors: 3,
      },
      DeliveryMode.Announce,
    );
    expect(state.lastStatus).toBe(TaskStatus.Error);
    expect(state.lastError).toBe(rawError);
    expect(state.consecutiveErrors).toBe(3);
  });

  test('downgrades channel-required failure for announce tasks without an explicit target', () => {
    const rawError =
      'Channel is required (no configured channels detected). Run 企业AI工作台 channels add to configure one.';
    const state = mapGatewayTaskState(
      {
        lastRunStatus: GatewayStatus.Error,
        lastError: rawError,
        lastDeliveryStatus: 'not-requested',
        consecutiveErrors: 16,
      },
      { mode: DeliveryMode.Announce },
    );
    expect(state.lastStatus).toBe(TaskStatus.Success);
    expect(state.lastError).toBeNull();
    expect(state.consecutiveErrors).toBe(0);
  });

  test('keeps delivery failure visible for announce tasks with an explicit target', () => {
    const rawError =
      'Channel is required (no configured channels detected). Run 企业AI工作台 channels add to configure one.';
    const state = mapGatewayTaskState(
      {
        lastRunStatus: GatewayStatus.Error,
        lastError: rawError,
        lastDeliveryStatus: 'not-requested',
        consecutiveErrors: 3,
      },
      { mode: DeliveryMode.Announce, channel: 'moltbot-dingtalk', to: 'user-1' },
    );
    expect(state.lastStatus).toBe(TaskStatus.Error);
    expect(state.lastError).toBe(rawError);
    expect(state.consecutiveErrors).toBe(3);
  });
});

describe('CronJobService model-unavailable auto retry', () => {
  const MODEL_ALLOWLIST_ERROR =
    'cron payload.model "qwen3.6-plus" rejected by agents.defaults.models allowlist';

  function makePollingService(options: {
    jobs: () => Array<ReturnType<typeof makeGatewayJob>>;
    onModelUnavailableFailure?: (info: { jobId: string; modelRef: string }) => Promise<boolean>;
  }) {
    const request = vi.fn(async <T>(method: string) => {
      if (method === 'cron.list') {
        return { jobs: options.jobs() } as T;
      }
      return {} as T;
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }),
      ensureGatewayReady: async () => {},
      onModelUnavailableFailure: options.onModelUnavailableFailure,
    });
    return { service, request };
  }

  test('invokes the auto-retry hook when a run fails on the model allowlist', async () => {
    let job = makeGatewayJob({
      id: 'job-1',
      payload: { kind: PayloadKind.AgentTurn, message: 'Report', model: 'qwen3.6-plus' },
      state: { lastRunAtMs: 1, lastRunStatus: GatewayStatus.Ok },
    });
    const hook = vi.fn(async () => true);
    const { service, request } = makePollingService({ jobs: () => [job], onModelUnavailableFailure: hook });

    service.startPolling();
    await vi.waitFor(() => expect(request).toHaveBeenCalled());
    // Engine-side run fails with the allowlist rejection → state changes.
    job = { ...job, state: { lastRunAtMs: 2, lastRunStatus: GatewayStatus.Error, lastError: MODEL_ALLOWLIST_ERROR } };
    service.notifyGatewayReady();

    await vi.waitFor(() =>
      expect(hook).toHaveBeenCalledWith({
        jobId: 'job-1',
        modelRef: 'qwen3.6-plus',
        reason: 'model-unavailable',
      }),
    );
    service.stopPolling();
  });

  test('does not auto-retry failures observed on the very first poll', async () => {
    // App launched after the task had already failed: no state transition is
    // observed, so the failure is left to the existing UI guidance.
    const job = makeGatewayJob({
      id: 'job-1',
      payload: { kind: PayloadKind.AgentTurn, message: 'Report', model: 'qwen3.6-plus' },
      state: { lastRunAtMs: 2, lastRunStatus: GatewayStatus.Error, lastError: MODEL_ALLOWLIST_ERROR },
    });
    const hook = vi.fn(async () => true);
    const { service } = makePollingService({ jobs: () => [job], onModelUnavailableFailure: hook });

    service.startPolling();
    await new Promise(resolve => setTimeout(resolve, 20));

    expect(hook).not.toHaveBeenCalled();
    service.stopPolling();
  });

  test('auto-retries a context-overflow failure by switching the job to another model', async () => {
    // 2026-10-15 现场（会话 97eccf36 / 任务 7a8de524「科技早报」手动运行的那一轮）：
    // 33 秒整轮落 error，原文 `Context overflow: prompt too large for the model.`。
    // 它既不是「模型不可用」（模型好端端躺在目录里）也不是限流 —— 两条既有钩子各自
    // 静默早退，自动重试整个没发生，任务就躺着失败（用户原话：「对定时任务都有自动
    // 重试3次不行，自动切换其他模型的啊」）。撑爆窗口的是会话自己的历史，同模型重跑
    // 必然同败，所以走的是**换模型**那条路：reason 一路传到 main 侧，由
    // applyCronModelFallback 转成 planCronModelFallback 的
    // currentModelFailedByContextOverflow（跳过 retry-current）。
    let job = makeGatewayJob({
      id: 'job-1',
      payload: { kind: PayloadKind.AgentTurn, message: 'Report', model: 'qwen3.6-flash' },
      state: { lastRunAtMs: 1, lastRunStatus: GatewayStatus.Ok },
    });
    const hook = vi.fn(async () => true);
    const { service, request } = makePollingService({ jobs: () => [job], onModelUnavailableFailure: hook });

    service.startPolling();
    await vi.waitFor(() => expect(request).toHaveBeenCalled());
    job = {
      ...job,
      state: {
        lastRunAtMs: 2,
        lastRunStatus: GatewayStatus.Error,
        lastError: 'Context overflow: prompt too large for the model.'
          + ' Try /reset (or /new) to start a fresh session, or use a larger-context model.',
      },
    };
    service.notifyGatewayReady();

    await vi.waitFor(() =>
      expect(hook).toHaveBeenCalledWith({
        jobId: 'job-1',
        modelRef: 'qwen3.6-flash',
        reason: 'context-overflow',
      }),
    );
    service.stopPolling();
  });

  test('auto-retries a scrubbed 403 using the proxy pre-deduction evidence', async () => {
    // 2026-10-13 客户机现场（定时任务「娱乐新闻」Job 69e0512b 相邻两轮）：引擎把上游
    // 403 洗成 `LLM request failed.` 的那一轮，job.state.lastError 里两个金额一个字
    // 都不剩，光看文本判不出面别，整个换模型环节失效 —— 而拿到原文的相邻那轮自动换了
    // 便宜模型并跑通。proxy 见过上游原文，它手里的面别是唯一能救回这一轮的东西。
    let job = makeGatewayJob({
      id: 'job-1',
      payload: { kind: PayloadKind.AgentTurn, message: 'Report', model: 'qwen3.6-flash' },
      state: { lastRunAtMs: 1, lastRunStatus: GatewayStatus.Ok },
    });
    const hook = vi.fn(async () => true);
    const { service, request } = makePollingService({ jobs: () => [job], onModelUnavailableFailure: hook });

    consumeRecentOpenClawTokenProxyQuotaError();
    __openClawTokenProxyTestUtils.rememberQuotaError({
      message: '预扣费额度失败, 用户剩余额度: ¥0.250996, 需要预扣费额度: ¥0.255785',
      preDeductionShortOfBalance: true,
    });

    service.startPolling();
    await vi.waitFor(() => expect(request).toHaveBeenCalled());
    job = { ...job, state: { lastRunAtMs: 2, lastRunStatus: GatewayStatus.Error, lastError: 'LLM request failed.' } };
    service.notifyGatewayReady();

    await vi.waitFor(() =>
      expect(hook).toHaveBeenCalledWith({
        jobId: 'job-1',
        modelRef: 'qwen3.6-flash',
        reason: 'model-unavailable',
      }),
    );
    service.stopPolling();
    // 模块级证据，别漏给下面的用例。
    consumeRecentOpenClawTokenProxyQuotaError();
  });

  test('a scrubbed 403 with no proxy evidence is still left alone', async () => {
    // 反向：没有这份证据时行为一个字不变 —— 「引擎说不出原因」整类不能被拉进换模型。
    consumeRecentOpenClawTokenProxyQuotaError();
    let job = makeGatewayJob({
      id: 'job-2',
      payload: { kind: PayloadKind.AgentTurn, message: 'Report', model: 'qwen3.6-flash' },
      state: { lastRunAtMs: 1, lastRunStatus: GatewayStatus.Ok },
    });
    const hook = vi.fn(async () => true);
    const { service, request } = makePollingService({ jobs: () => [job], onModelUnavailableFailure: hook });

    service.startPolling();
    await vi.waitFor(() => expect(request).toHaveBeenCalled());
    job = { ...job, state: { lastRunAtMs: 2, lastRunStatus: GatewayStatus.Error, lastError: 'LLM request failed.' } };
    service.notifyGatewayReady();
    await new Promise(resolve => setTimeout(resolve, 20));

    expect(hook).not.toHaveBeenCalled();
    service.stopPolling();
  });

  test('rate-limits retries: one hook call per cooldown window', async () => {
    let job = makeGatewayJob({
      id: 'job-1',
      payload: { kind: PayloadKind.AgentTurn, message: 'Report', model: 'qwen3.6-plus' },
      state: { lastRunAtMs: 1, lastRunStatus: GatewayStatus.Ok },
    });
    const hook = vi.fn(async () => true);
    const { service } = makePollingService({ jobs: () => [job], onModelUnavailableFailure: hook });

    service.startPolling();
    await new Promise(resolve => setTimeout(resolve, 20));

    job = { ...job, state: { lastRunAtMs: 2, lastRunStatus: GatewayStatus.Error, lastError: MODEL_ALLOWLIST_ERROR } };
    service.notifyGatewayReady();
    await vi.waitFor(() => expect(hook).toHaveBeenCalledTimes(1));

    // The retried run fails again (model genuinely gone): no second retry.
    job = { ...job, state: { lastRunAtMs: 3, lastRunStatus: GatewayStatus.Error, lastError: MODEL_ALLOWLIST_ERROR, consecutiveErrors: 2 } };
    service.notifyGatewayReady();
    await new Promise(resolve => setTimeout(resolve, 20));

    expect(hook).toHaveBeenCalledTimes(1);
    service.stopPolling();
  });

  test('ignores non-model failures and jobs without a model ref', async () => {
    let job = makeGatewayJob({
      id: 'job-1',
      payload: { kind: PayloadKind.AgentTurn, message: 'Report', model: 'qwen3.6-plus' },
      state: { lastRunAtMs: 1, lastRunStatus: GatewayStatus.Ok },
    });
    let noModelJob = makeGatewayJob({
      id: 'job-2',
      payload: { kind: PayloadKind.AgentTurn, message: 'Report' },
      state: { lastRunAtMs: 1, lastRunStatus: GatewayStatus.Ok },
    });
    const hook = vi.fn(async () => true);
    const { service } = makePollingService({
      jobs: () => [job, noModelJob],
      onModelUnavailableFailure: hook,
    });

    service.startPolling();
    job = { ...job, state: { lastRunAtMs: 2, lastRunStatus: GatewayStatus.Error, lastError: 'agent timeout' } };
    noModelJob = { ...noModelJob, state: { lastRunAtMs: 2, lastRunStatus: GatewayStatus.Error, lastError: MODEL_ALLOWLIST_ERROR } };
    service.notifyGatewayReady();
    await new Promise(resolve => setTimeout(resolve, 20));

    expect(hook).not.toHaveBeenCalled();
    service.stopPolling();
  });

  test('ignores disabled jobs', async () => {
    let job = makeGatewayJob({
      id: 'job-1',
      enabled: false,
      payload: { kind: PayloadKind.AgentTurn, message: 'Report', model: 'qwen3.6-plus' },
      state: { lastRunAtMs: 1, lastRunStatus: GatewayStatus.Ok },
    });
    const hook = vi.fn(async () => true);
    const { service } = makePollingService({ jobs: () => [job], onModelUnavailableFailure: hook });

    service.startPolling();
    job = { ...job, state: { lastRunAtMs: 2, lastRunStatus: GatewayStatus.Error, lastError: MODEL_ALLOWLIST_ERROR } };
    service.notifyGatewayReady();
    await new Promise(resolve => setTimeout(resolve, 20));

    expect(hook).not.toHaveBeenCalled();
    service.stopPolling();
  });
});

describe('CronJobService run-preflight model check', () => {
  // 只在下一轮开始前 1 分钟内检查（PREFLIGHT_WINDOW_MS = 60_000），所以
  // nextRunAtMs 要贴着现在。
  function makePreflightService(options: {
    jobs: () => Array<ReturnType<typeof makeGatewayJob>>;
    onRunPreflightModelCheck?: (info: { jobId: string; modelRef: string }) => Promise<boolean>;
  }) {
    const request = vi.fn(async <T>(method: string) => {
      if (method === 'cron.list') {
        return { jobs: options.jobs() } as T;
      }
      return {} as T;
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }),
      ensureGatewayReady: async () => {},
      onRunPreflightModelCheck: options.onRunPreflightModelCheck,
    });
    return { service, request };
  }

  test('hands over a job whose model ref was cleared (the Auto-stuck job)', async () => {
    // 2026-09-28：旧版兜底把 payload.model 清空成 Auto 之后，这一处原来以
    // `if (!modelRef) return` 早退，任务从此永久停在 Auto（实机：成语任务
    // 2026-09-27 20:13 被清空，次日仍是 Auto）。任务表单里模型是必填的
    // （TaskForm 连 auto 项都没有），用户造不出"故意不钉模型"的任务 —— 所以
    // 空 model 是损坏态，必须交下去让 main 侧按任务内容重挑一个。
    const job = makeGatewayJob({
      id: 'job-cleared',
      payload: { kind: PayloadKind.AgentTurn, message: '每日发送3个成语给我' },
      state: { nextRunAtMs: Date.now() + 1_000 },
    });
    const hook = vi.fn(async () => true);
    const { service, request } = makePreflightService({
      jobs: () => [job],
      onRunPreflightModelCheck: hook,
    });

    service.startPolling();
    service.notifyGatewayReady();
    await vi.waitFor(() =>
      expect(hook).toHaveBeenCalledWith({ jobId: 'job-cleared', modelRef: '' }),
    );
    expect(request).toHaveBeenCalled();
    service.stopPolling();
  });

  test('keeps checking a job that still carries a pinned model', async () => {
    const job = makeGatewayJob({
      id: 'job-pinned',
      payload: {
        kind: PayloadKind.AgentTurn,
        message: 'Report',
        model: 'lobsterai-server/qwen3.6-flash',
      },
      state: { nextRunAtMs: Date.now() + 1_000 },
    });
    const hook = vi.fn(async () => true);
    const { service } = makePreflightService({ jobs: () => [job], onRunPreflightModelCheck: hook });

    service.startPolling();
    service.notifyGatewayReady();
    await vi.waitFor(() =>
      expect(hook).toHaveBeenCalledWith({
        jobId: 'job-pinned',
        modelRef: 'lobsterai-server/qwen3.6-flash',
      }),
    );
    service.stopPolling();
  });

  test('never touches built-in jobs that carry no model by design', async () => {
    // heartbeat / skillCollectionReview 走的不是这条模型路径（它们本来就不带
    // model 字段），给它们补模型是纯粹的误伤 —— 这一刀保证放宽闸门只影响
    // agentTurn。
    const job = makeGatewayJob({
      id: 'job-heartbeat',
      payload: { kind: OpenClawSystemPayloadKind.Heartbeat },
      state: { nextRunAtMs: Date.now() + 1_000 },
    });
    const hook = vi.fn(async () => true);
    const { service, request } = makePreflightService({
      jobs: () => [job],
      onRunPreflightModelCheck: hook,
    });

    service.startPolling();
    service.notifyGatewayReady();
    await vi.waitFor(() => expect(request).toHaveBeenCalled());
    expect(hook).not.toHaveBeenCalled();
    service.stopPolling();
  });

  test('leaves jobs whose next run is not imminent alone', async () => {
    const job = makeGatewayJob({
      id: 'job-far',
      payload: { kind: PayloadKind.AgentTurn, message: 'Report' },
      state: { nextRunAtMs: Date.now() + 10 * 60_000 },
    });
    const hook = vi.fn(async () => true);
    const { service, request } = makePreflightService({
      jobs: () => [job],
      onRunPreflightModelCheck: hook,
    });

    service.startPolling();
    service.notifyGatewayReady();
    await vi.waitFor(() => expect(request).toHaveBeenCalled());
    expect(hook).not.toHaveBeenCalled();
    service.stopPolling();
  });

  test('checks each upcoming run at most once', async () => {
    const job = makeGatewayJob({
      id: 'job-once',
      payload: { kind: PayloadKind.AgentTurn, message: 'Report' },
      state: { nextRunAtMs: Date.now() + 1_000 },
    });
    const hook = vi.fn(async () => true);
    const { service } = makePreflightService({ jobs: () => [job], onRunPreflightModelCheck: hook });

    service.startPolling();
    service.notifyGatewayReady();
    await vi.waitFor(() => expect(hook).toHaveBeenCalledTimes(1));

    service.notifyGatewayReady();
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(hook).toHaveBeenCalledTimes(1);
    service.stopPolling();
  });
});

describe('CronJobService model auto-switch record', () => {
  // 任务钉住的模型被兜底换掉之后，要能记住「换过了、原来是哪个」—— 执行前检查靠
  // 这份记录在原模型恢复后把任务换回去（见 restoreAutoSwitchedModel）。记录存在任务
  // payload 里（引擎的 mergeCronPayload 用 `{...existing}` 透传未知字段），所以这里
  // 既测写入，也测它读回来还在。
  //
  // 界面**不读**这两个字段：模型胶囊一直如实显示 payload.model。2026-09-28 上午
  // 曾用它们把胶囊显示成 "Auto"，当天下午用户改了口径 ——「不要求切换 auto 模式了，
  // 展示切换的模型即可」—— 展示层那段判据已经删掉。
  const mockedCatalog = vi.mocked(getAllServerModelMetadata);

  beforeEach(() => {
    mockedCatalog.mockReset();
    mockedCatalog.mockReturnValue([]);
  });

  function makeAutoSwitchService(
    jobs: Array<ReturnType<typeof makeGatewayJob>>,
    options: {
      onRunPreflightModelCheck?: (info: { jobId: string; modelRef: string }) => Promise<boolean>;
    } = {},
  ) {
    const request = vi.fn(async <T>(method: string, params?: unknown) => {
      if (method === 'cron.list') {
        return { jobs } as T;
      }
      if (method === 'cron.update') {
        const update = params as { id: string; patch?: { payload?: Record<string, unknown> } };
        const target = (jobs as unknown as Array<Record<string, unknown>>).find(
          job => job.id === update.id,
        );
        if (target && update.patch?.payload) {
          target.payload = { ...(target.payload as Record<string, unknown>), ...update.patch.payload };
        }
        return (target ?? jobs[0]) as T;
      }
      return {} as T;
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }),
      ensureGatewayReady: async () => {},
      onRunPreflightModelCheck: options.onRunPreflightModelCheck,
    });
    return { service, request };
  }

  /** 每一次 cron.update 实际发出去的 payload。 */
  function payloadPatches(request: ReturnType<typeof vi.fn>): Array<Record<string, unknown>> {
    return request.mock.calls
      .filter(call => call[0] === 'cron.update')
      .map(call => (call[1] as { patch?: { payload?: Record<string, unknown> } }).patch?.payload)
      .filter((payload): payload is Record<string, unknown> => Boolean(payload));
  }

  const restore = (
    service: CronJobService,
    job: ReturnType<typeof makeGatewayJob>,
  ): Promise<void> =>
    (
      service as unknown as {
        restoreAutoSwitchedModel(target: unknown): Promise<void>;
      }
    ).restoreAutoSwitchedModel(job);

  function switchedJob(overrides: Record<string, unknown> = {}) {
    return makeGatewayJob({
      id: 'job-switch',
      payload: {
        kind: PayloadKind.AgentTurn,
        message: '每日发送3个成语',
        model: 'lobsterai-server/MiniMax-M2.5',
        modelAutoSwitchFrom: 'lobsterai-server/qwen3.6-flash',
        modelAutoSwitchTo: 'lobsterai-server/MiniMax-M2.5',
      },
      ...overrides,
    });
  }

  test('mapGatewayJob surfaces the auto-switch record', () => {
    const job = mapGatewayJob(switchedJob());

    expect(job.payload).toMatchObject({
      model: 'lobsterai-server/MiniMax-M2.5',
      modelAutoSwitchFrom: 'lobsterai-server/qwen3.6-flash',
      modelAutoSwitchTo: 'lobsterai-server/MiniMax-M2.5',
    });
  });

  test('a job that was never auto-switched carries neither field', () => {
    const job = mapGatewayJob(makeGatewayJob());

    expect(job.payload).not.toHaveProperty('modelAutoSwitchFrom');
    expect(job.payload).not.toHaveProperty('modelAutoSwitchTo');
  });

  test('notifyModelAutoSwitched writes the record into the job payload', async () => {
    const job = makeGatewayJob({
      id: 'job-switch',
      payload: {
        kind: PayloadKind.AgentTurn,
        message: '每日发送3个成语',
        model: 'lobsterai-server/MiniMax-M2.5',
      },
    });
    const { service, request } = makeAutoSwitchService([job]);

    service.notifyModelAutoSwitched({
      jobId: 'job-switch',
      fromModel: 'lobsterai-server/qwen3.6-flash',
      toModel: 'lobsterai-server/MiniMax-M2.5',
    });

    await vi.waitFor(() => {
      expect(payloadPatches(request)).toContainEqual(
        expect.objectContaining({
          model: 'lobsterai-server/MiniMax-M2.5',
          modelAutoSwitchFrom: 'lobsterai-server/qwen3.6-flash',
          modelAutoSwitchTo: 'lobsterai-server/MiniMax-M2.5',
        }),
      );
    });
  });

  test('re-notifying the same switch does not write the row again', async () => {
    // 同一次兜底会被两条钩子各推一次（失败后 / 执行前检查），两条都写就是白刷
    // 两遍任务列表。
    const job = makeGatewayJob({
      id: 'job-switch',
      payload: {
        kind: PayloadKind.AgentTurn,
        message: '每日发送3个成语',
        model: 'lobsterai-server/MiniMax-M2.5',
      },
    });
    const { service, request } = makeAutoSwitchService([job]);
    const event = {
      jobId: 'job-switch',
      fromModel: 'lobsterai-server/qwen3.6-flash',
      toModel: 'lobsterai-server/MiniMax-M2.5',
    };

    service.notifyModelAutoSwitched(event);
    await vi.waitFor(() => expect(payloadPatches(request)).toHaveLength(1));

    service.notifyModelAutoSwitched(event);
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(payloadPatches(request)).toHaveLength(1);
  });

  test('restores the original model once the catalog lists it again', async () => {
    const job = switchedJob();
    mockedCatalog.mockReturnValue([{ modelId: 'qwen3.6-flash' } as never]);
    const { service, request } = makeAutoSwitchService([job]);

    await restore(service, job);

    expect(payloadPatches(request)).toContainEqual(
      expect.objectContaining({ model: 'lobsterai-server/qwen3.6-flash' }),
    );
  });

  test('keeps the fallback model while the original is still missing from the catalog', async () => {
    const job = switchedJob();
    // 清单里只有兜底换上的那个，原模型还没回来。
    mockedCatalog.mockReturnValue([{ modelId: 'MiniMax-M2.5' } as never]);
    const { service, request } = makeAutoSwitchService([job]);

    await restore(service, job);

    expect(payloadPatches(request)).toEqual([]);
  });

  test('leaves a job alone when the user changed the model by hand', async () => {
    // 手改过就不算「自动切换态」了（model 已经不等于当初换上的那个），
    // 换不换回是用户说了算，不是这条兜底路径的战场。
    const job = switchedJob({
      payload: {
        kind: PayloadKind.AgentTurn,
        message: '每日发送3个成语',
        model: 'lobsterai-server/deepseek-v4-flash-0731',
        modelAutoSwitchFrom: 'lobsterai-server/qwen3.6-flash',
        modelAutoSwitchTo: 'lobsterai-server/MiniMax-M2.5',
      },
    });
    mockedCatalog.mockReturnValue([{ modelId: 'qwen3.6-flash' } as never]);
    const { service, request } = makeAutoSwitchService([job]);

    await restore(service, job);

    expect(payloadPatches(request)).toEqual([]);
  });

  test('still hands the job to the preflight hook when restoring blows up', async () => {
    // 换回原模型那一步抛错时（读目录、写任务都可能失败），这条执行前检查必须照旧
    // 交给 hook —— 漏掉这次调用等于让整轮检查凭空消失，比"没换回原模型"严重得多。
    const job = switchedJob({
      id: 'job-restore-throws',
      state: { nextRunAtMs: Date.now() + 1_000 },
    });
    mockedCatalog.mockImplementation(() => {
      throw new Error('catalog exploded');
    });
    const hook = vi.fn(async () => true);
    const { service } = makeAutoSwitchService([job], { onRunPreflightModelCheck: hook });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    service.startPolling();
    service.notifyGatewayReady();

    await vi.waitFor(() =>
      expect(hook).toHaveBeenCalledWith({
        jobId: 'job-restore-throws',
        modelRef: 'lobsterai-server/MiniMax-M2.5',
      }),
    );

    service.stopPolling();
    warn.mockRestore();
  });
});

describe('CronJobService rate-limit auto retry', () => {
  // 上游限流那一轮失败的重试编排（2026-10-10 用户要求）：等 5 分钟再跑，最多三次，
  // 成功一次就收手。生产默认值 5 分钟，测试注入 10ms 免得真等 —— 注入只为这一点，
  // 判据本身与时长无关：下面每条都把「重跑了没有 / 跑了几次」当作断言对象。
  //
  // 现场原文（2026-10-09 反馈包）：引擎把上游限流当 user-copy 文本透传，
  // 结构化字段一个都不带。
  const TPM_ERROR =
    '⚠️ ⚠️ ⚠️ TPM (Tokens Per Minute) limit is exceeded for model: '
    + 'lobsterai-server/deepseek-v4-pro-0813';

  /** 10ms 的等待窗口，测试不必真等 5 分钟（生产默认值见 RATE_LIMIT_RETRY_DELAY_MS）。 */
  const RETRY_DELAY_MS = 10;

  function makeRateLimitService(jobs: () => Array<ReturnType<typeof makeGatewayJob>>) {
    const request = vi.fn(async <T>(method: string) => {
      if (method === 'cron.list') {
        return { jobs: jobs() } as T;
      }
      return {} as T;
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }),
      ensureGatewayReady: async () => {},
      rateLimitRetryDelayMs: RETRY_DELAY_MS,
    });
    const runCalls = () => request.mock.calls.filter(call => call[0] === 'cron.run');
    return { service, request, runCalls };
  }

  const rateLimitedJob = (overrides: Record<string, unknown>) =>
    makeGatewayJob({
      id: 'job-1',
      payload: { kind: PayloadKind.AgentTurn, message: 'Report', model: 'deepseek-v4-pro-0813' },
      ...overrides,
    });

  test('re-runs the job once the rate-limit window has passed', async () => {
    let job = rateLimitedJob({ state: { lastRunAtMs: 1, lastRunStatus: GatewayStatus.Ok } });
    const { service, request, runCalls } = makeRateLimitService(() => [job]);

    service.startPolling();
    await vi.waitFor(() => expect(request).toHaveBeenCalled());

    job = {
      ...job,
      state: {
        lastRunAtMs: 2,
        lastRunStatus: GatewayStatus.Error,
        lastStatus: GatewayStatus.Error,
        lastError: TPM_ERROR,
      },
    };
    service.notifyGatewayReady();

    await vi.waitFor(() => expect(runCalls()).toHaveLength(1));
    expect(runCalls()[0][1]).toEqual({ id: 'job-1' });
    service.stopPolling();
  });

  test('honours the structured reason when the text carries no rate-limit wording', async () => {
    let job = rateLimitedJob({ state: { lastRunAtMs: 1, lastRunStatus: GatewayStatus.Ok } });
    const { service, request, runCalls } = makeRateLimitService(() => [job]);

    service.startPolling();
    await vi.waitFor(() => expect(request).toHaveBeenCalled());

    job = {
      ...job,
      state: {
        lastRunAtMs: 2,
        lastRunStatus: GatewayStatus.Error,
        lastStatus: GatewayStatus.Error,
        lastError: 'LLM request failed.',
        lastErrorReason: 'rate_limit',
      },
    };
    service.notifyGatewayReady();

    await vi.waitFor(() => expect(runCalls()).toHaveLength(1));
    service.stopPolling();
  });

  test('stops after three retries', async () => {
    let runAtMs = 1;
    let job = rateLimitedJob({ state: { lastRunAtMs: runAtMs, lastRunStatus: GatewayStatus.Ok } });
    const { service, request, runCalls } = makeRateLimitService(() => [job]);

    service.startPolling();
    await vi.waitFor(() => expect(request).toHaveBeenCalled());

    // 连着失败五轮：只有前三轮谈得上重试，后两轮额度已经用尽。
    for (let round = 0; round < 5; round += 1) {
      runAtMs += 1;
      job = {
        ...job,
        state: {
          lastRunAtMs: runAtMs,
          lastRunStatus: GatewayStatus.Error,
          lastStatus: GatewayStatus.Error,
          lastError: TPM_ERROR,
        },
      };
      service.notifyGatewayReady();
      await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS * 3));
    }

    expect(runCalls()).toHaveLength(3);
    service.stopPolling();
  });

  // [P-92 回归锁] episode 边界：账本用尽后，若新一轮限流失败距上一笔已结算的
  // 失败超过一个完整重试窗口（2× delay），按新事件重新计数（用户拍板的是
  // 「每次限流重试 3 次」，不是任务终身 3 次）；窗口之内则维持不重试。
  test('resets the exhausted ledger when a new rate-limit episode starts', async () => {
    // runAtMs 全程用「距上笔已结算失败 > 2× RETRY_DELAY_MS」的跳变，模拟隔了
    // 一个完整窗口之后的又一次限流。
    let runAtMs = 1_000;
    let job = rateLimitedJob({ state: { lastRunAtMs: runAtMs, lastRunStatus: GatewayStatus.Ok } });
    const { service, request, runCalls } = makeRateLimitService(() => [job]);

    service.startPolling();
    await vi.waitFor(() => expect(request).toHaveBeenCalled());

    const failAt = (ms: number) => {
      runAtMs = ms;
      job = {
        ...job,
        state: {
          lastRunAtMs: runAtMs,
          lastRunStatus: GatewayStatus.Error,
          lastStatus: GatewayStatus.Error,
          lastError: TPM_ERROR,
        },
      };
      service.notifyGatewayReady();
    };

    // 第一个 episode：3 次额度烧光（连续紧邻的失败轮，间隔 < 窗口；
    // 轮间等计时器走完，与「stops after three retries」同型）。
    for (let round = 0; round < 5; round += 1) {
      failAt(runAtMs + 1);
      await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS * 3));
    }
    expect(runCalls()).toHaveLength(3);

    // 第二个 episode：隔了超过 2× 窗口的新失败 → 账本重置，重新获得额度。
    failAt(runAtMs + RETRY_DELAY_MS * 2 + 1);
    await vi.waitFor(() => expect(runCalls()).toHaveLength(4));
    service.stopPolling();
  });

  test('a successful run cancels the pending retry', async () => {
    let job = rateLimitedJob({ state: { lastRunAtMs: 1, lastRunStatus: GatewayStatus.Ok } });
    const { service, request, runCalls } = makeRateLimitService(() => [job]);

    service.startPolling();
    await vi.waitFor(() => expect(request).toHaveBeenCalled());

    job = {
      ...job,
      state: {
        lastRunAtMs: 2,
        lastRunStatus: GatewayStatus.Error,
        lastStatus: GatewayStatus.Error,
        lastError: TPM_ERROR,
      },
    };
    service.notifyGatewayReady();
    await new Promise(resolve => setTimeout(resolve, 5));

    // 重试还没到点，任务却已经跑成功了一次 —— 用户要的正是「只要有一次成功就不要
    // 重试了」，排队中的那一枪必须撤掉。
    job = {
      ...job,
      state: { lastRunAtMs: 3, lastRunStatus: GatewayStatus.Ok, lastStatus: GatewayStatus.Ok },
    };
    service.notifyGatewayReady();
    await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS * 4));

    expect(runCalls()).toHaveLength(0);
    service.stopPolling();
  });

  test('ignores failures that are not rate limits', async () => {
    let job = rateLimitedJob({ state: { lastRunAtMs: 1, lastRunStatus: GatewayStatus.Ok } });
    const { service, request, runCalls } = makeRateLimitService(() => [job]);

    service.startPolling();
    await vi.waitFor(() => expect(request).toHaveBeenCalled());

    job = {
      ...job,
      state: {
        lastRunAtMs: 2,
        lastRunStatus: GatewayStatus.Error,
        lastStatus: GatewayStatus.Error,
        lastError: 'agent timeout',
      },
    };
    service.notifyGatewayReady();
    await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS * 3));

    expect(runCalls()).toHaveLength(0);
    service.stopPolling();
  });

  test('does not retry a rate-limit failure seen on the very first poll', async () => {
    // App 是在任务已经限流失败之后才启动的：没观察到状态跳变，不该凭空重跑 ——
    // 与 model-unavailable 那条钩子同一条纪律。
    const job = rateLimitedJob({
      state: {
        lastRunAtMs: 2,
        lastRunStatus: GatewayStatus.Error,
        lastStatus: GatewayStatus.Error,
        lastError: TPM_ERROR,
      },
    });
    const { service, runCalls } = makeRateLimitService(() => [job]);

    service.startPolling();
    await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS * 3));

    expect(runCalls()).toHaveLength(0);
    service.stopPolling();
  });
});
