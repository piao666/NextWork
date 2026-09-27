import { describe, expect, test, vi } from 'vitest';

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
}));

import { LOCAL_ACCOUNT_OWNER_KEY } from '../main/accountOwner';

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

describe('CronJobService account owner scoping', () => {
  // ownerScope 缺席时整个过滤关闭（见 cronJobService.ts 的 ScheduledTaskOwnerScope 注释），
  // 所以下面每个用例都必须显式传入，否则测的是"没接隔离"的那条路径。
  const makeOwnerScope = (ownerKey: string, owners: Record<string, string>) => {
    const map = new Map(Object.entries(owners));
    const saved: Array<readonly [string, string]> = [];
    return {
      saved,
      scope: {
        getOwnerAccountKey: () => ownerKey,
        loadOwners: () => map,
        saveOwners: (entries: ReadonlyArray<readonly [string, string]>) => {
          for (const [id, owner] of entries) {
            map.set(id, owner);
            saved.push([id, owner] as const);
          }
        },
      },
    };
  };

  test('hides another account\'s runs from the global run history', async () => {
    const myJob = makeGatewayJob({ id: 'job-mine', name: 'My task' });
    const otherJob = makeGatewayJob({ id: 'job-other', name: 'Other task' });
    const entries = [
      { ts: 3, jobId: 'job-other', status: GatewayStatus.Ok, runAtMs: 3 },
      { ts: 2, jobId: 'job-mine', status: GatewayStatus.Ok, runAtMs: 2 },
      { ts: 1, jobId: 'job-other', status: GatewayStatus.Ok, runAtMs: 1 },
    ];
    const { scope } = makeOwnerScope('account:a', {
      'job-mine': 'account:a',
      'job-other': 'account:b',
    });
    const service = new CronJobService({
      getGatewayClient: () => ({
        request: async <T>(method: string) => {
          if (method === 'cron.list') return { jobs: [myJob, otherJob] } as T;
          if (method === 'cron.runs') return { entries } as T;
          return {} as T;
        },
      }),
      ensureGatewayReady: async () => {},
      ownerScope: scope,
    });

    const runs = await service.listAllRuns(10, 0);

    // cron.runs 的 scope:'all' 回的是全设备记录、只有 jobId，闸只能加在这里：
    // 少了它 B 打开运行历史就能看到 A 的任务名、状态与报错。
    expect(runs.map(run => run.taskId)).toEqual(['job-mine']);
  });

  test('refuses to read another account\'s run history or run count', async () => {
    const otherJob = makeGatewayJob({ id: 'job-other', name: 'Other task' });
    const gateways: Array<{ method: string; params?: unknown }> = [];
    const { scope } = makeOwnerScope('account:a', { 'job-other': 'account:b' });
    const service = new CronJobService({
      getGatewayClient: () => ({
        request: async <T>(method: string, params?: unknown) => {
          gateways.push({ method, params });
          if (method === 'cron.list') return { jobs: [otherJob] } as T;
          return {} as T;
        },
      }),
      ensureGatewayReady: async () => {},
      ownerScope: scope,
    });

    // 这两条是直接打引擎的 cron.runs，不经过 listGatewayJobs 的任务过滤，
    // 所以必须自己判一次归属 —— 否则靠残留 jobId 就能问出别人任务的运行记录。
    expect(await service.listRuns('job-other')).toEqual([]);
    expect(await service.countRuns('job-other')).toBe(0);
    expect(gateways.filter(call => call.method === 'cron.runs')).toEqual([]);
  });

  test('claims unregistered legacy jobs to the current account instead of hiding them', async () => {
    const legacyJob = makeGatewayJob({ id: 'job-legacy', name: 'Legacy task' });
    const entries = [
      { ts: 1, jobId: 'job-legacy', status: GatewayStatus.Ok, runAtMs: 1 },
    ];
    const { scope, saved } = makeOwnerScope('account:a', {});
    const service = new CronJobService({
      getGatewayClient: () => ({
        request: async <T>(method: string) => {
          if (method === 'cron.list') return { jobs: [legacyJob] } as T;
          if (method === 'cron.runs') return { entries } as T;
          return {} as T;
        },
      }),
      ensureGatewayReady: async () => {},
      ownerScope: scope,
    });

    const runs = await service.listAllRuns(10, 0);

    // 老账号升级上来的任务没有任何归属记录：就地认领后必须放行，否则老用户
    // 升级后任务列表看得见、运行历史却整片空掉。
    expect(runs.map(run => run.taskId)).toEqual(['job-legacy']);
    expect(saved).toEqual([['job-legacy', 'account:a']]);
  });

  test('does not filter runs while no account is signed in', async () => {
    const otherJob = makeGatewayJob({ id: 'job-other', name: 'Other task' });
    const entries = [
      { ts: 1, jobId: 'job-other', status: GatewayStatus.Ok, runAtMs: 1 },
    ];
    const { scope } = makeOwnerScope(LOCAL_ACCOUNT_OWNER_KEY, { 'job-other': 'account:b' });
    const service = new CronJobService({
      getGatewayClient: () => ({
        request: async <T>(method: string) => {
          if (method === 'cron.list') return { jobs: [otherJob] } as T;
          if (method === 'cron.runs') return { entries } as T;
          return {} as T;
        },
      }),
      ensureGatewayReady: async () => {},
      ownerScope: scope,
    });

    expect((await service.listAllRuns(10, 0)).map(run => run.taskId)).toEqual(['job-other']);
    expect(await service.listRuns('job-other')).toHaveLength(1);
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
        ts: 2,
        jobId: 'job-1',
        status: GatewayStatus.Error,
        runAtMs: 2,
        error: 'delivery failed',
        deliveryError: 'delivery failed',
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
    expect(service.getJobDeliverySync('wx-job')).toEqual({
      mode: DeliveryMode.Announce,
      channel: 'openclaw-weixin',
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

  test('suppresses delivery-only error to success', () => {
    const deliveryError = '鈿狅笍 鉁夛笍 Message failed';
    const run = mapGatewayRun({
      ...baseEntry,
      status: GatewayStatus.Error,
      error: deliveryError,
      deliveryStatus: 'not-delivered',
      deliveryError,
      summary: 'Agent produced a valid summary',
    });
    expect(run.status).toBe(TaskStatus.Success);
    expect(run.error).toBeNull();
    expect(run.summary).toBe('Agent produced a valid summary');
    expect(run.deliveryError).toBe(deliveryError);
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
  test('rewrites legacy macOS OpenClaw userData paths to the current app profile', () => {
    const input = [
      'save to ~/Library/Application Support/NextClaw/openclaw/state/workspace-main/reports/',
      'run /Users/du/Library/Application Support/LobsterAI/openclaw/state/workspace-main/reports/generate.py',
    ].join('\n');

    expect(normalizeScheduledTaskRuntimePaths(input)).toBe([
      'save to ~/Library/Application Support/NextWork/openclaw/state/workspace-main/reports/',
      'run /Users/du/Library/Application Support/NextWork/openclaw/state/workspace-main/reports/generate.py',
    ].join('\n'));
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

  test('suppresses delivery-only error when delivery mode is none', () => {
    const state = mapGatewayTaskState(
      {
        lastRunStatus: GatewayStatus.Error,
        lastError: '鈿狅笍 鉁夛笍 Message failed',
        lastDeliveryStatus: 'not-delivered',
        lastDeliveryError: '鈿狅笍 鉁夛笍 Message failed',
      },
      DeliveryMode.None,
    );
    expect(state.lastStatus).toBe(TaskStatus.Success);
    expect(state.lastError).toBeNull();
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
      expect(hook).toHaveBeenCalledWith({ jobId: 'job-1', modelRef: 'qwen3.6-plus' }),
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
