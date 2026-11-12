import BetterSqlite3 from 'better-sqlite3';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { listDroppedRuns, writeDroppedRun } from './droppedRunLedger';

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
    // 1027 现场：工坊「自动查找周期」打开后，引擎按 workspace 各建一条这个任务，
    // 客户端没过滤 ⇒ 用户看到一屏 skill-history-scan-<agentId>，点删除被引擎回
    // `system-owned monitor jobs cannot be removed by cron clients`。
    const historyScanJob = makeGatewayJob({
      id: 'skill-history-scan-main',
      name: 'skill-history-scan-main',
      payload: { kind: OpenClawSystemPayloadKind.SkillHistoryScan },
    });
    const service = new CronJobService({
      getGatewayClient: () => ({
        request: async <T>() =>
          ({ jobs: [heartbeatJob, skillReviewJob, historyScanJob, userJob] }) as T,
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

  // 2026-11-06 现场：扫描周期置 0 / agent 消失后，引擎把 skill-history-scan-*
  // 的系统 job 收敛删除，task_runs 里它名下的历史行残留。jobId 匹配不到活 job，
  // internalJobIds 盖不住，孤儿行以 summary 当标题、顶着「任务已删除」混进
  // 全局运行历史（"skill history scan completed" / "Skill history scan
  // failed for ...: FailoverError: ..."）。
  test('hides orphaned skill-history-scan runs whose job was converged away', async () => {
    const userJob = makeGatewayJob({ id: 'user-job-1', name: 'User task 1' });
    const entries = [
      {
        ts: 3,
        jobId: 'skill-history-scan-gone',
        status: GatewayStatus.Error,
        runAtMs: 3,
        summary:
          'Skill history scan failed for C:\\state\\workspace-twin-x: FailoverError: Unknown model: lobsterai-server/deepseek-v4.1-flash-1017',
      },
      { ts: 2, jobId: 'skill-history-scan-gone', status: GatewayStatus.Ok, runAtMs: 2, summary: 'skill history scan completed' },
      { ts: 1, jobId: 'skill-history-scan-gone', status: GatewayStatus.Skipped, runAtMs: 1, summary: 'skill history scan disabled' },
      { ts: 0, jobId: 'user-job-1', status: GatewayStatus.Ok, runAtMs: 0 },
    ];
    const service = new CronJobService({
      getGatewayClient: () => ({
        request: async <T>(method: string, params?: unknown) => {
          if (method === 'cron.list') {
            return { jobs: [userJob] } as T;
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

    const runs = await service.listAllRuns(10, 0);

    expect(runs.map(run => run.taskId)).toEqual(['user-job-1']);
  });

  // 用户自己的任务删了之后，历史行照旧显示（打「任务已删除」标）——孤儿过滤
  // 只吃 skill history scan 的三条引擎常量，不能把普通用户历史也吞了。
  test('keeps orphaned user-task runs visible', async () => {
    const userJob = makeGatewayJob({ id: 'user-job-1', name: 'User task 1' });
    const entries = [
      { ts: 2, jobId: 'deleted-user-job', status: GatewayStatus.Ok, runAtMs: 2, summary: '每日文案 done' },
      { ts: 1, jobId: 'user-job-1', status: GatewayStatus.Ok, runAtMs: 1 },
    ];
    const service = new CronJobService({
      getGatewayClient: () => ({
        request: async <T>(method: string, params?: unknown) => {
          if (method === 'cron.list') {
            return { jobs: [userJob] } as T;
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

    const runs = await service.listAllRuns(10, 0);

    expect(runs.map(run => run.taskId)).toEqual(['deleted-user-job', 'user-job-1']);
    expect(runs[0].taskDeleted).toBe(true);
  });

  // 翻页保险丝：行数被过滤掉太多时单次加载最多翻 MAX_RUN_HISTORY_PAGES 页，
  // 不把整本 run log 翻完（引擎侧每页都是一次全表读）。
  test('stops paging after the fuse limit even when visible runs are not filled', async () => {
    const userJob = makeGatewayJob({ id: 'user-job-1', name: 'User task 1' });
    let runsRequests = 0;
    const service = new CronJobService({
      getGatewayClient: () => ({
        request: async <T>(method: string, params?: unknown) => {
          if (method === 'cron.list') {
            return { jobs: [userJob] } as T;
          }
          if (method === 'cron.runs') {
            runsRequests++;
            const runParams = params as { offset?: number; limit?: number } | undefined;
            const limit = runParams?.limit ?? 50;
            // 全是孤儿 scan 行的库：翻不完，但保险丝必须在 10 页内停。
            const offset = runParams?.offset ?? 0;
            const entries = Array.from({ length: limit }, (_, i) => ({
              ts: offset + i,
              jobId: 'skill-history-scan-gone',
              status: GatewayStatus.Ok,
              runAtMs: offset + i,
              summary: 'skill history scan completed',
            }));
            return { entries } as T;
          }
          return {} as T;
        },
      }),
      ensureGatewayReady: async () => {},
    });

    const runs = await service.listAllRuns(200, 0);

    expect(runs).toEqual([]);
    expect(runsRequests).toBeLessThanOrEqual(10);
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

    // [P-56/S10a] 2026-10-21：渠道解析失败不再被洗白为 success——job-1-2 保持
    // error，status=success 过滤器只匹配真正的成功轮（job-1-3）。
    expect(runs.map(run => run.id)).toEqual(['job-1-3']);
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

  // 2026-11-12 测试反馈（诊断包 定时 分享一首古诗 ca63bbd6，job afd0d132）：
  // 「10:16:03 有两条、重跑那条不在最上面」。列表请求（10:16:05.328）早于引擎
  // finished 事件（10:16:05.601）273ms，`job.state.runningAtMs` 还是陈旧的；引擎
  // 随后为同一轮补写了 task_runs 行（`runAtMs` 与 `runningAtMs` 同源，毫秒相等）。
  // 合成行必须让位给引擎真行，否则同一轮列两条、同毫秒稳定排序还把合成行压后。
  test('synthesized running run yields to the engine row for the same start millisecond', async () => {
    const runningAtMs = 1_700_000_000_000;
    const job = makeGatewayJob({
      id: 'job-1',
      name: '分享一首古诗',
      state: { runningAtMs },
    });
    const service = new CronJobService({
      getGatewayClient: () => ({
        request: async <T>(method: string) => {
          if (method === 'cron.list') {
            return { jobs: [job] } as T;
          }
          if (method === 'cron.runs') {
            return {
              entries: [{
                ts: runningAtMs + 1900,
                runAtMs: runningAtMs,
                jobId: 'job-1',
                jobName: '分享一首古诗',
                status: GatewayStatus.Error,
                error: '当前余额不足，请企业管理员充值后继续使用',
                durationMs: 1900,
              }],
            } as T;
          }
          return {} as T;
        },
      }),
      ensureGatewayReady: async () => {},
    });

    const runs = await service.listRuns('job-1', 10, 0);

    expect(runs).toHaveLength(1);
    expect(runs[0].id).toBe(`job-1-${runningAtMs + 1900}`);
    expect(runs[0].status).toBe(TaskStatus.Error);
    expect(runs.some(run => run.status === TaskStatus.Running)).toBe(false);
  });

  test('synthesized running run yields to the engine row across jobs as well', async () => {
    const runningAtMs = 1_700_000_000_000;
    const job = makeGatewayJob({
      id: 'job-1',
      name: '分享一首古诗',
      state: { runningAtMs },
    });
    const service = new CronJobService({
      getGatewayClient: () => ({
        request: async <T>(method: string) => {
          if (method === 'cron.list') {
            return { jobs: [job] } as T;
          }
          if (method === 'cron.runs') {
            return {
              entries: [{
                ts: runningAtMs + 1900,
                runAtMs: runningAtMs,
                jobId: 'job-1',
                jobName: '分享一首古诗',
                status: GatewayStatus.Error,
                error: '当前余额不足，请企业管理员充值后继续使用',
                durationMs: 1900,
              }],
            } as T;
          }
          return {} as T;
        },
      }),
      ensureGatewayReady: async () => {},
    });

    const runs = await service.listAllRuns(10, 0);

    expect(runs).toHaveLength(1);
    expect(runs[0].id).toBe(`job-1-${runningAtMs + 1900}`);
    expect(runs.some(run => run.status === TaskStatus.Running)).toBe(false);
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

  // BUG-007（2026-11-03）：引擎 cron.runs 的 entry.model 只在正路 finalize 写入，
  // 重试/恢复轮可以缺；本地会话消息的 metadata.model 由三方写入方保证齐全。
  // 此处回归锁「listRuns/listAllRuns 按时间窗回填」的显示层补齐，probe 缺席
  // （deps 不注入）时行为与从前完全一致。
  describe('BUG-007 model backfill from session', () => {
    const startedAtMs = Date.parse('2026-11-03T09:50:00.000Z');
    const finishedAtMs = Date.parse('2026-11-03T09:51:00.000Z');

    function makeModelService(
      entries: Array<Record<string, unknown>>,
      probe?: (info: { sessionId: string; startedAtMs: number; finishedAtMs: number }) => string | null,
    ) {
      const service = new CronJobService({
        getGatewayClient: () => ({
          request: async <T>(method: string) => {
            if (method === 'cron.list') {
              return { jobs: [makeGatewayJob({ id: 'job-1', name: 'User task' })] } as T;
            }
            if (method === 'cron.runs') {
              return { entries } as T;
            }
            return {} as T;
          },
        }),
        ensureGatewayReady: async () => {},
        getSessionModelForRun: probe,
      });
      return service;
    }

    test('backfills model via probe with the padded time window', async () => {
      const probe = vi.fn(() => 'glm-4.7-flash');
      const service = makeModelService(
        [{
          ts: finishedAtMs,
          runAtMs: startedAtMs,
          jobId: 'job-1',
          status: GatewayStatus.Ok,
          sessionId: 'sess-1',
        }],
        probe,
      );

      const runs = await service.listRuns('job-1', 10, 0);

      expect(runs).toHaveLength(1);
      expect(runs[0].model).toBe('glm-4.7-flash');
      expect(probe).toHaveBeenCalledTimes(1);
      expect(probe).toHaveBeenCalledWith({
        sessionId: 'sess-1',
        startedAtMs: startedAtMs - 1_000,
        finishedAtMs: finishedAtMs + 5_000,
      });
    });

    test('keeps entry model untouched when the engine already wrote one', async () => {
      const probe = vi.fn(() => 'should-not-be-used');
      const service = makeModelService(
        [{
          ts: finishedAtMs,
          runAtMs: startedAtMs,
          jobId: 'job-1',
          status: GatewayStatus.Ok,
          sessionId: 'sess-1',
          model: 'kimi-k3',
        }],
        probe,
      );

      const runs = await service.listRuns('job-1', 10, 0);

      expect(runs[0].model).toBe('kimi-k3');
      expect(probe).not.toHaveBeenCalled();
    });

    test('stays null when the probe finds nothing in the window', async () => {
      const service = makeModelService(
        [{
          ts: finishedAtMs,
          runAtMs: startedAtMs,
          jobId: 'job-1',
          status: GatewayStatus.Ok,
          sessionId: 'sess-1',
        }],
        () => null,
      );

      const runs = await service.listRuns('job-1', 10, 0);

      expect(runs[0].model).toBeNull();
    });

    test('never backfills a running run (no finishedAt yet)', async () => {
      const probe = vi.fn(() => 'glm-4.7-flash');
      const service = makeModelService(
        [{
          ts: finishedAtMs,
          runAtMs: startedAtMs,
          jobId: 'job-1',
          status: GatewayStatus.Ok,
          sessionId: 'sess-1',
          action: 'delivering',
        }],
        probe,
      );

      const runs = await service.listRuns('job-1', 10, 0);

      expect(runs[0].status).toBe(TaskStatus.Running);
      expect(runs[0].model).toBeNull();
      expect(probe).not.toHaveBeenCalled();
    });

    test('probe throwing must not break the run list', async () => {
      const service = makeModelService(
        [{
          ts: finishedAtMs,
          runAtMs: startedAtMs,
          jobId: 'job-1',
          status: GatewayStatus.Ok,
          sessionId: 'sess-1',
        }],
        () => {
          throw new Error('probe exploded');
        },
      );

      const runs = await service.listRuns('job-1', 10, 0);

      expect(runs).toHaveLength(1);
      expect(runs[0].model).toBeNull();
    });

    test('listAllRuns backfills too, and runs without sessionId stay untouched', async () => {
      const probe = vi.fn(({ sessionId }: { sessionId: string }) =>
        sessionId === 'sess-1' ? 'glm-4.7-flash' : 'unexpected-call');
      const service = makeModelService(
        [
          {
            ts: finishedAtMs,
            runAtMs: startedAtMs,
            jobId: 'job-1',
            status: GatewayStatus.Ok,
            sessionId: 'sess-1',
          },
          {
            ts: finishedAtMs + 60_000,
            runAtMs: startedAtMs + 60_000,
            jobId: 'job-1',
            status: GatewayStatus.Error,
            error: 'agent failed',
          },
        ],
        probe,
      );

      const runs = await service.listAllRuns(10, 0);

      expect(runs).toHaveLength(2);
      expect(runs.find(run => run.sessionId === 'sess-1')?.model).toBe('glm-4.7-flash');
      expect(runs.find(run => run.sessionId === null)?.model).toBeNull();
      expect(probe).toHaveBeenCalledTimes(1);
    });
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

// 【1112】定时任务会话的消息模型标签在 turn 起飞时同步取数（openclawRuntimeAdapter
// 的 ensureActiveTurn），取的就是这里缓存的 payload.model —— 换挡
// （applyCronModelFallback → updateJob）改的也正是它。缓存跟不上就会出现「结构
// qwen3.6-plus、结尾 kimi-k3.1-pro」这种同一轮两个模型名。
describe('CronJobService job model cache', () => {
  test('caches the pinned payload.model on add and update for synchronous lookups', async () => {
    const added = makeGatewayJob({
      id: 'cron-job',
      payload: { kind: PayloadKind.AgentTurn, message: 'brief', model: 'lobsterai-server/qwen3.6-plus' },
    });
    const updated = makeGatewayJob({
      id: 'cron-job',
      payload: { kind: PayloadKind.AgentTurn, message: 'brief', model: 'lobsterai-server/doubao-seed-2-0-pro-260215' },
    });
    // 第三次 update 把模型钉去掉（payload.model 为空）—— 引擎侧 cron.update 的
    // patch 语义，这里 mock 出「更新后的 job 不再带 model」。
    const cleared = makeGatewayJob({
      id: 'cron-job',
      payload: { kind: PayloadKind.AgentTurn, message: 'brief' },
    });
    let updateCalls = 0;
    const service = new CronJobService({
      getGatewayClient: () => ({
        // normalizeJobSessionTarget 会先发一次 cron.get（getJobRaw），只有
        // cron.update 的返回才是「改完的 job」—— 按 method 分派，别按次数。
        request: async <T>(method: string) => {
          if (method === 'cron.add') return added as T;
          if (method === 'cron.update') {
            updateCalls += 1;
            return (updateCalls === 1 ? updated : cleared) as T;
          }
          return added as T;
        },
      }),
      ensureGatewayReady: async () => {},
    });

    await service.addJob({
      name: '文案',
      description: '',
      enabled: true,
      schedule: { kind: 'cron', expr: '0 13 * * *' },
      sessionTarget: SessionTarget.Isolated,
      wakeMode: WakeMode.Now,
      payload: {
        kind: PayloadKind.AgentTurn,
        message: 'brief',
        model: 'lobsterai-server/qwen3.6-plus',
      },
      delivery: { mode: DeliveryMode.None },
    });
    expect(service.getJobModelSync('cron-job')).toBe('lobsterai-server/qwen3.6-plus');

    // 换挡走的是 updateJob —— 缓存必须跟着换，否则下一轮 turn 起飞时 seed 的
    // 还是旧模型，用户点了重试界面仍然显示旧名字。
    await service.updateJob('cron-job', {
      payload: {
        kind: PayloadKind.AgentTurn,
        message: 'brief',
        model: 'lobsterai-server/doubao-seed-2-0-pro-260215',
      },
    });
    expect(service.getJobModelSync('cron-job')).toBe('lobsterai-server/doubao-seed-2-0-pro-260215');

    // 没钉模型 = 跑 agent 默认，适配器据此回落，缓存里不该留残值。
    await service.updateJob('cron-job', {
      payload: { kind: PayloadKind.AgentTurn, message: 'brief' },
    });
    expect(service.getJobModelSync('cron-job')).toBeNull();

    expect(service.getJobModelSync('missing-job')).toBeNull();
  });
});

// [1110 需求] announce 投递默认下发 bestEffort=true：引擎的 bestEffort 分支让
// 「通知没送出去（如钉钉连接器被关）」只降级为未投递，任务主体不再整轮 error。
// none/webhook 不盖；显式 boolean 照传（将来做开关时直接用）。
describe('CronJobService announce bestEffort on add/update', () => {
  test('cron.add stamps bestEffort=true on announce delivery', async () => {
    const request = vi.fn(async <T>(method: string) => {
      if (method === 'cron.add') {
        return makeGatewayJob({
          id: 'wx-job',
          delivery: { mode: DeliveryMode.Announce, channel: 'openclaw-weixin', to: 'x@im.wechat' },
        }) as T;
      }
      return {} as T;
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }),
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

    const addCall = request.mock.calls.find(([method]) => method === 'cron.add');
    expect(addCall?.[1]).toMatchObject({
      delivery: {
        mode: DeliveryMode.Announce,
        channel: 'openclaw-weixin',
        to: 'x@im.wechat',
        bestEffort: true,
      },
    });
  });

  test('cron.update passes an explicit bestEffort through untouched', async () => {
    const request = vi.fn(async <T>(method: string) => {
      if (method === 'cron.update') {
        return makeGatewayJob({
          id: 'wx-job',
          delivery: {
            mode: DeliveryMode.Announce,
            channel: 'openclaw-weixin',
            to: 'x@im.wechat',
            bestEffort: false,
          },
        }) as T;
      }
      return {} as T;
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }),
      ensureGatewayReady: async () => {},
    });

    await service.updateJob('wx-job', {
      delivery: {
        mode: DeliveryMode.Announce,
        channel: 'openclaw-weixin',
        to: 'x@im.wechat',
        bestEffort: false,
      },
    });

    const updateCall = request.mock.calls.find(([method]) => method === 'cron.update');
    expect(updateCall?.[1]).toMatchObject({
      id: 'wx-job',
      patch: {
        delivery: { bestEffort: false },
      },
    });
  });

  test('webhook and none delivery carry no bestEffort', async () => {
    const request = vi.fn(async <T>(method: string) => {
      if (method === 'cron.add') {
        return makeGatewayJob({
          id: 'hook-job',
          delivery: { mode: DeliveryMode.Webhook, to: 'https://example.com/hook' },
        }) as T;
      }
      if (method === 'cron.update') {
        return makeGatewayJob({ id: 'none-job', delivery: { mode: DeliveryMode.None } }) as T;
      }
      return {} as T;
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }),
      ensureGatewayReady: async () => {},
    });

    await service.addJob({
      name: 'Hook task',
      description: '',
      enabled: true,
      schedule: { kind: 'cron', expr: '0 13 * * *' },
      sessionTarget: SessionTarget.Isolated,
      wakeMode: WakeMode.Now,
      payload: { kind: PayloadKind.AgentTurn, message: 'brief' },
      delivery: { mode: DeliveryMode.Webhook, to: 'https://example.com/hook' },
    });
    const addCall = request.mock.calls.find(([method]) => method === 'cron.add');
    expect((addCall?.[1] as { delivery?: { bestEffort?: boolean } }).delivery).not.toHaveProperty(
      'bestEffort',
    );

    await service.updateJob('none-job', { delivery: { mode: DeliveryMode.None } });
    const updateCall = request.mock.calls.find(([method]) => method === 'cron.update');
    expect((updateCall?.[1] as { patch?: { delivery?: { bestEffort?: boolean } } }).patch?.delivery).not.toHaveProperty(
      'bestEffort',
    );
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

  // [2026-11-05 回归锁] runId 必须透传到 run 行：运行历史弹窗靠它把整会话切片成
  // 「本轮 run」的消息（见 messageDisplayUtils.sliceMessagesForCronRun）。此前整块
  // 丢弃，弹窗只能整会话渲染多轮叠加的内容。缺席（老记录）时为 null。
  test('maps the engine runId through for run-session slicing', () => {
    const withRunId = mapGatewayRun({ ...baseEntry, runId: 'e6e75a19-d300-4110' });
    expect(withRunId.runId).toBe('e6e75a19-d300-4110');

    const withoutRunId = mapGatewayRun(baseEntry);
    expect(withoutRunId.runId).toBeNull();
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

  test('preserves engine channel-required failure for a none-mode job run', () => {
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
    expect(run.status).toBe(TaskStatus.Error);
    expect(run.error).toContain('Channel is required');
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

  test('preserves channel-required failure for an announce run without an explicit target', () => {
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
    expect(run.status).toBe(TaskStatus.Error);
    expect(run.error).toContain('Channel is required');
  });

  test('preserves channel-required failure for an announce run routed to last', () => {
    const run = mapGatewayRun(
      {
        ...baseEntry,
        status: GatewayStatus.Error,
        error: 'Channel is required (no configured channels detected).',
        summary: 'Agent produced a valid summary',
      },
      { mode: DeliveryMode.Announce, channel: 'last' },
    );
    expect(run.status).toBe(TaskStatus.Error);
    expect(run.error).toContain('Channel is required');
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
  // 2026-11-07 用户截图：列表里出现英文任务名 `daily-idiom-share`。引擎的 job 有两套
  // 名字 —— name 是路由/去重身份（对话里由模型建的任务常是英文 slug），displayName
  // 才是「Human-readable label」。不映射它，UI 就只有 slug 可显示。
  test('carries the engine displayName through, sanitized, for human-readable labels', () => {
    const task = mapGatewayJob(
      makeGatewayJob({ name: 'daily-idiom-share', displayName: '  LobsterAI 每日成语分享 ' }),
    );
    // displayName 只做展示，不参与路由/去重身份；仍要过品牌消毒。
    expect(task.name).toBe('daily-idiom-share');
    expect(task.displayName).toBe('NextWork 每日成语分享');
  });

  test('omits a blank displayName so the UI falls back to name cleanly', () => {
    expect(mapGatewayJob(makeGatewayJob({ displayName: '   ' })).displayName).toBeUndefined();
    // 老 job 没有这个字段
    expect(mapGatewayJob(makeGatewayJob()).displayName).toBeUndefined();
  });

  test('keeps native cron fields without legacy wrappers', () => {    const job = mapGatewayJob({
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

    // [1110] 该 job 同时缺 bestEffort，一并补盖（见下面那组专测）。
    expect(patch).toEqual({
      sessionTarget: SessionTarget.Isolated,
      delivery: { mode: DeliveryMode.Announce, bestEffort: true },
    });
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

  // [1110 需求] 存量 announce 任务补盖 bestEffort=true：连接器关闭时任务主体降级
  // 为「运行成功 + 未投递徽标」，而不是整轮 error。引擎的 bestEffort 分支
  // （delivery-dispatch）早已就绪，此前客户端从未下发过这个字段。
  describe('announce bestEffort stamping', () => {
    test('stamps bestEffort on an announce job that never set it', () => {
      const patch = buildGatewayJobRepairPatch(makeGatewayJob({
        delivery: { mode: DeliveryMode.Announce, channel: 'dingtalk-connector', to: '060600' },
      }) as never);

      expect(patch).toEqual({
        delivery: { mode: DeliveryMode.Announce, bestEffort: true },
      });
    });

    test('does not re-stamp once bestEffort is already true (idempotent)', () => {
      expect(
        buildGatewayJobRepairPatch(makeGatewayJob({
          delivery: {
            mode: DeliveryMode.Announce,
            channel: 'dingtalk-connector',
            to: '060600',
            bestEffort: true,
          },
        }) as never),
      ).toBeNull();
    });

    test('respects an explicit bestEffort=false (future opt-out switch)', () => {
      expect(
        buildGatewayJobRepairPatch(makeGatewayJob({
          delivery: {
            mode: DeliveryMode.Announce,
            channel: 'dingtalk-connector',
            to: '060600',
            bestEffort: false,
          },
        }) as never),
      ).toBeNull();
    });

    test('leaves webhook and none delivery alone', () => {
      expect(
        buildGatewayJobRepairPatch(makeGatewayJob({
          delivery: { mode: DeliveryMode.Webhook, to: 'https://example.com/hook' },
        }) as never),
      ).toBeNull();
      expect(
        buildGatewayJobRepairPatch(makeGatewayJob({
          delivery: { mode: DeliveryMode.None },
        }) as never),
      ).toBeNull();
    });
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

  test('a scrubbed 403 with no proxy evidence falls to the any-error catch-all', async () => {
    // 2026-11-11 用户拍板（原话「只要任何报错就给我切换模型，重试」）：没有 proxy
    // 证据、model-unavailable / context-overflow 两条判据都不认领的洗后模板，旧语义
    // 是整类放着不动 —— 现在 any-error catch-all 接走换模型重跑。现场正是它要堵的
    // 洞（诊断包 8d471d3d）：glm-5.1 被上游下线，判词第三形态两条判据全哑火。
    // 真欠费的防churn不靠「不认识就不动」，靠 isCatchAllModelFallbackEligible 的
    // 欠费排除项（文本 + proxy 证据双路）。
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
    await vi.waitFor(() =>
      expect(hook).toHaveBeenCalledWith({
        jobId: 'job-2',
        modelRef: 'qwen3.6-flash',
        reason: 'any-error',
      }),
    );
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

  test('any-error claims unknown-cause failures; jobs without a model ref stay out', async () => {
    // 2026-11-11 any-error catch-all：判不出成因的失败（'agent timeout' 文本没有
    // lastDurationMs 时长证据，超时钩子也不认领）也换模型重跑；但没有 modelRef 的
    // 任务走引擎 auto 路由，这条钩子不掺和（modelRef 闸在 catch-all 之后，保持原样）。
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
    await vi.waitFor(() =>
      expect(hook).toHaveBeenCalledWith({
        jobId: 'job-1',
        modelRef: 'qwen3.6-plus',
        reason: 'any-error',
      }),
    );
    // 没有模型 ref 的 job-2（哪怕 error 是 allowlist 形态）不进这条钩子。
    expect(hook).toHaveBeenCalledTimes(1);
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

describe('CronJobService BUG-004 timeout auto retry', () => {
  /**
   * 现场锚定（2026-10-15 诊断包 d:\tmp\bug004-diag，run 9b9c52b3 / job d115b4f6）：
   * job 配 timeoutSeconds=1000，run 跑到 1005428ms 被墙钟 abort。引擎两种报法都要认：
   *   ① job 级 error 直报 `LLM request timed out.`（job cc902030 现场）；
   *   ② 会话级被洗成 `⚠️ Agent couldn't generate a response…`（归类 ModelNoVisibleReply）。
   * 用户拍板（2026-11-03 原话）：「定时任务这块报错，自动重试3次，如果还是不行停止，
   * 并且记录报错内容，超时等报错」。
   */
  const TIMEOUT_ERROR_RAW = 'LLM request timed out.';
  const TIMEOUT_ERROR_SCRUBBED =
    '⚠️ Agent couldn\'t generate a response. Note: some tool actions may have '
    + 'already been executed — please verify before retrying.';

  function makeTimeoutPollingService(options: {
    jobs: () => Array<ReturnType<typeof makeGatewayJob>>;
    onRunTimeoutFailure?: (info: { jobId: string; attempt: number }) => Promise<boolean>;
    onTimeoutRetriesExhausted?: (info: { jobId: string; attempts: number }) => void;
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
      onRunTimeoutFailure: options.onRunTimeoutFailure,
      onTimeoutRetriesExhausted: options.onTimeoutRetriesExhausted,
    });
    return { service, request };
  }

  function makeTimeoutJob(lastError: string) {
    return makeGatewayJob({
      id: 'job-t1',
      payload: {
        kind: PayloadKind.AgentTurn,
        message: 'Report',
        model: 'deepseek-v4-pro-0813',
        timeoutSeconds: 1000,
      },
      state: { lastRunAtMs: 1, lastRunStatus: GatewayStatus.Ok },
    });
  }

  /** 超时失败态的 job state（时长贴 1000s 上限，BUG-004 现场原值）。 */
  const timedOutState = (lastError: string, runAtMs: number) => ({
    lastRunAtMs: runAtMs,
    lastRunStatus: GatewayStatus.Error,
    lastError,
    lastDurationMs: 1_005_428,
  });

  test('形态①（原文直报）：状态跳变为超时 → 触发同模型重跑钩子', async () => {
    let job = makeTimeoutJob(TIMEOUT_ERROR_RAW);
    const hook = vi.fn(async () => true);
    const { service } = makeTimeoutPollingService({ jobs: () => [job], onRunTimeoutFailure: hook });

    service.startPolling();
    await vi.waitFor(() => expect(service['firstPollDone']).toBe(true));
    job = { ...job, state: timedOutState(TIMEOUT_ERROR_RAW, 2) } as typeof job;
    service.notifyGatewayReady();

    await vi.waitFor(() =>
      expect(hook).toHaveBeenCalledWith({ jobId: 'job-t1', attempt: 1 }),
    );
    service.stopPolling();
  });

  test('形态②（引擎洗过的文案）：duration 贴上限同样触发', async () => {
    let job = makeTimeoutJob(TIMEOUT_ERROR_SCRUBBED);
    const hook = vi.fn(async () => true);
    const { service } = makeTimeoutPollingService({ jobs: () => [job], onRunTimeoutFailure: hook });

    service.startPolling();
    await vi.waitFor(() => expect(service['firstPollDone']).toBe(true));
    job = { ...job, state: timedOutState(TIMEOUT_ERROR_SCRUBBED, 2) } as typeof job;
    service.notifyGatewayReady();

    await vi.waitFor(() =>
      expect(hook).toHaveBeenCalledWith({ jobId: 'job-t1', attempt: 1 }),
    );
    service.stopPolling();
  });

  test('连续超时：第 1/2/3 次各触发一次重跑，第 4 次不再重跑', async () => {
    let job = makeTimeoutJob(TIMEOUT_ERROR_RAW);
    const hook = vi.fn(async () => true);
    const exhausted = vi.fn();
    const { service } = makeTimeoutPollingService({
      jobs: () => [job],
      onRunTimeoutFailure: hook,
      onTimeoutRetriesExhausted: exhausted,
    });

    service.startPolling();
    await vi.waitFor(() => expect(service['firstPollDone']).toBe(true));
    // 四轮连续超时失败（lastRunAtMs 逐轮递增，state hash 每轮都变）。
    for (let round = 2; round <= 5; round += 1) {
      job = { ...job, state: timedOutState(TIMEOUT_ERROR_RAW, round) } as typeof job;
      service.notifyGatewayReady();
      // 等这轮跳变被 poll 观察到：前 3 轮各多一次重跑调用，第 4 轮起 hook 不再增长
      //（改等 exhausted —— 它只在第 4 轮被观察到时才响，正好证明第 4 轮的判定走到了
      // 「额度用尽」分支而不是又一次重跑）。
      await vi.waitFor(() =>
        expect(hook).toHaveBeenCalledTimes(Math.min(round - 1, 3)),
      );
    }
    await vi.waitFor(() => expect(exhausted).toHaveBeenCalledTimes(1));

    expect(hook).toHaveBeenCalledTimes(3);
    expect(exhausted).toHaveBeenCalledWith({ jobId: 'job-t1', attempts: 3 });
    service.stopPolling();
  });

  test('用尽后「已通知」哨兵挡住重复通知：后续超时轮既不重跑也不再报', async () => {
    let job = makeTimeoutJob(TIMEOUT_ERROR_RAW);
    const hook = vi.fn(async () => true);
    const exhausted = vi.fn();
    const { service } = makeTimeoutPollingService({
      jobs: () => [job],
      onRunTimeoutFailure: hook,
      onTimeoutRetriesExhausted: exhausted,
    });

    service.startPolling();
    await vi.waitFor(() => expect(service['firstPollDone']).toBe(true));
    for (let round = 2; round <= 7; round += 1) {
      job = { ...job, state: timedOutState(TIMEOUT_ERROR_RAW, round) } as typeof job;
      service.notifyGatewayReady();
      await new Promise(resolve => setTimeout(resolve, 15));
    }

    expect(hook).toHaveBeenCalledTimes(3);
    expect(exhausted).toHaveBeenCalledTimes(1);
    service.stopPolling();
  });

  test('跑成一轮即清零：失败→重跑→成功→再超时，从 attempt 1 重新数', async () => {
    let job = makeTimeoutJob(TIMEOUT_ERROR_RAW);
    const hook = vi.fn(async () => true);
    const { service } = makeTimeoutPollingService({ jobs: () => [job], onRunTimeoutFailure: hook });

    service.startPolling();
    await vi.waitFor(() => expect(service['firstPollDone']).toBe(true));
    // 第一轮超时 → attempt 1。
    job = { ...job, state: timedOutState(TIMEOUT_ERROR_RAW, 2) } as typeof job;
    service.notifyGatewayReady();
    await vi.waitFor(() =>
      expect(hook).toHaveBeenCalledWith({ jobId: 'job-t1', attempt: 1 }),
    );
    // 重跑成功（状态跳变 success）→ 账清零。
    job = {
      ...job,
      state: { lastRunAtMs: 3, lastRunStatus: GatewayStatus.Ok, lastDurationMs: 45_000 },
    } as typeof job;
    service.notifyGatewayReady();
    await new Promise(resolve => setTimeout(resolve, 15));
    // 又一轮超时 → 从 1 重新数（不是 attempt 2）。等第二次调用发生（第一次调用同样
    // 是 attempt 1，toHaveBeenCalledWith 匹配不到「第二次」，只能按次数等）。
    job = { ...job, state: timedOutState(TIMEOUT_ERROR_RAW, 4) } as typeof job;
    service.notifyGatewayReady();
    await vi.waitFor(() => expect(hook).toHaveBeenCalledTimes(2));
    expect(hook.mock.calls.map(call => call[0]?.attempt)).toEqual([1, 1]);
    service.stopPolling();
  });

  test('duration 远低于上限 → 不触发（真空响应归各自的出口）', async () => {
    let job = makeTimeoutJob(TIMEOUT_ERROR_SCRUBBED);
    const hook = vi.fn(async () => true);
    const { service } = makeTimeoutPollingService({ jobs: () => [job], onRunTimeoutFailure: hook });

    service.startPolling();
    await vi.waitFor(() => expect(service['firstPollDone']).toBe(true));
    job = {
      ...job,
      state: {
        lastRunAtMs: 2,
        lastRunStatus: GatewayStatus.Error,
        lastError: TIMEOUT_ERROR_SCRUBBED,
        lastDurationMs: 4_563,
      },
    } as typeof job;
    service.notifyGatewayReady();
    await new Promise(resolve => setTimeout(resolve, 20));

    expect(hook).not.toHaveBeenCalled();
    service.stopPolling();
  });

  test('时长触顶但错误带明确成因（上下文溢出）→ 不归超时钩子', async () => {
    let job = makeTimeoutJob('Context overflow: prompt too large for the model.');
    const hook = vi.fn(async () => true);
    const { service } = makeTimeoutPollingService({ jobs: () => [job], onRunTimeoutFailure: hook });

    service.startPolling();
    await vi.waitFor(() => expect(service['firstPollDone']).toBe(true));
    job = {
      ...job,
      state: timedOutState('Context overflow: prompt too large for the model.', 2),
    } as typeof job;
    service.notifyGatewayReady();
    await new Promise(resolve => setTimeout(resolve, 20));

    expect(hook).not.toHaveBeenCalled();
    service.stopPolling();
  });

  test('没有 onRunTimeoutFailure 钩子（老装配/测试替身）→ 判定静默跳过不炸', async () => {
    let job = makeTimeoutJob(TIMEOUT_ERROR_RAW);
    const { service } = makeTimeoutPollingService({ jobs: () => [job] });

    service.startPolling();
    await vi.waitFor(() => expect(service['firstPollDone']).toBe(true));
    job = { ...job, state: timedOutState(TIMEOUT_ERROR_RAW, 2) } as typeof job;
    service.notifyGatewayReady();
    await new Promise(resolve => setTimeout(resolve, 15));

    // 能走到这里没抛 = 行为正确（hook 缺席时判定整段跳过）。
    expect(true).toBe(true);
    service.stopPolling();
  });

  test('禁用的任务不重跑', async () => {
    let job = makeGatewayJob({
      id: 'job-t1',
      enabled: false,
      payload: {
        kind: PayloadKind.AgentTurn,
        message: 'Report',
        model: 'deepseek-v4-pro-0813',
        timeoutSeconds: 1000,
      },
      state: { lastRunAtMs: 1, lastRunStatus: GatewayStatus.Ok },
    });
    const hook = vi.fn(async () => true);
    const { service } = makeTimeoutPollingService({ jobs: () => [job], onRunTimeoutFailure: hook });

    service.startPolling();
    await vi.waitFor(() => expect(service['firstPollDone']).toBe(true));
    job = { ...job, state: timedOutState(TIMEOUT_ERROR_RAW, 2) } as typeof job;
    service.notifyGatewayReady();
    await new Promise(resolve => setTimeout(resolve, 20));

    expect(hook).not.toHaveBeenCalled();
    service.stopPolling();
  });

  test('首轮 poll 看到的历史超时失败不重跑（启动前已失败）', async () => {
    const job = makeGatewayJob({
      id: 'job-t1',
      payload: {
        kind: PayloadKind.AgentTurn,
        message: 'Report',
        model: 'deepseek-v4-pro-0813',
        timeoutSeconds: 1000,
      },
      state: timedOutState(TIMEOUT_ERROR_RAW, 2),
    });
    const hook = vi.fn(async () => true);
    const { service } = makeTimeoutPollingService({ jobs: () => [job], onRunTimeoutFailure: hook });

    service.startPolling();
    await new Promise(resolve => setTimeout(resolve, 20));

    expect(hook).not.toHaveBeenCalled();
    service.stopPolling();
  });
});

describe('CronJobService 1109 重启后丢播报对账', () => {
  /**
   * 现场锚定（2026-11-09 诊断包 定时 科技早报-4c19dcba，fengyan Mac）：09:47 退出
   * 应用硬杀在跑的 cron run → 11:37 引擎 startup repair（markInterruptedStartupRun）
   * 把 job.state 标 error（lastError = 'cron: job interrupted by gateway restart'，
   * lastRunAtMs = run 起飞时刻）并在 bootstrap 阶段 emit 失败事件 —— 早于 ws 握手
   * 0.85 秒，跨进程重启必丢。详情页/运行历史看得到失败（cron.list 拉的），会话里
   * 一个字没有（推送丢的）。这里验轮询两条入口都会把这种失败交给
   * onInterruptedRunUnsurfaced 钩子（客户端补偿对账），以及**别的** error 仍维持
   * 「首轮不重放」的既有取舍。
   */
  const INTERRUPTED_ERROR = 'cron: job interrupted by gateway restart';
  const WAKE_AT = 1_794_188_861_210; // 1109 现场 run 起飞时刻（09:47:41）。

  function makeInterruptedPollingService(options: {
    jobs: () => Array<ReturnType<typeof makeGatewayJob>>;
    onInterruptedRunUnsurfaced?: (info: { jobId: string; lastRunAtMs: number }) => void;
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
      onInterruptedRunUnsurfaced: options.onInterruptedRunUnsurfaced,
    });
    return { service, request };
  }

  const interruptedState = (runAtMs: number) => ({
    lastRunAtMs: runAtMs,
    lastRunStatus: GatewayStatus.Error,
    lastError: INTERRUPTED_ERROR,
  });

  test('首轮分支（1109 主路径）：启动即见 interrupted 失败 → 交钩子对账', async () => {
    const job = makeGatewayJob({ id: 'job-1109', state: interruptedState(WAKE_AT) });
    const hook = vi.fn();
    const { service } = makeInterruptedPollingService({
      jobs: () => [job],
      onInterruptedRunUnsurfaced: hook,
    });

    service.startPolling();
    await vi.waitFor(() => expect(hook).toHaveBeenCalledTimes(1));

    expect(hook).toHaveBeenCalledWith({ jobId: 'job-1109', lastRunAtMs: WAKE_AT });
    service.stopPolling();
  });

  test('跳变分支：本进程活着、状态跳成 interrupted 失败 → 同样交钩子', async () => {
    let job = makeGatewayJob({
      id: 'job-1109',
      state: { lastRunAtMs: 1, lastRunStatus: GatewayStatus.Ok },
    });
    const hook = vi.fn();
    const { service } = makeInterruptedPollingService({
      jobs: () => [job],
      onInterruptedRunUnsurfaced: hook,
    });

    service.startPolling();
    await vi.waitFor(() => expect(service['firstPollDone']).toBe(true));
    expect(hook).not.toHaveBeenCalled();

    job = { ...job, state: interruptedState(WAKE_AT) } as typeof job;
    service.notifyGatewayReady();
    await vi.waitFor(() => expect(hook).toHaveBeenCalledTimes(1));
    expect(hook).toHaveBeenCalledWith({ jobId: 'job-1109', lastRunAtMs: WAKE_AT });
    service.stopPolling();
  });

  test('首轮看到别的 error（非 interrupted）照旧不重放', async () => {
    const job = makeGatewayJob({
      id: 'job-other',
      state: {
        lastRunAtMs: WAKE_AT,
        lastRunStatus: GatewayStatus.Error,
        lastError: 'LLM request timed out.',
      },
    });
    const hook = vi.fn();
    const { service } = makeInterruptedPollingService({
      jobs: () => [job],
      onInterruptedRunUnsurfaced: hook,
    });

    service.startPolling();
    await vi.waitFor(() => expect(service['firstPollDone']).toBe(true));
    await new Promise(resolve => setTimeout(resolve, 20));

    expect(hook).not.toHaveBeenCalled();
    service.stopPolling();
  });

  test('lastRunAtMs 缺失（拿不到起跑时刻）不交钩子', async () => {
    const job = makeGatewayJob({
      id: 'job-1109',
      state: {
        lastRunStatus: GatewayStatus.Error,
        lastError: INTERRUPTED_ERROR,
      },
    });
    const hook = vi.fn();
    const { service } = makeInterruptedPollingService({
      jobs: () => [job],
      onInterruptedRunUnsurfaced: hook,
    });

    service.startPolling();
    await vi.waitFor(() => expect(service['firstPollDone']).toBe(true));
    await new Promise(resolve => setTimeout(resolve, 20));

    expect(hook).not.toHaveBeenCalled();
    service.stopPolling();
  });

  test('钩子抛错不炸穿轮询（pollOnce 活着）', async () => {
    const job = makeGatewayJob({ id: 'job-1109', state: interruptedState(WAKE_AT) });
    const { service } = makeInterruptedPollingService({
      jobs: () => [job],
      onInterruptedRunUnsurfaced: () => {
        throw new Error('hook exploded');
      },
    });

    service.startPolling();
    await vi.waitFor(() => expect(service['firstPollDone']).toBe(true));
    await new Promise(resolve => setTimeout(resolve, 20));

    // 能走到这里没抛 + 首轮完成 = 轮询链路未被钩子异常炸穿。
    expect(service['firstPollDone']).toBe(true);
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

  // [S2b/P-04] 2026-10-21：标记改存 kv，mapGatewayPayload 不再透传这两个字段
  // （引擎闭环 schema 拒收——写进去也不生效，透传只会白耗一次失败的 cron.update）。
  test('mapGatewayJob strips the auto-switch record from the payload (S2b)', () => {
    const job = mapGatewayJob(switchedJob());
    expect(job.payload).not.toHaveProperty('modelAutoSwitchFrom');
    expect(job.payload).not.toHaveProperty('modelAutoSwitchTo');
  });

  test('a job that was never auto-switched carries neither field', () => {
    const job = mapGatewayJob(makeGatewayJob());

    expect(job.payload).not.toHaveProperty('modelAutoSwitchFrom');
    expect(job.payload).not.toHaveProperty('modelAutoSwitchTo');
  });

  // [S2b/P-04] 标记改存 kv——无 ledger DB 时（默认 deps 不传 getLedgerDb）
  // 不发 payload patch（此前每次兜底都白发一次被 schema 拒的 cron.update）。
  test('notifyModelAutoSwitched does not send a payload patch without a ledger DB', async () => {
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

    await new Promise(resolve => setTimeout(resolve, 50));
    // 无 DB → 记录丢失但不发 payload patch（S2b 前的旧行为是每次都发被拒的 patch）
    expect(payloadPatches(request)).toHaveLength(0);
  });

  // [S2b] 无 DB 时两次通知都不发 patch——去重逻辑在 kv 写入侧（见 modelSwitchLedger.test）
  test('re-notifying without a ledger DB sends no patches at all', async () => {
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
    service.notifyModelAutoSwitched(event);
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(payloadPatches(request)).toHaveLength(0);
  });

  // [S2b] restore 现在读 kv（无 DB 的测试环境读不到标记）——三个旧 restore 测试
  // 合并为一个「无 DB 不触发」断言。有 DB 的 restore 行为由 modelSwitchLedger.test
  // + ST-T102 的 kv 集成测试覆盖。
  test('restore does nothing without a ledger DB (kv unavailable)', async () => {
    const job = switchedJob();
    mockedCatalog.mockReturnValue([{ modelId: 'qwen3.6-flash' } as never]);
    const { service, request } = makeAutoSwitchService([job]);

    await restore(service, job);

    // kv 读不到标记 → 不换回 → 零 patch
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

// ──「照杀但补记录」（2026-11-07，1106 报障 17:15 那轮 8ae855e6）──────────────
// 被网关重启硬杀的 run 在引擎 cron.runs 永远缺行，本地 kv 台账（droppedRunLedger）
// 是运行历史的唯一痕迹来源：listRuns / listAllRuns 合成 error 行并入，引擎后来
// 补写了同 runId 的 gateway 行则清台账防双记。
describe('dropped-run ledger merge (2026-11-07)', () => {
  const DROPPED_AT_MS = 1_700_000_100_000;

  function makeLedgerDb() {
    const db = new BetterSqlite3(':memory:');
    db.exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER)');
    writeDroppedRun(db, {
      jobId: 'job-1',
      runId: 'run-dropped',
      sessionId: 'session-1',
      startedAtMs: DROPPED_AT_MS,
      errorKey: 'coworkErrorCronRunNoResult',
      errorText: '本次定时任务运行失败：这一轮没有跑完',
    });
    return db;
  }

  function makeLedgerService(
    entries: Array<Record<string, unknown>>,
    jobs: Array<ReturnType<typeof makeGatewayJob>> = [makeGatewayJob({ id: 'job-1' })],
  ) {
    const db = makeLedgerDb();
    const service = new CronJobService({
      getGatewayClient: () => ({
        request: async <T>(method: string) => {
          if (method === 'cron.list') {
            return { jobs } as T;
          }
          if (method === 'cron.runs') {
            return { entries } as T;
          }
          return {} as T;
        },
      }),
      ensureGatewayReady: async () => {},
      getLedgerDb: () => db,
    });
    return { service, db };
  }

  test('listRuns merges the ledger entry as an error run with runId for modal slicing', async () => {
    const { service } = makeLedgerService([
      { ts: 1, jobId: 'job-1', status: GatewayStatus.Ok, runAtMs: 1 },
    ]);

    const runs = await service.listRuns('job-1', 10, 0);

    // 台账行（DROPPED_AT_MS）排在 gateway 行（ts=1）之前，且 runId 透传 ——
    // 运行历史弹窗靠它把会话切片到「本轮 run」的消息。
    expect(runs.map(run => run.id)).toEqual(['job-1-dropped-run-dropped', 'job-1-1']);
    expect(runs[0]).toMatchObject({
      taskId: 'job-1',
      sessionId: 'session-1',
      runId: 'run-dropped',
      status: TaskStatus.Error,
      error: '本次定时任务运行失败：这一轮没有跑完',
    });
  });

  test('listRuns skips and clears the ledger row when the gateway already has that runId', async () => {
    const { service, db } = makeLedgerService([
      {
        ts: 2,
        jobId: 'job-1',
        status: GatewayStatus.Error,
        runAtMs: DROPPED_AT_MS,
        runId: 'run-dropped',
        error: 'late terminal event',
      },
    ]);

    const runs = await service.listRuns('job-1', 10, 0);

    // 只剩 gateway 那条（同 runId 不双记），台账行被顺手清掉。
    expect(runs.map(run => run.id)).toEqual(['job-1-2']);
    expect(listDroppedRuns(db, 'job-1')).toEqual([]);
  });

  test('countRuns adds the ledger count on top of the gateway total', async () => {
    const db = makeLedgerDb();
    const service = new CronJobService({
      getGatewayClient: () => ({
        request: async <T>(method: string) => {
          if (method === 'cron.list') {
            return { jobs: [makeGatewayJob({ id: 'job-1' })] } as T;
          }
          if (method === 'cron.runs') {
            return { total: 5, entries: [] } as T;
          }
          return {} as T;
        },
      }),
      ensureGatewayReady: async () => {},
      getLedgerDb: () => db,
    });

    expect(await service.countRuns('job-1')).toBe(6);
  });

  test('listAllRuns merges ledger entries with taskName/taskDeleted shaping', async () => {
    const { service } = makeLedgerService(
      [{ ts: 1, jobId: 'job-1', status: GatewayStatus.Ok, runAtMs: 1 }],
      [makeGatewayJob({ id: 'job-1', name: 'Running task' })],
    );

    const runs = await service.listAllRuns(10, 0);

    expect(runs.map(run => run.id)).toEqual(['job-1-dropped-run-dropped', 'job-1-1']);
    expect(runs[0]).toMatchObject({
      taskName: 'Running task',
      taskDeleted: false,
      status: TaskStatus.Error,
    });
  });
});

// ──「执行中退出应用 → 运行历史 2 条记录」（2026-11-11 1111 现场 job 69e0512b）──
// 手动执行定时任务、执行过程中退出应用、重进后运行历史出现两条同一时间戳
// （10:32:49）同一文案的记录。两条来路：
//   ① 新进程引擎 startup repair 给被打断的 run 补写 task_runs 行（runAtMs =
//      job.state.lastRunAtMs = 10:32:49.155）；
//   ② 客户端 reconcile 兜底落 CronRunNoResult + writeDroppedRun 写台账。
// 被重启打断的轮等不到 runKey 回灌（回灌发生在收尾之后），台账行 runId 恒为
// null，key 落成 `ts-<startedAtMs>`；而判重只比 runId（`entry.runId && ...`），
// 恒短路 → 两条同时列出。下面三条用例锁住「runId 缺席时按起跑毫秒判重」。
describe('dropped-run ledger merge: runId-less rows (2026-11-11)', () => {
  const STARTED_AT_MS = 1_763_000_000_000;
  const DROPPED_ERROR = '本次定时任务运行失败：这一轮没有跑完，也没有任何结果。';

  function makeRunIdLessService(
    entries: Array<Record<string, unknown>>,
    options: {
      jobs?: Array<ReturnType<typeof makeGatewayJob>>;
      droppedJobId?: string;
      droppedStartedAtMs?: number;
    } = {},
  ) {
    const db = new BetterSqlite3(':memory:');
    db.exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER)');
    writeDroppedRun(db, {
      jobId: options.droppedJobId ?? 'job-1',
      runId: null,
      sessionId: 'session-1',
      startedAtMs: options.droppedStartedAtMs ?? STARTED_AT_MS,
      errorKey: 'coworkErrorCronRunNoResult',
      errorText: DROPPED_ERROR,
    });
    const service = new CronJobService({
      getGatewayClient: () => ({
        request: async <T>(method: string) => {
          if (method === 'cron.list') {
            return { jobs: options.jobs ?? [makeGatewayJob({ id: 'job-1' })] } as T;
          }
          if (method === 'cron.runs') {
            return { total: entries.length, entries } as T;
          }
          return {} as T;
        },
      }),
      ensureGatewayReady: async () => {},
      getLedgerDb: () => db,
    });
    return { service, db };
  }

  test('listRuns folds the runId-less ledger row into the gateway row with the same start time', async () => {
    // 现场形态：引擎 startup repair 补的行，runAtMs 与本轮起跑时刻同源。
    const { service, db } = makeRunIdLessService([
      {
        ts: STARTED_AT_MS + 2_700,
        runAtMs: STARTED_AT_MS,
        jobId: 'job-1',
        status: GatewayStatus.Error,
        error: 'cron: job interrupted by gateway restart',
      },
    ]);

    const runs = await service.listRuns('job-1', 10, 0);

    // 只剩引擎那条 —— 同一轮不该出现两次。台账行顺手清掉，下轮不再参与合并。
    expect(runs).toHaveLength(1);
    expect(runs[0].id).toBe(`job-1-${STARTED_AT_MS + 2_700}`);
    expect(listDroppedRuns(db, 'job-1')).toEqual([]);
  });

  test('listRuns keeps the runId-less ledger row when the gateway has no row for that start time', async () => {
    // 反向：引擎从未收到这一轮（cron.run 入队前被杀）→ 台账是唯一痕迹，必须留。
    const { service, db } = makeRunIdLessService([
      {
        ts: STARTED_AT_MS - 600_000,
        runAtMs: STARTED_AT_MS - 600_000,
        jobId: 'job-1',
        status: GatewayStatus.Ok,
      },
    ]);

    const runs = await service.listRuns('job-1', 10, 0);

    expect(runs.map(run => run.id)).toEqual([
      `job-1-dropped-${STARTED_AT_MS}`,
      `job-1-${STARTED_AT_MS - 600_000}`,
    ]);
    expect(listDroppedRuns(db, 'job-1')).toHaveLength(1);
  });

  test('listAllRuns does not fold a same-millisecond row from a different job', async () => {
    // 跨任务列表：两个任务的起跑毫秒恰好相同（整点任务常见），只比毫秒会误删。
    const { service, db } = makeRunIdLessService(
      [
        {
          ts: STARTED_AT_MS,
          runAtMs: STARTED_AT_MS,
          jobId: 'job-2',
          status: GatewayStatus.Ok,
        },
      ],
      {
        jobs: [makeGatewayJob({ id: 'job-1' }), makeGatewayJob({ id: 'job-2' })],
        droppedJobId: 'job-1',
      },
    );

    const runs = await service.listAllRuns(10, 0);

    expect(runs.map(run => run.taskId)).toEqual(['job-2', 'job-1']);
    expect(listDroppedRuns(db, 'job-1')).toHaveLength(1);
  });

  test('countRuns does not double-count the runId-less ledger row the gateway already has', async () => {
    const { service } = makeRunIdLessService([
      {
        ts: STARTED_AT_MS + 2_700,
        runAtMs: STARTED_AT_MS,
        jobId: 'job-1',
        status: GatewayStatus.Error,
        error: 'cron: job interrupted by gateway restart',
      },
    ]);

    expect(await service.countRuns('job-1')).toBe(1);
  });
});
