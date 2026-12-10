import { beforeEach, describe, expect, test, vi } from 'vitest';

const { registeredHandlers } = vi.hoisted(() => ({
  registeredHandlers: new Map<string, (...args: unknown[]) => unknown>(),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      registeredHandlers.set(channel, handler);
    }),
  },
}));

import { SkillWorkshopIpcChannel, type SkillWorkshopSettings } from '../../../shared/skills/workshop';
import { registerSkillWorkshopHandlers, type SkillWorkshopHandlerDeps } from './workshop';

type SetSettingsHandler = (
  event: unknown,
  patch: Partial<SkillWorkshopSettings>,
) => Promise<{ success: boolean; data?: SkillWorkshopSettings; error?: string }>;

function makeDeps(overrides: Partial<SkillWorkshopHandlerDeps> = {}) {
  let settings: SkillWorkshopSettings = {
    autonomousEnabled: false,
    scanIntervalDays: 7,
  };
  const deps = {
    getOpenClawRuntimeAdapter: () => null,
    getSettings: () => settings,
    saveSettings: vi.fn((patch: Partial<SkillWorkshopSettings>) => {
      settings = { ...settings, ...patch };
    }),
    resolveSessionKey: () => null,
    syncOpenClawConfig: vi.fn(async () => ({ success: true, changed: true })),
    ...overrides,
  } satisfies SkillWorkshopHandlerDeps;
  return { deps, getSettings: () => settings };
}

function getSetSettingsHandler(): SetSettingsHandler {
  const handler = registeredHandlers.get(SkillWorkshopIpcChannel.SetSettings);
  if (!handler) throw new Error('SetSettings handler was not registered');
  return handler as SetSettingsHandler;
}

