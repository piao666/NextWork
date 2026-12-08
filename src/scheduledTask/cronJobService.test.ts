import BetterSqlite3 from 'better-sqlite3';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import {
  readAutoFallbackLedger,
  writeAutoFallbackLedger,
} from './cronAutoFallbackLedger';
import { listDroppedRuns, writeDroppedRun } from './droppedRunLedger';

// 1124 问题一：介入提示 {count} 插值 + 恢复受阻文案的双语红线（先例：
// i18n.runtimeReloadedParity.test.ts 直接 import main 侧 t）。
import { setLanguage, t } from '../main/i18n';

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
}));

// 目录快照换成替身：这一块的判据只有「原模型还在不在清单里」，而真实现读的是
// main 进程里的一个模块级缓存（claudeSettings 的 serverModelMetadataCache），
// 测试里没法直接喂。
// isServerCatalogModelAvailable（1125 发起前预检的判据）默认 null =「判不了 →
// 放行」——既有用例全部维持旧语义（预检不拦跑），需要拦的场景由用例内
// mockResolvedValueOnce / mockReturnValue 式覆写再补。
vi.mock('../main/libs/claudeSettings', () => ({
  getAllServerModelMetadata: vi.fn(() => []),
  isServerCatalogModelAvailable: vi.fn(() => null as boolean | null),
}));

