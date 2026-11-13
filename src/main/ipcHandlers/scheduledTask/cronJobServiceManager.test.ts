import { afterEach, describe, expect, test, vi } from 'vitest';

// electron 在 vitest 环境不可用（状态广播会取 BrowserWindow.getAllWindows ——
// 返回空数组即可，广播路径不在本测试的关注面）。
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
}));

type GatewayClientLike = {
  request: <T = Record<string, unknown>>(
    method: string,
    params?: unknown,
    opts?: { expectFinal?: boolean },
  ) => Promise<T>;
};

const makeJob = (id: string) => ({
  id,
  name: 'Morning brief',
  description: 'Send a summary',
  enabled: true,
  schedule: { kind: 'cron', expr: '0 9 * * *', tz: 'Asia/Shanghai' },
  sessionTarget: 'isolated',
  wakeMode: 'now',
  payload: { kind: 'agentTurn', message: 'Summarize updates' },
  delivery: { mode: 'none' },
  agentId: null,
  sessionKey: null,
  state: {},
  createdAtMs: 1_700_000_000_000,
  updatedAtMs: 1_700_000_100_000,
});

const makeAdapter = () => ({
  getGatewayClient: (): GatewayClientLike => ({
    request: (async (method: string) => {
      if (method === 'cron.list') return { jobs: [makeJob('job-ledger-regression')] };
      if (method === 'cron.runs') return { entries: [], total: 0, offset: 0, limit: 50 };
      return {};
    }) as GatewayClientLike['request'],
  }),
  ensureReady: () => Promise.resolve(),
});

/**
 * 2026-11-06 报障定案的回归钉（2026-11-12 改写）：CronJobService 装配处曾漏传
 * getLedgerDb，构造函数兜成恒 null，一切本地台账（当时的换模型留痕、现在的
 * dropped-run 合并行）全部静默失效。这里钉的是**透传**本身：deps 里给了句柄，
 * service 内部必须能拿到同一个。2026-11-12 自动换模型链路删除后，
 * notifyModelAutoSwitched 入口不复存在，改用 listRuns（dropped-run 合并块会取
 * 句柄）驱动。
 */
describe('cronJobServiceManager threads getLedgerDb into CronJobService', () => {
  afterEach(() => {
    vi.resetModules();
  });

  test('deps.getLedgerDb is forwarded to the service (not swallowed by the manager layer)', async () => {
    vi.resetModules();
    const { initCronJobServiceManager: init, getCronJobService: get } =
      await import('./cronJobServiceManager');
    // kv 语义的内存替身：SELECT 查不到行即可（dropped-run 合并走「无记录」分支，
    // 但句柄必须真的被拿到）。
    const sentinel = {
      prepare: (sql: string) => ({
        get: (key: string) => (sql.includes('SELECT') ? undefined : undefined),
        all: () => [],
        run: () => ({ changes: 0 }),
      }),
    } as unknown as import('better-sqlite3').Database;
    const getLedgerDb = vi.fn(() => sentinel);
    init({
      getOpenClawRuntimeAdapter: makeAdapter,
      getLedgerDb,
    });
    const service = get();
    // listRuns 的 dropped-run 合并块会取句柄：驱动一次，验证句柄被拿到而不是兜成 null。
    await service.listRuns('job-ledger-regression');
    expect(getLedgerDb).toHaveBeenCalled();
  });

  test('deps without getLedgerDb still constructs (legacy callers) — ledger resolves to null, not a crash', async () => {
    vi.resetModules();
    const { initCronJobServiceManager: init, getCronJobService: get } =
      await import('./cronJobServiceManager');
    init({
      getOpenClawRuntimeAdapter: makeAdapter,
    });
    expect(() => get()).not.toThrow();
  });
});
