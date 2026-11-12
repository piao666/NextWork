import { afterEach, describe, expect, test, vi } from 'vitest';

// electron 在 vitest 环境不可用（CronJobService.notifyModelAutoSwitched 广播会取
// BrowserWindow.getAllWindows —— 返回空数组即可，广播路径不在本测试的关注面）。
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

// getJobRaw 走 cron.list 回读任务；recordModelAutoSwitch 靠它确认任务存在且是
// agentTurn（形状抄自 cronJobService.test.ts 的 makeGatewayJob）。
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
      return {};
    }) as GatewayClientLike['request'],
  }),
  ensureReady: () => Promise.resolve(),
});

/**
 * 2026-11-06 报障定案的回归钉：CronJobService 装配处曾漏传 getLedgerDb，
 * 构造函数兜成恒 null —— run-preflight 每次自动换模型都
 * "model switch ledger DB not available; switch record lost"，换回链整条死链
 *（restoreAutoSwitchedModel 无据可依）。这里钉的是**透传**本身：deps 里给了
 * 句柄，service 内部必须能拿到同一个。台账读写的单测在 modelSwitchLedger.test.ts
 * 与 cronJobService.test.ts（notifyModelAutoSwitched 分支），不在此重复。
 */
describe('cronJobServiceManager threads getLedgerDb into CronJobService', () => {
  afterEach(() => {
    vi.resetModules();
  });

  test('deps.getLedgerDb is forwarded to the service (not swallowed by the manager layer)', async () => {
    vi.resetModules();
    const { initCronJobServiceManager: init, getCronJobService: get } =
      await import('./cronJobServiceManager');
    // kv 语义的内存替身：readModelSwitch 查不到 → writeModelSwitch 写入成功。
    const kv = new Map<string, string>();
    const sentinel = {
      prepare: (sql: string) => ({
        get: (key: string) => (sql.includes('SELECT') ? (kv.has(key) ? { value: kv.get(key) } : undefined) : undefined),
        run: (key: string, value: string, at: number) => { kv.set(key, value); return { changes: 1 }; },
      }),
    } as unknown as import('better-sqlite3').Database;
    const getLedgerDb = vi.fn(() => sentinel);
    init({
      getOpenClawRuntimeAdapter: makeAdapter,
      getLedgerDb,
    });
    const service = get();
    // 换模型留痕的公开入口（notifyModelAutoSwitched → recordModelAutoSwitch →
    // getLedgerDb）：驱动一次，验证句柄被拿到而不是兜成 null。
    service.notifyModelAutoSwitched({
      jobId: 'job-ledger-regression',
      fromModel: 'a/deepseek',
      toModel: 'a/qwen',
    });
    // recordModelAutoSwitch 是 fire-and-forget 异步：等微任务/宏任务排空。
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(getLedgerDb).toHaveBeenCalled();
    // 台账真的写进去了（此前恒 null 时这里一行都不会有）。
    expect(kv.has('scheduled_task:model_switch:job-ledger-regression')).toBe(true);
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