import { getAllServerModelMetadata, isServerCatalogModelAvailable } from '../main/libs/claudeSettings';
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

  // 2026-12-08 现场（inter 用户机）：扫描任务每分钟跑一次，成功出口的 summary 带统计
  // 后缀（"skill history scan completed: workspaces=… reviewedSessions=… ideasFound=…"）。
  // 旧过滤按全等认 summary，认不出新文案 → 每分钟一条、顶着「任务已删除」标混进
  // 用户运行历史，把用户自己的任务历史挤到后面，看起来像「定时任务数据丢了」。
  // 行上是否还能对上活任务无关：按 summary 前缀一律滤掉。
  test('hides skill-history-scan runs whose summary carries the post-merge stats suffix', async () => {
    const userJob = makeGatewayJob({ id: 'user-job-1', name: 'User task 1' });
    const scanSummary = 'skill history scan completed: workspaces=1 reviewedSessions=0 ideasFound=0';
    const entries = [
      // 用户自己的任务历史夹在扫描行中间，且时间更早（扫描行每分钟一条，把它挤到后面）。
      { ts: 5, jobId: 'skill-history-scan-live', status: GatewayStatus.Ok, runAtMs: 5, summary: scanSummary },
      { ts: 4, jobId: 'skill-history-scan-live', status: GatewayStatus.Ok, runAtMs: 4, summary: scanSummary },
      { ts: 3, jobId: 'skill-history-scan-live', status: GatewayStatus.Ok, runAtMs: 3, summary: scanSummary },
      { ts: 2, jobId: 'user-job-1', status: GatewayStatus.Ok, runAtMs: 2, summary: '科技早报 done' },
      { ts: 1, jobId: 'skill-history-scan-live', status: GatewayStatus.Ok, runAtMs: 1, summary: scanSummary },
      { ts: 0, jobId: 'skill-history-scan-live', status: GatewayStatus.Ok, runAtMs: 0, summary: scanSummary },
    ];
    const service = new CronJobService({
      getGatewayClient: () => ({
        request: async <T>(method: string, params?: unknown) => {
          if (method === 'cron.list') {
            // 任务列表里只有用户任务：扫描任务不在返回结果里（现场这些行带「任务已删除」标）。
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
    expect(runs[0].taskDeleted).toBe(false);
  });

  // 反向保险：前缀匹配不能吞掉用户自己的任务。用户任务的 summary 是模型写的自由
  // 文本，下面两条以相近的英文词开头但都不是引擎那三条出口，必须照常显示。
  test('keeps user runs whose summary merely looks similar to a scan summary', async () => {
    const userJob = makeGatewayJob({ id: 'user-job-1', name: 'User task 1' });
    const entries = [
      {
        ts: 2,
        jobId: 'user-job-1',
        status: GatewayStatus.Ok,
        runAtMs: 2,
        summary: 'skill history scanning finished, 3 new skills indexed',
      },
      {
        ts: 1,
        jobId: 'user-job-1',
        status: GatewayStatus.Ok,
        runAtMs: 1,
        summary: 'Skill history scans are up to date',
      },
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

    expect(runs.map(run => run.taskId)).toEqual(['user-job-1', 'user-job-1']);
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

// [2026-11-18] 展示名与触发条件脚本的两个 patch 出口（PMO 现场 job d275dc89）：
//  ① 表单「标题」只写 name，展示侧却 displayName 优先 —— 改多少次标题，列表/
//    详情/左侧会话标题都钉死旧 displayName；
//  ② 模型在对话里给 job 挂了 trigger.script，条件不满足时整轮跳过（不执行、
//    不产出），而 App 没有任何入口能移除它。
describe('CronJobService name/displayName sync and trigger-script removal', () => {
  const makeService = (jobOverrides: Record<string, unknown>, updated: Record<string, unknown>) => {
    const existing = makeGatewayJob(jobOverrides);
    const after = makeGatewayJob(updated);
    const request = vi.fn(async <T>(method: string) => {
      if (method === 'cron.list') return { jobs: [existing] } as T;
      if (method === 'cron.update') return after as T;
      return {} as T;
    });
    return {
      request,
      service: new CronJobService({
        getGatewayClient: () => ({ request }),
        ensureGatewayReady: async () => {},
      }),
    };
  };

  test('renaming a task patches displayName alongside name', async () => {
    // 现状：name 是英文 slug，displayName 是创建时抄下的旧中文名。
    const { request, service } = makeService(
      { name: 'pmo-archive', displayName: 'PMO 归档（工作日 17:30）' },
      { name: 'PMO 归档巡检', displayName: 'PMO 归档巡检' },
    );

    const task = await service.updateJob('job-1', { name: 'PMO 归档巡检' });

    expect(request).toHaveBeenCalledWith('cron.update', {
      id: 'job-1',
      patch: { name: 'PMO 归档巡检', displayName: 'PMO 归档巡检' },
    });
    // 列表/详情读的是 displayName 优先 —— 返回值也必须是新名，否则 UI 要等下一轮轮询。
    expect(task.displayName).toBe('PMO 归档巡检');
  });

  test('edits that do not touch the name leave displayName alone', async () => {
    // 表单不拥有的字段沿用原值（1112 原则）：改调度/投递不能顺手把展示名抹成 slug。
    const { request, service } = makeService(
      { name: 'pmo-archive', displayName: 'PMO 归档（工作日 17:30）' },
      { name: 'pmo-archive', displayName: 'PMO 归档（工作日 17:30）' },
    );

    await service.updateJob('job-1', { enabled: false });

    const [, args] = request.mock.calls.find(([method]) => method === 'cron.update')!;
    expect(args.patch).toEqual({ enabled: false });
  });

  test('skips the displayName patch for titles over the engine 200-char cap', async () => {
    // 引擎对 displayName 有 200 字符硬上限（超了整条 cron.update 被拒），而 name
    // 没有长度限制。超长标题必须只改 name，不能让改名本身保存失败。
    const longName = 'x'.repeat(201);
    const { request, service } = makeService(
      { name: 'pmo-archive', displayName: '旧名' },
      { name: longName, displayName: '旧名' },
    );

    await service.updateJob('job-1', { name: longName });

    const [, args] = request.mock.calls.find(([method]) => method === 'cron.update')!;
    expect(args.patch).toEqual({ name: longName });
  });

  test('clearTriggerScript patches trigger:null (engine delete semantics)', async () => {
    const { request, service } = makeService(
      { trigger: { script: 'return { fire: false }' } },
      {},
    );

    await service.updateJob('job-1', { clearTriggerScript: true });

    // 引擎 patch 语义：trigger in patch + null = 删除（jobs.ts:350-352）。
    expect(request).toHaveBeenCalledWith('cron.update', {
      id: 'job-1',
      patch: { trigger: null },
    });
  });

  test('plain form saves never clear the trigger script', async () => {
    const { request, service } = makeService(
      { trigger: { script: 'return { fire: false }' } },
      {},
    );

    await service.updateJob('job-1', {
      description: 'updated',
      payload: { kind: PayloadKind.AgentTurn, message: 'brief' },
    });

    const [, args] = request.mock.calls.find(([method]) => method === 'cron.update')!;
    expect('trigger' in (args.patch as Record<string, unknown>)).toBe(false);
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

  // [2026-11-18] 触发条件脚本存在性：带 trigger 的 job 每槽先评估脚本，
  // fire:false 整轮跳过（不执行/不产出）。App 此前对这个字段全盲 ——
  // PMO 任务被门死六天后，列表/详情都看不出任务上挂着条件。
  test('flags jobs that carry a trigger-condition script', () => {
    const withTrigger = mapGatewayJob(
      makeGatewayJob({ trigger: { script: 'return { fire: false }' } }),
    );
    expect(withTrigger.hasTriggerScript).toBe(true);

    // 没有 trigger 的 job 不落这个字段（undefined，不是 false —— 与「老 job 缺席」同形）。
    expect(mapGatewayJob(makeGatewayJob()).hasTriggerScript).toBeUndefined();
    expect(mapGatewayJob(makeGatewayJob({ trigger: null })).hasTriggerScript).toBeUndefined();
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

describe('listJobsSnapshot', () => {
  // 2026-11-13 报障：引擎冷启动窗口里（handlers 的 ready:false 分支）渲染层拿到
  // 快照残影，其中 runningAtMs 是「上一进程看到的那一轮正在飞」的瞬时标记。详情页
  // 拿它当计时起点现算「已运行 {duration}」，从快照落库那一刻一路往上滚（现场
  // 「已运行 5m7s」，那一轮其实 22 秒前就跑完了）。listJobsSnapshot 在出口剥掉它，
  // 其余静态字段（上次运行时刻/结论/下次运行）如实保留。
  test('strips the transient runningAtMs marker from the cold-start snapshot', () => {
    // 快照存的是 mapGatewayJob 的产物（listJobs 保存时映射），保存那一刻
    // runningAtMs 有值 ⇒ lastStatus 也被映射成了 running —— 一并原样保留，
    // 由渲染层 getTaskDisplayStatus 的 15 分钟闸收口。
    const runningAtMs = 1_700_000_000_000;
    const storedTask = mapGatewayJob(makeGatewayJob({
      state: {
        runningAtMs,
        lastRunAtMs: runningAtMs + 100,
        lastRunStatus: GatewayStatus.Ok,
        nextRunAtMs: runningAtMs + 3_600_000,
      },
    }));
    const service = new CronJobService({
      getGatewayClient: () => null,
      ensureGatewayReady: async () => {},
      taskSnapshot: {
        load: () => [storedTask],
        save: () => {},
      },
    });

    const tasks = service.listJobsSnapshot();

    expect(tasks).toHaveLength(1);
    expect(tasks[0].state.runningAtMs).toBeNull();
    // 静态残影的其余字段不被这次剥离波及。
    expect(tasks[0].state.lastRunAtMs).toBe(runningAtMs + 100);
    expect(tasks[0].state.nextRunAtMs).toBe(runningAtMs + 3_600_000);
  });

  test('keeps returning [] when no snapshot was ever saved', () => {
    const service = new CronJobService({
      getGatewayClient: () => null,
      ensureGatewayReady: async () => {},
      taskSnapshot: { load: () => null, save: () => {} },
    });
    expect(service.listJobsSnapshot()).toEqual([]);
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

// ── Auto 兜底（2026-11-16，用户拍板口径）────────────────────────────────────
// 连续失败 1-2-3 次原模型照跑；第 3 次失败后切 Auto（引擎 payload.model 清空、
// 原模型记 kv 台账）；成功恢复原模型并清台账；6 连败把开关拨到关闭。
// 计数器 = 引擎 job.state.consecutiveErrors（这里 mock 直供）。
describe('CronJobService auto model fallback (2026-11-16)', () => {
  function makeFallbackDb() {
    const db = new BetterSqlite3(':memory:');
    db.exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER)');
    return db;
  }

  /**
   * 可变 job + 引擎侧语义 mock：cron.update 应用 patch（payload 字段级 merge：
   * model=null = 删除），返回更新后的 job。这样 engage（发 model:''）之后下一轮
   * cron.list 读到的 job 自然「没钉模型」，与引擎行为一致。
   */
  function makeFallbackHarness(options: {
    job: ReturnType<typeof makeGatewayJob>;
    onAutoFallbackEngaged?: (info: { jobId: string; errorCount: number }) => void;
    onAutoFallbackExhausted?: (info: { jobId: string; errorCount: number }) => void;
    onAutoFallbackRestoreBlocked?: (info: { jobId: string; originalModel: string }) => void;
    isModelAllowedByEngine?: (modelRef: string) => boolean | null;
    onPinnedModelUnavailableRunBlocked?: (info: { jobId: string; model: string }) => void;
  }) {
    let job = options.job;
    const db = makeFallbackDb();
    const cronUpdatePatches: Array<Record<string, unknown>> = [];
    const request = vi.fn(async <T>(method: string, params?: unknown) => {
      if (method === 'cron.list') {
        return { jobs: [job] } as T;
      }
      if (method === 'cron.run') {
        return { ok: true, enqueued: true } as T;
      }
      if (method === 'cron.update') {
        const { patch } = (params ?? {}) as { patch?: Record<string, unknown> };
        cronUpdatePatches.push(patch ?? {});
        if (patch) {
          if (patch.enabled !== undefined) job = { ...job, enabled: patch.enabled as boolean };
          const payloadPatch = patch.payload as
            | { model?: string | null; message?: string }
            | undefined;
          if (payloadPatch) {
            const nextPayload: Record<string, unknown> = { ...(job.payload as Record<string, unknown>) };
            if ('model' in payloadPatch) {
              if (payloadPatch.model === null || payloadPatch.model === undefined) {
                delete nextPayload.model;
              } else {
                nextPayload.model = payloadPatch.model;
              }
            }
            if (typeof payloadPatch.message === 'string' && payloadPatch.message) {
              nextPayload.message = payloadPatch.message;
            }
            job = { ...job, payload: nextPayload };
          }
        }
        return { ...job } as T;
      }
      if (method === 'cron.runs') {
        return { entries: [], total: 0 } as T;
      }
      return {} as T;
    });
    const service = new CronJobService({
      getGatewayClient: () => ({ request }),
      ensureGatewayReady: async () => {},
      getLedgerDb: () => db,
      onAutoFallbackEngaged: options.onAutoFallbackEngaged,
      onAutoFallbackExhausted: options.onAutoFallbackExhausted,
      onAutoFallbackRestoreBlocked: options.onAutoFallbackRestoreBlocked,
      isModelAllowedByEngine: options.isModelAllowedByEngine,
      onPinnedModelUnavailableRunBlocked: options.onPinnedModelUnavailableRunBlocked,
    });
    const setJob = (next: ReturnType<typeof makeGatewayJob>) => {
      job = next;
    };
    const currentState = () => job.state as Record<string, unknown>;
    return { service, db, request, cronUpdatePatches, setJob, currentState };
  }

  const failureState = (consecutiveErrors: number, runAtMs: number) => ({
    lastRunAtMs: runAtMs,
    lastRunStatus: GatewayStatus.Error,
    lastError: 'LLM request failed: provider rejected the request schema or tool payload.',
    lastDurationMs: 30_000,
    consecutiveErrors,
  });

  const successState = (runAtMs: number) => ({
    lastRunAtMs: runAtMs,
    lastRunStatus: GatewayStatus.Ok,
    lastDurationMs: 30_000,
    consecutiveErrors: 0,
  });

  function makeFallbackJob(): ReturnType<typeof makeGatewayJob> {
    return makeGatewayJob({
      id: 'job-af1',
      payload: { kind: PayloadKind.AgentTurn, message: 'Daily report', model: 'lobsterai-server/qwen3.6-plus' },
      state: { lastRunAtMs: 1, lastRunStatus: GatewayStatus.Ok, consecutiveErrors: 0 },
    });
  }

  test('第 1-2 次失败不切 Auto（原模型照跑，无任何 cron.update）', async () => {
    const job = makeFallbackJob();
    const engaged = vi.fn();
    const { service, request, setJob } = makeFallbackHarness({ job, onAutoFallbackEngaged: engaged });

    service.startPolling();
    await vi.waitFor(() => expect(service['firstPollDone']).toBe(true));
    for (const [round, errors] of [[2, 1], [3, 2]] as const) {
      setJob({ ...job, state: failureState(errors, round) } as typeof job);
      service.notifyGatewayReady();
      await new Promise(resolve => setTimeout(resolve, 20));
    }

    expect(request).not.toHaveBeenCalledWith('cron.update', expect.anything());
    expect(engaged).not.toHaveBeenCalled();
    service.stopPolling();
  });

  test('第 3 次失败 → 切 Auto：payload.model 置空、台账记录原模型、钩子响一次', async () => {
    const job = makeFallbackJob();
    const engaged = vi.fn();
    const { service, db, cronUpdatePatches, setJob } = makeFallbackHarness({
      job,
      onAutoFallbackEngaged: engaged,
    });

    service.startPolling();
    await vi.waitFor(() => expect(service['firstPollDone']).toBe(true));
    setJob({ ...job, state: failureState(3, 2) } as typeof job);
    service.notifyGatewayReady();

    await vi.waitFor(() => expect(engaged).toHaveBeenCalledTimes(1));
    expect(engaged).toHaveBeenCalledWith({ jobId: 'job-af1', errorCount: 3 });
    // 切 Auto 的 patch：model 走 `'' → null`（引擎语义：删除 = 不钉模型）。
    expect(cronUpdatePatches.length).toBeGreaterThanOrEqual(1);
    const payloadPatch = cronUpdatePatches[0].payload as { model?: string | null };
    expect(payloadPatch.model).toBeNull();
    // 台账记下原模型（成功恢复 + 显示回填的依据）。
    expect(readAutoFallbackLedger(db, 'job-af1')).toMatchObject({
      jobId: 'job-af1',
      originalModel: 'lobsterai-server/qwen3.6-plus',
    });
    service.stopPolling();
  });

  test('Auto 阶段成功一跳 → 恢复原模型并清台账（下次失败从 1-2-3 重新数）', async () => {
    const job = makeFallbackJob();
    const { service, db, cronUpdatePatches, setJob } = makeFallbackHarness({ job });

    service.startPolling();
    await vi.waitFor(() => expect(service['firstPollDone']).toBe(true));
    // 第 3 次失败 → 切 Auto。
    setJob({ ...job, state: failureState(3, 2) } as typeof job);
    service.notifyGatewayReady();
    await vi.waitFor(() =>
      expect(readAutoFallbackLedger(db, 'job-af1')).not.toBeNull(),
    );
    // Auto 轮跑成（引擎已清 consecutiveErrors）→ 恢复原模型。
    setJob({
      ...job,
      payload: { kind: PayloadKind.AgentTurn, message: 'Daily report' },
      state: successState(3),
    } as typeof job);
    service.notifyGatewayReady();
    await vi.waitFor(() =>
      expect(cronUpdatePatches.some(patch =>
        (patch.payload as { model?: string | null } | undefined)?.model
        === 'lobsterai-server/qwen3.6-plus',
      )).toBe(true),
    );
    await vi.waitFor(() => expect(readAutoFallbackLedger(db, 'job-af1')).toBeNull());
    service.stopPolling();
  });

  test('6 连败 → 任务开关拨到关闭 + 恢复原模型 + 清台账 + 钩子响一次', async () => {
    const job = makeFallbackJob();
    const exhausted = vi.fn();
    const { service, db, cronUpdatePatches, setJob } = makeFallbackHarness({
      job,
      onAutoFallbackExhausted: exhausted,
    });

    service.startPolling();
    await vi.waitFor(() => expect(service['firstPollDone']).toBe(true));
    // 先走完第 3 次失败（切 Auto，mock 引擎已把 model 删掉）。
    setJob({ ...job, state: failureState(3, 2) } as typeof job);
    service.notifyGatewayReady();
    await vi.waitFor(() =>
      expect(readAutoFallbackLedger(db, 'job-af1')).not.toBeNull(),
    );
    // Auto 阶段连败到 6（payload.model 已空 = Auto 中）。
    setJob({
      ...job,
      payload: { kind: PayloadKind.AgentTurn, message: 'Daily report' },
      state: failureState(6, 3),
    } as typeof job);
    service.notifyGatewayReady();

    await vi.waitFor(() => expect(exhausted).toHaveBeenCalledTimes(1));
    expect(exhausted).toHaveBeenCalledWith({ jobId: 'job-af1', errorCount: 6 });
    // 关闭 patch：enabled=false + 恢复原模型。
    const disablePatch = cronUpdatePatches.find(patch => patch.enabled === false);
    expect(disablePatch).toBeDefined();
    expect((disablePatch!.payload as { model?: string | null }).model)
      .toBe('lobsterai-server/qwen3.6-plus');
    // 台账清干净：关闭后列表/表单显示的模型就是恢复回去的原模型本身。
    await vi.waitFor(() => expect(readAutoFallbackLedger(db, 'job-af1')).toBeNull());
    service.stopPolling();
  });

  const AGENT_DELETED_ERROR = 'cron job agent is unavailable: dc864719-943b-4aa4-8a84-78cb988ef9c8';
  const agentDeletedState = (consecutiveErrors: number, runAtMs: number) => ({
    ...failureState(consecutiveErrors, runAtMs),
    lastError: AGENT_DELETED_ERROR,
    lastDurationMs: 19,
  });

  test('执行员工已删除：第 1 次失败就把任务停掉，不切 Auto、不写台账', async () => {
    const job = makeFallbackJob();
    const engaged = vi.fn();
    const { service, db, cronUpdatePatches, setJob } = makeFallbackHarness({
      job,
      onAutoFallbackEngaged: engaged,
    });

    service.startPolling();
    await vi.waitFor(() => expect(service['firstPollDone']).toBe(true));
    setJob({ ...job, state: agentDeletedState(1, 2) } as typeof job);
    service.notifyGatewayReady();

    await vi.waitFor(() =>
      expect(cronUpdatePatches.some(patch => patch.enabled === false)).toBe(true),
    );
    // 切 Auto 的动作一个都没发生：没有清 model、没有台账、没有介入提示。
    expect(cronUpdatePatches.some(patch =>
      (patch.payload as { model?: string | null } | undefined)?.model === null,
    )).toBe(false);
    expect(readAutoFallbackLedger(db, 'job-af1')).toBeNull();
    expect(engaged).not.toHaveBeenCalled();
    service.stopPolling();
  });

  test('执行员工已删除：已在 Auto 阶段（台账有记录）→ 停任务并恢复原模型、清台账', async () => {
    const job = makeFallbackJob();
    const { service, db, cronUpdatePatches, setJob } = makeFallbackHarness({ job });

    service.startPolling();
    await vi.waitFor(() => expect(service['firstPollDone']).toBe(true));
    // 先因别的失败切到 Auto。
    setJob({ ...job, state: failureState(3, 2) } as typeof job);
    service.notifyGatewayReady();
    await vi.waitFor(() => expect(readAutoFallbackLedger(db, 'job-af1')).not.toBeNull());
    // 之后执行员工被删，下一轮以同一句话失败。
    setJob({
      ...job,
      payload: { kind: PayloadKind.AgentTurn, message: 'Daily report' },
      state: agentDeletedState(4, 3),
    } as typeof job);
    service.notifyGatewayReady();

    // 停任务是 fire-and-forget 的异步动作：等它落地再取 patch（提前取会拿到 undefined）。
    await vi.waitFor(() =>
      expect(cronUpdatePatches.some(patch => patch.enabled === false)).toBe(true),
    );
    const disablePatch = cronUpdatePatches.find(patch => patch.enabled === false);
    expect((disablePatch!.payload as { model?: string | null }).model)
      .toBe('lobsterai-server/qwen3.6-plus');
    await vi.waitFor(() => expect(readAutoFallbackLedger(db, 'job-af1')).toBeNull());
    service.stopPolling();
  });

  // 2026-12-03 评审发现：恢复原模型的补丁只带「提示词 + 模型」，任务内容里的
  // 超时时长会被清回默认值。引擎对任务内容是逐字段合并，补丁里写了什么才改什么。
  test('执行员工已删除：停任务并恢复原模型时，保留任务的超时设置', async () => {
    const base = makeFallbackJob();
    const job = {
      ...base,
      payload: {
        kind: PayloadKind.AgentTurn,
        message: 'Daily report',
        model: 'lobsterai-server/qwen3.6-plus',
        timeoutSeconds: 1200,
      },
    } as unknown as typeof base;
    const { service, db, cronUpdatePatches, setJob } = makeFallbackHarness({ job });

    service.startPolling();
    await vi.waitFor(() => expect(service['firstPollDone']).toBe(true));
    // 先因别的失败切到 Auto（引擎保留 timeoutSeconds，只清 model）。
    setJob({ ...job, state: failureState(3, 2) } as typeof job);
    service.notifyGatewayReady();
    await vi.waitFor(() => expect(readAutoFallbackLedger(db, 'job-af1')).not.toBeNull());
    // 之后执行员工被删：停任务时要恢复原模型，同时保留超时设置。
    setJob({
      ...job,
      payload: { kind: PayloadKind.AgentTurn, message: 'Daily report', timeoutSeconds: 1200 },
      state: agentDeletedState(4, 3),
    } as typeof job);
    service.notifyGatewayReady();

    await vi.waitFor(() =>
      expect(cronUpdatePatches.some(patch => patch.enabled === false)).toBe(true),
    );
    const disablePayload = cronUpdatePatches.find(patch => patch.enabled === false)!
      .payload as { model?: string | null; timeoutSeconds?: number };
    expect(disablePayload.model).toBe('lobsterai-server/qwen3.6-plus');
    expect(disablePayload.timeoutSeconds).toBe(1200);
    await vi.waitFor(() => expect(readAutoFallbackLedger(db, 'job-af1')).toBeNull());
    service.stopPolling();
  });

  // 2026-12-03 评审发现：引擎重新开启任务时只清连败计数、不清 lastError。只凭报错
  // 文字判断，用户改选执行员工、重新开启后，任务会被那句旧报错立刻再停一次。
  test('执行员工已删除：用户改选员工并重新开启后，那句旧报错不会再把任务停掉', async () => {
    const job = makeFallbackJob();
    const { service, cronUpdatePatches, setJob } = makeFallbackHarness({ job });

    service.startPolling();
    await vi.waitFor(() => expect(service['firstPollDone']).toBe(true));
    // 第 1 轮：执行员工已删除 → 停任务。
    setJob({ ...job, state: agentDeletedState(1, 100) } as typeof job);
    service.notifyGatewayReady();
    await vi.waitFor(() =>
      expect(cronUpdatePatches.some(patch => patch.enabled === false)).toBe(true),
    );
    const disableCount = cronUpdatePatches.filter(patch => patch.enabled === false).length;

    // 用户改选执行员工并重新开启：引擎清零连败计数，lastError 仍是那句旧错误，
    // lastRunAtMs 也还是停任务那一轮的时间（还没跑过新一轮）。这次状态跳变了
    //（enabled 与 consecutiveErrors 都变了），poll 会再看一次 —— 旧实现只看报错
    // 文字，会在这里把刚重新开启的任务立刻再停掉。
    setJob({
      ...job,
      enabled: true,
      state: agentDeletedState(0, 100),
    } as typeof job);
    service.notifyGatewayReady();
    await new Promise(resolve => setTimeout(resolve, 60));

    expect(cronUpdatePatches.filter(patch => patch.enabled === false).length).toBe(disableCount);
    // 也没有因为那句旧报错去切 Auto。
    expect(cronUpdatePatches.some(patch =>
      (patch.payload as { model?: string | null } | undefined)?.model === null,
    )).toBe(false);
    service.stopPolling();
  });

  test('执行员工已删除：重新开启后如果又因同一原因失败，仍会停掉任务', async () => {
    const job = makeFallbackJob();
    const { service, cronUpdatePatches, setJob } = makeFallbackHarness({ job });

    service.startPolling();
    await vi.waitFor(() => expect(service['firstPollDone']).toBe(true));
    setJob({ ...job, state: agentDeletedState(1, 100) } as typeof job);
    service.notifyGatewayReady();
    await vi.waitFor(() =>
      expect(cronUpdatePatches.some(patch => patch.enabled === false)).toBe(true),
    );
    const disableCount = cronUpdatePatches.filter(patch => patch.enabled === false).length;

    // 用户重新开启，但没改执行员工：下一轮到点又以同一句话失败（新一轮，运行时间更新）。
    setJob({
      ...job,
      enabled: true,
      state: agentDeletedState(1, 200),
    } as typeof job);
    service.notifyGatewayReady();

    await vi.waitFor(() =>
      expect(cronUpdatePatches.filter(patch => patch.enabled === false).length).toBe(disableCount + 1),
    );
    service.stopPolling();
  });

  test('执行员工已删除：手动重试入口不再切 Auto', async () => {
    const job = makeFallbackJob();
    const { service, db, setJob } = makeFallbackHarness({ job });
    setJob({ ...job, state: agentDeletedState(4, 2) } as typeof job);

    await service['maybeEngageAutoFallbackBeforeManualRun']('job-af1');

    expect(readAutoFallbackLedger(db, 'job-af1')).toBeNull();
  });

  test('读侧回填：Auto 阶段 getJob/listJobs 的 task 带原模型（「原来叫什么还是什么」）', async () => {
    const job = makeFallbackJob();
    const { service, db, setJob } = makeFallbackHarness({ job });

    // 预置台账（Auto 阶段）+ job 的 payload.model 已空。
    writeAutoFallbackLedger(db, {
      jobId: 'job-af1',
      originalModel: 'lobsterai-server/qwen3.6-plus',
      engagedAtMs: Date.now(),
    });
    setJob({
      ...job,
      payload: { kind: PayloadKind.AgentTurn, message: 'Daily report' },
    } as typeof job);

    const task = await service.getJob('job-af1');
    expect(task?.autoFallbackOriginalModel).toBe('lobsterai-server/qwen3.6-plus');
    // payload.model 本体仍为空（引擎状态如实，Auto 只是切换机制）。
    expect(task?.payload.kind === 'agentTurn' && (task.payload.model ?? '')).toBe('');

    const tasks = await service.listJobs();
    expect(tasks.find(t => t.id === 'job-af1')?.autoFallbackOriginalModel)
      .toBe('lobsterai-server/qwen3.6-plus');
  });

  test('不在 Auto 阶段的任务不回填（正常钉模型 = 原样）', async () => {
    const job = makeFallbackJob();
    const { service, db } = makeFallbackHarness({ job });

    // 不写台账，job 钉着模型。
    const task = await service.getJob('job-af1');
    expect(task?.autoFallbackOriginalModel).toBeUndefined();
    expect(readAutoFallbackLedger(db, 'job-af1')).toBeNull();
  });

  // [2026-11-24] 恢复受阻的读侧透出：面板「请重新选模型」黄条靠这个显式标记
  //（isScheduledTaskModelUnavailable 读 payload.model，Auto 期间为空判不出）。
  test('读侧回填：恢复受阻台账 → task.autoFallbackRestoreBlocked = true', async () => {
    const job = makeFallbackJob();
    const { service, db, setJob } = makeFallbackHarness({ job });

    writeAutoFallbackLedger(db, {
      jobId: 'job-af1',
      originalModel: 'lobsterai-server/qwen3.6-plus',
      engagedAtMs: Date.now(),
      restoreBlockedNotifiedAtMs: Date.now(),
    });
    setJob({
      ...job,
      payload: { kind: PayloadKind.AgentTurn, message: 'Daily report' },
    } as typeof job);

    const task = await service.getJob('job-af1');
    expect(task?.autoFallbackOriginalModel).toBe('lobsterai-server/qwen3.6-plus');
    expect(task?.autoFallbackRestoreBlocked).toBe(true);

    const tasks = await service.listJobs();
    expect(tasks.find(t => t.id === 'job-af1')?.autoFallbackRestoreBlocked).toBe(true);
  });

  test('读侧回填：普通 Auto 台账（未受阻）不误亮 autoFallbackRestoreBlocked', async () => {
    const job = makeFallbackJob();
    const { service, db, setJob } = makeFallbackHarness({ job });

    writeAutoFallbackLedger(db, {
      jobId: 'job-af1',
      originalModel: 'lobsterai-server/qwen3.6-plus',
      engagedAtMs: Date.now(),
    });
    setJob({
      ...job,
      payload: { kind: PayloadKind.AgentTurn, message: 'Daily report' },
    } as typeof job);

    const task = await service.getJob('job-af1');
    expect(task?.autoFallbackRestoreBlocked).toBeUndefined();
  });

  test('用户显式改模型（updateJob 非空 model）→ 清台账（用户接管）', async () => {
    const job = makeFallbackJob();
    const { service, db } = makeFallbackHarness({ job });

    writeAutoFallbackLedger(db, {
      jobId: 'job-af1',
      originalModel: 'lobsterai-server/qwen3.6-plus',
      engagedAtMs: Date.now(),
    });
    await service.updateJob('job-af1', {
      payload: { kind: PayloadKind.AgentTurn, message: 'Daily report', model: 'deepseek-v4-pro-0813' },
    });

    expect(readAutoFallbackLedger(db, 'job-af1')).toBeNull();
  });

  test('首轮 poll 看到的历史 6 连败不追溯（启动前已失败，禁用动作不发起）', async () => {
    const jobSix = {
      ...makeFallbackJob(),
      state: failureState(6, 2),
    } as ReturnType<typeof makeGatewayJob>;
    const exhausted = vi.fn();
    const harness = makeFallbackHarness({ job: jobSix, onAutoFallbackExhausted: exhausted });
    harness.service.startPolling();
    await new Promise(resolve => setTimeout(resolve, 20));

    expect(exhausted).not.toHaveBeenCalled();
    harness.service.stopPolling();
  });

  // [2026-11-24 问题二] 手动重试赶不上 15s 轮询的切换窗：第 4 次点重试（引擎计数
  // 已 3）时，runJob 必须在发 cron.run 之前先把 payload.model 清空 —— 否则这一轮
  // 仍钉着必败的原模型（现场 job 5ae2d03a：13:48:38 重试 67ms 秒拒，切换
  // 13:48:55 才发生）。不 startPolling：poll 侧的 engage 不抢跑，专测手动入口。
  test('手动重试前置：计数已达 3 → 先切 Auto（update）再发 cron.run', async () => {
    const job = makeFallbackJob();
    const engaged = vi.fn();
    const { service, db, request, cronUpdatePatches, setJob } = makeFallbackHarness({
      job,
      onAutoFallbackEngaged: engaged,
    });

    setJob({ ...job, state: failureState(3, 2) } as typeof job);
    await service.runJob('job-af1');

    expect(cronUpdatePatches.length).toBeGreaterThanOrEqual(1);
    expect((cronUpdatePatches[0].payload as { model?: string | null }).model).toBeNull();
    // 顺序红线：engage 的 cron.update 必须排在 cron.run 之前。
    const calls = request.mock.calls.map(call => call[0] as string);
    const updateIdx = calls.indexOf('cron.update');
    const runIdx = calls.indexOf('cron.run');
    expect(updateIdx).toBeGreaterThan(-1);
    expect(runIdx).toBeGreaterThan(updateIdx);
    // 台账与钩子照常（与 poll 侧 engage 同一动作体）。
    expect(readAutoFallbackLedger(db, 'job-af1')).toMatchObject({
      originalModel: 'lobsterai-server/qwen3.6-plus',
    });
    expect(engaged).toHaveBeenCalledWith({ jobId: 'job-af1', errorCount: 3 });
  });

  test('手动重试前置：计数未到 3 → 不切，直接发 cron.run（原模型照跑）', async () => {
    const job = makeFallbackJob();
    const engaged = vi.fn();
    const { service, cronUpdatePatches, setJob } = makeFallbackHarness({
      job,
      onAutoFallbackEngaged: engaged,
    });

    setJob({ ...job, state: failureState(2, 2) } as typeof job);
    await service.runJob('job-af1');

    expect(cronUpdatePatches).toHaveLength(0);
    expect(engaged).not.toHaveBeenCalled();
  });

  test('手动重试前置：已在 Auto（payload.model 已空）→ 不重复切', async () => {
    const job = makeFallbackJob();
    const engaged = vi.fn();
    const { service, cronUpdatePatches, setJob } = makeFallbackHarness({
      job,
      onAutoFallbackEngaged: engaged,
    });

    setJob({
      ...job,
      payload: { kind: PayloadKind.AgentTurn, message: 'Daily report' },
      state: failureState(4, 2),
    } as typeof job);
    await service.runJob('job-af1');

    expect(cronUpdatePatches).toHaveLength(0);
    expect(engaged).not.toHaveBeenCalled();
  });

  // [2026-11-25] 发起前预检闸（口径：以后端模型列表为准，列表里没有 = 不可用）：
  // 任务钉的模型**确定不在**服务端目录 → runJob 不把 cron.run 发给引擎、抛
  // 「模型已不可用」、钩子唤起落提示条。反向钉子是现场 job 5ae2d03a：qwen3.5-plus
  // 下架后上游通道仍 200、引擎 allowlist 因 config 漂移放行 → 任务在「模型不可用」
  // 红字下跑成「成功 24.6s」。判不了（null）时必须放行（宁可判不了，绝不误杀）。
  test('发起前预检：钉的模型不在服务端目录 → 不发 cron.run、抛错、钩子唤起', async () => {
    const job = makeFallbackJob();
    const blocked = vi.fn();
    const { service, request } = makeFallbackHarness({
      job,
      onPinnedModelUnavailableRunBlocked: blocked,
    });

    vi.mocked(isServerCatalogModelAvailable).mockReturnValue(false);
    try {
      await expect(service.runJob('job-af1')).rejects.toThrow('当前任务模型已不可用');
    } finally {
      vi.mocked(isServerCatalogModelAvailable).mockReturnValue(null);
    }

    expect(request.mock.calls.map(call => call[0] as string)).not.toContain('cron.run');
    expect(blocked).toHaveBeenCalledWith({
      jobId: 'job-af1',
      model: 'lobsterai-server/qwen3.6-plus',
    });
  });

  test('发起前预检：目录判不了（null）→ 照常发 cron.run、钩子不响', async () => {
    const job = makeFallbackJob();
    const blocked = vi.fn();
    const { service, request } = makeFallbackHarness({
      job,
      onPinnedModelUnavailableRunBlocked: blocked,
    });

    // mock 工厂默认就是 null（判不了），显式钉一条防回归。
    vi.mocked(isServerCatalogModelAvailable).mockReturnValue(null);
    try {
      await service.runJob('job-af1');
    } finally {
      vi.mocked(isServerCatalogModelAvailable).mockReturnValue(null);
    }

    expect(request.mock.calls.map(call => call[0] as string)).toContain('cron.run');
    expect(blocked).not.toHaveBeenCalled();
  });

  // [2026-11-27 用户拍板终态口径] 兜底链整体照走:3 次报错换模型、6 次自动关闭
  // ——模型不可用不是例外,连败照常攒,第 4 个周期起切 Auto 用可用模型跑(跑成
  // 就是干净的成功,Auto 阶段不落任何模型不可用提示)。1126 曾试过「模型不在
  // 目录 → 兜底整体不介入」,当天被用户推翻(「第四次应该换模型、第六次应该关,
  // 哪来的七次?」)——下面三条是防回潮的钉子:isServerCatalogModelAvailable
  // 判 false 也**不得**绕过兜底链。
  test('兜底链照走：3 连败且模型不在服务端目录 → 照常切 Auto', async () => {
    const job = makeFallbackJob();
    const engaged = vi.fn();
    const { service, db, setJob } = makeFallbackHarness({
      job,
      onAutoFallbackEngaged: engaged,
    });

    vi.mocked(isServerCatalogModelAvailable).mockReturnValue(false);
    try {
      service.startPolling();
      await vi.waitFor(() => expect(service['firstPollDone']).toBe(true));
      setJob({ ...job, state: failureState(3, 2) } as typeof job);
      service.notifyGatewayReady();

      await vi.waitFor(() => expect(engaged).toHaveBeenCalledTimes(1));
      expect(readAutoFallbackLedger(db, 'job-af1')).not.toBeNull();
    } finally {
      vi.mocked(isServerCatalogModelAvailable).mockReturnValue(null);
      service.stopPolling();
    }
  });

  test('兜底链照走：6 连败且模型不在服务端目录 → 照常六连败自动关闭', async () => {
    const job = makeFallbackJob();
    const exhausted = vi.fn();
    const { service, cronUpdatePatches, setJob } = makeFallbackHarness({
      job,
      onAutoFallbackExhausted: exhausted,
    });

    vi.mocked(isServerCatalogModelAvailable).mockReturnValue(false);
    try {
      service.startPolling();
      await vi.waitFor(() => expect(service['firstPollDone']).toBe(true));
      setJob({ ...job, state: failureState(6, 2) } as typeof job);
      service.notifyGatewayReady();

      await vi.waitFor(() => expect(exhausted).toHaveBeenCalledTimes(1));
      // 关开关的 patch 落了（enabled: false）。
      expect(cronUpdatePatches.some(patch => patch.enabled === false)).toBe(true);
    } finally {
      vi.mocked(isServerCatalogModelAvailable).mockReturnValue(null);
      service.stopPolling();
    }
  });

  test('兜底链照走：手动入口 3 连败且模型不在目录 → 先切 Auto 再发 cron.run（预检放行）', async () => {
    const job = makeFallbackJob();
    const engaged = vi.fn();
    const { service, db, request, setJob } = makeFallbackHarness({
      job,
      onAutoFallbackEngaged: engaged,
    });

    vi.mocked(isServerCatalogModelAvailable).mockReturnValue(false);
    try {
      setJob({ ...job, state: failureState(3, 2) } as typeof job);
      // engage 落地（payload.model 清空）后，runJob 预检读到的是「未钉模型」
      // → 放行，cron.run 照发。
      await service.runJob('job-af1');

      expect(request.mock.calls.map(call => call[0] as string)).toContain('cron.run');
      expect(engaged).toHaveBeenCalledTimes(1);
      expect(readAutoFallbackLedger(db, 'job-af1')).not.toBeNull();
    } finally {
      vi.mocked(isServerCatalogModelAvailable).mockReturnValue(null);
    }
  });

  // [2026-11-27] 引擎重启打断的轮 → 等引擎就绪自动重跑（用户拍板「等引擎启动完
  // 了再执行，不要卡在报错」）。现场 09:45：登出触发引擎硬重启（40s 冷启动），
  // cron 轮恰在窗口里起飞被 startup repair 判死「job interrupted by gateway
  // restart」——此前没有任何 auto-retry 钩子认领，轮躺平 error、连败计数还被
  // 污染。重跑走 runJob（内部 ensureGatewayReady 等 ready；任务已切 Auto 照
  // Auto 跑；钉的模型已下架则被预检拦下，红字早落过）。
  test('引擎重启打断：失败跳变 → 10s 后自动重跑（runJob 发出 cron.run）', async () => {
    vi.useFakeTimers();
    try {
      const job = makeFallbackJob();
      const { service, request, setJob } = makeFallbackHarness({ job });

      service.startPolling();
      await vi.advanceTimersByTimeAsync(1);
      await vi.waitFor(() => expect(service['firstPollDone']).toBe(true));

      setJob({
        ...job,
        state: {
          ...failureState(1, 2),
          lastError: 'cron: job interrupted by gateway restart',
        },
      } as typeof job);
      service.notifyGatewayReady();
      // 状态跳变被 poll 观察到 → 登记重跑（10s 延迟）。
      await vi.advanceTimersByTimeAsync(1_000);
      const callsBeforeRerun = request.mock.calls.filter(c => c[0] === 'cron.run').length;
      expect(callsBeforeRerun).toBe(0);
      await vi.advanceTimersByTimeAsync(10_000);

      const runCalls = request.mock.calls.filter(c => c[0] === 'cron.run');
      expect(runCalls.length).toBeGreaterThanOrEqual(1);
      service.stopPolling();
    } finally {
      vi.useRealTimers();
    }
  });

  test('引擎重启打断：重跑上限 2 次，第三次同失败不再重跑', async () => {
    vi.useFakeTimers();
    try {
      const job = makeFallbackJob();
      const { service, request, setJob } = makeFallbackHarness({ job });

      service.startPolling();
      await vi.advanceTimersByTimeAsync(1);
      await vi.waitFor(() => expect(service['firstPollDone']).toBe(true));

      // 三轮「interrupted」失败跳变（模拟引擎反复重启打断重跑）。
      for (let round = 1; round <= 3; round += 1) {
        setJob({
          ...job,
          state: {
            ...failureState(round, round),
            lastError: 'cron: job interrupted by gateway restart',
          },
        } as typeof job);
        service.notifyGatewayReady();
        await vi.advanceTimersByTimeAsync(12_000);
      }

      const runCalls = request.mock.calls.filter(c => c[0] === 'cron.run');
      // 上限 2：第三轮登记被 attempts 闸挡下。
      expect(runCalls).toHaveLength(2);
      service.stopPolling();
    } finally {
      vi.useRealTimers();
    }
  });

  // [2026-11-27 用户拍板「改回去」] 撤销 1124 的恢复前预检：Auto 成功一律换回
  // 原模型——哪怕引擎判它确定不在 allowlist（用户原话「成功后重新换回原来的
  // 模型，重复 1-3 次报错」，确认接受循环后果）。防回潮钉子：isModelAllowedByEngine
  // 判 false 也必须照恢复（预检已删，不再有任何「留在 Auto」的分支）。
  test('恢复恒走：预检判 false（原模型确定下架）也照常换回原模型并清台账', async () => {
    const job = makeFallbackJob();
    const restoreBlocked = vi.fn();
    const { service, db, cronUpdatePatches, setJob } = makeFallbackHarness({
      job,
      onAutoFallbackRestoreBlocked: restoreBlocked,
      isModelAllowedByEngine: () => false,
    });

    service.startPolling();
    await vi.waitFor(() => expect(service['firstPollDone']).toBe(true));
    // 第 3 次失败 → 切 Auto（mock 引擎已把 model 删掉）。
    setJob({ ...job, state: failureState(3, 2) } as typeof job);
    service.notifyGatewayReady();
    await vi.waitFor(() =>
      expect(readAutoFallbackLedger(db, 'job-af1')).not.toBeNull(),
    );
    // Auto 轮跑成 → 换回原模型（哪怕 isModelAllowedByEngine 判 false）。
    setJob({
      ...job,
      payload: { kind: PayloadKind.AgentTurn, message: 'Daily report' },
      state: successState(3),
    } as typeof job);
    service.notifyGatewayReady();

    await vi.waitFor(() =>
      expect(cronUpdatePatches.some(patch =>
        (patch.payload as { model?: string | null } | undefined)?.model
        === 'lobsterai-server/qwen3.6-plus',
      )).toBe(true),
    );
    await vi.waitFor(() => expect(readAutoFallbackLedger(db, 'job-af1')).toBeNull());
    // 恢复受阻钩子不再被唤（预检已删，没有「受阻」出口）。
    expect(restoreBlocked).not.toHaveBeenCalled();
    service.stopPolling();
  });

  test('恢复受阻只信「确定不在」：预检 null（判不了）→ 维持旧行为照恢复', async () => {
    const job = makeFallbackJob();
    const restoreBlocked = vi.fn();
    const { service, db, cronUpdatePatches, setJob } = makeFallbackHarness({
      job,
      onAutoFallbackRestoreBlocked: restoreBlocked,
      isModelAllowedByEngine: () => null,
    });

    service.startPolling();
    await vi.waitFor(() => expect(service['firstPollDone']).toBe(true));
    setJob({ ...job, state: failureState(3, 2) } as typeof job);
    service.notifyGatewayReady();
    await vi.waitFor(() =>
      expect(readAutoFallbackLedger(db, 'job-af1')).not.toBeNull(),
    );
    setJob({
      ...job,
      payload: { kind: PayloadKind.AgentTurn, message: 'Daily report' },
      state: successState(3),
    } as typeof job);
    service.notifyGatewayReady();
    await vi.waitFor(() =>
      expect(cronUpdatePatches.some(patch =>
        (patch.payload as { model?: string | null } | undefined)?.model
        === 'lobsterai-server/qwen3.6-plus',
      )).toBe(true),
    );
    await vi.waitFor(() => expect(readAutoFallbackLedger(db, 'job-af1')).toBeNull());
    expect(restoreBlocked).not.toHaveBeenCalled();
    service.stopPolling();
  });

  test('恢复受阻的出口：用户重选模型（updateJob 非空 model）→ 台账连同标记一起清', async () => {
    const job = makeFallbackJob();
    const { service, db } = makeFallbackHarness({ job });

    writeAutoFallbackLedger(db, {
      jobId: 'job-af1',
      originalModel: 'lobsterai-server/qwen3.6-plus',
      engagedAtMs: Date.now(),
      restoreBlockedNotifiedAtMs: Date.now(),
    });
    await service.updateJob('job-af1', {
      payload: { kind: PayloadKind.AgentTurn, message: 'Daily report', model: 'deepseek-v4-pro-0813' },
    });

    expect(readAutoFallbackLedger(db, 'job-af1')).toBeNull();
  });

  // [2026-11-24 问题一] 介入提示带 {count} 插值：此前写死「3 次」，与任务面板的
  // N/6 口径分裂。t() 是 main 侧文案的唯一出口，这里钉 zh/en 双语与插值。
  test('介入提示文案 {count} 插值 + 恢复受阻文案双语齐全', async () => {
    setLanguage('zh');
    expect(t('coworkErrorCronAutoFallbackEngaged', { count: 4 }))
      .toBe('这个任务已连续失败 4 次，接下来会自动换其他模型运行。运行成功后会自动换回原来的模型。');
    expect(t('coworkErrorCronAutoFallbackModelUnavailable', { model: 'lobsterai-server/qwen3.5-plus' }))
      .toContain('lobsterai-server/qwen3.5-plus');
    expect(t('coworkErrorCronAutoFallbackModelUnavailable', { model: 'x' }))
      .not.toBe('coworkErrorCronAutoFallbackModelUnavailable');
    setLanguage('en');
    expect(t('coworkErrorCronAutoFallbackEngaged', { count: 5 }))
      .toBe('This task failed 5 times in a row, so from the next run it will automatically use other models. Once a run succeeds, it switches back to the original model.');
    expect(t('coworkErrorCronAutoFallbackModelUnavailable', { model: 'x' }))
      .not.toBe('coworkErrorCronAutoFallbackModelUnavailable');
    setLanguage('zh');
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

// ── 空产出补跑主轮合并（2026-11-16）────────────────────────────────────────
// 「没返回结果→自动重试」的主轮不单独成历史行：补跑轮才是这轮任务的交付行
// （用户拍板「没返回结果，重试那么也应该合并」）。adapter 的接管集合经
// getCronEmptyRunSupersededRunIds 注入，listRuns / listAllRuns 过滤。
describe('empty-run superseded filter (2026-11-16)', () => {
  const ENTRIES = [
    { ts: 30, jobId: 'job-1', status: GatewayStatus.Ok, runId: 'run-silent', runAtMs: 30 },
    { ts: 20, jobId: 'job-1', status: GatewayStatus.Ok, runId: 'run-rerun', runAtMs: 20 },
    { ts: 10, jobId: 'job-1', status: GatewayStatus.Ok, runId: 'run-normal', runAtMs: 10 },
  ];

  function makeSupersededService(supersededRunIds: ReadonlySet<string> | null) {
    const service = new CronJobService({
      getGatewayClient: () => ({
        request: async <T>(method: string) => {
          if (method === 'cron.list') {
            return { jobs: [makeGatewayJob({ id: 'job-1' })] } as T;
          }
          if (method === 'cron.runs') {
            return { entries: ENTRIES } as T;
          }
          return {} as T;
        },
      }),
      ensureGatewayReady: async () => {},
      ...(supersededRunIds !== null ? { getCronEmptyRunSupersededRunIds: () => supersededRunIds } : {}),
    });
    return service;
  }

  test('被接管的主轮（run-silent）不进 listRuns，补跑轮与正常轮保留', async () => {
    const service = makeSupersededService(new Set(['run-silent']));
    const runs = await service.listRuns('job-1', 10, 0);
    expect(runs.map(run => run.runId)).toEqual(['run-rerun', 'run-normal']);
  });

  test('probe 缺席（旧装配）= 不过滤，全部成行', async () => {
    const service = makeSupersededService(null);
    const runs = await service.listRuns('job-1', 10, 0);
    expect(runs.map(run => run.runId)).toEqual(['run-silent', 'run-rerun', 'run-normal']);
  });

  test('listAllRuns 同口径过滤', async () => {
    const service = makeSupersededService(new Set(['run-silent']));
    const runs = await service.listAllRuns(10, 0);
    expect(runs.map(run => run.runId)).toEqual(['run-rerun', 'run-normal']);
  });

  test('probe 抛错不炸列表（按不过滤处理）', async () => {
    const service = new CronJobService({
      getGatewayClient: () => ({
        request: async <T>(method: string) => {
          if (method === 'cron.list') {
            return { jobs: [makeGatewayJob({ id: 'job-1' })] } as T;
          }
          if (method === 'cron.runs') {
            return { entries: ENTRIES } as T;
          }
          return {} as T;
        },
      }),
      ensureGatewayReady: async () => {},
      getCronEmptyRunSupersededRunIds: () => {
        throw new Error('probe exploded');
      },
    });
    const runs = await service.listRuns('job-1', 10, 0);
    expect(runs.map(run => run.runId)).toEqual(['run-silent', 'run-rerun', 'run-normal']);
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