describe('skillWorkshop:setSettings', () => {
  beforeEach(() => {
    registeredHandlers.clear();
  });

  /**
   * 2026-10-28 回归：`skills.workshop.autonomous.*` 在引擎 reload 表里是 `hot`
   * （`config-reload-plan.ts` → `reconcile-skill-review-jobs`）。这里若传
   * `restartGatewayIfRunning: true`，它会在 `_syncOpenClawConfigImpl` 里**单独**
   * 令 `needsHardRestart=true`，于是有活跃轮次时就 defer + 5 分钟硬超时 SIGTERM，
   * 掐掉正在跑的对话（2026-10-26 现场）。断言不许再传这个 flag。
   */
  test('不向 syncOpenClawConfig 传 restartGatewayIfRunning（hot 段不许攒硬重启）', async () => {
    const { deps } = makeDeps();
    registerSkillWorkshopHandlers(deps);

    await getSetSettingsHandler()({}, { autonomousEnabled: true });

    expect(deps.syncOpenClawConfig).toHaveBeenCalledTimes(1);
    const options = (deps.syncOpenClawConfig as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(options).toEqual({ reason: 'skill-workshop-settings' });
    expect(options).not.toHaveProperty('restartGatewayIfRunning');
  });

  test('本地设置先落盘，同步成功后回读最新值', async () => {
    const { deps, getSettings } = makeDeps();
    registerSkillWorkshopHandlers(deps);

    const result = await getSetSettingsHandler()({}, { autonomousEnabled: true, scanIntervalDays: 3 });

    expect(deps.saveSettings).toHaveBeenCalledWith({
      autonomousEnabled: true,
      scanIntervalDays: 3,
    });
    expect(result.success).toBe(true);
    expect(result.data).toEqual(getSettings());
    expect(result.data).toEqual({ autonomousEnabled: true, scanIntervalDays: 3 });
  });

  test('同步失败不回滚本地设置（本地是权威值，回滚会让开关自己弹回去）', async () => {
    const { deps } = makeDeps({
      syncOpenClawConfig: vi.fn(async () => {
        throw new Error('gateway down');
      }),
    });
    registerSkillWorkshopHandlers(deps);

    const result = await getSetSettingsHandler()({}, { autonomousEnabled: true });

    expect(result.success).toBe(true);
    expect(result.data).toEqual({ autonomousEnabled: true, scanIntervalDays: 7 });
  });

  test('本地保存抛错时返回失败，且不去碰引擎', async () => {
    const { deps } = makeDeps({
      saveSettings: vi.fn(() => {
        throw new Error('disk full');
      }),
    });
    registerSkillWorkshopHandlers(deps);

    const result = await getSetSettingsHandler()({}, { autonomousEnabled: true });

    expect(result.success).toBe(false);
    expect(result.error).toBe('disk full');
    expect(deps.syncOpenClawConfig).not.toHaveBeenCalled();
  });
});

/**
 * 2026-12-08 测试机（1.2.3）：进化工坊后提案已显示出来，「采纳」却置灰，切走再切回才恢复。
 *
 * 现场：引擎 09:15:47 刚就绪，客户端 09:15:29 发出的 `skills.proposals.inspect` 在引擎侧
 * **成功**返回，耗时 19800ms；但客户端的等待上限是 20s，同一批发出的列表请求（19876ms）
 * 也贴着这条线。主进程一旦先判超时，界面就拿不到 revisionHash ⇒ 按钮灰。
 * 引擎刚就绪的头几十秒里读详情本来就会慢（启动收尾还没跑完），20s 对这条接口太紧。
 */
describe('skillWorkshop:inspect 的等待上限', () => {
  type RequestOptions = { timeoutMs?: number };

  function makeGatewayClient(record: { options: RequestOptions[] } = { options: [] }) {
    const client = {
      request: vi.fn(async (_method: string, _params: unknown, options?: RequestOptions) => {
        if (options) record.options.push(options);
        return { record: { id: 'p-1' }, revisionHash: 'hash-1', content: 'x' };
      }),
    };
    const adapter = {
      connectGatewayIfNeeded: vi.fn(async () => undefined),
      getEngineStatusSnapshot: () => ({ phase: 'running' }),
      getGatewayClient: () => client,
    };
    const deps = makeDeps({ getOpenClawRuntimeAdapter: () => adapter }).deps;
    return { client, deps, options: record.options };
  }

  function getInspectHandler() {
    const handler = registeredHandlers.get(SkillWorkshopIpcChannel.Inspect);
    if (!handler) throw new Error('Inspect handler was not registered');
    return handler as (
      event: unknown,
      options: { proposalId: string },
    ) => Promise<{ success: boolean; data?: { revisionHash?: string }; error?: string; code?: string }>;
  }

  beforeEach(() => {
    registeredHandlers.clear();
  });

  test('读提案详情的等待上限留足余量：引擎耗时 20~60 秒时仍能拿到结果', async () => {
    const { deps, options } = makeGatewayClient();
    registerSkillWorkshopHandlers(deps);

    const result = await getInspectHandler()({}, { proposalId: 'p-1' });

    expect(result.success).toBe(true);
    expect(result.data?.revisionHash).toBe('hash-1');
    expect(options).toHaveLength(1);
    // 现场那次是 19.8s 被判超时（客户端上限 20s）。上限至少要留出一倍余量，
    // 否则引擎刚就绪时「引擎成功、客户端超时」还会复现。
    expect(options[0].timeoutMs).toBeGreaterThanOrEqual(40_000);
  });

  test('其余读操作沿用原来的默认上限（只放宽读详情，不一刀切）', async () => {
    const { deps, options } = makeGatewayClient();
    registerSkillWorkshopHandlers(deps);

    const listHandler = registeredHandlers.get(SkillWorkshopIpcChannel.List);
    if (!listHandler) throw new Error('List handler was not registered');
    await listHandler({}, undefined);

    expect(options).toHaveLength(1);
    expect(options[0].timeoutMs).toBe(20_000);
  });
});
